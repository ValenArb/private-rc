import asyncio
import logging
import time
import uuid
from contextlib import asynccontextmanager
from datetime import timedelta

import structlog
from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from sqlalchemy import delete, select, text

from .config import get_settings
from .crypto import decrypt, encrypt
from .models import Audit, Db, Event, Login, Notification, Session, now
from .routes import auth, devices, notifications, sessions
from .security import ApiError, find_login, limiter
from .ws import router as ws_router

structlog.configure(
    processors=[structlog.contextvars.merge_contextvars, structlog.processors.add_log_level,
                structlog.processors.TimeStamper(fmt="iso", utc=True), structlog.processors.format_exc_info, structlog.processors.JSONRenderer()],
    wrapper_class=structlog.make_filtering_bound_logger(getattr(logging, get_settings().log_level.upper(), logging.INFO)))
log = structlog.get_logger()


async def cleanup_once() -> None:
    s, t = get_settings(), now()
    async with Db() as db:
        old = select(Session.id).where(Session.state.in_(("ended", "error")), Session.last_activity_at < t - timedelta(days=s.event_retention_days))
        await db.execute(delete(Event).where(Event.session_id.in_(old)))
        await db.execute(delete(Session).where(Session.id.in_(old)))
        await db.execute(delete(Audit).where(Audit.at < t - timedelta(days=s.audit_retention_days)))
        await db.execute(delete(Notification).where(Notification.at < t - timedelta(days=30)))
        await db.execute(delete(Login).where(Login.created_at < t - timedelta(days=s.login_max_days)))
        await db.commit()
    limiter.prune()


async def housekeeping() -> None:
    while True:
        try:
            await cleanup_once()
        except Exception:
            log.exception("housekeeping_failed")
        await asyncio.sleep(3600)


@asynccontextmanager
async def lifespan(_: FastAPI):
    decrypt(encrypt(b"ok", "self-test"), "self-test")  # fail at startup on a bad key
    task = asyncio.create_task(housekeeping())
    log.info("started", origin=get_settings().origin)
    yield
    task.cancel()


app = FastAPI(title="Private RC", docs_url=None, redoc_url=None, openapi_url=None, lifespan=lifespan)


async def refuse_large(request: Request) -> JSONResponse | None:
    """The body is parsed before the login is checked, so only logged-in clients may send a large one."""
    if request.method in ("GET", "HEAD"):
        return None
    size = request.headers.get("content-length", "")
    if "transfer-encoding" in request.headers or not (size or "0").isdigit():
        return JSONResponse({"error": {"code": "length_required", "message": "Falta el tamaño del pedido."}}, 411)
    if int(size or 0) > 64 * 1024:
        async with Db() as db:
            if not await find_login(db, request.cookies.get(get_settings().cookie_name)):
                return JSONResponse({"error": {"code": "unauthenticated", "message": "Tenés que iniciar sesión."}}, 401)
    return None


@app.middleware("http")
async def access(request: Request, call_next):
    rid, t = uuid.uuid4().hex[:12], time.perf_counter()
    try:
        response = await refuse_large(request) or await call_next(request)
    except Exception:
        log.exception("unhandled", request_id=rid, route=getattr(request.scope.get("route"), "path", "unmatched"))
        response = JSONResponse({"error": {"code": "internal", "message": f"Error interno. Referencia: {rid}"}}, 500)
    response.headers["Cache-Control"] = "no-store"
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Request-Id"] = rid
    if request.url.path != "/api/health":
        route = request.scope.get("route")  # the template: pairing codes must not reach the logs
        log.info("request", request_id=rid, method=request.method, route=getattr(route, "path", "unmatched"), status=response.status_code,
                 ms=round((time.perf_counter() - t) * 1000), ip=request.client.host if request.client else None)
    return response


@app.exception_handler(ApiError)
async def api_error(_: Request, e: ApiError):
    return JSONResponse({"error": {"code": e.code, "message": e.message}}, e.status, headers=e.headers)


@app.exception_handler(RequestValidationError)
async def invalid(_: Request, e: RequestValidationError):
    fields = ", ".join(sorted({".".join(str(p) for p in x["loc"][1:3]) for x in e.errors()}))
    return JSONResponse({"error": {"code": "invalid", "message": f"Datos inválidos: {fields}"}}, 422)


@app.get("/api/health")
async def health():
    async with Db() as db:
        await db.execute(text("select 1"))
    return {"status": "ok"}


for r in (auth.router, devices.router, sessions.router, notifications.router, ws_router):
    app.include_router(r)
