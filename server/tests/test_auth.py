import asyncio
import json
import subprocess
import time

import pyotp
from websockets.exceptions import ConnectionClosed, InvalidStatus

from conftest import BASE, ORIGIN, Authenticator, Browser


async def test_everything_needs_login(server):
    async with Browser() as b:
        for path in ("/api/devices", "/api/sessions", "/api/audit", "/api/notifications", "/api/security/logins", "/api/push/key", "/api/pairing/ABCD2345"):
            assert (await b.get(path)).status_code == 401, path
        for path in ("/docs", "/openapi.json", "/redoc"):
            assert (await b.get(path)).status_code == 404
        async with b.ws() as ws:
            try:
                await ws.recv()
                raise AssertionError("socket stayed open")
            except ConnectionClosed as e:
                assert e.rcvd.code == 4401


async def test_origin_and_csrf(browser, owner):
    b = browser
    assert (await b.post("/api/notifications/read", json={"ids": "all"})).status_code == 200
    assert (await b.post("/api/notifications/read", json={"ids": "all"}, headers={"x-csrf-token": "bad"})).status_code == 403
    assert (await b.post("/api/notifications/read", json={"ids": "all"}, headers={"origin": "https://evil.example"})).status_code == 403
    assert (await b.post("/api/auth/password/login", json={"username": "owner1", "password": "x", "code": "1"}, headers={"origin": "https://evil.example"})).status_code == 403
    try:
        async with b.ws(origin="https://evil.example"):
            raise AssertionError("cross-origin socket accepted")
    except InvalidStatus as e:
        assert e.response.status_code == 403


async def test_cookie_flags(owner):
    async with Browser() as b:
        r = await b.passkey_login(owner["auth"])
        c = r.headers["set-cookie"].lower()
        assert "httponly" in c and "samesite=strict" in c and "path=/" in c and "domain" not in c


async def test_passkey_rejections(owner):
    async with Browser() as b:
        assert (await b.passkey_login(Authenticator())).status_code == 401
        assert (await b.passkey_login(owner["auth"], origin="https://evil.example")).status_code == 401
        assert (await b.passkey_login(owner["auth"], flags=0x01)).status_code == 401  # no user verification
        o = (await b.post("/api/auth/passkey/login/options", json={})).json()
        body = {"challenge_id": o["challenge_id"], "credential": owner["auth"].get(o["options"])}
        assert (await b.post("/api/auth/passkey/login/verify", json=body)).status_code == 200
        assert (await b.post("/api/auth/passkey/login/verify", json=body)).status_code == 400  # replay


async def test_password_totp_and_recovery(owner):
    async def login(password, code):
        async with Browser() as b:
            return (await b.post("/api/auth/password/login", json={"username": "Owner1", "password": password, "code": code})).status_code
    t = pyotp.TOTP(owner["secret"])
    code = t.at(int(time.time()) + 30)  # the current step was used while enrolling
    assert await login("wrong", code) == 401
    assert await login(owner["password"], "000000") == 401
    assert await login(owner["password"], "") == 401
    assert await login(owner["password"], code) == 200
    assert await login(owner["password"], code) == 401  # replay
    assert await login(owner["password"], owner["codes"][0]) == 200
    assert await login(owner["password"], owner["codes"][0]) == 401


async def test_login_rate_limit(server):
    async with Browser() as b:
        codes = [(await b.post("/api/auth/password/login", json={"username": f"u{i}", "password": "x", "code": "1"})).status_code for i in range(11)]
        assert codes[:10] == [401] * 10 and codes[10] == 429


async def test_reauth_needed_after_ten_minutes(browser, owner, env):
    import asyncpg

    c = await asyncpg.connect(env["PRC_DATABASE_URL"].replace("+asyncpg", ""))
    await c.execute("update logins set auth_at = now() - interval '11 minutes'")
    r = await browser.post("/api/security/recovery-codes")
    assert r.status_code == 403 and r.json()["error"]["code"] == "reauth_required"
    async with browser.ws() as ws:
        assert json.loads(await ws.recv())["type"] == "ready"
        n = await c.fetchval("select count(*) from logins")
        assert (await browser.passkey_login(owner["auth"])).status_code == 200
        assert await c.fetchval("select count(*) from logins") == n  # same login, refreshed
        try:  # a socket opened with the old cookie (maybe a stolen one) ends, and the app reconnects
            await asyncio.wait_for(ws.recv(), 3)
            raise AssertionError("open")
        except ConnectionClosed as e:
            assert e.rcvd.code == 1012
    async with browser.ws() as ws:
        assert json.loads(await ws.recv())["type"] == "ready"
    owner["codes"] = (await browser.post("/api/security/recovery-codes")).json()["recovery_codes"]
    await c.close()


async def test_logout_closes_socket(owner):
    async with Browser() as b:
        await b.passkey_login(owner["auth"])
        async with b.ws() as ws:
            await ws.recv()
            assert (await b.post("/api/auth/logout")).status_code == 200
            try:
                await asyncio.wait_for(ws.recv(), 3)
                raise AssertionError("open")
            except ConnectionClosed as e:
                assert e.rcvd.code == 4401
        assert (await b.get("/api/devices")).status_code == 401


async def test_secrets_not_in_clear(env, owner, server):
    out = subprocess.run(["podman", "exec", "prc-test-pg", "pg_dump", "-U", "postgres", "--inserts", env["db"]], capture_output=True, text=True)
    if out.returncode == 0:
        assert owner["secret"] not in out.stdout and owner["password"] not in out.stdout
    server.flush()
    log = open(server.name).read()
    assert owner["password"] not in log and owner["secret"] not in log
