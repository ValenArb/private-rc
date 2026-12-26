"""Which directories may be used, and the hook that enforces it on every file tool."""
import json
import os
import re
import sys
import unicodedata
from pathlib import Path, PureWindowsPath

from .config import config_dir

FILE_TOOLS = "Read|Edit|MultiEdit|Write|NotebookEdit|Glob|Grep|LS"

OUTSIDE = "Requiere tu permiso cada vez:"  # prefix that disables "always allow"


def real(p: str | Path) -> Path:
    return Path(os.path.realpath(os.path.expanduser(str(p))))


def within(p: str | Path, base: str | Path) -> bool:
    r, b = real(p), real(base)
    if r == b or b in r.parents:
        return True
    if sys.platform != "darwin":  # Windows paths already compare without case
        return False
    # macOS ignores case and Unicode form, and realpath keeps them as typed: ask the file system.
    try:
        want = os.stat(b)
    except (OSError, ValueError):
        return False
    for x in (r, *r.parents):
        try:
            if os.path.samestat(os.stat(x), want):
                return True
        except (OSError, ValueError):
            pass
    return False


def inside(p: str | Path, roots: list[str]) -> bool:
    return any(within(p, x) for x in roots)


def foreign_share(p: str | Path, roots: list[str]) -> bool:
    """Windows network path outside every root's share. Merely resolving it would send the user's credentials to that host."""
    if sys.platform != "win32":
        return False
    drive = lambda x: PureWindowsPath(os.path.expanduser(str(x))).drive.replace("/", "\\").lower()
    return drive(p).startswith("\\\\") and drive(p) not in {drive(r) for r in roots}


def flat(text: str) -> str:
    """Same spelling for every way of writing a path in a shell: separators, escapes, quotes, case, Unicode form."""
    return re.sub(r"[\\/\s\"']+", "/", unicodedata.normalize("NFC", text)).casefold()


def check_project(path: str, roots: list[str]) -> str:
    if not os.path.isabs(path) or foreign_share(path, roots) or not inside(path, roots):
        raise PermissionError("Ese directorio no está autorizado en esta computadora. Autorizalo con: prc-agent roots add <ruta>")
    r = real(path)
    if not r.is_dir():
        raise FileNotFoundError("Ese directorio no existe.")
    return str(r)


def encodable(name: str) -> bool:
    try:
        name.encode("utf-8")
        return True
    except UnicodeEncodeError:  # a file name that is not valid UTF-8
        return False


def projects(roots: list[str]) -> list[dict]:
    """Each root, plus the folders directly below it."""
    out: list[dict] = []
    for root in roots:
        r = real(root)
        if not r.is_dir():
            continue
        out.append({"path": str(r), "name": r.name or str(r)})
        try:
            kids = sorted((k for k in r.iterdir() if not k.name.startswith(".") and k.is_dir() and inside(k, roots)), key=lambda k: k.name.lower())
        except OSError:
            continue
        out += [{"path": str(k), "name": f"{r.name}/{k.name}"} for k in kids if k.name not in ("node_modules", "__pycache__") and encodable(str(k))]
    seen: set[str] = set()
    return [p for p in out if not (p["path"] in seen or seen.add(p["path"]))][:500]


def decide(tool: str, tool_input: dict, cwd: str, roots: list[str]) -> tuple[str, str] | None:
    """None = no opinion, so Claude Code applies its own permission rules."""
    own = config_dir()
    if tool in ("Bash", "PowerShell", "Monitor"):
        # Defence in depth, not a sandbox: a shell command can always hide a path. The permission prompt is the real control.
        text = flat(json.dumps(tool_input, ensure_ascii=False))
        if any(flat(x) in text for x in (str(own), str(real(own)), "/".join(own.parts[-2:]))):
            return "deny", "La configuración del agente de control remoto no es accesible desde las sesiones."
        if re.search(r"prc[-_]agent(\.exe)?/(pair|roots|trust|run|install|uninstall|supervise)", text):
            return "deny", "La configuración del agente solo se cambia desde una terminal de la computadora."
    if tool not in FILE_TOOLS.split("|"):
        return None
    targets = [tool_input.get(k) for k in ("file_path", "path", "notebook_path")]
    pattern = tool_input.get("pattern") if tool == "Glob" else None
    if isinstance(pattern, str) and pattern:
        # A pattern can carry its own path, like /etc/* or ../../x/*.
        if "{" in pattern and ("/" in pattern[pattern.index("{"):].split("}")[0] or ".." in pattern):
            return "ask", f"{OUTSIDE} el patrón puede salir de los directorios autorizados: {pattern}"
        fixed = re.split(r"[*?\[{]", pattern)[0]
        base = tool_input.get("path") if isinstance(tool_input.get("path"), str) else ""
        targets.append(os.path.join(base, os.path.expanduser(fixed)) or None)
        if ".." in pattern[len(fixed):]:
            return "ask", f"{OUTSIDE} el patrón puede salir de los directorios autorizados: {pattern}"
    for v in targets:
        if not isinstance(v, str) or not v:
            continue
        p = Path(os.path.expanduser(v))
        p = p if p.is_absolute() else Path(cwd) / p
        if foreign_share(p, roots):
            return "ask", f"{OUTSIDE} está fuera de los directorios autorizados: {p}"
        p = real(p)
        if within(p, own):
            return "deny", "La configuración del agente de control remoto no es accesible desde las sesiones."
        if tool in ("Edit", "MultiEdit", "Write", "NotebookEdit") and any(within(p, d) for d in (Path(__file__).parent, sys.prefix)):
            return "ask", f"{OUTSIDE} es el programa del agente de control remoto: {p}"
        if not inside(p, roots + [str(Path.home() / ".claude" / "plans")]):
            return "ask", f"{OUTSIDE} está fuera de los directorios autorizados: {p}"
    return None
