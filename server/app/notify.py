import asyncio
import json
import uuid
from urllib.parse import urlsplit

import structlog
from pywebpush import WebPushException, webpush
from sqlalchemy import delete, select

from .config import get_settings
from .hub import hub
from .models import Db, Notification, PushSubscription, iso

log = structlog.get_logger()
_tasks: set[asyncio.Task] = set()

# Push goes only to browser vendors, so a subscription cannot be used to reach internal hosts.
PUSH_HOSTS = ("fcm.googleapis.com", "android.googleapis.com", "push.services.mozilla.com", "push.apple.com", "notify.windows.com")


def push_endpoint_ok(url: str) -> bool:
    try:
        p = urlsplit(url)
        host, port = p.hostname or "", p.port
    except ValueError:
        return False
    return p.scheme == "https" and port in (None, 443) and not p.username and any(host == h or host.endswith("." + h) for h in PUSH_HOSTS)


def notification_dto(n: Notification) -> dict:
    return {"id": str(n.id), "at": iso(n.at), "kind": n.kind, "title": n.title, "body": n.body,
            "session_id": n.session_id and str(n.session_id), "device_id": n.device_id and str(n.device_id), "read": n.read}


async def notify(user_id: uuid.UUID, kind: str, title: str, body: str, session_id: uuid.UUID | None = None, device_id: uuid.UUID | None = None) -> None:
    async with Db() as db:
        n = Notification(user_id=user_id, kind=kind, title=title, body=body, session_id=session_id, device_id=device_id)
        db.add(n)
        await db.commit()
    hub.broadcast(user_id, {"type": "notification", "notification": notification_dto(n)})
    # Generic text only: the payload transits the browser vendor.
    url = f"/sessions/{session_id}" if session_id else "/notifications"
    task = asyncio.create_task(push(user_id, {"title": title, "body": body, "url": url, "tag": str(session_id or kind)}))
    _tasks.add(task)
    task.add_done_callback(_tasks.discard)


async def push(user_id: uuid.UUID, payload: dict) -> int:
    s = get_settings()
    if not s.vapid_private_key:
        return 0
    async with Db() as db:
        subs = (await db.scalars(select(PushSubscription).where(PushSubscription.user_id == user_id))).all()

    def send(info: dict) -> int:
        try:
            webpush(info, json.dumps(payload), vapid_private_key=s.vapid_private_key,
                    vapid_claims={"sub": s.vapid_subject or s.origin}, ttl=3600, timeout=10)
            return 201
        except WebPushException as e:
            return e.response.status_code if e.response is not None else 0
        except Exception as e:
            log.warning("push_error", error=type(e).__name__)
            return 0

    codes = await asyncio.gather(*(asyncio.to_thread(send, x.data) for x in subs))
    gone = [x.id for x, c in zip(subs, codes) if c in (404, 410)]
    if gone:
        async with Db() as db:
            await db.execute(delete(PushSubscription).where(PushSubscription.id.in_(gone)))
            await db.commit()
    log.info("push_sent", total=len(subs), ok=codes.count(201))
    return codes.count(201)
