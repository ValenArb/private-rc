from functools import lru_cache
from urllib.parse import urlsplit

from pydantic import field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="PRC_", extra="ignore")

    origin: str
    database_url: str
    # Comma separated base64 32-byte keys. The first encrypts; all can decrypt (rotation).
    data_keys: str
    vapid_private_key: str = ""
    vapid_public_key: str = ""
    vapid_subject: str = ""
    login_idle_days: int = 14
    login_max_days: int = 30
    reauth_minutes: int = 10
    event_retention_days: int = 90
    audit_retention_days: int = 365
    log_level: str = "INFO"

    @field_validator("origin")
    @classmethod
    def _origin(cls, v: str) -> str:
        v = v.rstrip("/")
        p = urlsplit(v)
        if p.scheme != "https" and p.hostname not in ("localhost", "127.0.0.1"):
            raise ValueError("PRC_ORIGIN must be https (http is accepted only for localhost)")
        return v

    @property
    def secure(self) -> bool:
        return self.origin.startswith("https://")

    @property
    def host(self) -> str:
        return urlsplit(self.origin).netloc

    @property
    def rp_id(self) -> str:
        return urlsplit(self.origin).hostname or ""

    @property
    def cookie_name(self) -> str:
        return "__Host-prc" if self.secure else "prc"


@lru_cache
def get_settings() -> Settings:
    return Settings()
