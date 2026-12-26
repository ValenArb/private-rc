"""Regressions from the security review."""
import asyncio
import json

from websockets.asyncio.client import connect
from websockets.exceptions import ConnectionClosed

from conftest import PORT, Browser, FakeAgent, cli


def v6(i, net="2001:db8:1:2"):
    return f"{net}:{i:x}:1:1:1"


async def test_large_bodies_need_a_login(server, browser):
    async with Browser() as b:
        big = json.dumps({"prompt": "x" * 200_000})
        r = await b.post("/api/sessions", content=big, headers={"content-type": "application/json"})
        assert r.status_code == 401 and r.elapsed.total_seconds() < 1
        assert (await b.post("/api/auth/password/login", content=big, headers={"content-type": "application/json"})).status_code == 401
        async def chunks():
            yield b"{}"
        assert (await b.post("/api/auth/password/login", content=chunks())).status_code == 411
    r = await browser.post("/api/sessions", content=big, headers={"content-type": "application/json"})
    assert r.status_code == 422  # reaches validation


async def test_oversized_agent_handshake(server):
    async with connect(f"ws://127.0.0.1:{PORT}/ws/agent") as ws:
        await ws.recv()
        await ws.send(json.dumps({"device_id": "x" * 100_000}))
        try:
            await ws.recv()
            raise AssertionError("accepted")
        except ConnectionClosed as e:
            assert e.rcvd.code == 4400


async def test_one_ipv6_network_is_one_client(owner):
    async with Browser() as b:
        codes = []
        for i in range(12):
            b.headers["x-forwarded-for"] = v6(i)
            codes.append((await b.post("/api/auth/password/login", json={"username": "owner1", "password": "x", "code": "1"})).status_code)
        assert codes[-2:] == [429, 429]
        # The owner, elsewhere, is not affected.
        b.new_ip()
        assert (await b.post("/api/auth/password/login", json={"username": "owner1", "password": owner["password"], "code": owner["codes"][5]})).status_code == 200


async def test_strangers_cannot_exhaust_passkey_challenges(owner):
    async with Browser() as b:
        for n in range(45):
            b.headers["x-forwarded-for"] = f"10.9.{n}.1"
            await asyncio.gather(*(b.post("/api/auth/passkey/login/options", json={}) for _ in range(25)))
        b.new_ip()
        assert (await b.passkey_login(owner["auth"])).status_code == 200


async def test_challenge_cannot_change_purpose_or_be_forged(browser, owner):
    o = (await browser.post("/api/security/passkeys/options")).json()
    for cid in (o["challenge_id"], o["challenge_id"][:-1] + "x", "a.b", "", "..", "00.9999999999.", "é"):
        r = await browser.post("/api/auth/passkey/login/verify", json={"challenge_id": cid, "credential": {}})
        assert r.status_code == 400, cid


async def test_pairing_requests_from_strangers_do_not_block_the_owner(browser):
    async with Browser() as s:
        for n in range(6):
            s.headers["x-forwarded-for"] = f"10.8.{n}.1"
            for _ in range(5):
                await FakeAgent().start_pair(s)
    await FakeAgent().start_pair(browser)


async def test_reset_from_the_server_ends_open_sockets(env, owner):
    async with Browser() as b:
        await b.passkey_login(owner["auth"])
        async with b.ws() as ws:
            await ws.recv()
            import asyncpg

            c = await asyncpg.connect(env["PRC_DATABASE_URL"].replace("+asyncpg", ""))
            await c.execute("delete from logins")
            await c.close()
            try:
                await asyncio.wait_for(ws.recv(), 25)  # the client never pings
                raise AssertionError("open")
            except ConnectionClosed as e:
                assert e.rcvd.code == 4401


async def test_control_characters_in_names(browser):
    a = FakeAgent("bad\0name")
    try:
        await a.start_pair(browser)
        raise AssertionError("accepted")
    except AssertionError as e:
        assert "422" in str(e) or "inv" in str(e)
