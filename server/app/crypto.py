"""Field encryption (AES-256-GCM) for conversation content, TOTP secrets and push subscriptions."""
import base64
import hashlib
import json
import os
from typing import Any

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from sqlalchemy import LargeBinary
from sqlalchemy.types import TypeDecorator

from .config import get_settings

_ring: list[tuple[bytes, AESGCM]] | None = None


def _keys() -> list[tuple[bytes, AESGCM]]:
    global _ring
    if _ring is None:
        ring = []
        for raw in get_settings().data_keys.split(","):
            key = base64.b64decode(raw.strip())
            if len(key) != 32:
                raise ValueError("every PRC_DATA_KEYS entry must be 32 bytes in base64")
            ring.append((hashlib.sha256(b"kid" + key).digest()[:4], AESGCM(key)))
        _ring = ring
    return _ring


def encrypt(data: bytes, context: str) -> bytes:
    kid, aes = _keys()[0]
    nonce = os.urandom(12)
    return b"\x01" + kid + nonce + aes.encrypt(nonce, data, context.encode())


def decrypt(blob: bytes, context: str) -> bytes:
    if blob[:1] != b"\x01":
        raise ValueError("unknown ciphertext version")
    kid, nonce, body = blob[1:5], blob[5:17], blob[17:]
    for k, aes in _keys():
        if k == kid:
            return aes.decrypt(nonce, body, context.encode())
    raise InvalidTag("no key for this ciphertext")


class Encrypted(TypeDecorator):
    """JSON value, encrypted. `context` binds the ciphertext to its column."""

    impl = LargeBinary
    cache_ok = True

    def __init__(self, context: str):
        super().__init__()
        self.context = context

    def process_bind_param(self, value: Any, dialect):
        if value is None:
            return None
        return encrypt(json.dumps(value, ensure_ascii=False).encode(), self.context)

    def process_result_value(self, value, dialect):
        return None if value is None else json.loads(decrypt(value, self.context))
