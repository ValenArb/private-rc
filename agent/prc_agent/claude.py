"""Sessions driven through the official Agent SDK, using the Claude Code installed on this computer."""
import asyncio
import json
import logging
import os
import signal
import time
import uuid
from collections import deque
from datetime import datetime, timezone
from typing import Callable

from claude_agent_sdk import (AssistantMessage, ClaudeAgentOptions, ClaudeSDKClient, HookMatcher, PermissionResultAllow,
                              PermissionResultDeny, ResultMessage, SystemMessage, UserMessage, get_session_messages, list_sessions)
from claude_agent_sdk.types import StreamEvent

from .config import Config
from .paths import OUTSIDE, check_project, decide, inside
from .store import Store

log = logging.getLogger("prc.claude")
MODES = ("default", "acceptEdits", "plan")
MAX_TEXT = 64 * 1024
MAX_INPUT = 900 * 1024


def clean_env() -> dict[str, str]:
    # Set when the agent itself is started from inside a Claude Code session.
    return {"CLAUDECODE": "", "CLAUDE_CODE_ENTRYPOINT": ""}


def result_text(content) -> tuple[str, bool]:
    if isinstance(content, list):
        content = "\n".join(b.get("text", "") if b.get("type") == "text" else f"[{b.get('type', 'contenido')}]" for b in content if isinstance(b, dict))
    s = "" if content is None else str(content)
    return s[:MAX_TEXT], len(s) > MAX_TEXT


def fit(inp: dict) -> tuple[dict, bool]:
    size = len(json.dumps(inp, ensure_ascii=False))
    return (inp, True) if size <= MAX_INPUT else ({"_oversized": f"{size} caracteres: demasiado grande para mostrarse"}, False)


def message_events(m) -> list[tuple[str, dict]]:
    """Transcript message (public `get_session_messages` API) -> events."""
    out = []
    content = m.message.get("content") if isinstance(m.message, dict) else None
    blocks = [{"type": "text", "text": content}] if isinstance(content, str) else (content or [])
    images = sum(1 for b in blocks if isinstance(b, dict) and b.get("type") == "image")
    for i, b in enumerate(blocks):
        if not isinstance(b, dict):
            continue
        t = b.get("type")
        if t == "text" and b.get("text", "").strip():
            if m.type == "user":
                out.append(("user_message", {"text": b["text"][:200_000], "image_count": images, "origin": "history"}))
                images = 0
            else:
                out.append(("assistant_text", {"message_id": f"{m.uuid}#{i}", "text": b["text"]}))
        elif t == "thinking" and b.get("thinking"):
            out.append(("thinking", {"message_id": f"{m.uuid}#{i}", "text": b["thinking"]}))
        elif t == "tool_use":
            out.append(("tool_use", {"tool_use_id": b["id"], "name": b["name"], "input": fit(b.get("input") or {})[0], "parent_tool_use_id": m.parent_tool_use_id}))
        elif t == "tool_result":
            text, cut = result_text(b.get("content"))
            out.append(("tool_result", {"tool_use_id": b["tool_use_id"], "text": text, "is_error": bool(b.get("is_error")), "truncated": cut}))
    if images:
        out.append(("user_message", {"text": "", "image_count": images, "origin": "history"}))
    return out


def has_project_config(path: str) -> bool:
    return any(os.path.exists(os.path.join(path, x)) for x in ("CLAUDE.md", "CLAUDE.local.md", ".claude", ".mcp.json"))


async def running_sessions(cfg: Config) -> list[dict]:
    """`claude agents --json`: every live session on this computer."""
    p = await asyncio.create_subprocess_exec(cfg.claude(), "agents", "--json", stdin=asyncio.subprocess.DEVNULL,
                                             stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL)
    try:
        out, _ = await asyncio.wait_for(p.communicate(), 15)
    except asyncio.TimeoutError:
        p.kill()
        raise
    if p.returncode:
        raise RuntimeError("`claude agents --json` falló")
    return [x for x in json.loads(out) if isinstance(x, dict)]


class Busy(RuntimeError):
    """The conversation is open in a terminal."""


class Runner:
    """One managed session. The Claude Code process starts on demand and is released after being idle."""

    def __init__(self, sid: str, mgr: "Manager"):
        self.sid, self.mgr = sid, mgr
        self.client: ClaudeSDKClient | None = None
        self.pid: int | None = None
        self.reader: asyncio.Task | None = None
        self.queue: deque[tuple[str, list[dict]]] = deque()
        self.waiting: dict[str, tuple[asyncio.Future, dict, list]] = {}
        self.busy = self.interrupted = self.closing = self.retry_shown = False
        self.start_as: dict = {}
        self.fresh = self.trust_shown = False
        self.blocks: dict[str, int] = {}
        self.stream_id = ""
        self.buf: dict[tuple[str, str], str] = {}
        self.flusher: asyncio.TimerHandle | None = None
        self.last_used = time.monotonic()
        self.lock = asyncio.Lock()

    @property
    def row(self) -> dict:
        return self.mgr.store.session(self.sid)

    def emit(self, etype: str, data: dict) -> None:
        self.flush()
        self.mgr.event(self.sid, etype, data)

    def state(self, value: str | None = None, **f) -> None:
        self.mgr.update(self.sid, state=value or ("waiting" if self.waiting else "running" if self.busy else "idle"), **f)

    def trusted(self) -> bool:
        # The SDK shows no trust dialog: project hooks, helpers and MCP servers would run without any prompt.
        return inside(self.row["project_path"], self.mgr.cfg.trusted)

    def options(self) -> ClaudeAgentOptions:
        s, cfg = self.row, self.mgr.cfg
        settings = {"disableRemoteControl": True, "permissions": {"disableBypassPermissionsMode": "disable"},
                    "disableClaudeAiConnectors": not cfg.claude_ai_connectors,
                    "enabledPlugins": {p: False for p in cfg.disabled_plugins}}
        return ClaudeAgentOptions(
            cli_path=cfg.claude(), cwd=s["project_path"], model=s["model"] or None, permission_mode=s["permission_mode"],
            system_prompt={"type": "preset", "preset": "claude_code"},  # without this the SDK sends an empty system prompt
            can_use_tool=self.ask, include_partial_messages=True, setting_sources=["user", "project", "local"] if self.trusted() else ["user"],
            settings=json.dumps(settings), env=clean_env(), max_buffer_size=32 * 1024 * 1024,
            hooks={"PreToolUse": [HookMatcher(hooks=[self.guard], on_failure="block")]}, **self.start_as)

    async def guard(self, data, _id, _ctx) -> dict:
        verdict = decide(data["tool_name"], data.get("tool_input") or {}, data.get("cwd") or self.row["project_path"], self.mgr.cfg.roots)
        if not verdict:
            return {}
        return {"hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision": verdict[0], "permissionDecisionReason": verdict[1]}}

    async def connect(self) -> None:
        async with self.lock:
            if self.client:
                return
            if not self.start_as:
                await self.mgr.assert_free(self.sid)
                self.start_as = {"resume": self.sid}
            check_project(self.row["project_path"], self.mgr.cfg.roots)
            if not self.trusted() and not self.trust_shown and has_project_config(self.row["project_path"]):
                self.trust_shown = True
                self.emit("notice", {"level": "warning", "text": "Este proyecto no está marcado como confiable: no se cargan su CLAUDE.md, permisos, hooks ni servidores MCP. "
                                     f"Si confiás en su contenido, ejecutá en la computadora: prc-agent trust \"{self.row['project_path']}\""})
            client = ClaudeSDKClient(self.options())
            await asyncio.wait_for(client.connect(), 60)
            info = await client.get_server_info() or {}
            self.pid, self.client, self.closing = info.get("pid"), client, False
            self.mgr.store.set(f"pid:{self.sid}", self.pid)
            self.mgr.models(info)
            self.start_as = {"resume": self.sid}
            self.reader = asyncio.create_task(self.read(client))

    async def send(self, text: str, images: list[dict], origin: str = "app") -> None:
        self.last_used = time.monotonic()
        await self.connect()
        self.emit("user_message", {"text": text, "image_count": len(images), "origin": origin})
        self.queue.append((text, images))
        if not self.busy:
            await self.next()

    async def next(self) -> None:
        if not self.queue or not self.client:
            return
        text, images = self.queue.popleft()
        self.busy, self.interrupted, self.retry_shown = True, False, False
        self.state()
        content = ([{"type": "text", "text": text}] if text.strip() else []) + [
            {"type": "image", "source": {"type": "base64", "media_type": i["media_type"], "data": i["data"]}} for i in images]

        async def one():
            yield {"type": "user", "message": {"role": "user", "content": content}, "parent_tool_use_id": None}

        try:
            await self.client.query(one())
        except Exception:
            self.busy = False
            self.state()
            raise

    async def read(self, client: ClaudeSDKClient) -> None:
        error = ""
        try:
            async for m in client.receive_messages():
                try:
                    await self.on_message(m)
                except Exception:
                    log.exception("message handling failed")
        except asyncio.CancelledError:
            raise
        except Exception as e:
            log.warning("session process failed: %s", type(e).__name__)
            error = str(e)[:500]
        if self.closing or self.client is not client:
            return
        # The process ended by itself. The conversation is on disk, so the next message resumes it.
        self.client = self.pid = None
        self.cancel_waiting("agent")
        if self.busy:
            self.emit("turn_end", {"subtype": "process_exited", "is_error": True, "duration_ms": 0, "cost_usd": 0, "result": error or "Claude Code se cerró."})
        elif error:
            self.emit("notice", {"level": "error", "text": error})
        self.busy = False
        self.queue.clear()
        self.state("idle")

    async def on_message(self, m) -> None:
        self.last_used = time.monotonic()
        if isinstance(m, StreamEvent):
            if not m.parent_tool_use_id:
                self.on_stream(m.event)
        elif isinstance(m, AssistantMessage):
            for b in m.content:
                kind = type(b).__name__
                mid = m.message_id or "m"
                n = self.blocks.get(mid, 0)
                self.blocks[mid] = n + 1
                bid = f"{mid}#{n}"
                if kind == "TextBlock" and b.text.strip() and not m.parent_tool_use_id:
                    self.emit("assistant_text", {"message_id": bid, "text": b.text})
                elif kind == "ThinkingBlock" and b.thinking.strip() and not m.parent_tool_use_id:
                    self.emit("thinking", {"message_id": bid, "text": b.thinking})
                elif kind in ("ToolUseBlock", "ServerToolUseBlock"):
                    self.emit("tool_use", {"tool_use_id": b.id, "name": b.name, "input": fit(b.input)[0], "parent_tool_use_id": m.parent_tool_use_id})
        elif isinstance(m, UserMessage):
            for b in m.content if isinstance(m.content, list) else []:
                if type(b).__name__ == "ToolResultBlock":
                    text, cut = result_text(b.content)
                    self.emit("tool_result", {"tool_use_id": b.tool_use_id, "text": text, "is_error": bool(b.is_error), "truncated": cut})
        elif isinstance(m, SystemMessage):
            mode = m.data.get("permissionMode")
            if mode and mode not in MODES:  # never run remotely with the prompts switched off
                log.warning("mode %s refused", mode)
                await self.client.set_permission_mode("default")
            elif mode and mode != self.row["permission_mode"]:
                self.state(permission_mode=mode)
            if m.subtype == "init" and m.data.get("model") and not self.row["model"]:
                self.state(model=m.data["model"])
            if m.subtype == "api_retry" and not self.retry_shown:
                self.retry_shown = True
                self.emit("notice", {"level": "warning", "text": "La API de Claude no responde. Claude Code está reintentando."})
            if m.subtype == "compact_boundary":
                self.emit("notice", {"level": "info", "text": "Se compactó la conversación."})
        elif isinstance(m, ResultMessage):
            self.blocks.clear()
            self.cancel_waiting("agent")
            stopped = self.interrupted
            prev = self.row["cost_usd"] or 0
            # total_cost_usd is the total of the conversation: Claude Code restores it on resume (measured with 2.1.358).
            total = max(prev, m.total_cost_usd or 0)
            turn = total - prev if prev or self.fresh else 0  # unknown for the first turn of a conversation opened from history
            self.fresh = False
            self.emit("turn_end", {"subtype": "interrupted" if stopped else m.subtype, "is_error": m.is_error and not stopped,
                                   "duration_ms": m.duration_ms, "cost_usd": round(turn, 6),
                                   "result": (m.result or "; ".join(getattr(m, "errors", None) or []) or None) if m.is_error and not stopped else None})
            self.busy = False
            self.state(cost_usd=total)
            await self.next()

    def on_stream(self, e: dict) -> None:
        if e.get("type") == "message_start":
            self.stream_id = e.get("message", {}).get("id", "m")
        elif e.get("type") == "content_block_delta":
            d = e.get("delta", {})
            kind, text = ("text", d.get("text")) if d.get("type") == "text_delta" else ("thinking", d.get("thinking")) if d.get("type") == "thinking_delta" else ("", "")
            if text:
                k = (f"{self.stream_id}#{e.get('index', 0)}", kind)
                self.buf[k] = self.buf.get(k, "") + text
                if not self.flusher:
                    self.flusher = asyncio.get_running_loop().call_later(0.08, self.flush)

    def flush(self) -> None:
        if self.flusher:
            self.flusher.cancel()
            self.flusher = None
        for (mid, kind), text in self.buf.items():
            self.mgr.push({"type": "delta", "session_id": self.sid, "message_id": mid, "kind": kind, "text": text})
        self.buf.clear()

    # --- permissions ---

    async def ask(self, tool: str, inp: dict, ctx):
        shown, whole = fit(inp)
        if not whole:  # nobody should approve what they cannot read
            self.emit("notice", {"level": "warning", "text": f"Se rechazó {tool}: es demasiado grande para revisarlo de forma remota."})
            return PermissionResultDeny(message="The request is too large to be reviewed remotely. Split it into smaller steps.")
        kind = {"AskUserQuestion": "question", "ExitPlanMode": "plan"}.get(tool, "permission")
        always = [] if kind != "permission" else [u for u in ctx.suggestions if u.type == "addRules" and u.behavior == "allow"] or \
            [u for u in ctx.suggestions if u.type == "setMode" and u.mode == "acceptEdits"]
        outside = (ctx.decision_reason or "").startswith(OUTSIDE)
        rid = uuid.uuid4().hex
        fut = asyncio.get_running_loop().create_future()
        self.waiting[rid] = (fut, inp, [] if outside else always)
        self.mgr.store.set(f"waiting:{self.sid}", list(self.waiting))
        self.emit("permission_request", {"request_id": rid, "kind": kind, "tool_name": tool, "input": shown, "title": ctx.title or ctx.display_name or tool,
                                         "description": ctx.decision_reason or ctx.description or "", "can_always": bool(always) and not outside})
        self.state()
        by, res = "agent", None
        try:
            by, res = await fut
            return res
        finally:
            self.waiting.pop(rid, None)
            self.mgr.store.set(f"waiting:{self.sid}", list(self.waiting))
            self.emit("permission_resolved", {"request_id": rid, "behavior": res.behavior if res else "deny",
                                              "always": bool(getattr(res, "updated_permissions", None)), "by": by})
            self.state()

    def cancel_waiting(self, by: str) -> None:
        for fut, _, _ in list(self.waiting.values()):
            if not fut.done():
                fut.set_result((by, PermissionResultDeny(message="The owner stopped this request.", interrupt=by == "interrupt")))

    def respond(self, p: dict) -> None:
        item = self.waiting.get(p["request_id"])
        if not item or item[0].done():
            raise ValueError("Esa solicitud ya no está pendiente.")
        fut, inp, always = item
        if p["behavior"] != "allow":
            res = PermissionResultDeny(message=p.get("message") or "The owner rejected this action.")
        else:
            upd = dict(inp)
            if "questions" in inp:
                if not p.get("answers"):
                    raise ValueError("Falta la respuesta.")
                upd["answers"] = {str(k): v for k, v in p["answers"].items()}
            perms = None
            if p.get("always") and always:
                for u in always:
                    u.destination = "session"  # never written to the settings files
                perms = always
            res = PermissionResultAllow(updated_input=upd, updated_permissions=perms)
        fut.set_result(("app", res))

    # --- control ---

    async def interrupt(self) -> None:
        if self.client and self.busy:
            self.interrupted = True
            self.cancel_waiting("interrupt")
            await asyncio.wait_for(self.client.interrupt(), 15)

    async def release(self) -> None:
        """End the process and keep the conversation."""
        self.closing = True
        self.cancel_waiting("interrupt")
        await asyncio.sleep(0)
        client, self.client, self.pid = self.client, None, None
        self.queue.clear()
        self.busy = False
        if client:
            try:
                await asyncio.wait_for(client.disconnect(), 15)
            except Exception as e:
                log.warning("disconnect: %s", type(e).__name__)
        if self.reader:
            self.reader.cancel()
            self.reader = None
        self.flush()


class Manager:
    """All sessions of this computer. `push` sends a message to the server, or drops it when offline."""

    def __init__(self, cfg: Config, store: Store, push: Callable[[dict], None]):
        self.cfg, self.store, self.push = cfg, store, push
        self.runners: dict[str, Runner] = {}
        self.mirrors: dict[str, dict] = {}

    # --- output ---

    def event(self, sid: str, etype: str, data: dict) -> None:
        self.push({"type": "event", "event": self.store.add_event(sid, etype, data)})

    def update(self, sid: str, **f) -> dict:
        before = self.store.session(sid)
        s = self.store.upsert(sid, **f)
        if before != s:
            self.push({"type": "session", "session": self.store.public(s)})
        return self.store.public(s)

    def models(self, info: dict) -> None:
        found = [{"id": m["value"], "label": m.get("displayName") or m["value"]} for m in info.get("models") or [] if m.get("value") and m["value"] != "default"]
        if found:
            self.store.set("models", found)

    # --- lifecycle ---

    def recover(self) -> None:
        """After a restart of the agent: conversations are on disk, processes are gone."""
        for s in self.store.sessions():
            if s["source"] == "terminal":
                self.mirrors[s["id"]] = {}
                continue
            for rid in self.store.get(f"waiting:{s['id']}", []):  # nobody can answer these any more
                self.event(s["id"], "permission_resolved", {"request_id": rid, "behavior": "deny", "always": False, "by": "agent"})
            self.store.set(f"waiting:{s['id']}", [])
            if s["state"] in ("running", "waiting", "starting"):
                self.event(s["id"], "turn_end", {"subtype": "agent_restarted", "is_error": True, "duration_ms": 0, "cost_usd": 0,
                                                 "result": "El agente se reinició y la tarea quedó interrumpida. Mandá un mensaje para continuar."})
            self.store.upsert(s["id"], state="idle")
            self.runners[s["id"]] = Runner(s["id"], self)

    async def probe(self) -> None:
        """Ask the local Claude Code for its models. Does not send any prompt."""
        c = ClaudeSDKClient(ClaudeAgentOptions(cli_path=self.cfg.claude(), setting_sources=[], strict_mcp_config=True, env=clean_env()))
        try:
            await asyncio.wait_for(c.connect(), 60)
            self.models(await c.get_server_info() or {})
        finally:
            await c.disconnect()

    async def assert_free(self, sid: str) -> None:
        own = {r.pid for r in self.runners.values() if r.pid}
        orphan = self.store.get(f"pid:{sid}")
        for attempt in range(12):
            others = [x["pid"] for x in await running_sessions(self.cfg) if x.get("sessionId") == sid and x.get("pid") and x["pid"] not in own]
            if not others:
                return
            if others != [orphan]:
                break
            # Started by this agent before it crashed: Claude Code itself reports that this pid runs this session.
            if attempt == 0:
                try:
                    os.kill(orphan, signal.SIGTERM)
                except OSError:  # already gone (Windows raises a plain OSError)
                    pass
            await asyncio.sleep(0.5)
        raise Busy("Esta conversación sigue abierta en una terminal. Cerrala ahí para tomar el control, o continuá en una copia.")

    def runner(self, sid: str) -> Runner:
        r = self.runners.get(sid)
        if not r:
            raise RuntimeError("La sesión no está activa. Reanudala para continuar." if sid not in self.mirrors else "Es una sesión de terminal, de solo lectura. Tomá el control para escribir.")
        return r

    async def start(self, p: dict) -> dict:
        path = check_project(p["project_path"], self.cfg.roots)
        sid = str(uuid.UUID(p["session_id"]))
        if self.store.session(sid):
            raise ValueError("Esa sesión ya existe.")
        self.update(sid, project_path=path, title=p.get("title") or "", source="managed", state="starting", model=p.get("model"), permission_mode=self.mode(p.get("permission_mode")))
        r = self.runners[sid] = Runner(sid, self)
        r.start_as, r.fresh = {"session_id": sid}, True
        try:
            await r.send(p["prompt"], p.get("images") or [])
        except Exception:
            await self.stop(sid, "error")
            raise
        return self.store.public(self.store.session(sid))

    @staticmethod
    def mode(m: str | None) -> str:
        if (m or "default") not in MODES:
            raise ValueError("Ese modo de permisos no se admite de forma remota.")
        return m or "default"

    async def open(self, p: dict) -> dict:
        """Continue an existing conversation, or a copy of it."""
        sid, new, fork = str(uuid.UUID(p["session_id"])), str(uuid.UUID(p["new_session_id"])), bool(p.get("fork"))
        path = check_project(p["project_path"], self.cfg.roots)
        if not fork and sid in self.runners:
            return self.store.public(self.store.session(sid))
        info = next((x for x in list_sessions(directory=path) if x.session_id == sid), None)
        if not info:
            raise ValueError("No se encontró esa conversación en esta computadora.")
        if not fork:
            await self.assert_free(sid)
        old, src = self.store.session(new), self.store.session(sid) or {}
        mirror = self.mirrors.pop(sid, None) if not fork else None
        self.update(new, project_path=path, title=(old or {}).get("title") or info.custom_title or info.summary or "", source="managed", state="starting",
                    model=src.get("model"), permission_mode=src.get("permission_mode") or "default")
        if mirror is not None:
            self.mirror_messages(new)
        elif not old or not old["seq"]:
            self.import_history(new, sid, path)
        r = self.runners[new] = Runner(new, self)
        if fork:
            r.start_as = {"resume": sid, "fork_session": True, "session_id": new}
        try:
            await r.connect()
        except Exception:
            await self.stop(new, "error")
            raise
        r.state("idle")
        return self.store.public(self.store.session(new))

    def import_history(self, sid: str, source: str, path: str) -> None:
        msgs = get_session_messages(source, directory=path)
        if len(msgs) > 400:
            self.event(sid, "notice", {"level": "info", "text": f"Se muestran los últimos 400 mensajes de {len(msgs)}. Claude conserva la conversación completa."})
        for m in msgs[-400:]:
            for etype, data in message_events(m):
                self.event(sid, etype, data)
        self.store.upsert(sid, mirrored=msgs[-1].uuid if msgs else "")

    async def stop(self, sid: str, state: str = "ended") -> None:
        r = self.runners.pop(sid, None)
        self.mirrors.pop(sid, None)
        if r:
            await r.release()
        if self.store.session(sid):
            self.update(sid, state=state)

    async def shutdown(self) -> None:
        await asyncio.gather(*(r.release() for r in self.runners.values()), return_exceptions=True)

    async def release_idle(self) -> None:
        for r in list(self.runners.values()):
            if r.client and not r.busy and not r.queue and time.monotonic() - r.last_used > self.cfg.idle_minutes * 60:
                await r.release()

    # --- terminal sessions linked with /private-rc ---

    def link(self, sid: str, cwd: str) -> None:
        path = check_project(cwd, self.cfg.roots)
        if sid in self.runners or sid in self.mirrors:
            return
        info = next((x for x in list_sessions(directory=path) if x.session_id == sid), None)
        self.update(sid, project_path=path, title=(info and (info.custom_title or info.summary)) or "Sesión de terminal", source="terminal", state="idle")
        self.mirrors[sid] = {}
        self.mirror_messages(sid)

    def mirror_messages(self, sid: str) -> None:
        s = self.store.session(sid)
        if not s["mirrored"] and not s["seq"]:
            return self.import_history(sid, sid, s["project_path"])
        msgs = get_session_messages(sid, directory=s["project_path"])
        idx = next((i for i in range(len(msgs) - 1, -1, -1) if msgs[i].uuid == s["mirrored"]), None)
        if idx is None and s["mirrored"]:
            # The history was rewritten (compaction, rewind): continue from the latest message.
            self.event(sid, "notice", {"level": "info", "text": "La conversación cambió en la terminal (se compactó o se volvió atrás)."})
            idx = len(msgs) - 1
        for m in msgs[(idx if idx is not None else -1) + 1:]:
            for etype, data in message_events(m):
                self.event(sid, etype, {**data, "origin": "terminal"} if etype == "user_message" else data)
        if msgs:
            self.store.upsert(sid, mirrored=msgs[-1].uuid)

    async def poll_mirrors(self) -> None:
        for x in self.store.take_links():
            try:
                self.link(x["session_id"], x["cwd"])
            except Exception as e:
                log.warning("link refused: %s", e)
        if not self.mirrors:
            return
        live = {x.get("sessionId"): x for x in await running_sessions(self.cfg)}
        for sid in list(self.mirrors):
            self.mirror_messages(sid)
            x = live.get(sid)
            if not x:
                self.event(sid, "notice", {"level": "info", "text": "La terminal se cerró. Podés tomar el control desde acá."})
                await self.stop(sid)
            else:
                self.update(sid, state={"busy": "running", "waiting": "waiting"}.get(x.get("status"), "idle"))

    async def history(self, path: str | None, limit: int) -> dict:
        dirs = [check_project(path, self.cfg.roots)] if path else self.cfg.roots
        live = {x.get("sessionId") for x in await running_sessions(self.cfg)}
        found = {}
        for d in dirs:
            for x in list_sessions(directory=d, limit=limit, include_worktrees=False):
                found[x.session_id] = {"session_id": x.session_id, "title": x.custom_title or x.summary, "cwd": x.cwd or d, "last_modified": datetime.fromtimestamp(x.last_modified / 1000, timezone.utc).isoformat(), "live": x.session_id in live}
        return {"items": sorted(found.values(), key=lambda i: i["last_modified"], reverse=True)[:limit]}

    # --- calls from the server ---

    async def call(self, method: str, p: dict):
        sid = p.get("session_id")
        if method == "session.start":
            return await self.start(p)
        if method == "history.open" and not p.get("fork"):
            try:
                return await self.open(p)
            except Busy:  # open in a terminal: follow it, read-only
                self.link(sid, p["project_path"])
                return self.store.public(self.store.session(sid))
        if method in ("session.resume", "history.open"):
            return await self.open(p)
        if method == "history.list":
            return await self.history(p.get("project_path"), int(p.get("limit") or 50))
        if method == "session.stop":
            return await self.stop(sid)
        if method not in ("session.message", "session.respond", "session.interrupt", "session.model", "session.mode"):
            raise ValueError("Método desconocido.")
        r = self.runner(sid)
        if method == "session.message":
            await r.send(p["text"], p.get("images") or [])
        elif method == "session.respond":
            r.respond(p)
        elif method == "session.interrupt":
            await r.interrupt()
        elif method == "session.model":
            await r.connect()
            await r.client.set_model(p["model"])
            r.state(model=p["model"])
        elif method == "session.mode":
            mode = self.mode(p["permission_mode"])
            await r.connect()
            await r.client.set_permission_mode(mode)
            r.state(permission_mode=mode)
