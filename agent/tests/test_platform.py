"""Windows and macOS behaviour, simulated. It checks our decisions, not the real operating systems."""
import io
import os
import plistlib
import subprocess
import sys
import time
import unicodedata
import xml.etree.ElementTree as ET
from pathlib import Path
from types import SimpleNamespace

import pytest

from prc_agent import cli, config, paths, service
from prc_agent.store import Store

NS = "{http://schemas.microsoft.com/windows/2004/02/mit/task}"


@pytest.fixture(autouse=True)
def home(tmp_path, monkeypatch):
    monkeypatch.setenv("PRC_AGENT_HOME", str(tmp_path / "cfg" / "private-rc"))
    monkeypatch.setenv("CLAUDE_CONFIG_DIR", str(tmp_path / "claude"))
    return tmp_path


@pytest.fixture
def calls(monkeypatch):
    """No command is really executed. `print` fails, as when launchd has already removed the job."""
    seen = []
    monkeypatch.setattr(service, "sh", lambda *a, check=True: seen.append(a) or int("print" in a))
    return seen


def on(monkeypatch, name):
    monkeypatch.setattr(sys, "platform", name)


# --- service ---

def test_windows_task(home, monkeypatch, calls):
    on(monkeypatch, "win32")
    bin_ = home / "a & b"
    bin_.mkdir()
    (bin_ / "pythonw.exe").touch()
    monkeypatch.setattr(sys, "executable", str(bin_ / "python.exe"))
    service.install()
    raw = (config.config_dir() / "task.xml").read_bytes()
    assert raw[:2] in (b"\xff\xfe", b"\xfe\xff")
    t = ET.fromstring(raw)
    assert t.find(f".//{NS}Command").text == str(bin_ / "pythonw.exe")
    assert t.find(f".//{NS}Arguments").text == "-m prc_agent supervise"
    assert 1 <= int(t.find(f".//{NS}Count").text) <= 255  # unsignedByte in the schema
    assert [c[1] for c in calls] == ["/End", "/Create", "/Run"]


def test_windows_stop_kills_the_live_agent_only(calls):
    s = Store(config.ensure_dir() / "state.db")
    s.set("agent_pid", 4321)
    s.set("heartbeat", time.time() - 60)
    service.stop_windows()
    assert not any(c[0] == "taskkill" for c in calls)
    s.set("heartbeat", time.time())
    service.stop_windows()
    assert calls[-1] == ("taskkill", "/T", "/F", "/PID", "4321")


@pytest.mark.parametrize("codes", [[1, 3221225786, 77], [1, 0]])
def test_supervisor_restarts_until_revoked(monkeypatch, codes):
    left, seen = list(codes), []
    monkeypatch.setattr(sys, "executable", "/venv/pythonw.exe")
    monkeypatch.setattr(service.time, "sleep", lambda _: None)
    monkeypatch.setattr(service.subprocess, "run", lambda a, **k: seen.append((a, k)) or SimpleNamespace(returncode=left.pop(0)))
    assert service.supervise() == 0 and left == []
    assert seen[0][0] == ["/venv/python.exe", "-m", "prc_agent", "run"] and seen[0][1]["creationflags"] == 0x08000000


def test_macos_plist(home, monkeypatch, calls):
    on(monkeypatch, "darwin")
    monkeypatch.setattr(service, "PLIST", home / "x.plist")
    monkeypatch.setattr(sys, "executable", "/Users/a & b/python")
    service.install()
    p = plistlib.loads((home / "x.plist").read_bytes())
    assert p["ProgramArguments"] == ["/Users/a & b/python", "-m", "prc_agent", "run"]
    assert p["KeepAlive"] == {"SuccessfulExit": False}
    assert [c[1] for c in calls] == ["bootout", "print", "bootstrap"]


def test_failed_command_is_a_readable_error():
    with pytest.raises(RuntimeError, match="boom"):
        service.sh(sys.executable, "-c", "import sys; sys.exit('boom')")
    assert service.sh(sys.executable, "-c", "raise SystemExit(3)", check=False) == 3


@pytest.mark.parametrize("platform, code", [("linux", 77), ("win32", 77), ("darwin", 0)])
def test_revoked_exit_code(monkeypatch, platform, code):
    async def revoked():
        return 77

    config.Config(device_id="d").save()
    monkeypatch.setattr(cli, "serve", revoked)
    on(monkeypatch, platform)
    assert cli.run(None) == code


# --- cli ---

def test_ctrl_c_is_quiet(monkeypatch):
    def stop(_):
        raise KeyboardInterrupt

    monkeypatch.setattr(cli, "status", stop)
    monkeypatch.setattr(sys, "argv", ["prc-agent", "status"])
    assert cli.main() == 130


def test_legacy_code_page_does_not_crash(monkeypatch):
    config.Config(roots=["C:/código/🚀"]).save()
    out = io.TextIOWrapper(io.BytesIO(), encoding="cp850")
    monkeypatch.setattr(sys, "stdout", out)
    monkeypatch.setattr(sys, "argv", ["prc-agent", "roots"])
    assert cli.main() == 0
    out.flush()
    assert out.buffer.getvalue().decode("cp850").strip() == "C:/código/?"


def test_link_writes_utf8_to_claude(monkeypatch):
    out = io.TextIOWrapper(io.BytesIO(), encoding="cp1252")
    monkeypatch.setattr(sys, "stdout", out)
    monkeypatch.setattr(sys, "argv", ["prc-agent", "link", "0" * 32])
    assert cli.main() == 0
    out.flush()
    assert "Ejecutá" in out.buffer.getvalue().decode("utf-8")


def skill(home):
    assert cli.install_command(None) == 0
    return (home / "claude/skills/private-rc/SKILL.md").read_text("utf-8")


@pytest.mark.parametrize("exe, short, want", [
    (r"C:\Users\ana\venv\python.exe", None, "C:/Users/ana/venv/python.exe"),
    (r"C:\Users\Ana Pérez\python.exe", r"C:\Users\ANAPRE~1\python.exe", "C:/Users/ANAPRE~1/python.exe"),
    (r"C:\Users\Ana Pérez\python.exe", r"C:\Users\Ana Pérez\python.exe", '"C:/Users/Ana Pérez/python.exe"'),
])
def test_skill_on_windows(home, monkeypatch, exe, short, want):
    on(monkeypatch, "win32")
    monkeypatch.setattr(sys, "executable", exe)
    monkeypatch.setattr(cli, "short_path", lambda p: short)
    text = skill(home)
    line = next(x for x in text.splitlines() if x.startswith("!`"))
    assert line.startswith(f"!`{want} -") and "\\" not in text
    cmd = line[2:].split(" ${")[0]
    assert f"allowed-tools: Bash({cmd} *), PowerShell({cmd} *)\n" in text


def test_skill_does_not_import_from_the_project(home):
    (home / "uuid.py").write_text("raise SystemExit('hijacked')")
    line = next(x for x in skill(home).splitlines() if x.startswith("!`"))
    r = subprocess.run(["sh", "-c", line[2:-1].replace("${CLAUDE_SESSION_ID}", "0" * 32)], cwd=home, capture_output=True, text=True,
                       env={**os.environ, "PYTHONPATH": str(Path(cli.__file__).parents[1])})
    assert r.returncode == 0 and "no está vinculada" in r.stdout, r.stderr


# --- config ---

def test_windows_uses_the_native_claude(home, monkeypatch):
    on(monkeypatch, "win32")
    monkeypatch.setattr(Path, "home", lambda: home)
    npm = home / "npm"
    exe = npm / "node_modules/@anthropic-ai/claude-code/bin/claude.exe"
    exe.parent.mkdir(parents=True)
    (npm / "claude.cmd").touch()
    monkeypatch.setenv("PATH", str(npm))
    cfg = config.Config(claude_path=str(npm / "claude.cmd"))
    with pytest.raises(RuntimeError):
        cfg.claude()
    exe.touch()
    assert cfg.claude() == str(exe)


def test_windows_retries_a_file_in_use(home, monkeypatch):
    on(monkeypatch, "win32")
    replace, tries = os.replace, []

    def busy(a, b):
        tries.append(a)
        if len(tries) < 3:
            raise PermissionError
        replace(a, b)

    monkeypatch.setattr(config.os, "replace", busy)
    monkeypatch.setattr(config.time, "sleep", lambda _: None)
    config.write_private(home / "f.json", b"x")
    assert (home / "f.json").read_bytes() == b"x" and len(tries) == 3


# --- paths ---

def test_macos_ignores_case_and_unicode_form(home, monkeypatch):
    on(monkeypatch, "darwin")
    key = lambda p: unicodedata.normalize("NFC", str(p)).casefold()
    root = home / "Código"
    root.mkdir()
    own = config.ensure_dir()
    disk = {key(p): os.stat(p) for d in (root, own) for p in (d, *d.parents)}

    def stat(p, **_):
        if key(p) not in disk:
            raise FileNotFoundError(p)
        return disk[key(p)]

    monkeypatch.setattr(paths.os, "stat", stat)
    typed = unicodedata.normalize("NFD", str(home / "CÓDIGO"))
    assert paths.inside(typed + "/x.py", [str(root)])
    assert not paths.inside(str(home / "other/x.py"), [str(root)])
    assert paths.decide("Read", {"file_path": str(own).upper() + "/device.key"}, str(root), [str(root)])[0] == "deny"


def test_windows_network_paths(monkeypatch):
    local, share = [r"C:\code"], [r"\\NAS\work\code"]
    assert not paths.foreign_share(r"\\nas\work", local)  # not Windows: an ordinary name
    on(monkeypatch, "win32")
    for p in (r"\\evil\x\y", "//evil/x/y", r"\\?\UNC\evil\x\y"):
        assert paths.foreign_share(p, local) and paths.foreign_share(p, share)
    assert not paths.foreign_share("//nas/WORK/code/a.py", share)
    assert not paths.foreign_share(r"D:\x", local)
    monkeypatch.setattr(paths, "real", lambda p: pytest.fail("the share was contacted"))
    with pytest.raises(PermissionError):
        paths.check_project("//evil/x/y", local)
    assert paths.decide("Read", {"file_path": "//evil/x/y"}, "/code", local)[0] == "ask"


@pytest.mark.parametrize("own, command", [
    ("/Users/a/Library/Application Support/private-rc", r"cat ~/Library/Application\ Support/private-rc/device.key"),
    ("/Users/a/Library/Application Support/private-rc", 'cat ~/library/"application support"/private-rc/device.key'),
    ("C:/Users/a/AppData/Local/private-rc", r"type C:\Users\a\appdata\LOCAL\private-rc\device.key"),
    ("C:/Users/a/AppData/Local/private-rc", "cat /c/Users/a/AppData/Local/private-rc/device.key"),
])
def test_shell_commands_naming_the_key(monkeypatch, own, command):
    monkeypatch.setattr(paths, "config_dir", lambda: Path(own))
    assert paths.decide("Bash", {"command": command}, "/", ["/x"])[0] == "deny"
    assert paths.decide("Bash", {"command": "ls /home/a/Desktop/private-rc"}, "/", ["/x"]) is None


def test_home_and_its_parents_cannot_be_authorised(home, monkeypatch, capsys):
    monkeypatch.setenv("HOME", str(home))
    for p in (home, home.parent):
        with pytest.raises(ValueError):
            cli.roots(SimpleNamespace(action="add", path=str(p)))
