import asyncio
import json
import os
import stat
import uuid
from types import SimpleNamespace

import pytest
from claude_agent_sdk.types import PermissionRuleValue, PermissionUpdate, ToolPermissionContext

from prc_agent import claude as cl
from prc_agent.config import Config, load_key, valid_server
from prc_agent.paths import check_project, decide, projects
from prc_agent.store import Store


@pytest.fixture
def home(tmp_path, monkeypatch):
    monkeypatch.setenv("PRC_AGENT_HOME", str(tmp_path / "cfg" / "private-rc"))
    (tmp_path / "code/app").mkdir(parents=True)
    (tmp_path / "secret").mkdir()
    return tmp_path


def manager(home):
    sent = []
    from prc_agent.config import ensure_dir

    return cl.Manager(Config(roots=[str(home / "code")]), Store(ensure_dir() / "s.db"), sent.append), sent


def test_roots(home):
    roots = [str(home / "code")]
    assert check_project(str(home / "code/app"), roots)
    os.symlink(home / "secret", home / "code/link")
    (home / "code2").mkdir()
    for bad in (home / "secret", home / "code/../secret", home / "code/link", home / "code2", "code/app", home):
        with pytest.raises(PermissionError):
            check_project(str(bad), roots)
    assert [p["name"] for p in projects(roots)] == ["code", "code/app"]  # the link that escapes is not offered


def test_guard(home):
    roots, cwd = [str(home / "code")], str(home / "code/app")
    os.symlink(home / "secret", home / "code/link")
    cfg = os.environ["PRC_AGENT_HOME"]
    assert decide("Read", {"file_path": f"{cwd}/x.py"}, cwd, roots) is None
    assert decide("Write", {"file_path": "x.py", "content": f"see {cfg}/device.key"}, cwd, roots) is None  # content is not a path
    assert decide("Edit", {"file_path": "../../secret/x"}, cwd, roots)[0] == "ask"
    assert decide("Read", {"file_path": str(home / "code/link/x")}, cwd, roots)[0] == "ask"
    assert decide("Read", {"file_path": f"{cfg}/device.key"}, cwd, roots)[0] == "deny"
    assert decide("Grep", {"pattern": "x", "path": cfg}, cwd, [str(home)])[0] == "deny"
    assert decide("Bash", {"command": f"cat {cfg}/config.json"}, cwd, roots)[0] == "deny"
    assert decide("Bash", {"command": "ls"}, cwd, roots) is None


def test_guard_glob_patterns(home):
    roots, cwd = [str(home / "code")], str(home / "code/app")
    for ok in ("**/*.py", "*.{ts,tsx}", "src/*", f"{cwd}/**"):
        assert decide("Glob", {"pattern": ok}, cwd, roots) is None, ok
    for bad in ("/etc/*", "../../secret/*", "*/../../../x", "{/etc,src}/*", "~/x*"):
        assert decide("Glob", {"pattern": bad}, cwd, roots)[0] == "ask", bad
    assert decide("Glob", {"pattern": "../*", "path": str(home / "code")}, cwd, roots)[0] == "ask"


def test_agent_program_and_commands_are_protected(home):
    import prc_agent

    pkg = os.path.dirname(prc_agent.__file__)
    root = os.path.dirname(os.path.dirname(pkg))
    v = decide("Edit", {"file_path": f"{pkg}/paths.py"}, root, [root])
    assert v[0] == "ask" and v[1].startswith("Requiere tu permiso cada vez")
    for cmd in ("prc-agent roots add /home", "python -m prc_agent trust /x", "'/x/prc-agent' pair --force"):
        assert decide("Bash", {"command": cmd}, root, [root])[0] == "deny", cmd


def test_invalid_utf8_names(home):
    if os.name == "posix":
        try:
            os.mkdir(os.fsencode(str(home / "code")) + b"/bad\xff")
        except OSError:
            pytest.skip("file system refuses the name")
    json.dumps(projects([str(home / "code")]), ensure_ascii=False).encode()
    m, sent = manager(home)
    m.update("s", project_path="/x", title="t\udcff")
    m.event("s", "notice", {"text": "a\udcff"})
    json.dumps(sent, ensure_ascii=False).encode()


def test_project_config_needs_local_trust(home):
    m, _ = manager(home)
    m.cfg.claude_path = "/bin/true"
    app = home / "code/app"
    m.update("s", project_path=str(app))
    r = cl.Runner("s", m)
    assert r.options().setting_sources == ["user"]
    m.cfg.trusted = [str(app)]
    assert r.options().setting_sources == ["user", "project", "local"]


def test_private_files(home):
    Config(server="https://x").save()
    load_key(create=True)
    d = os.environ["PRC_AGENT_HOME"]
    if os.name == "posix":
        assert stat.S_IMODE(os.stat(d).st_mode) == 0o700
        assert {stat.S_IMODE(os.stat(f"{d}/{f}").st_mode) for f in ("config.json", "device.key")} == {0o600}


def test_server_url():
    assert valid_server("https://rc.example.com/") == "https://rc.example.com"
    for bad in ("http://rc.example.com", "rc.example.com", "https://", "ftp://x"):
        with pytest.raises(ValueError):
            valid_server(bad)


def test_outbox(home):
    m, sent = manager(home)
    m.store.upsert("s", project_path="/x")
    for i in range(3):
        m.event("s", "notice", {"n": i})
    m.store.ack("s", 1)
    assert [e["seq"] for e in m.store.pending()] == [2, 3]
    m.store.sync_acked({"s": 9})
    assert m.store.pending() == [] and m.store.add_event("s", "notice", {})["seq"] == 10


def runner(home, state="running"):
    m, sent = manager(home)
    sid = str(uuid.uuid4())
    m.update(sid, project_path=str(home / "code"), state=state)
    r = m.runners[sid] = cl.Runner(sid, m)
    r.busy = True
    return m, r, sent


def events(sent, t):
    return [x["event"]["data"] for x in sent if x["type"] == "event" and x["event"]["type"] == t]


async def ask(r, tool, inp, suggestions=(), **k):
    t = asyncio.create_task(r.ask(tool, inp, ToolPermissionContext(suggestions=list(suggestions), **k)))
    await asyncio.sleep(0)
    return t


async def test_always_stays_in_the_session(home):
    m, r, sent = runner(home)
    rule = PermissionUpdate(type="addRules", behavior="allow", destination="localSettings", rules=[PermissionRuleValue("Bash", "npm test")])
    wide = PermissionUpdate(type="setMode", mode="bypassPermissions", destination="session")
    dirs = PermissionUpdate(type="addDirectories", directories=["/"], destination="session")
    t = await ask(r, "Bash", {"command": "npm test"}, [dirs, rule, wide])
    req = events(sent, "permission_request")[0]
    assert req["can_always"] and m.store.session(r.sid)["state"] == "waiting"
    r.respond({"request_id": req["request_id"], "behavior": "allow", "always": True})
    res = await t
    assert res.updated_permissions == [rule] and rule.destination == "session"
    assert events(sent, "permission_resolved")[0]["always"] and m.store.session(r.sid)["state"] == "running"
    with pytest.raises(ValueError):
        r.respond({"request_id": req["request_id"], "behavior": "allow"})


async def test_question_needs_an_answer(home):
    _, r, sent = runner(home)
    t = await ask(r, "AskUserQuestion", {"questions": [{"question": "Q?", "options": []}]})
    rid = events(sent, "permission_request")[0]["request_id"]
    with pytest.raises(ValueError):
        r.respond({"request_id": rid, "behavior": "allow"})
    r.respond({"request_id": rid, "behavior": "allow", "answers": {"Q?": ["a", "b"]}})
    assert (await t).updated_input["answers"] == {"Q?": ["a", "b"]}


async def test_unreadable_request_is_denied(home):
    _, r, sent = runner(home)
    res = await (await ask(r, "Write", {"file_path": "x", "content": "a" * 1_000_000}))
    assert res.behavior == "deny" and not events(sent, "permission_request")


async def test_permission_lost_in_a_crash_is_closed(home):
    m, r, sent = runner(home)
    t = await ask(r, "Bash", {"command": "x"})
    rid = events(sent, "permission_request")[0]["request_id"]
    again = []
    m2 = cl.Manager(m.cfg, m.store, again.append)
    m2.recover()
    assert events(again, "permission_resolved")[0]["request_id"] == rid and events(again, "turn_end")[0]["subtype"] == "agent_restarted"
    r.cancel_waiting("agent")
    await t


async def test_modes_and_methods(home):
    m, _ = manager(home)
    base = {"session_id": str(uuid.uuid4()), "project_path": str(home / "code"), "prompt": "x"}
    for mode in ("bypassPermissions", "auto", "dontAsk"):
        with pytest.raises(ValueError):
            await m.call("session.start", {**base, "permission_mode": mode})
    with pytest.raises(ValueError):
        await m.call("shell.run", {"command": "id"})
    with pytest.raises(PermissionError):
        await m.call("session.start", {**base, "project_path": str(home / "secret")})
    assert m.store.sessions(live_only=False) == []


def test_transcript_conversion():
    msg = lambda t, c: SimpleNamespace(type=t, uuid="u", message={"content": c}, parent_tool_use_id=None)
    assert cl.message_events(msg("user", "hola"))[0] == ("user_message", {"text": "hola", "image_count": 0, "origin": "history"})
    ev = cl.message_events(msg("assistant", [{"type": "thinking", "thinking": ""}, {"type": "text", "text": "x"}, {"type": "tool_use", "id": "t", "name": "Bash", "input": {"command": "ls"}}]))
    assert [e[0] for e in ev] == ["assistant_text", "tool_use"]
    ev = cl.message_events(msg("user", [{"type": "tool_result", "tool_use_id": "t", "content": [{"type": "text", "text": "z" * 70000}]}]))
    assert ev[0][1]["truncated"] and len(ev[0][1]["text"]) == 65536
    json.dumps(ev)
