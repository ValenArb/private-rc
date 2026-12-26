"""Connection to the server: outgoing only, authenticated with the device key, reconnects by itself."""
import asyncio
import json
import logging
import platform
import random
import subprocess

from websockets.asyncio.client import connect
from websockets.exceptions import ConnectionClosed

from . import __version__
from .claude import Manager
from .config import Config, load_key, sign
from .paths import projects
from .store import Store, clean

log = logging.getLogger("prc.link")


class Revoked(Exception):
    pass


class Link:
    def __init__(self, cfg: Config, store: Store):
        self.cfg, self.store = cfg, store
        self.key = load_key()
        self.out: asyncio.Queue[dict] | None = None
        self.mgr = Manager(cfg, store, self.push)
        self.tasks: set[asyncio.Task] = set()
        self.version = ""
        self.sent_projects: list = []

    def push(self, msg: dict) -> None:
        if self.out:  # offline: events wait in the outbox, the rest is resent as state in `hello`
            self.out.put_nowait(msg)

    def hello(self) -> dict:
        self.sent_projects = projects(self.cfg.roots)
        return {"type": "hello", "agent_version": __version__, "claude_version": self.version, "platform": f"{platform.system()} {platform.release()}"[:80],
                "projects": self.sent_projects, "models": self.store.get("models", []), "sessions": [self.store.public(s) for s in self.store.sessions()]}

    async def answer(self, m: dict) -> None:
        try:
            res = {"ok": True, "result": await self.mgr.call(m["method"], m.get("params") or {})}
        except Exception as e:
            log.warning("%s failed: %s", m.get("method"), type(e).__name__)
            res = {"ok": False, "error": {"code": type(e).__name__, "message": str(e)[:500] or type(e).__name__}}
        self.push({"type": "result", "id": m["id"], **res})

    async def once(self) -> None:
        async with connect(self.cfg.ws_url, max_size=32 * 1024 * 1024, ping_interval=20, ping_timeout=20, open_timeout=20) as ws:
            try:
                m = json.loads(await asyncio.wait_for(ws.recv(), 20))
                await ws.send(json.dumps({"type": "auth", "device_id": self.cfg.device_id, "protocol": 1,
                                          "signature": sign(self.key, f"prc-agent-v1|{self.cfg.host}|{self.cfg.device_id}|{m['nonce']}")}))
                w = json.loads(await asyncio.wait_for(ws.recv(), 20))
                if w.get("type") != "welcome":
                    raise ConnectionError("unexpected handshake")
                self.store.sync_acked(w.get("acked") or {})
                # No await between these lines: nothing can be emitted in between, so order is kept.
                out: asyncio.Queue[dict] = asyncio.Queue()
                out.put_nowait(self.hello())
                for ev in self.store.pending():
                    out.put_nowait({"type": "event", "event": ev})
                self.out = out
                log.info("connected to %s", self.cfg.host)

                async def writer():
                    while True:
                        await ws.send(clean(json.dumps(await out.get(), ensure_ascii=False)))

                wt = asyncio.create_task(writer())
                try:
                    async for raw in ws:
                        m = json.loads(raw)
                        if m.get("type") == "ack":
                            self.store.ack(m["session_id"], m["seq"])
                        elif m.get("type") == "call":
                            t = asyncio.create_task(self.answer(m))
                            self.tasks.add(t)
                            t.add_done_callback(self.tasks.discard)
                finally:
                    self.out = None
                    wt.cancel()
            except ConnectionClosed:
                pass
            await ws.wait_closed()
            if ws.close_code == 4403:
                raise Revoked
            if ws.close_code == 4409:
                raise ConnectionError("another agent connected with this device key")
            raise ConnectionError(f"closed ({ws.close_code})")

    async def every(self, seconds: float, fn) -> None:
        while True:
            try:
                await fn()
            except Exception as e:
                log.warning("%s: %s", fn.__name__, type(e).__name__)
            await asyncio.sleep(seconds)

    async def refresh_projects(self) -> None:
        fresh = Config.load()  # `prc-agent roots` and `trust` apply without a restart
        self.cfg.roots, self.cfg.trusted = fresh.roots, fresh.trusted
        now = projects(self.cfg.roots)
        if self.out and now != self.sent_projects:
            self.sent_projects = now
            self.push({"type": "projects", "projects": now})

    async def run(self) -> None:
        self.version = (await asyncio.to_thread(subprocess.run, [self.cfg.claude(), "--version"], stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=30)).stdout.strip()[:80]
        self.mgr.recover()
        if not self.store.get("models"):
            try:
                await self.mgr.probe()
            except Exception as e:
                log.warning("model list unavailable: %s", type(e).__name__)
        bg = [asyncio.create_task(self.every(2, self.mgr.poll_mirrors)), asyncio.create_task(self.every(60, self.mgr.release_idle)),
              asyncio.create_task(self.every(10, self.refresh_projects))]
        delay = 1.0
        try:
            while True:
                t = asyncio.get_running_loop().time()
                try:
                    await self.once()
                except Revoked:
                    log.error("this device was revoked by the server: stopping every session")
                    raise
                except Exception as e:
                    if asyncio.get_running_loop().time() - t > 60:
                        delay = 1.0
                    wait = delay * random.uniform(0.7, 1.3)
                    log.info("disconnected (%s), retrying in %.0f s", str(e)[:120] or type(e).__name__, wait)
                    await asyncio.sleep(wait)
                    delay = min(delay * 2, 60)
        finally:
            for b in bg:
                b.cancel()
            await self.mgr.shutdown()
