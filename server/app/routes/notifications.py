import uuid
from typing import Literal

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field
from sqlalchemy import delete, func, select, update

from ..config import get_settings
from ..models import Notification, PushSubscription
from ..notify import notification_dto, push, push_endpoint_ok
from ..security import ApiError, Ctx, auth, limiter, sha

router = APIRouter(prefix="/api")


@router.get("/notifications")
async def items(limit: int = 50, ctx: Ctx = Depends(auth)):
    mine = Notification.user_id == ctx.user.id
    rows = await ctx.db.scalars(select(Notification).where(mine).order_by(Notification.at.desc()).limit(max(1, min(limit, 200))))
    unread = await ctx.db.scalar(select(func.count()).select_from(Notification).where(mine, Notification.read.is_(False)))
    return {"items": [notification_dto(n) for n in rows], "unread": unread}


class Read(BaseModel):
    ids: list[uuid.UUID] | Literal["all"]


@router.post("/notifications/read")
async def read(body: Read, ctx: Ctx = Depends(auth)):
    q = update(Notification).where(Notification.user_id == ctx.user.id).values(read=True)
    await ctx.db.execute(q if body.ids == "all" else q.where(Notification.id.in_(body.ids)))
    await ctx.db.commit()
    return {"ok": True}


@router.get("/push/key")
async def key(ctx: Ctx = Depends(auth)):
    return {"public_key": get_settings().vapid_public_key or None}


class Keys(BaseModel):
    p256dh: str = Field(max_length=200)
    auth: str = Field(max_length=100)


class Subscription(BaseModel):
    endpoint: str = Field(max_length=1000)
    keys: Keys


class Subscribe(BaseModel):
    subscription: Subscription


@router.post("/push/subscriptions")
async def subscribe(body: Subscribe, ctx: Ctx = Depends(auth)):
    if not push_endpoint_ok(body.subscription.endpoint):
        raise ApiError(400, "bad_endpoint", "El servicio de notificaciones de este navegador no está admitido.")
    h = sha(body.subscription.endpoint)
    await ctx.db.execute(delete(PushSubscription).where(PushSubscription.endpoint_hash == h))
    sub = PushSubscription(user_id=ctx.user.id, login_id=ctx.login.id, endpoint_hash=h, data=body.subscription.model_dump())
    ctx.db.add(sub)
    await ctx.db.commit()
    return {"id": str(sub.id)}


class Unsubscribe(BaseModel):
    endpoint: str = Field(max_length=1000)


@router.delete("/push/subscriptions")
async def unsubscribe(body: Unsubscribe, ctx: Ctx = Depends(auth)):
    await ctx.db.execute(delete(PushSubscription).where(PushSubscription.endpoint_hash == sha(body.endpoint), PushSubscription.user_id == ctx.user.id))
    await ctx.db.commit()
    return {"ok": True}


@router.post("/push/test")
async def test(ctx: Ctx = Depends(auth)):
    limiter.check(f"pushtest:{ctx.user.id}", 5, 60)
    if not await push(ctx.user.id, {"title": "Private RC", "body": "Las notificaciones funcionan.", "url": "/notifications", "tag": "test"}):
        raise ApiError(409, "push_failed", "No se pudo entregar la notificación de prueba.")
    return {"ok": True}
