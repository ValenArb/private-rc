import base64
import hashlib
import secrets
import uuid
from datetime import timedelta

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey
from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, Field
from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from ..config import get_settings
from ..hub import hub
from ..models import Audit, Device, Pairing, Session, get_db, iso, now
from ..notify import notify
from ..security import ApiError, Ctx, auth, client_ip, fresh_auth, limiter, network, sha

router = APIRouter(prefix="/api")
PRINTABLE = r"^[^\x00-\x1f\x7f]*$"
ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"


def fingerprint(key: bytes) -> str:
    h = hashlib.sha256(key).hexdigest()[:24].upper()
    return " ".join(h[i:i + 4] for i in range(0, 24, 4))


def device_dto(d: Device) -> dict:
    return {"id": str(d.id), "name": d.name, "platform": d.platform, "online": hub.online(d.id), "last_seen_at": iso(d.last_seen_at),
            "created_at": iso(d.created_at), "agent_version": d.agent_version, "claude_version": d.claude_version,
            "fingerprint": fingerprint(d.public_key), "projects": d.projects or [], "models": d.models or []}


async def own_device(ctx: Ctx, did: uuid.UUID) -> Device:
    d = await ctx.db.scalar(select(Device).where(Device.id == did, Device.user_id == ctx.user.id))
    if not d:
        raise ApiError(404, "not_found", "No existe ese dispositivo.")
    return d


@router.get("/devices")
async def devices(ctx: Ctx = Depends(auth)):
    return [device_dto(d) for d in await ctx.db.scalars(select(Device).where(Device.user_id == ctx.user.id).order_by(Device.created_at))]


class Rename(BaseModel):
    name: str = Field(min_length=1, max_length=80, pattern=PRINTABLE)


@router.patch("/devices/{did}")
async def rename(did: uuid.UUID, body: Rename, ctx: Ctx = Depends(auth)):
    d = await own_device(ctx, did)
    d.name = body.name
    ctx.audit("device.renamed", d.id)
    await ctx.db.commit()
    hub.broadcast(ctx.user.id, {"type": "device", "device": device_dto(d)})
    return device_dto(d)


@router.delete("/devices/{did}")
async def revoke(did: uuid.UUID, ctx: Ctx = Depends(fresh_auth)):
    d = await own_device(ctx, did)
    sids = (await ctx.db.scalars(select(Session.id).where(Session.device_id == d.id))).all()
    ctx.audit("device.revoked", d.id, name=d.name)
    await ctx.db.delete(d)
    await ctx.db.commit()
    await hub.close_agent(did, 4403)
    for s in sids:
        hub.broadcast(ctx.user.id, {"type": "session_deleted", "session_id": str(s)})
    hub.broadcast(ctx.user.id, {"type": "device_deleted", "device_id": str(did)})
    return {"ok": True}


# --- pairing ---

class PairStart(BaseModel):
    name: str = Field(min_length=1, max_length=80, pattern=PRINTABLE)
    platform: str = Field(max_length=80, pattern=PRINTABLE)
    public_key: str = Field(max_length=64)


@router.post("/agent/pair/start")
async def pair_start(body: PairStart, request: Request, db: AsyncSession = Depends(get_db)):
    limiter.check(f"pair:{network(request)}", 5, 300)
    try:
        key = base64.b64decode(body.public_key, validate=True)
        Ed25519PublicKey.from_public_bytes(key)
    except ValueError as e:
        raise ApiError(400, "bad_key", "Clave pública inválida.") from e
    await db.execute(delete(Pairing).where(Pairing.expires_at < now() - timedelta(hours=1)))
    if (await db.scalar(select(func.count()).select_from(Pairing).where(Pairing.status == "pending", Pairing.expires_at > now()))) >= 500:
        raise ApiError(429, "rate_limited", "Hay demasiadas vinculaciones pendientes.")
    if await db.scalar(select(Device.id).where(Device.public_key == key)):
        raise ApiError(409, "already_paired", "Esta clave ya está vinculada.")
    code = "".join(secrets.choice(ALPHABET) for _ in range(8))
    p = Pairing(code_hash=sha(code), name=body.name, platform=body.platform, public_key=key, expires_at=now() + timedelta(minutes=10))
    db.add(p)
    db.add(Audit(action="pair.requested", ip=client_ip(request), detail={"name": body.name, "fingerprint": fingerprint(key)}))
    await db.commit()
    return {"pairing_id": str(p.id), "code": f"{code[:4]}-{code[4:]}", "url": f"{get_settings().origin}/pair?code={code}", "expires_at": iso(p.expires_at)}


class PairPoll(BaseModel):
    pairing_id: uuid.UUID
    signature: str = Field(max_length=100)


def verify_sig(key: bytes, signature: str, message: str) -> bool:
    try:
        Ed25519PublicKey.from_public_bytes(key).verify(base64.b64decode(signature), message.encode())
        return True
    except (InvalidSignature, ValueError):
        return False


@router.post("/agent/pair/poll")
async def pair_poll(body: PairPoll, request: Request, db: AsyncSession = Depends(get_db)):
    limiter.check(f"poll:{network(request)}", 60, 60)
    p = await db.get(Pairing, body.pairing_id)
    if not p or not verify_sig(p.public_key, body.signature, f"prc-pair-v1|{p.id}"):
        raise ApiError(404, "not_found", "Vinculación desconocida.")
    if p.status == "pending" and p.expires_at < now():
        return {"status": "expired"}
    return {"status": p.status, **({"device_id": str(p.device_id)} if p.device_id else {})}


async def pending_pairing(ctx: Ctx, code: str, lock: bool = False) -> Pairing:
    limiter.check(f"code:{ctx.login.id}", 20, 300)
    norm = "".join(c for c in code.upper() if c.isalnum())
    q = select(Pairing).where(Pairing.code_hash == sha(norm), Pairing.status == "pending", Pairing.expires_at > now())
    p = await ctx.db.scalar(q.with_for_update() if lock else q)
    if not p:
        raise ApiError(404, "code_invalid", "El código no existe, ya se usó o venció.")
    return p


@router.get("/pairing/{code}")
async def pairing(code: str, ctx: Ctx = Depends(auth)):
    p = await pending_pairing(ctx, code)
    return {"name": p.name, "platform": p.platform, "fingerprint": fingerprint(p.public_key), "expires_at": iso(p.expires_at)}


@router.post("/pairing/{code}/approve")
async def approve(code: str, ctx: Ctx = Depends(fresh_auth)):
    p = await pending_pairing(ctx, code, lock=True)
    d = Device(user_id=ctx.user.id, name=p.name, platform=p.platform, public_key=p.public_key, projects=[], models=[])
    ctx.db.add(d)
    await ctx.db.flush()
    p.status, p.device_id = "approved", d.id
    ctx.audit("device.paired", d.id, name=d.name, fingerprint=fingerprint(d.public_key))
    await ctx.db.commit()
    await notify(ctx.user.id, "security", "Nuevo dispositivo vinculado", d.name, device_id=d.id)
    hub.broadcast(ctx.user.id, {"type": "device", "device": device_dto(d)})
    return device_dto(d)


@router.post("/pairing/{code}/reject")
async def reject(code: str, ctx: Ctx = Depends(auth)):
    p = await pending_pairing(ctx, code, lock=True)
    p.status = "rejected"
    ctx.audit("pair.rejected", name=p.name)
    await ctx.db.commit()
    return {"ok": True}
