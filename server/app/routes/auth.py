import base64
import hmac
import json
import secrets
import time
import uuid

import pyotp
from argon2 import PasswordHasher
from argon2.exceptions import Argon2Error
from fastapi import APIRouter, Depends, Request, Response
from pydantic import BaseModel, Field
from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.concurrency import run_in_threadpool
from webauthn import (generate_authentication_options, generate_registration_options, options_to_json,
                      verify_authentication_response, verify_registration_response)
from webauthn.helpers.structs import (AuthenticatorSelectionCriteria, PublicKeyCredentialDescriptor,
                                      ResidentKeyRequirement, UserVerificationRequirement)

from ..config import get_settings
from ..hub import hub
from ..models import Audit, Login, Passkey, RecoveryCode, User, get_db, iso, now
from ..notify import notify
from ..security import ApiError, Ctx, auth, check_origin, client_ip, find_login, fresh_auth, grant_login, limiter, network, sha

router = APIRouter(prefix="/api")
hasher = PasswordHasher()
DUMMY_HASH = hasher.hash(secrets.token_hex(16))
BAD_LOGIN = "Los datos no son correctos."


class Challenges:
    """WebAuthn challenges, valid for five minutes and usable once.

    They are signed instead of stored, so asking for many cannot fill anything. Only used ones are remembered."""

    def __init__(self):
        self.key = secrets.token_bytes(32)
        self.used: dict[str, float] = {}

    def mac(self, body: str, purpose: str) -> str:
        return hmac.new(self.key, f"{body}|{purpose}".encode(), "sha256").hexdigest()

    def add(self, challenge: bytes, purpose: str) -> str:
        body = f"{challenge.hex()}.{int(time.time()) + 300}"
        return f"{body}.{self.mac(body, purpose)}"

    def take(self, cid: str, purpose: str) -> bytes:
        t = time.time()
        self.used = {k: v for k, v in self.used.items() if v > t}
        body, _, mac = cid.rpartition(".")
        if not cid.isascii() or not hmac.compare_digest(mac, self.mac(body, purpose)) or int(body.split(".")[1]) < t or body in self.used:
            raise ApiError(400, "challenge_expired", "La verificación venció. Intentá de nuevo.")
        self.used[body] = float(body.split(".")[1])
        return bytes.fromhex(body.split(".")[0])


challenges = Challenges()


async def registration_options(db: AsyncSession, user: User, purpose: str) -> dict:
    existing = (await db.scalars(select(Passkey.credential_id).where(Passkey.user_id == user.id))).all()
    opts = generate_registration_options(
        rp_id=get_settings().rp_id, rp_name="Private RC", user_name=user.username, user_id=user.id.bytes,
        authenticator_selection=AuthenticatorSelectionCriteria(
            resident_key=ResidentKeyRequirement.REQUIRED, user_verification=UserVerificationRequirement.REQUIRED),
        exclude_credentials=[PublicKeyCredentialDescriptor(id=c) for c in existing])
    return {"challenge_id": challenges.add(opts.challenge, purpose), "options": json.loads(options_to_json(opts))}


class PasskeyIn(BaseModel):
    challenge_id: str = Field(max_length=300)
    credential: dict
    name: str = Field("Passkey", min_length=1, max_length=80)


def add_passkey(db: AsyncSession, user: User, body: PasskeyIn, purpose: str) -> Passkey:
    challenge = challenges.take(body.challenge_id, purpose)
    try:
        v = verify_registration_response(credential=body.credential, expected_challenge=challenge, expected_rp_id=get_settings().rp_id,
                                         expected_origin=get_settings().origin, require_user_verification=True)
    except Exception as e:
        raise ApiError(400, "passkey_invalid", "No se pudo verificar la passkey.") from e
    pk = Passkey(user_id=user.id, credential_id=v.credential_id, public_key=v.credential_public_key, sign_count=v.sign_count, name=body.name)
    db.add(pk)
    return pk


async def new_recovery_codes(db: AsyncSession, user: User) -> list[str]:
    await db.execute(delete(RecoveryCode).where(RecoveryCode.user_id == user.id))
    codes = []
    for _ in range(10):
        raw = base64.b32encode(secrets.token_bytes(10)).decode().lower()
        codes.append("-".join(raw[i:i + 4] for i in range(0, 16, 4)))
        db.add(RecoveryCode(user_id=user.id, code_hash=sha(raw)))
    return codes


def totp_step(secret: str, code: str, last_step: int) -> int | None:
    """Return the matched time step. A step can be used once, so a seen code cannot be replayed."""
    totp, step = pyotp.TOTP(secret), int(time.time()) // 30
    for s in (step, step - 1, step + 1):
        if s > last_step and secrets.compare_digest(totp.generate_otp(s), code):
            return s
    return None


@router.get("/auth/state")
async def state(request: Request, db: AsyncSession = Depends(get_db)):
    found = await find_login(db, request.cookies.get(get_settings().cookie_name))
    if not found:
        return {"authenticated": False, "csrf": "", "user": None, "reauth_fresh": False}
    login, user = found
    n = await db.scalar(select(func.count()).select_from(Passkey).where(Passkey.user_id == user.id))
    return {"authenticated": True, "csrf": login.csrf, "reauth_fresh": Ctx(request, db, login, user).fresh,
            "user": {"id": str(user.id), "username": user.username, "has_totp": bool(user.totp_secret),
                     "has_password": bool(user.password_hash), "passkey_count": n}}


@router.post("/auth/passkey/login/options")
async def passkey_options(request: Request):
    check_origin(request)
    limiter.check(f"pkopt:{network(request)}", 30, 60)
    opts = generate_authentication_options(rp_id=get_settings().rp_id, user_verification=UserVerificationRequirement.REQUIRED)
    return {"challenge_id": challenges.add(opts.challenge, "login"), "options": json.loads(options_to_json(opts))}


class PasskeyLogin(BaseModel):
    challenge_id: str = Field(max_length=300)
    credential: dict


@router.post("/auth/passkey/login/verify")
async def passkey_verify(body: PasskeyLogin, request: Request, response: Response, db: AsyncSession = Depends(get_db)):
    check_origin(request)
    limiter.check(f"login:{network(request)}", 10, 300)
    challenge = challenges.take(body.challenge_id, "login")
    try:
        raw = body.credential["rawId"]
        cred_id = base64.urlsafe_b64decode(raw + "=" * (-len(raw) % 4))
        pk = await db.scalar(select(Passkey).where(Passkey.credential_id == cred_id))
        if not pk:
            raise ValueError("unknown credential")
        v = verify_authentication_response(
            credential=body.credential, expected_challenge=challenge, expected_rp_id=get_settings().rp_id,
            expected_origin=get_settings().origin, credential_public_key=pk.public_key,
            credential_current_sign_count=pk.sign_count, require_user_verification=True)
    except Exception as e:
        db.add(Audit(action="login.failed", ip=client_ip(request), detail={"method": "passkey"}))
        await db.commit()
        raise ApiError(401, "bad_login", BAD_LOGIN) from e
    pk.sign_count, pk.last_used_at = v.new_sign_count, now()
    user = await db.get(User, pk.user_id)
    login = await grant_login(db, request, response, user, "passkey")
    return {"ok": True, "csrf": login.csrf}


class PasswordLogin(BaseModel):
    username: str = Field(max_length=64)
    password: str = Field(max_length=200)
    code: str = Field(max_length=40)


@router.post("/auth/password/login")
async def password_login(body: PasswordLogin, request: Request, response: Response, db: AsyncSession = Depends(get_db)):
    check_origin(request)
    ip = client_ip(request)
    limiter.check(f"login:{network(request)}", 10, 300)
    limiter.check(f"login-user:{body.username.lower()}", 300, 900)  # high: a stranger must not lock the owner out
    user = await db.scalar(select(User).where(User.username == body.username.lower()).with_for_update())
    ok = False
    try:
        await run_in_threadpool(hasher.verify, (user and user.password_hash) or DUMMY_HASH, body.password)
        ok = bool(user and user.password_hash and user.totp_secret)
    except Argon2Error:
        pass
    method = "totp"
    if ok:
        code = body.code.replace(" ", "").replace("-", "").lower()
        step = totp_step(user.totp_secret, code, user.totp_last_step) if code.isascii() and code.isdigit() and len(code) == 6 else None
        if step:
            user.totp_last_step = step
        else:
            used = await db.execute(delete(RecoveryCode).where(RecoveryCode.user_id == user.id, RecoveryCode.code_hash == sha(code)))
            ok, method = used.rowcount == 1, "recovery"
    if not ok:
        db.add(Audit(user_id=user.id if user else None, action="login.failed", ip=ip, detail={"method": "password"}))
        await db.commit()
        raise ApiError(401, "bad_login", BAD_LOGIN)
    login = await grant_login(db, request, response, user, method)
    if method == "recovery":
        await notify(user.id, "security", "Código de recuperación usado", "Se inició sesión con un código de recuperación.")
    return {"ok": True, "csrf": login.csrf}


@router.post("/auth/logout")
async def logout(response: Response, ctx: Ctx = Depends(auth)):
    ctx.audit("logout")
    await ctx.db.delete(ctx.login)
    await ctx.db.commit()
    await hub.close_login(ctx.login.id)
    response.delete_cookie(get_settings().cookie_name, path="/", secure=get_settings().secure, httponly=True, samesite="strict")
    return {"ok": True}


# --- enrolment: only with a one-time token created by the server CLI ---

async def enroll_user(db: AsyncSession, request: Request, token: str) -> User:
    check_origin(request)
    limiter.check(f"enroll:{network(request)}", 10, 300)
    user = await db.scalar(select(User).where(User.enroll_hash == sha(token)).with_for_update())
    if not user or not user.enroll_expires or user.enroll_expires < now():
        raise ApiError(400, "enroll_invalid", "El enlace no es válido o venció. Generá otro desde el servidor.")
    return user


class EnrollStart(BaseModel):
    token: str = Field(max_length=200)


@router.post("/auth/enroll/start")
async def enroll_start(body: EnrollStart, request: Request, db: AsyncSession = Depends(get_db)):
    user = await enroll_user(db, request, body.token)
    user.enroll_totp = pyotp.random_base32()
    opts = await registration_options(db, user, f"enroll:{user.id}")
    await db.commit()
    return {"username": user.username, "passkey": opts, "totp": {
        "secret": user.enroll_totp, "otpauth_uri": pyotp.TOTP(user.enroll_totp).provisioning_uri(user.username, issuer_name="Private RC")}}


class PasswordIn(BaseModel):
    password: str = Field(min_length=12, max_length=200)
    totp_code: str = Field(pattern=r"^[0-9]{6}$")


class EnrollFinish(BaseModel):
    token: str = Field(max_length=200)
    passkey: PasskeyIn | None = None
    password: PasswordIn | None = None


@router.post("/auth/enroll/finish")
async def enroll_finish(body: EnrollFinish, request: Request, response: Response, db: AsyncSession = Depends(get_db)):
    user = await enroll_user(db, request, body.token)
    if not body.passkey and not body.password:
        raise ApiError(400, "enroll_empty", "Elegí al menos un método de acceso.")
    if body.password:
        step = totp_step(user.enroll_totp or "", body.password.totp_code, 0) if user.enroll_totp else None
        if not step:
            raise ApiError(400, "bad_code", "El código de verificación no es correcto.")
        user.password_hash = await run_in_threadpool(hasher.hash, body.password.password)
        user.totp_secret, user.totp_last_step = user.enroll_totp, step
    if body.passkey:
        add_passkey(db, user, body.passkey, f"enroll:{user.id}")
    codes = await new_recovery_codes(db, user) if user.password_hash else []
    user.enroll_hash = user.enroll_expires = user.enroll_totp = None
    login = await grant_login(db, request, response, user, "enroll")
    return {"ok": True, "csrf": login.csrf, "recovery_codes": codes}


# --- security settings ---

@router.get("/security/passkeys")
async def passkeys(ctx: Ctx = Depends(auth)):
    rows = await ctx.db.scalars(select(Passkey).where(Passkey.user_id == ctx.user.id).order_by(Passkey.created_at))
    return [{"id": str(p.id), "name": p.name, "created_at": iso(p.created_at), "last_used_at": iso(p.last_used_at)} for p in rows]


@router.post("/security/passkeys/options")
async def passkey_add_options(ctx: Ctx = Depends(fresh_auth)):
    return await registration_options(ctx.db, ctx.user, f"add:{ctx.login.id}")


@router.post("/security/passkeys")
async def passkey_add(body: PasskeyIn, ctx: Ctx = Depends(fresh_auth)):
    pk = add_passkey(ctx.db, ctx.user, body, f"add:{ctx.login.id}")
    ctx.audit("passkey.added", name=body.name)
    await ctx.db.commit()
    await notify(ctx.user.id, "security", "Nueva passkey", "Se agregó una passkey a tu cuenta.")
    return {"id": str(pk.id)}


@router.delete("/security/passkeys/{pid}")
async def passkey_delete(pid: uuid.UUID, ctx: Ctx = Depends(fresh_auth)):
    await ctx.db.execute(select(User.id).where(User.id == ctx.user.id).with_for_update())
    rows = (await ctx.db.scalars(select(Passkey).where(Passkey.user_id == ctx.user.id))).all()
    pk = next((p for p in rows if p.id == pid), None)
    if not pk:
        raise ApiError(404, "not_found", "No existe esa passkey.")
    if len(rows) == 1 and not ctx.user.password_hash:
        raise ApiError(409, "last_method", "Es tu único método de acceso. Agregá otro antes de quitarla.")
    ctx.audit("passkey.removed", name=pk.name)
    await ctx.db.delete(pk)
    await ctx.db.commit()
    return {"ok": True}


@router.get("/security/logins")
async def logins(ctx: Ctx = Depends(auth)):
    rows = await ctx.db.scalars(select(Login).where(Login.user_id == ctx.user.id).order_by(Login.last_seen_at.desc()))
    return [{"id": str(x.id), "current": x.id == ctx.login.id, "created_at": iso(x.created_at), "last_seen_at": iso(x.last_seen_at),
             "ip": x.ip, "user_agent": x.user_agent} for x in rows]


@router.delete("/security/logins/{lid}")
async def login_delete(lid: uuid.UUID, ctx: Ctx = Depends(auth)):
    await ctx.db.execute(delete(Login).where(Login.id == lid, Login.user_id == ctx.user.id))
    ctx.audit("login.revoked", login=str(lid))
    await ctx.db.commit()
    await hub.close_login(lid)
    return {"ok": True}


@router.post("/security/recovery-codes")
async def recovery(ctx: Ctx = Depends(fresh_auth)):
    if not ctx.user.password_hash:
        raise ApiError(409, "no_password", "Los códigos de recuperación se usan junto con la contraseña, y no tenés una configurada.")
    codes = await new_recovery_codes(ctx.db, ctx.user)
    ctx.audit("recovery.regenerated")
    await ctx.db.commit()
    return {"recovery_codes": codes}


@router.get("/audit")
async def audit(before: int | None = None, limit: int = 50, ctx: Ctx = Depends(auth)):
    q = select(Audit).where((Audit.user_id == ctx.user.id) | (Audit.user_id.is_(None))).order_by(Audit.id.desc()).limit(max(1, min(limit, 200)))
    if before:
        q = q.where(Audit.id < before)
    return [{"id": a.id, "at": iso(a.at), "action": a.action, "ip": a.ip, "device_id": a.device_id and str(a.device_id),
             "session_id": a.session_id and str(a.session_id), "detail": a.detail} for a in await ctx.db.scalars(q)]
