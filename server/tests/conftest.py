import asyncio
import base64
import hashlib
import inspect
import json
import os
import subprocess
import sys
import time
import uuid

import cbor2
import httpx
import pytest
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat
from websockets.asyncio.client import connect

PORT = int(os.environ.get("PRC_TEST_PORT", "18080"))
ORIGIN = f"http://localhost:{PORT}"
BASE = f"http://127.0.0.1:{PORT}"
ADMIN_DB = os.environ.get("PRC_TEST_PG", "postgresql+asyncpg://postgres:test@127.0.0.1:55432")
b64u = lambda b: base64.urlsafe_b64encode(b).rstrip(b"=").decode()
unb64u = lambda s: base64.urlsafe_b64decode(s + "=" * (-len(s) % 4))


def ip() -> str:
    return "10." + ".".join(str(b) for b in os.urandom(3))


@pytest.fixture(scope="session")
def env():
    import asyncpg

    name = "t_" + uuid.uuid4().hex[:10]

    async def admin(sql):
        c = await asyncpg.connect(ADMIN_DB.replace("+asyncpg", "") + "/postgres")
        await c.execute(sql)
        await c.close()

    asyncio.run(admin(f"create database {name}"))
    e = {**os.environ, "PRC_DATABASE_URL": f"{ADMIN_DB}/{name}", "PRC_ORIGIN": ORIGIN, "PRC_DATA_KEYS": base64.b64encode(b"k" * 32).decode(),
         "PRC_VAPID_PRIVATE_KEY": ""}
    subprocess.run([sys.executable, "-m", "alembic", "upgrade", "head"], env=e, check=True, capture_output=True)
    yield {**e, "db": name}
    asyncio.run(admin(f"drop database {name} with (force)"))


@pytest.fixture(scope="session")
def server(env, tmp_path_factory):
    log = open(tmp_path_factory.mktemp("log") / "server.log", "w+")
    p = subprocess.Popen([sys.executable, "-m", "uvicorn", "app.main:app", "--port", str(PORT), "--proxy-headers", "--forwarded-allow-ips", "127.0.0.1",
                          "--ws-max-size", "33554432", "--no-access-log"], env=env, stdout=log, stderr=log)
    for _ in range(100):
        try:
            if httpx.get(BASE + "/api/health").status_code == 200:
                break
        except httpx.TransportError:
            time.sleep(0.1)
    else:
        log.seek(0)
        raise RuntimeError(log.read())
    yield log
    p.terminate()
    p.wait(10)


def cli(env, *a) -> str:
    return subprocess.run([sys.executable, "-m", "app.cli", *a], env=env, check=True, capture_output=True, text=True).stdout


class Authenticator:
    """Minimal ES256 software passkey with user verification."""

    def __init__(self):
        self.key, self.id, self.count = ec.generate_private_key(ec.SECP256R1()), os.urandom(16), 0

    def data(self, rp, flags):
        self.count += 1
        return hashlib.sha256(rp.encode()).digest() + bytes([flags]) + self.count.to_bytes(4, "big")

    def client_data(self, kind, challenge, origin):
        return json.dumps({"type": kind, "challenge": challenge, "origin": origin, "crossOrigin": False}).encode()

    def create(self, o, origin=ORIGIN, flags=0x45):
        n = self.key.public_key().public_numbers()
        cose = cbor2.dumps({1: 2, 3: -7, -1: 1, -2: n.x.to_bytes(32, "big"), -3: n.y.to_bytes(32, "big")})
        ad = self.data(o["rp"]["id"], flags) + b"\0" * 16 + len(self.id).to_bytes(2, "big") + self.id + cose
        return {"id": b64u(self.id), "rawId": b64u(self.id), "type": "public-key", "clientExtensionResults": {}, "response": {
            "clientDataJSON": b64u(self.client_data("webauthn.create", o["challenge"], origin)),
            "attestationObject": b64u(cbor2.dumps({"fmt": "none", "attStmt": {}, "authData": ad}))}}

    def get(self, o, origin=ORIGIN, flags=0x05):
        cd, ad = self.client_data("webauthn.get", o["challenge"], origin), self.data(o["rpId"], flags)
        sig = self.key.sign(ad + hashlib.sha256(cd).digest(), ec.ECDSA(hashes.SHA256()))
        return {"id": b64u(self.id), "rawId": b64u(self.id), "type": "public-key", "clientExtensionResults": {}, "response": {
            "clientDataJSON": b64u(cd), "authenticatorData": b64u(ad), "signature": b64u(sig), "userHandle": None}}


class Browser(httpx.AsyncClient):
    def __init__(self):
        super().__init__(base_url=BASE, headers={"origin": ORIGIN, "x-forwarded-for": ip()}, timeout=30)

    def new_ip(self):
        self.headers["x-forwarded-for"] = ip()

    def use(self, csrf):
        self.headers["x-csrf-token"] = csrf

    async def passkey_login(self, auth, **k):
        o = (await self.post("/api/auth/passkey/login/options", json={})).json()
        r = await self.post("/api/auth/passkey/login/verify", json={"challenge_id": o["challenge_id"], "credential": auth.get(o["options"], **k)})
        if r.status_code == 200:
            self.use(r.json()["csrf"])
        return r

    def ws(self, **k):
        return connect(f"ws://127.0.0.1:{PORT}/ws/app", origin=k.pop("origin", ORIGIN), additional_headers={"cookie": f"prc={self.cookies.get('prc')}"}, **k)


class FakeAgent:
    def __init__(self, name="pc"):
        self.key, self.name, self.device_id = Ed25519PrivateKey.generate(), name, None
        self.calls, self.acks, self.fail = [], [], None

    def sign(self, m):
        return base64.b64encode(self.key.sign(m.encode())).decode()

    async def start_pair(self, http):
        pub = base64.b64encode(self.key.public_key().public_bytes(Encoding.Raw, PublicFormat.Raw)).decode()
        r = await http.post("/api/agent/pair/start", json={"name": self.name, "platform": "Test", "public_key": pub})
        assert r.status_code == 200, r.text
        self.pairing = r.json()
        return self.pairing

    async def poll(self, http):
        p = self.pairing["pairing_id"]
        r = (await http.post("/api/agent/pair/poll", json={"pairing_id": p, "signature": self.sign(f"prc-pair-v1|{p}")})).json()
        self.device_id = r.get("device_id")
        return r

    async def connect(self, host=f"localhost:{PORT}", sessions=()):
        self.ws = await connect(f"ws://127.0.0.1:{PORT}/ws/agent")
        nonce = json.loads(await self.ws.recv())["nonce"]
        await self.ws.send(json.dumps({"type": "auth", "device_id": self.device_id, "protocol": 1, "signature": self.sign(f"prc-agent-v1|{host}|{self.device_id}|{nonce}")}))
        self.welcome = json.loads(await self.ws.recv())
        await self.send({"type": "hello", "agent_version": "t", "claude_version": "t", "platform": "Test", "projects": [{"path": "/p/demo", "name": "demo"}], "models": [], "sessions": list(sessions)})
        self.task = asyncio.create_task(self.loop())

    async def send(self, m):
        await self.ws.send(json.dumps(m))

    async def loop(self):
        async for raw in self.ws:
            m = json.loads(raw)
            if m["type"] == "ack":
                self.acks.append((m["session_id"], m["seq"]))
            elif m["type"] == "call":
                self.calls.append((m["method"], m["params"]))
                if self.fail:
                    await self.send({"type": "result", "id": m["id"], "ok": False, "error": {"code": "X", "message": self.fail}})
                else:
                    await self.send({"type": "result", "id": m["id"], "ok": True, "result": {"items": []} if m["method"] == "history.list" else None})

    async def event(self, sid, seq, etype, data):
        await self.send({"type": "event", "event": {"session_id": sid, "seq": seq, "at": "2020-01-01T00:00:00Z" if data.pop("old", 0) else time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "type": etype, "data": data}})


async def until(fn, timeout=5):
    end = time.monotonic() + timeout
    while True:
        r = await fn() if inspect.iscoroutinefunction(fn) else fn()
        if r:
            return r
        assert time.monotonic() < end, "timed out"
        await asyncio.sleep(0.05)


@pytest.fixture(scope="session")
def owner(env, server):
    """Enrolled once with a passkey, password and TOTP."""
    async def go():
        import pyotp

        token = cli(env, "create-owner", "owner1").split("#token=")[1].split()[0]
        a = Authenticator()
        async with Browser() as b:
            s = (await b.post("/api/auth/enroll/start", json={"token": token})).json()
            r = await b.post("/api/auth/enroll/finish", json={"token": token, "passkey": {"challenge_id": s["passkey"]["challenge_id"], "credential": a.create(s["passkey"]["options"]), "name": "test"},
                                                              "password": {"password": "correct horse battery", "totp_code": pyotp.TOTP(s["totp"]["secret"]).now()}})
            assert r.status_code == 200, r.text
            again = await b.post("/api/auth/enroll/start", json={"token": token})
            assert again.status_code == 400
        return {"auth": a, "secret": s["totp"]["secret"], "codes": r.json()["recovery_codes"], "password": "correct horse battery"}
    return asyncio.run(go())


@pytest.fixture
async def browser(owner):
    async with Browser() as b:
        assert (await b.passkey_login(owner["auth"])).status_code == 200
        yield b


@pytest.fixture
async def agent(browser):
    a = FakeAgent()
    p = await a.start_pair(browser)
    r = await browser.post(f"/api/pairing/{p['code']}/approve")
    assert r.status_code == 200, r.text
    assert (await a.poll(browser))["status"] == "approved"
    await a.connect()

    async def online():
        return any(d["id"] == a.device_id and d["online"] and d["projects"] for d in (await browser.get("/api/devices")).json())
    await until(online)
    yield a
    await a.ws.close()
