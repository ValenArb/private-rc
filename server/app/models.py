import uuid
from datetime import datetime, timezone

from sqlalchemy import BigInteger, Boolean, DateTime, Float, ForeignKey, Index, Integer, LargeBinary, String, Text
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column

from .config import get_settings
from .crypto import Encrypted


def now() -> datetime:
    return datetime.now(timezone.utc)


def iso(d: datetime | None) -> str | None:
    return d.astimezone(timezone.utc).isoformat().replace("+00:00", "Z") if d else None


class Base(DeclarativeBase):
    type_annotation_map = {datetime: DateTime(timezone=True), uuid.UUID: UUID(as_uuid=True)}


def pk() -> Mapped[uuid.UUID]:
    return mapped_column(primary_key=True, default=uuid.uuid4)


def user_fk() -> Mapped[uuid.UUID]:
    return mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)


class User(Base):
    __tablename__ = "users"
    id: Mapped[uuid.UUID] = pk()
    username: Mapped[str] = mapped_column(String(64), unique=True)
    password_hash: Mapped[str | None] = mapped_column(Text)
    totp_secret: Mapped[str | None] = mapped_column(Encrypted("users.totp_secret"))
    totp_last_step: Mapped[int] = mapped_column(BigInteger, default=0)
    enroll_hash: Mapped[str | None] = mapped_column(String(64), index=True)
    enroll_expires: Mapped[datetime | None]
    enroll_totp: Mapped[str | None] = mapped_column(Encrypted("users.enroll_totp"))
    created_at: Mapped[datetime] = mapped_column(default=now)


class Passkey(Base):
    __tablename__ = "passkeys"
    id: Mapped[uuid.UUID] = pk()
    user_id: Mapped[uuid.UUID] = user_fk()
    credential_id: Mapped[bytes] = mapped_column(LargeBinary, unique=True)
    public_key: Mapped[bytes] = mapped_column(LargeBinary)
    sign_count: Mapped[int] = mapped_column(BigInteger, default=0)
    name: Mapped[str] = mapped_column(String(80))
    created_at: Mapped[datetime] = mapped_column(default=now)
    last_used_at: Mapped[datetime | None]


class RecoveryCode(Base):
    __tablename__ = "recovery_codes"
    id: Mapped[uuid.UUID] = pk()
    user_id: Mapped[uuid.UUID] = user_fk()
    code_hash: Mapped[str] = mapped_column(String(64))


class Login(Base):
    __tablename__ = "logins"
    id: Mapped[uuid.UUID] = pk()
    user_id: Mapped[uuid.UUID] = user_fk()
    token_hash: Mapped[str] = mapped_column(String(64), unique=True)
    csrf: Mapped[str] = mapped_column(String(64))
    ip: Mapped[str] = mapped_column(String(64))
    user_agent: Mapped[str] = mapped_column(String(300))
    created_at: Mapped[datetime] = mapped_column(default=now)
    last_seen_at: Mapped[datetime] = mapped_column(default=now)
    auth_at: Mapped[datetime] = mapped_column(default=now)


class Device(Base):
    __tablename__ = "devices"
    id: Mapped[uuid.UUID] = pk()
    user_id: Mapped[uuid.UUID] = user_fk()
    name: Mapped[str] = mapped_column(String(80))
    platform: Mapped[str] = mapped_column(String(80))
    public_key: Mapped[bytes] = mapped_column(LargeBinary, unique=True)
    agent_version: Mapped[str | None] = mapped_column(String(40))
    claude_version: Mapped[str | None] = mapped_column(String(80))
    projects: Mapped[list] = mapped_column(Encrypted("devices.projects"), default=list)
    models: Mapped[list] = mapped_column(JSONB, default=list)
    created_at: Mapped[datetime] = mapped_column(default=now)
    last_seen_at: Mapped[datetime | None]


class Pairing(Base):
    __tablename__ = "pairings"
    id: Mapped[uuid.UUID] = pk()
    code_hash: Mapped[str] = mapped_column(String(64), unique=True)
    name: Mapped[str] = mapped_column(String(80))
    platform: Mapped[str] = mapped_column(String(80))
    public_key: Mapped[bytes] = mapped_column(LargeBinary)
    status: Mapped[str] = mapped_column(String(12), default="pending")
    device_id: Mapped[uuid.UUID | None]
    expires_at: Mapped[datetime]


class Session(Base):
    __tablename__ = "sessions"
    id: Mapped[uuid.UUID] = pk()
    device_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("devices.id", ondelete="CASCADE"), index=True)
    project_path: Mapped[str] = mapped_column(Encrypted("sessions.project_path"))
    title: Mapped[str] = mapped_column(Encrypted("sessions.title"), default="")
    preview: Mapped[str] = mapped_column(Encrypted("sessions.preview"), default="")
    source: Mapped[str] = mapped_column(String(12), default="managed")
    state: Mapped[str] = mapped_column(String(12), default="starting")
    model: Mapped[str | None] = mapped_column(String(80))
    permission_mode: Mapped[str] = mapped_column(String(20), default="default")
    cost_usd: Mapped[float] = mapped_column(Float, default=0)
    last_seq: Mapped[int] = mapped_column(Integer, default=0)
    pending: Mapped[dict] = mapped_column(JSONB, default=dict)  # request_id -> seq
    created_at: Mapped[datetime] = mapped_column(default=now)
    last_activity_at: Mapped[datetime] = mapped_column(default=now, index=True)


class Event(Base):
    __tablename__ = "events"
    session_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("sessions.id", ondelete="CASCADE"), primary_key=True)
    seq: Mapped[int] = mapped_column(Integer, primary_key=True)
    at: Mapped[datetime]
    type: Mapped[str] = mapped_column(String(30))
    data: Mapped[dict] = mapped_column(Encrypted("events.data"))


class Notification(Base):
    __tablename__ = "notifications"
    id: Mapped[uuid.UUID] = pk()
    user_id: Mapped[uuid.UUID] = user_fk()
    at: Mapped[datetime] = mapped_column(default=now, index=True)
    kind: Mapped[str] = mapped_column(String(20))
    title: Mapped[str] = mapped_column(Encrypted("notifications.title"))
    body: Mapped[str] = mapped_column(Encrypted("notifications.body"))
    session_id: Mapped[uuid.UUID | None]
    device_id: Mapped[uuid.UUID | None]
    read: Mapped[bool] = mapped_column(Boolean, default=False)


class PushSubscription(Base):
    __tablename__ = "push_subscriptions"
    id: Mapped[uuid.UUID] = pk()
    user_id: Mapped[uuid.UUID] = user_fk()
    login_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("logins.id", ondelete="CASCADE"))
    endpoint_hash: Mapped[str] = mapped_column(String(64), unique=True)
    data: Mapped[dict] = mapped_column(Encrypted("push_subscriptions.data"))


class Audit(Base):
    __tablename__ = "audit"
    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    user_id: Mapped[uuid.UUID | None] = mapped_column(index=True)
    at: Mapped[datetime] = mapped_column(default=now)
    action: Mapped[str] = mapped_column(String(60))
    ip: Mapped[str | None] = mapped_column(String(64))
    device_id: Mapped[uuid.UUID | None]
    session_id: Mapped[uuid.UUID | None]
    detail: Mapped[dict] = mapped_column(JSONB, default=dict)


Index("ix_events_session_at", Event.session_id, Event.at)

engine = create_async_engine(get_settings().database_url, pool_pre_ping=True, hide_parameters=True, pool_size=10, max_overflow=10)
Db = async_sessionmaker(engine, expire_on_commit=False, class_=AsyncSession)


async def get_db():
    async with Db() as db:
        yield db
