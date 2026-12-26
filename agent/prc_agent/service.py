"""Run in the background as the current user (Claude Code needs that user's sign-in)."""
import os
import subprocess
import sys
import time
from pathlib import Path
from xml.sax.saxutils import escape

from .config import ensure_dir

NAME = "private-rc-agent"
LABEL = "private-rc-agent"
UNIT = Path.home() / ".config/systemd/user" / f"{NAME}.service"
PLIST = Path.home() / "Library/LaunchAgents" / f"{LABEL}.plist"


def sh(*a: str, check: bool = True) -> int:
    r = subprocess.run(a, capture_output=True, text=True, errors="replace")
    if check and r.returncode:
        raise RuntimeError(f"Falló {' '.join(a[:3])}: {(r.stderr or r.stdout).strip()}")
    return r.returncode


def supervise() -> int:
    """Windows scheduled task. The task runs pythonw, which has no console, so every claude.exe would open a window.
    The agent runs instead in python.exe with an invisible console that its children inherit. Task Scheduler does not
    document restarting on an exit code either, so that is decided here."""
    exe = Path(sys.executable).with_name("python.exe")
    null = subprocess.DEVNULL
    while subprocess.run([str(exe), "-m", "prc_agent", "run"], stdin=null, stdout=null, stderr=null,
                         creationflags=0x08000000).returncode not in (0, 77):  # CREATE_NO_WINDOW
        time.sleep(10)
    return 0


def stop_windows() -> None:
    """Ending the task may leave the agent it supervises alive, still holding the lock."""
    from .store import Store

    sh("schtasks", "/End", "/TN", NAME, check=False)
    s = Store(ensure_dir() / "state.db")
    if time.time() - s.get("heartbeat", 0) < 15 and (pid := s.get("agent_pid")):
        sh("taskkill", "/T", "/F", "/PID", str(pid), check=False)
        s.set("heartbeat", 0)


def install() -> str:
    exe, path = sys.executable, os.environ.get("PATH", "")
    if sys.platform.startswith("linux"):
        UNIT.parent.mkdir(parents=True, exist_ok=True)
        q = lambda s: '"' + s.replace("\\", "\\\\").replace('"', '\\"').replace("%", "%%") + '"'
        UNIT.write_text(f"""[Unit]
Description=Private RC agent
StartLimitIntervalSec=0

[Service]
ExecStart={q(exe)} -m prc_agent run
Environment={q("PATH=" + path)}
Restart=always
RestartSec=5
RestartPreventExitStatus=77
NoNewPrivileges=yes

[Install]
WantedBy=default.target
""", "utf-8")
        sh("systemctl", "--user", "daemon-reload")
        sh("systemctl", "--user", "enable", NAME)
        sh("systemctl", "--user", "restart", NAME)
        return "Servicio instalado. Para que funcione sin iniciar sesión en el escritorio: loginctl enable-linger"
    if sys.platform == "darwin":
        log = ensure_dir() / "agent.log"
        PLIST.parent.mkdir(parents=True, exist_ok=True)
        PLIST.write_text(f"""<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>{LABEL}</string>
<key>ProgramArguments</key><array><string>{escape(exe)}</string><string>-m</string><string>prc_agent</string><string>run</string></array>
<key>EnvironmentVariables</key><dict><key>PATH</key><string>{escape(path)}</string></dict>
<key>RunAtLoad</key><true/>
<key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
<key>ThrottleInterval</key><integer>10</integer>
<key>StandardErrorPath</key><string>{escape(str(log))}</string>
</dict></plist>
""", "utf-8")
        sh("launchctl", "bootout", f"gui/{os.getuid()}/{LABEL}", check=False)
        for _ in range(30):  # bootout returns before the old agent has finished, and bootstrap fails until then
            if sh("launchctl", "print", f"gui/{os.getuid()}/{LABEL}", check=False):
                break
            time.sleep(1)
        sh("launchctl", "bootstrap", f"gui/{os.getuid()}", str(PLIST))
        return "Servicio instalado."
    if sys.platform == "win32":
        import getpass

        user = escape(f"{os.environ.get('USERDOMAIN', '.')}\\{getpass.getuser()}")
        pyw = Path(exe).with_name("pythonw.exe")
        xml = ensure_dir() / "task.xml"
        xml.write_text(f"""<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
<Triggers><LogonTrigger><Enabled>true</Enabled><UserId>{user}</UserId></LogonTrigger></Triggers>
<Principals><Principal id="Author"><UserId>{user}</UserId><LogonType>InteractiveToken</LogonType><RunLevel>LeastPrivilege</RunLevel></Principal></Principals>
<Settings><MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy><DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
<StopIfGoingOnBatteries>false</StopIfGoingOnBatteries><ExecutionTimeLimit>PT0S</ExecutionTimeLimit><Priority>5</Priority>
<RestartOnFailure><Interval>PT1M</Interval><Count>255</Count></RestartOnFailure></Settings>
<Actions Context="Author"><Exec><Command>{escape(str(pyw if pyw.exists() else exe))}</Command><Arguments>-m prc_agent supervise</Arguments></Exec></Actions>
</Task>
""", "utf-16")
        stop_windows()
        # Python from the Microsoft Store redirects AppData: schtasks needs the real location.
        sh("schtasks", "/Create", "/F", "/TN", NAME, "/XML", os.path.realpath(xml))
        sh("schtasks", "/Run", "/TN", NAME)
        return "Tarea programada instalada. Se inicia cuando entrás a Windows."
    raise RuntimeError("Sistema no admitido.")


def uninstall() -> str:
    if sys.platform.startswith("linux"):
        sh("systemctl", "--user", "disable", "--now", NAME, check=False)
        UNIT.unlink(missing_ok=True)
        sh("systemctl", "--user", "daemon-reload")
    elif sys.platform == "darwin":
        sh("launchctl", "bootout", f"gui/{os.getuid()}/{LABEL}", check=False)
        PLIST.unlink(missing_ok=True)
    elif sys.platform == "win32":
        stop_windows()
        sh("schtasks", "/Delete", "/F", "/TN", NAME, check=False)
    return "Servicio quitado."
