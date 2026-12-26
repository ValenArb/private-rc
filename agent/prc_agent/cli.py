import argparse
import asyncio
import hashlib
import json
import logging
import logging.handlers
import os
import platform
import signal
import sys
import time
import urllib.error
import urllib.request
import uuid

from . import __version__, service
from .config import Config, config_dir, ensure_dir, load_key, public_raw, sign, valid_server
from .paths import check_project, inside, real
from .store import Store



def store() -> Store:
    return Store(ensure_dir() / "state.db")


def fingerprint(raw: bytes) -> str:
    h = hashlib.sha256(raw).hexdigest()[:24].upper()
    return " ".join(h[i:i + 4] for i in range(0, 24, 4))


def post(server: str, path: str, body: dict) -> dict:
    req = urllib.request.Request(server + path, json.dumps(body).encode(), {"Content-Type": "application/json", "User-Agent": "prc-agent"})
    try:
        with urllib.request.urlopen(req, timeout=20) as r:
            return json.load(r)
    except urllib.error.HTTPError as e:
        try:
            msg = json.load(e)["error"]["message"]
        except Exception:
            msg = f"HTTP {e.code}"
        raise RuntimeError(f"El servidor respondió: {msg}") from None
    except urllib.error.URLError as e:
        raise RuntimeError(f"No se pudo conectar con {server}: {e.reason}") from None


def check_root(path: str) -> str:
    p = str(real(path))
    check_project(p, [p])
    if inside("~", [p]) or real(p).parent == real(p):
        raise ValueError("No se puede autorizar todo el disco ni toda tu carpeta personal. Elegí carpetas de proyectos.")
    return p


def pair(a) -> int:
    cfg = Config.load()
    if cfg.device_id and not a.force:
        print("Esta computadora ya está vinculada. Para rehacerlo: prc-agent pair --force")
        return 1
    if not (a.server or cfg.server):
        print("Falta la dirección de tu servidor: prc-agent pair --server https://rc.example.com", file=sys.stderr)
        return 2
    server = valid_server(a.server or cfg.server)
    claude = cfg.claude()
    roots = [str(real(r)) for r in a.root or []] or cfg.roots
    for r in roots:
        check_root(r)
    if a.force:
        (config_dir() / "device.key").unlink(missing_ok=True)
    key = load_key(create=True)
    raw = public_raw(key)
    import base64

    name = a.name or platform.node() or "Mi computadora"
    p = post(server, "/api/agent/pair/start", {"name": name[:80], "platform": f"{platform.system()} {platform.release()}"[:80], "public_key": base64.b64encode(raw).decode()})
    if sys.stdout.isatty():
        import segno

        segno.make(p["url"], error="l").terminal(compact=True)
    print(f"\n  Código:  {p['code']}\n  Abrí:    {p['url']}\n  Huella:  {fingerprint(raw)}\n\nAprobalo en la app solo si la huella coincide. Esperando...", flush=True)
    while True:
        time.sleep(2)
        r = post(server, "/api/agent/pair/poll", {"pairing_id": p["pairing_id"], "signature": sign(key, f"prc-pair-v1|{p['pairing_id']}")})
        if r["status"] == "approved":
            break
        if r["status"] != "pending":
            print("La vinculación " + ("fue rechazada." if r["status"] == "rejected" else "venció. Probá de nuevo."))
            return 1
    cfg.server, cfg.device_id, cfg.name, cfg.claude_path, cfg.roots = server, r["device_id"], name, os.path.abspath(claude), roots
    cfg.save()
    print("Computadora vinculada.")
    if not roots:
        print("Falta autorizar al menos un directorio: prc-agent roots add <ruta>")
    print("Para dejarlo en segundo plano: prc-agent install-service")
    return 0


def roots(a) -> int:
    cfg = Config.load()
    if a.action == "add":
        cfg.roots = sorted({*cfg.roots, check_root(a.path)})
        cfg.save()
    elif a.action == "remove":
        cfg.roots = [r for r in cfg.roots if real(r) != real(a.path)]
        cfg.save()
    print("\n".join(cfg.roots) or "No hay directorios autorizados.")
    return 0


def trust(a) -> int:
    cfg = Config.load()
    if a.path and a.remove:
        cfg.trusted = [t for t in cfg.trusted if real(t) != real(a.path)]
        cfg.save()
    elif a.path:
        cfg.trusted = sorted({*cfg.trusted, check_project(str(real(a.path)), cfg.roots)})
        cfg.save()
    print("\n".join(cfg.trusted) or "No hay proyectos confiables.")
    return 0


def link(a) -> int:
    """Used by the /private-rc command inside Claude Code."""
    if sys.stdout and not sys.stdout.isatty():
        sys.stdout.reconfigure(encoding="utf-8")  # Claude Code reads UTF-8; a Windows pipe would use the legacy code page
    cfg = Config.load()
    sid, cwd = str(uuid.UUID(a.session_id)), os.path.abspath(a.cwd or os.getcwd())
    if not cfg.device_id:
        print("Esta computadora no está vinculada. Ejecutá en una terminal: prc-agent pair")
        return 0
    if not inside(cwd, cfg.roots):
        print(f"{cwd} no está autorizado. Ejecutá en una terminal: prc-agent roots add \"{cwd}\"")
        return 0
    s = store()
    s.link(sid, cwd)
    for _ in range(20):
        time.sleep(0.5)
        if s.session(sid):
            print(f"Sesión vinculada: {cfg.server}/sessions/{sid}\nSe ve en vivo desde la app. Para escribir desde ahí, cerrá esta terminal y tocá «Tomar el control».")
            return 0
    print("El agente no respondió. Comprobá que esté funcionando: prc-agent status")
    return 0


def shell_python() -> str:
    """This interpreter, written for the shell that runs the skill. On Windows that is Git Bash or PowerShell,
    and only a path with forward slashes and no quotes means the same in both."""
    import re
    import shlex

    if sys.platform != "win32":
        return shlex.quote(sys.executable)
    plain = lambda p: re.fullmatch(r"[\w:/.~-]+", p, re.ASCII)
    path = sys.executable.replace("\\", "/")
    if not plain(path) and plain(short := short_path(sys.executable).replace("\\", "/")):
        return short
    return path if plain(path) else f'"{path}"'  # quoted: works in Git Bash only


def short_path(path: str) -> str:
    """Windows 8.3 name, without spaces or accents. Returns the same path on disks that have them disabled."""
    import ctypes

    buf = ctypes.create_unicode_buffer(32768)
    return buf.value if ctypes.windll.kernel32.GetShortPathNameW(path, buf, len(buf)) else path


def install_command(_) -> int:
    """Personal skill, so it is invoked as /private-rc. Only the user can run it, never the model."""
    from pathlib import Path

    # Without -P (or -I before 3.11) Python would import modules such as json.py from the project directory.
    cmd = f"{shell_python()} {'-P' if sys.version_info >= (3, 11) else '-I'} -m prc_agent link"
    if '"' in cmd:
        print("La ruta de Python tiene espacios o acentos: /private-rc va a necesitar Git para Windows.")
    tools = f"Bash({cmd} *)" + (f", PowerShell({cmd} *)" if sys.platform == "win32" else "")
    d = Path(os.environ.get("CLAUDE_CONFIG_DIR") or Path.home() / ".claude") / "skills" / "private-rc"
    f = d / "SKILL.md"
    if f.exists() and "prc_agent link" not in f.read_text("utf-8"):
        print(f"Ya existe otro comando en {f}. No lo modifiqué.")
        return 1
    d.mkdir(parents=True, exist_ok=True)
    f.write_text(f"""---
name: private-rc
description: Vincula esta sesión con la plataforma privada de control remoto
disable-model-invocation: true
allowed-tools: {tools}
---
Resultado de la vinculación:

!`{cmd} ${{CLAUDE_SESSION_ID}}`

Repetí ese resultado tal cual, sin agregar nada y sin usar herramientas.
""", "utf-8", newline="\n")
    print(f"Comando /private-rc instalado en {f}")
    return 0


def status(_) -> int:
    cfg = Config.load()
    print(f"Versión:      {__version__}\nServidor:     {cfg.server or '-'}\nDispositivo:  {cfg.device_id or 'sin vincular'}\nDirectorios:  {', '.join(cfg.roots) or '-'}")
    if cfg.device_id:
        print(f"Huella:       {fingerprint(public_raw(load_key()))}")
        s = store()
        beat = s.get("heartbeat", 0)
        print(f"Agente:       {'funcionando' if time.time() - beat < 15 else 'detenido'}{', conectado' if time.time() - beat < 15 and s.get('online') else ''}")
        for x in s.sessions():
            print(f"  {x['state']:<9}{x['title'][:60]}  ({x['project_path']})")
    return 0


async def serve() -> int:
    from .link import Link, Revoked

    link_ = Link(Config.load(), store())
    link_.store.set("agent_pid", os.getpid())

    async def beat():
        link_.store.set("heartbeat", time.time())
        link_.store.set("online", bool(link_.out))

    main_task = asyncio.create_task(link_.run())
    hb = asyncio.create_task(link_.every(5, beat))
    for s in (signal.SIGINT, signal.SIGTERM):
        try:
            asyncio.get_running_loop().add_signal_handler(s, main_task.cancel)
        except NotImplementedError:  # Windows
            pass
    try:
        await main_task
    except asyncio.CancelledError:
        return 0
    except Revoked:
        return 77
    finally:
        hb.cancel()
        link_.store.set("heartbeat", 0)
    return 0


def run(_) -> int:
    handlers: list[logging.Handler] = [logging.StreamHandler()] if sys.stderr else []
    if os.name == "nt":
        handlers.append(logging.handlers.RotatingFileHandler(ensure_dir() / "agent.log", maxBytes=2_000_000, backupCount=3, encoding="utf-8"))
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s", handlers=handlers)
    for k in ("CLAUDECODE", "CLAUDE_PID", "CLAUDE_EFFORT", *(f"CLAUDE_CODE_{x}" for x in (
            "CHILD_SESSION", "SESSION_ID", "MESSAGING_SOCKET", "MESSAGING_TOKEN", "CHILD_NOTES_DIR", "SESSION_ATTENDED", "STARTER_READS_FOLDER_SETTINGS", "ENTRYPOINT", "EXECPATH"))):
        os.environ.pop(k, None)  # inherited when the agent is started from inside a Claude Code session
    cfg = Config.load()
    if not cfg.device_id:
        print("Esta computadora no está vinculada. Ejecutá: prc-agent pair", file=sys.stderr)
        return 0 if sys.platform == "darwin" else 77
    lock = open(ensure_dir() / "agent.lock", "a+")
    try:
        if os.name == "nt":
            import msvcrt

            lock.seek(0)
            msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl

            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        print("El agente ya está funcionando.", file=sys.stderr)
        return 1
    try:
        code = asyncio.run(serve())
    except Exception:  # in the background there is no other place to see it
        logging.getLogger("prc").exception("the agent stopped")
        return 1
    # launchd only tells zero from non-zero, and zero is what stops it from restarting a revoked agent.
    return 0 if code == 77 and sys.platform == "darwin" else code


def main() -> int:
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(errors="replace")  # legacy Windows code pages lack some characters
    p = argparse.ArgumentParser(prog="prc-agent", description="Agente local de Private RC")
    p.add_argument("--version", action="version", version=__version__)
    sub = p.add_subparsers(dest="cmd", required=True)
    x = sub.add_parser("pair", help="vincular esta computadora")
    x.add_argument("--server")
    x.add_argument("--name")
    x.add_argument("--root", action="append", help="directorio autorizado (se puede repetir)")
    x.add_argument("--force", action="store_true")
    x.set_defaults(fn=pair)
    x = sub.add_parser("roots", help="directorios autorizados")
    x.add_argument("action", choices=["list", "add", "remove"], nargs="?", default="list")
    x.add_argument("path", nargs="?")
    x.set_defaults(fn=roots)
    x = sub.add_parser("trust", help="cargar CLAUDE.md, permisos, hooks y MCP propios de un proyecto (incluye sus subcarpetas)")
    x.add_argument("path", nargs="?")
    x.add_argument("--remove", action="store_true")
    x.set_defaults(fn=trust)
    x = sub.add_parser("link", help="vincular una sesión de terminal (lo usa /private-rc)")
    x.add_argument("session_id")
    x.add_argument("--cwd")
    x.set_defaults(fn=link)
    for name, fn, h in (("run", run, "ejecutar en primer plano"), ("install-command", install_command, "agregar /private-rc a Claude Code"), ("status", status, "ver el estado"),
                        ("supervise", lambda _: service.supervise(), "lo usa la tarea programada de Windows"),
                        ("install-service", lambda _: print(service.install()) or 0, "instalar en segundo plano"),
                        ("uninstall-service", lambda _: print(service.uninstall()) or 0, "quitar el servicio")):
        sub.add_parser(name, help=h).set_defaults(fn=fn)
    a = p.parse_args()
    if a.cmd == "roots" and a.action != "list" and not a.path:
        p.error("falta la ruta")
    try:
        return a.fn(a)
    except KeyboardInterrupt:
        return 130
    except (RuntimeError, ValueError, OSError) as e:
        print(e, file=sys.stderr)
        return 1
