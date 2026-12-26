import base64
import binascii
import os
import uuid
from typing import Literal

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import select

from ..hub import hub
from ..models import Device, Event, Session, iso, now
from ..security import ApiError, Ctx, auth, limiter
from .devices import own_device

router = APIRouter(prefix="/api")
Mode = Literal["default", "acceptEdits", "plan"]
MAGIC = {"image/png": b"\x89PNG", "image/jpeg": b"\xff\xd8\xff", "image/webp": b"RIFF", "image/gif": b"GIF8"}


class Image(BaseModel):
    media_type: Literal["image/png", "image/jpeg", "image/webp", "image/gif"]
    data: str = Field(max_length=7_000_000)

    @field_validator("data")
    @classmethod
    def _data(cls, v: str, info) -> str:
        try:
            raw = base64.b64decode(v, validate=True)
        except binascii.Error as e:
            raise ValueError("invalid base64") from e
        if len(raw) > 5 * 1024 * 1024 or not raw.startswith(MAGIC.get(info.data.get("media_type"), b"\0none")):
            raise ValueError("not a supported image, or over 5 MB")
        return v


Images = list[Image]


def session_dto(s: Session, d: Device) -> dict:
    online = hub.online(d.id)
    state = s.state if online or s.state in ("ended", "error") else "offline"
    return {"id": str(s.id), "device_id": str(d.id), "device_name": d.name, "project_path": s.project_path,
            "project_name": os.path.basename(s.project_path.replace("\\", "/").rstrip("/")) or s.project_path,
            "title": s.title or "", "source": s.source, "state": state, "model": s.model, "permission_mode": s.permission_mode,
            "created_at": iso(s.created_at), "last_activity_at": iso(s.last_activity_at), "last_seq": s.last_seq,
            "preview": s.preview or "", "pending_count": len(s.pending or {}), "cost_usd": s.cost_usd}


def event_dto(e: Event) -> dict:
    return {"session_id": str(e.session_id), "seq": e.seq, "at": iso(e.at), "type": e.type, "data": e.data}


async def own_session(ctx: Ctx, sid: uuid.UUID) -> tuple[Session, Device]:
    row = (await ctx.db.execute(select(Session, Device).join(Device, Device.id == Session.device_id)
                                .where(Session.id == sid, Device.user_id == ctx.user.id))).first()
    if not row:
        raise ApiError(404, "not_found", "No existe esa sesión.")
    return row[0], row[1]


async def act(sid: uuid.UUID, method: str, ctx: Ctx, params: dict | None = None, **detail) -> dict:
    s, d = await own_session(ctx, sid)
    agent = hub.agent(d.id)
    ctx.audit(method, d.id, s.id, **detail)  # recorded before it is sent, whatever the outcome
    await ctx.db.commit()
    return await agent.call(method, {"session_id": str(sid), **(params or {})})


@router.get("/sessions")
async def sessions(device_id: uuid.UUID | None = None, active: int = 0, ctx: Ctx = Depends(auth)):
    q = select(Session, Device).join(Device, Device.id == Session.device_id).where(Device.user_id == ctx.user.id)
    if device_id:
        q = q.where(Device.id == device_id)
    if active:
        q = q.where(Session.state.not_in(("ended", "error")))
    rows = await ctx.db.execute(q.order_by(Session.last_activity_at.desc()).limit(300))
    return [session_dto(s, d) for s, d in rows]


@router.get("/sessions/{sid}")
async def session(sid: uuid.UUID, ctx: Ctx = Depends(auth)):
    s, d = await own_session(ctx, sid)
    seqs = list((s.pending or {}).values())
    ev = await ctx.db.scalars(select(Event).where(Event.session_id == sid, Event.seq.in_(seqs)).order_by(Event.seq)) if seqs else []
    return {**session_dto(s, d), "pending": [event_dto(e) for e in ev]}


@router.get("/sessions/{sid}/events")
async def events(sid: uuid.UUID, after: int | None = None, before: int | None = None, limit: int = 200, ctx: Ctx = Depends(auth)):
    await own_session(ctx, sid)
    limit = max(1, min(limit, 500))
    q = select(Event).where(Event.session_id == sid)
    if after is not None:
        rows = list(await ctx.db.scalars(q.where(Event.seq > after).order_by(Event.seq).limit(limit + 1)))
        return {"events": [event_dto(e) for e in rows[:limit]], "has_more": len(rows) > limit}
    if before is not None:
        q = q.where(Event.seq < before)
    rows = list(await ctx.db.scalars(q.order_by(Event.seq.desc()).limit(limit + 1)))
    return {"events": [event_dto(e) for e in reversed(rows[:limit])], "has_more": len(rows) > limit}


class Start(BaseModel):
    device_id: uuid.UUID
    project_path: str = Field(max_length=1000)
    prompt: str = Field(max_length=200_000)
    images: Images = Field(default_factory=list, max_length=4)
    model: str | None = Field(None, max_length=80, pattern=r"^[A-Za-z0-9._\[\]:/-]+$")
    permission_mode: Mode = "default"
    title: str | None = Field(None, max_length=120)


async def create(ctx: Ctx, d: Device, sid: uuid.UUID, method: str, params: dict, **fields) -> dict:
    """Insert the row, ask the agent, and drop the row if the agent refuses."""
    agent = hub.agent(d.id)
    limiter.check(f"start:{ctx.user.id}", 20, 60)
    existing = await ctx.db.get(Session, sid)
    if existing and existing.device_id != d.id:
        raise ApiError(409, "conflict", "Esa sesión pertenece a otro dispositivo.")
    if not existing:
        ctx.db.add(Session(id=sid, device_id=d.id, pending={}, **fields))
    ctx.audit(method, d.id, sid, project=os.path.basename(fields["project_path"].rstrip("/\\")))
    await ctx.db.commit()
    try:
        await agent.call(method, params, timeout=90)
    except ApiError as e:
        # On a timeout the agent may still start it, so the row stays.
        if not existing and e.code == "agent_error":
            row = await ctx.db.get(Session, sid, populate_existing=True)
            if row:
                await ctx.db.delete(row)
                await ctx.db.commit()
            hub.broadcast(ctx.user.id, {"type": "session_deleted", "session_id": str(sid)})
        raise
    s = await ctx.db.get(Session, sid, populate_existing=True)
    if not s:
        raise ApiError(404, "not_found", "La sesión se quitó mientras se abría.")
    return session_dto(s, d)


@router.post("/sessions")
async def start(body: Start, ctx: Ctx = Depends(auth)):
    d = await own_device(ctx, body.device_id)
    if not body.prompt.strip() and not body.images:
        raise ApiError(400, "empty", "Escribí un mensaje para empezar.")
    sid = uuid.uuid4()
    title = body.title or " ".join(body.prompt.split())[:80] or "Imagen"
    return await create(ctx, d, sid, "session.start", {
        "session_id": str(sid), "project_path": body.project_path, "prompt": body.prompt, "images": [i.model_dump() for i in body.images],
        "model": body.model, "permission_mode": body.permission_mode, "title": title,
    }, project_path=body.project_path, title=title, model=body.model, permission_mode=body.permission_mode, state="starting")


class Message(BaseModel):
    text: str = Field(max_length=200_000)
    images: Images = Field(default_factory=list, max_length=4)


@router.post("/sessions/{sid}/message")
async def message(sid: uuid.UUID, body: Message, ctx: Ctx = Depends(auth)):
    if not body.text.strip() and not body.images:
        raise ApiError(400, "empty", "El mensaje está vacío.")
    await act(sid, "session.message", ctx, body.model_dump(), chars=len(body.text), images=len(body.images))
    return {"ok": True}


class Respond(BaseModel):
    request_id: str = Field(max_length=100)
    behavior: Literal["allow", "deny"]
    always: bool = False
    message: str | None = Field(None, max_length=10_000)
    answers: dict[str, str | list[str]] | None = None


@router.post("/sessions/{sid}/respond")
async def respond(sid: uuid.UUID, body: Respond, ctx: Ctx = Depends(auth)):
    s, _ = await own_session(ctx, sid)
    seq = (s.pending or {}).get(body.request_id)
    if seq is None:
        raise ApiError(409, "already_resolved", "Esa solicitud ya se resolvió.")
    ev = await ctx.db.get(Event, (sid, seq))
    await act(sid, "session.respond", ctx, body.model_dump(), behavior=body.behavior, always=body.always, tool=ev.data.get("tool_name") if ev else None)
    return {"ok": True}


@router.post("/sessions/{sid}/interrupt")
async def interrupt(sid: uuid.UUID, ctx: Ctx = Depends(auth)):
    await act(sid, "session.interrupt", ctx)
    return {"ok": True}


@router.post("/sessions/{sid}/stop")
async def stop(sid: uuid.UUID, ctx: Ctx = Depends(auth)):
    await act(sid, "session.stop", ctx)
    return {"ok": True}


class Model(BaseModel):
    model: str = Field(max_length=80, pattern=r"^[A-Za-z0-9._\[\]:/-]+$")


@router.post("/sessions/{sid}/model")
async def model(sid: uuid.UUID, body: Model, ctx: Ctx = Depends(auth)):
    await act(sid, "session.model", ctx, body.model_dump(), model=body.model)
    return {"ok": True}


class ModeIn(BaseModel):
    permission_mode: Mode


@router.post("/sessions/{sid}/mode")
async def mode(sid: uuid.UUID, body: ModeIn, ctx: Ctx = Depends(auth)):
    await act(sid, "session.mode", ctx, body.model_dump(), mode=body.permission_mode)
    return {"ok": True}


class Resume(BaseModel):
    fork: bool = False


@router.post("/sessions/{sid}/resume")
async def resume(sid: uuid.UUID, body: Resume, ctx: Ctx = Depends(auth)):
    s, d = await own_session(ctx, sid)
    new = uuid.uuid4() if body.fork else sid
    return await create(ctx, d, new, "session.resume", {"session_id": str(sid), "project_path": s.project_path, "fork": body.fork, "new_session_id": str(new)},
                        project_path=s.project_path, title=s.title, model=s.model, permission_mode=s.permission_mode, state="starting")


@router.delete("/sessions/{sid}")
async def remove(sid: uuid.UUID, ctx: Ctx = Depends(auth)):
    s, d = await own_session(ctx, sid)
    if s.state not in ("ended", "error") and hub.online(d.id):
        await act(sid, "session.stop", ctx)
        s = await ctx.db.get(Session, sid, populate_existing=True)
    ctx.audit("session.removed", d.id, sid)
    if s:
        await ctx.db.delete(s)
    await ctx.db.commit()
    hub.broadcast(ctx.user.id, {"type": "session_deleted", "session_id": str(sid)})
    return {"ok": True}


@router.get("/devices/{did}/history")
async def history(did: uuid.UUID, project_path: str | None = None, limit: int = 50, ctx: Ctx = Depends(auth)):
    d = await own_device(ctx, did)
    r = await hub.agent(d.id).call("history.list", {"project_path": project_path, "limit": max(1, min(limit, 200))})
    return r.get("items", [])


class Open(BaseModel):
    session_id: uuid.UUID
    project_path: str = Field(max_length=1000)
    fork: bool = False


@router.post("/devices/{did}/history/open")
async def history_open(did: uuid.UUID, body: Open, ctx: Ctx = Depends(auth)):
    d = await own_device(ctx, did)
    new = uuid.uuid4() if body.fork else body.session_id
    return await create(ctx, d, new, "history.open", {"session_id": str(body.session_id), "project_path": body.project_path, "fork": body.fork, "new_session_id": str(new)},
                        project_path=body.project_path, title="", state="starting")
