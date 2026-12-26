import hashlib
import hmac
import ipaddress
import secrets
import time
import uuid
from collections import defaultdict, deque
from datetime import timedelta

from fastapi import Depends, Request, Response
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from .config import get_settings
from .models import Audit, Login, User, get_db, now


class ApiError(Exception):
    def __init__(self, status: int, code: str, message: str, headers: dict | None = None):
        self.status, self.code, self.message, self.headers = status, code, message, headers
        super().__init__(message)


def sha(v: str) -> str:
    return hashlib.sha256(v.encode()).hexdigest()


class RateLimiter:
    """Sliding window in memory. The server runs as one process by design (it owns the sockets)."""

    def __init__(self):
        self.hits: dict[str, deque[float]] = defaultdict(deque)

    def check(self, key: str, limit: int, window: float) -> None:
        t = time.monotonic()
        q = self.hits[key]
        while q and q[0] < t - window:
            q.popleft()
        if len(q) >= limit:
            wait = int(q[0] + window - t) + 1
            raise ApiError(429, "rate_limited", f"Demasiados intentos. Probá de nuevo en {wait} s.", {"Retry-After": str(wait)})
        q.append(t)

    def prune(self) -> None:
        t = time.monotonic()
        for k in [k for k, q in self.hits.items() if not q or q[-1] < t - 3600]:
            del self.hits[k]


limiter = RateLimiter()


def client_ip(conn) -> str:
    # uvicorn resolves X-Forwarded-For only when the peer is the trusted proxy.
    return conn.client.host if conn.client else "unknown"


def network(conn) -> str:
    """Rate-limit key: one home connection owns a whole IPv6 /64."""
    ip = client_ip(conn)
    try:
        a = ipaddress.ip_address(ip)
    except ValueError:
        return ip
    if a.version == 6 and not a.ipv4_mapped:
        return str(ipaddress.ip_network(f"{ip.split('%')[0]}/64", strict=False))
    return ip


def check_origin(conn) -> None:
    if conn.headers.get("origin") != get_settings().origin:
        raise ApiError(403, "bad_origin", "Origen no permitido.")


async def find_login(db: AsyncSession, token: str | None) -> tuple[Login, User] | None:
    if not token:
        return None
    row = (await db.execute(select(Login, User).join(User, User.id == Login.user_id).where(Login.token_hash == sha(token)))).first()
    if not row:
        return None
    login, user = row
    s, t = get_settings(), now()
    if login.last_seen_at < t - timedelta(days=s.login_idle_days) or login.created_at < t - timedelta(days=s.login_max_days):
        await db.delete(login)
        await db.commit()
        return None
    if login.last_seen_at < t - timedelta(minutes=1):
        login.last_seen_at = t
        await db.commit()
    return login, user


class Ctx:
    def __init__(self, request: Request, db: AsyncSession, login: Login, user: User):
        self.request, self.db, self.login, self.user = request, db, login, user
        self.ip = client_ip(request)

    @property
    def fresh(self) -> bool:
        return self.login.auth_at > now() - timedelta(minutes=get_settings().reauth_minutes)

    def audit(self, action: str, device_id: uuid.UUID | None = None, session_id: uuid.UUID | None = None, **detail) -> None:
        self.db.add(Audit(user_id=self.user.id, action=action, ip=self.ip, device_id=device_id, session_id=session_id, detail=detail))


async def auth(request: Request, db: AsyncSession = Depends(get_db)) -> Ctx:
    found = await find_login(db, request.cookies.get(get_settings().cookie_name))
    if not found:
        raise ApiError(401, "unauthenticated", "Tenés que iniciar sesión.")
    login, user = found
    if request.method not in ("GET", "HEAD"):
        check_origin(request)
        if not hmac.compare_digest(request.headers.get("x-csrf-token", "").encode(), login.csrf.encode()):
            raise ApiError(403, "csrf_invalid", "La página quedó desactualizada. Recargala.")
        limiter.check(f"write:{login.id}", 120, 60)
    return Ctx(request, db, login, user)


async def fresh_auth(ctx: Ctx = Depends(auth)) -> Ctx:
    if not ctx.fresh:
        raise ApiError(403, "reauth_required", "Confirmá tu identidad para continuar.")
    return ctx


async def grant_login(db: AsyncSession, request: Request, response: Response, user: User, method: str) -> Login:
    """Create a login, or refresh the current one in place when the same user re-authenticates."""
    s = get_settings()
    token, rotated = secrets.token_urlsafe(32), None
    found = await find_login(db, request.cookies.get(s.cookie_name))
    if found and found[1].id == user.id:
        login = found[0]
        login.token_hash, login.auth_at = sha(token), now()
        action = "login.reauth"
        rotated = login.id
    else:
        login = Login(user_id=user.id, token_hash=sha(token), csrf=secrets.token_urlsafe(32), ip=client_ip(request),
                      user_agent=request.headers.get("user-agent", "")[:300])
        db.add(login)
        action = "login.ok"
    db.add(Audit(user_id=user.id, action=action, ip=client_ip(request), detail={"method": method}))
    await db.commit()
    if rotated:
        # Sockets opened with the previous cookie end here. The app reconnects with the new one.
        from .hub import hub

        await hub.close_login(rotated, 1012)
    response.set_cookie(s.cookie_name, token, max_age=s.login_max_days * 86400, httponly=True, secure=s.secure, samesite="strict", path="/")
    return login
