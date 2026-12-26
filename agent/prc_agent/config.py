"""Local configuration. Only this computer's owner can change it; nothing here is writable from the server."""
import base64
import json
import os
import shutil
import sys
import time
from dataclasses import asdict, dataclass, field
from pathlib import Path
from urllib.parse import urlsplit

from cryptography.hazmat.primitives import serialization as ser
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey


def config_dir() -> Path:
    if v := os.environ.get("PRC_AGENT_HOME"):
        return Path(v)
    if sys.platform == "win32":
        return Path(os.environ.get("LOCALAPPDATA", Path.home() / "AppData/Local")) / "private-rc"
    if sys.platform == "darwin":
        return Path.home() / "Library/Application Support/private-rc"
    return Path(os.environ.get("XDG_CONFIG_HOME") or Path.home() / ".config") / "private-rc"


def ensure_dir() -> Path:
    d = config_dir()
    d.mkdir(parents=True, exist_ok=True, mode=0o700)
    if os.name == "posix":
        d.chmod(0o700)
    return d


def write_private(path: Path, data: bytes) -> None:
    tmp = path.with_suffix(".tmp")
    tmp.unlink(missing_ok=True)
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, "wb") as f:
        f.write(data)
    for attempt in range(20):
        try:
            return os.replace(tmp, path)
        except PermissionError:  # Windows: the running agent or an antivirus has the file open for a moment
            if sys.platform != "win32" or attempt == 19:
                raise
            time.sleep(0.1)


def windows_claude() -> str | None:
    """The SDK refuses npm's claude.cmd, but that package holds the same native claude.exe.
    Not shutil.which: on Windows it looks in the current directory first."""
    dirs = [Path(d.strip('"')) for d in os.environ.get("PATH", "").split(os.pathsep)] + [Path.home() / ".local/bin"]
    for d in dirs:
        for f in (d / "claude.exe", d / "node_modules/@anthropic-ai/claude-code/bin/claude.exe"):
            if d.is_absolute() and os.path.isfile(f):
                return str(f)
    return None


@dataclass
class Config:
    server: str = ""
    device_id: str = ""
    name: str = ""
    claude_path: str = ""
    roots: list[str] = field(default_factory=list)
    # These plugins hold a single shared connection, and a second session would steal it from your terminal.
    disabled_plugins: list[str] = field(default_factory=lambda: ["telegram@claude-plugins-official"])
    idle_minutes: int = 30
    # Projects whose own .claude settings, hooks, MCP servers and CLAUDE.md may be loaded. See `prc-agent trust`.
    trusted: list[str] = field(default_factory=list)
    # claude.ai connectors belong to the Claude account, so anyone sharing it could add one to these sessions.
    claude_ai_connectors: bool = False

    @property
    def host(self) -> str:
        return urlsplit(self.server).netloc

    @property
    def ws_url(self) -> str:
        return ("wss" if self.server.startswith("https://") else "ws") + f"://{self.host}/ws/agent"

    def claude(self) -> str:
        win = sys.platform == "win32"
        path = self.claude_path
        if not path or not Path(path).exists() or win and not path.lower().endswith(".exe"):
            path = windows_claude() if win else shutil.which("claude")
        if not path:
            raise RuntimeError("No se encontró Claude Code en esta computadora.")
        return path

    @classmethod
    def load(cls) -> "Config":
        p = config_dir() / "config.json"
        raw = json.loads(p.read_text("utf-8")) if p.exists() else {}
        return cls(**{k: v for k, v in raw.items() if k in cls.__dataclass_fields__})

    def save(self) -> None:
        write_private(ensure_dir() / "config.json", json.dumps(asdict(self), indent=2, ensure_ascii=False).encode())


def valid_server(url: str) -> str:
    p = urlsplit(url.rstrip("/"))
    if p.scheme == "https" and p.netloc or p.scheme == "http" and p.hostname in ("localhost", "127.0.0.1"):
        return f"{p.scheme}://{p.netloc}"
    raise ValueError("La dirección del servidor tiene que empezar con https://")


def load_key(create: bool = False) -> Ed25519PrivateKey:
    p = config_dir() / "device.key"
    if not p.exists():
        if not create:
            raise RuntimeError("Esta computadora no está vinculada. Ejecutá: prc-agent pair")
        ensure_dir()
        key = Ed25519PrivateKey.generate()
        write_private(p, key.private_bytes(ser.Encoding.PEM, ser.PrivateFormat.PKCS8, ser.NoEncryption()))
    return ser.load_pem_private_key(p.read_bytes(), None)


def public_raw(key: Ed25519PrivateKey) -> bytes:
    return key.public_key().public_bytes(ser.Encoding.Raw, ser.PublicFormat.Raw)


def sign(key: Ed25519PrivateKey, message: str) -> str:
    return base64.b64encode(key.sign(message.encode())).decode()
