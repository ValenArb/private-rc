import asyncio
import json
import secrets
import uuid
from datetime import datetime, timedelta, timezone

import structlog
from fastapi import APIRouter, WebSocket, WebSocketDisconnect
from sqlalchemy import select, update
from sqlalchemy.dialects.postgresql import insert

from .config import get_settings
from .hub import Agent, Client, hub
from .models import Audit, Db, Device, Event, Session, now
from .notify import notify
from .routes.devices import device_dto, verify_sig
from .routes.sessions import event_dto, session_dto
from .security import ApiError, client_ip, find_login, limiter, network

router = APIRouter()
log = structlog.get_logger()
EVENT_TYPES = {"user_message", "assistant_text", "thinking", "tool_use", "tool_result", "permission_request", "permission_resolved", "turn_end", "notice"}
STATES = {"starting", "idle", "running", "waiting", "ended", "error"}
MODES = {"default", "acceptEdits", "plan"}
OFFLINE_GRACE = 90
LOGIN_CHECK = 20
_handshakes = 0


@router.websocket("/ws/app")
async def ws_app(ws: WebSocket):
    s = get_settings()
    if ws.headers.get("origin") != s.origin:
        await ws.close(4403)
        return
    token = ws.cookies.get(s.cookie_name)
    async with Db() as db:
        found = await find_login(db, token)
    await ws.accept()
    if not found:
        await ws.close(4401)
        return
    login, user = found
    c = Client(ws, login.id, user.id)
    if len(hub.clients[user.id]) >= 20:
        await ws.close(1013)
        return
    hub.clients[user.id].add(c)
    c.send({"type": "ready"})

    async def writer():
        while (msg := await c.queue.get()) is not None:
            await ws.send_json(msg)
        await ws.close(c.close_code)

    async def reader():
        while True:
            raw = await ws.receive_text()
            if len(raw) > 4096:
                return
            m = json.loads(raw)
            if m.get("type") == "ping":
                c.send({"type": "pong"})
            elif m.get("type") == "unsubscribe":
                c.subs.discard(str(m.get("session_id")))
            elif m.get("type") == "subscribe":
                sid, after = uuid.UUID(str(m.get("session_id"))), int(m.get("after_seq") or 0)
                async with Db() as db:
                    if not await db.scalar(select(Session.id).join(Device).where(Session.id == sid, Device.user_id == user.id)):
                        continue
                    if len(c.subs) < 50:
                        c.subs.add(str(sid))  # before the replay, so nothing falls in between
                    for e in await db.scalars(select(Event).where(Event.session_id == sid, Event.seq > after).order_by(Event.seq).limit(1000)):
                        c.send({"type": "event", "event": event_dto(e)})

    async def watch():
        """The login can end anywhere (expiry, server CLI), so it is checked here and not when the client asks."""
        while True:
            await asyncio.sleep(LOGIN_CHECK)
            async with Db() as db:
                if not await find_login(db, token):
                    c.stop(4401)
                    return

    w, r, k = asyncio.create_task(writer()), asyncio.create_task(reader()), asyncio.create_task(watch())
    try:
        done, _ = await asyncio.wait({w, r}, return_when=asyncio.FIRST_COMPLETED)
        if r in done and c.close_code != 1000:
            await asyncio.wait({w}, timeout=5)
        for t in done:
            e = t.exception()
            if e and not isinstance(e, (WebSocketDisconnect, RuntimeError)):
                log.info("app_socket_error", error=type(e).__name__)
    finally:
        hub.clients[user.id].discard(c)
        for t in (w, r, k):
            t.cancel()
        try:
            await ws.close()
        except (RuntimeError, WebSocketDisconnect):
            pass


def clip(v, n: int) -> str | None:
    return None if v is None else str(v)[:n]


class AgentLink:
    """Handles the messages of one authenticated agent, in order."""

    def __init__(self, agent: Agent):
        self.a = agent
        self.owned: set[str] = set()

    async def session(self, m: dict) -> None:
        sid = uuid.UUID(str(m["id"]))
        async with Db() as db:
            s = await db.get(Session, sid, with_for_update=True)
            if s and s.device_id != self.a.device_id:
                return log.warning("session_conflict", device_id=str(self.a.device_id))
            if not s:
                if m.get("state") in ("ended", "error"):
                    return
                s = Session(id=sid, device_id=self.a.device_id, project_path=clip(m.get("project_path"), 1000) or "", pending={}, last_activity_at=now())
                db.add(s)
            before = s.state
            s.title = clip(m.get("title"), 200) or s.title or ""
            s.source = "terminal" if m.get("source") == "terminal" else "managed"
            s.state = m["state"] if m.get("state") in STATES else "error"
            s.model = clip(m.get("model"), 80)
            s.permission_mode = m["permission_mode"] if m.get("permission_mode") in MODES else "default"
            s.cost_usd = float(m.get("cost_usd") or 0)
            if s.state in ("ended", "error"):
                s.pending = {}
            await db.commit()
            self.owned.add(str(sid))
            d = await db.get(Device, self.a.device_id)
            if d:
                dto = session_dto(s, d)
                hub.broadcast(self.a.user_id, {"type": "session", "session": dto})
                if s.source == "terminal":  # a mirrored terminal has no permission or turn events of its own
                    where = f"{dto['project_name']} en {d.name}"
                    if s.state == "waiting" and before != "waiting":
                        await notify(self.a.user_id, "needs_input", "La terminal espera una respuesta", where, sid, d.id)
                    elif s.state == "idle" and before == "running":
                        await notify(self.a.user_id, "finished", "Claude terminó la tarea", where, sid, d.id)

    async def event(self, m: dict) -> None:
        sid, seq = uuid.UUID(str(m["session_id"])), int(m["seq"])
        etype, data = m.get("type"), m.get("data")
        if etype not in EVENT_TYPES or not isinstance(data, dict):
            return await self.a.send({"type": "ack", "session_id": str(sid), "seq": seq})
        try:
            at = datetime.fromisoformat(str(m.get("at")).replace("Z", "+00:00"))
            at = min(at if at.tzinfo else at.replace(tzinfo=timezone.utc), now() + timedelta(minutes=5))
        except ValueError:
            at = now()
        alert = None
        async with Db() as db:
            s = await db.get(Session, sid, with_for_update=True)
            if s and s.device_id == self.a.device_id:
                self.owned.add(str(sid))
                done = await db.execute(insert(Event).values(session_id=sid, seq=seq, at=at, type=etype, data=data).on_conflict_do_nothing())
                if done.rowcount:
                    s.last_seq, s.last_activity_at = max(s.last_seq, seq), max(s.last_activity_at, at)
                    if etype in ("assistant_text", "user_message"):
                        s.preview = " ".join(str(data.get("text", "")).split())[:160]
                    if etype == "permission_request":
                        s.pending = {**(s.pending or {}), str(data.get("request_id")): seq}
                        alert = ("needs_input", {"question": "Claude tiene una pregunta", "plan": "Hay un plan para revisar"}.get(data.get("kind"), "Claude necesita permiso"))
                    elif etype == "permission_resolved":
                        s.pending = {k: v for k, v in (s.pending or {}).items() if k != str(data.get("request_id"))}
                    elif etype == "turn_end" and data.get("subtype") != "interrupted":
                        alert = ("failed", "La tarea terminó con un error") if data.get("is_error") else ("finished", "Claude terminó la tarea")
                    if at < now() - timedelta(minutes=30):
                        alert = None  # replayed after a long disconnection
                    await db.commit()
                    d = await db.get(Device, self.a.device_id)
                    if d:
                        hub.broadcast(self.a.user_id, {"type": "event", "event": {**m, "type": etype}}, str(sid))
                        hub.broadcast(self.a.user_id, {"type": "session", "session": session_dto(s, d)})
                        if alert:
                            await notify(self.a.user_id, alert[0], alert[1], f"{session_dto(s, d)['project_name']} en {d.name}", sid, d.id)
        # Acked even when the session was deleted here, so the agent can drop it.
        await self.a.send({"type": "ack", "session_id": str(sid), "seq": seq})

    async def hello(self, m: dict) -> None:
        sessions = m.get("sessions") or []
        async with Db() as db:
            d = await db.get(Device, self.a.device_id)
            if not d:
                return
            d.agent_version, d.claude_version = clip(m.get("agent_version"), 40), clip(m.get("claude_version"), 80)
            d.platform = clip(m.get("platform"), 80) or d.platform
            d.projects, d.models, d.last_seen_at = self.projects(m), [{"id": clip(x.get("id"), 80), "label": clip(x.get("label"), 80)} for x in (m.get("models") or [])[:30]], now()
            live = {uuid.UUID(str(x["id"])) for x in sessions}
            await db.execute(update(Session).where(Session.device_id == d.id, Session.state.not_in(("ended", "error")), Session.id.not_in(live)).values(state="ended", pending={}))
            await db.commit()
        for x in sessions:
            await self.session(x)
        await announce(self.a.device_id, self.a.user_id)

    @staticmethod
    def projects(m: dict) -> list[dict]:
        return [{"path": clip(p.get("path"), 1000), "name": clip(p.get("name"), 200)} for p in (m.get("projects") or [])[:500]]

    async def handle(self, m: dict) -> None:
        t = m.get("type")
        if t == "event":
            await self.event(m["event"])
        elif t == "delta":
            sid = str(m.get("session_id"))
            if sid in self.owned:
                hub.broadcast(self.a.user_id, {"type": "delta", "session_id": sid, "message_id": clip(m.get("message_id"), 100),
                                               "kind": "thinking" if m.get("kind") == "thinking" else "text", "text": str(m.get("text", ""))}, sid)
        elif t == "session":
            await self.session(m["session"])
        elif t == "hello":
            await self.hello(m)
        elif t == "projects":
            async with Db() as db:
                d = await db.get(Device, self.a.device_id)
                if d:
                    d.projects = self.projects(m)
                    await db.commit()
                    hub.broadcast(self.a.user_id, {"type": "device", "device": device_dto(d)})


async def announce(device_id: uuid.UUID, user_id: uuid.UUID) -> None:
    """Tell browsers about a device whose connection changed, and about its open sessions."""
    async with Db() as db:
        d = await db.get(Device, device_id)
        if not d:
            return
        hub.broadcast(user_id, {"type": "device", "device": device_dto(d)})
        for s in await db.scalars(select(Session).where(Session.device_id == device_id, Session.state.not_in(("ended", "error")))):
            hub.broadcast(user_id, {"type": "session", "session": session_dto(s, d)})


async def offline_alert(device_id: uuid.UUID, user_id: uuid.UUID) -> None:
    await asyncio.sleep(OFFLINE_GRACE)
    if hub.online(device_id):
        return
    async with Db() as db:
        d = await db.get(Device, device_id)
        busy = await db.scalar(select(Session.id).where(Session.device_id == device_id, Session.state.in_(("running", "waiting"))).limit(1))
    if d and busy:
        await notify(user_id, "device_offline", "Computadora desconectada", f"{d.name} tenía una tarea en curso.", None, device_id)


_bg: set[asyncio.Task] = set()


@router.websocket("/ws/agent")
async def ws_agent(ws: WebSocket):
    global _handshakes
    ip = client_ip(ws)
    try:
        limiter.check(f"agent:{network(ws)}", 30, 60)
    except ApiError:
        await ws.close(1013)
        return
    if _handshakes >= 50:
        await ws.close(1013)
        return
    _handshakes += 1
    nonce = secrets.token_urlsafe(32)
    try:
        await ws.accept()
        await ws.send_json({"type": "challenge", "nonce": nonce})
        raw = await asyncio.wait_for(ws.receive_text(), 10)
        if len(raw) > 4096:
            raise ValueError("oversized handshake")
        m = json.loads(raw)
        did = uuid.UUID(str(m["device_id"]))
        sig = str(m["signature"])
    except Exception:
        try:
            await ws.close(4400)
        except (RuntimeError, WebSocketDisconnect):
            pass
        return
    finally:
        _handshakes -= 1
    async with Db() as db:
        d = await db.get(Device, did)
        if not d or not verify_sig(d.public_key, sig, f"prc-agent-v1|{get_settings().host}|{did}|{nonce}"):
            log.warning("agent_rejected", device_id=str(did), ip=ip)
            await ws.close(4403)
            return
        user_id = d.user_id
        d.last_seen_at = now()
        db.add(Audit(user_id=user_id, action="device.connected", ip=ip, device_id=did))
        acked = {str(s.id): s.last_seq for s in await db.scalars(select(Session).where(Session.device_id == did))}
        await db.commit()
    await hub.close_agent(did, 4409)  # a newer connection of the same device wins
    agent = Agent(ws, did, user_id)
    hub.agents[did] = agent
    link = AgentLink(agent)
    link.owned = set(acked)
    inbox: asyncio.Queue[dict] = asyncio.Queue(500)

    async def worker():
        while True:
            m = await inbox.get()
            try:
                await link.handle(m)
            except (KeyError, ValueError, TypeError, AttributeError) as e:
                log.warning("agent_bad_message", type=m.get("type"), error=type(e).__name__, device_id=str(did))
            if m.get("type") == "result":
                agent.resolve(m)  # after the events sent before it were stored

    task = asyncio.create_task(worker())

    async def reader():
        while True:
            m = await ws.receive_json()
            if isinstance(m, dict):
                await inbox.put(m)

    rtask = asyncio.create_task(reader())
    try:
        # A device revoked between the check above and the registration must not stay connected.
        async with Db() as db:
            if not await db.scalar(select(Device.id).where(Device.id == did)):
                await hub.close_agent(did, 4403)
                return
        await agent.send({"type": "welcome", "acked": acked})
        done, _ = await asyncio.wait({task, rtask}, return_when=asyncio.FIRST_COMPLETED)
        for t in done:
            e = t.exception()
            if e and not isinstance(e, (WebSocketDisconnect, RuntimeError)):
                log.error("agent_socket_error", error=repr(e)[:300], device_id=str(did))
    finally:
        rtask.cancel()
        task.cancel()
        agent.fail_all()
        if hub.agents.get(did) is agent:
            del hub.agents[did]
            async with Db() as db:
                await db.execute(update(Device).where(Device.id == did).values(last_seen_at=now()))
                await db.commit()
            await announce(did, user_id)
            t = asyncio.create_task(offline_alert(did, user_id))
            _bg.add(t)
            t.add_done_callback(_bg.discard)
        try:
            await ws.close()
        except (RuntimeError, WebSocketDisconnect):
            pass
