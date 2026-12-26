"""In-memory registry of live sockets. One server process owns every socket."""
import asyncio
import uuid
from collections import defaultdict

import structlog
from fastapi import WebSocket

from .security import ApiError

log = structlog.get_logger()


class Client:
    """A browser socket with its own bounded queue, so a slow phone never blocks an agent."""

    def __init__(self, ws: WebSocket, login_id: uuid.UUID, user_id: uuid.UUID):
        self.ws, self.login_id, self.user_id = ws, login_id, user_id
        self.subs: set[str] = set()
        self.queue: asyncio.Queue[dict | None] = asyncio.Queue(2000)
        self.close_code = 1000

    def send(self, msg: dict) -> None:
        try:
            self.queue.put_nowait(msg)
        except asyncio.QueueFull:
            self.stop(1013)  # the app reconnects and resyncs from its last seq

    def stop(self, code: int) -> None:
        self.close_code = code
        while not self.queue.empty():
            self.queue.get_nowait()
        self.queue.put_nowait(None)


class Agent:
    def __init__(self, ws: WebSocket, device_id: uuid.UUID, user_id: uuid.UUID):
        self.ws, self.device_id, self.user_id = ws, device_id, user_id
        self.calls: dict[str, asyncio.Future] = {}
        self.lock = asyncio.Lock()

    async def send(self, msg: dict) -> None:
        async with self.lock:
            await self.ws.send_json(msg)

    async def call(self, method: str, params: dict, timeout: float = 45) -> dict:
        cid = uuid.uuid4().hex
        fut = self.calls[cid] = asyncio.get_running_loop().create_future()
        try:
            await self.send({"type": "call", "id": cid, "method": method, "params": params})
            msg = await asyncio.wait_for(fut, timeout)
        except TimeoutError as e:
            raise ApiError(409, "agent_timeout", "La computadora no respondió a tiempo.") from e
        except ApiError:
            raise
        except Exception as e:
            raise ApiError(409, "device_offline", "Se cortó la conexión con la computadora.") from e
        finally:
            self.calls.pop(cid, None)
        if not msg.get("ok"):
            err = msg.get("error") or {}
            # Not 502: Cloudflare replaces the body of 502 and 504 answers with its own page.
            raise ApiError(409, "agent_error", str(err.get("message") or "La computadora informó un error.")[:1000])
        result = msg.get("result")
        return result if isinstance(result, dict) else {}

    def resolve(self, msg: dict) -> None:
        fut = self.calls.get(str(msg.get("id")))
        if fut and not fut.done():
            fut.set_result(msg)

    def fail_all(self) -> None:
        for fut in self.calls.values():
            if not fut.done():
                fut.set_exception(ConnectionError("agent disconnected"))


class Hub:
    def __init__(self):
        self.agents: dict[uuid.UUID, Agent] = {}
        self.clients: dict[uuid.UUID, set[Client]] = defaultdict(set)

    def online(self, device_id: uuid.UUID) -> bool:
        return device_id in self.agents

    def agent(self, device_id: uuid.UUID) -> Agent:
        a = self.agents.get(device_id)
        if not a:
            raise ApiError(409, "device_offline", "La computadora no está conectada.")
        return a

    def broadcast(self, user_id: uuid.UUID, msg: dict, session_id: str | None = None) -> None:
        for c in list(self.clients.get(user_id, ())):
            if session_id is None or session_id in c.subs:
                c.send(msg)

    async def close_login(self, login_id: uuid.UUID, code: int = 4401) -> None:
        for group in list(self.clients.values()):
            for c in list(group):
                if c.login_id == login_id:
                    c.stop(code)

    async def close_agent(self, device_id: uuid.UUID, code: int) -> None:
        a = self.agents.pop(device_id, None)
        if a:
            a.fail_all()
            try:
                await asyncio.wait_for(a.ws.close(code), 5)
            except Exception:
                log.info("agent_close_failed", device_id=str(device_id))


hub = Hub()
