import asyncio
import base64
import json
import uuid

import httpx
from websockets.exceptions import ConnectionClosed

from conftest import BASE, Browser, FakeAgent, until


async def start(b, a, **k):
    r = await b.post("/api/sessions", json={"device_id": a.device_id, "project_path": "/p/demo", "prompt": "secret-prompt-77", **k})
    return r


async def test_pairing_rules(browser):
    b, a = browser, FakeAgent()
    p = await a.start_pair(b)
    assert (await a.poll(b))["status"] == "pending"
    async with Browser() as anon:
        assert (await anon.post(f"/api/pairing/{p['code']}/approve")).status_code == 401
        other = FakeAgent()
        other.pairing = p
        r = await anon.post("/api/agent/pair/poll", json={"pairing_id": p["pairing_id"], "signature": other.sign(f"prc-pair-v1|{p['pairing_id']}")})
        assert r.status_code == 404
    assert (await b.get(f"/api/pairing/{p['code'].lower()}")).json()["name"] == "pc"
    assert (await b.post(f"/api/pairing/{p['code']}/reject")).status_code == 200
    assert (await b.post(f"/api/pairing/{p['code']}/approve")).status_code == 404
    assert (await a.poll(b))["status"] == "rejected"


async def test_agent_auth(agent):
    for host, key in (("evil.example", agent.key), (None, FakeAgent().key)):
        f = FakeAgent()
        f.key, f.device_id = key, agent.device_id
        try:
            await f.connect(**({"host": host} if host else {}))
            raise AssertionError("accepted")
        except ConnectionClosed as e:
            assert e.rcvd.code == 4403


async def test_session_flow(browser, agent, env):
    b, a = browser, agent
    assert (await start(b, a, permission_mode="bypassPermissions")).status_code == 422
    bad = {"media_type": "image/png", "data": base64.b64encode(b"<svg onload=x>").decode()}
    assert (await start(b, a, images=[bad])).status_code == 422
    s = (await start(b, a)).json()
    sid = s["id"]
    assert a.calls[-1][0] == "session.start" and a.calls[-1][1]["session_id"] == sid
    async with b.ws() as ws:
        await ws.recv()
        await a.event(sid, 1, "user_message", {"text": "secret-prompt-77", "image_count": 0, "origin": "app"})
        await until(lambda: (sid, 1) in a.acks)
        await ws.send(json.dumps({"type": "subscribe", "session_id": sid, "after_seq": 0}))
        got = []

        async def pump():
            async for raw in ws:
                got.append(json.loads(raw))
        t = asyncio.create_task(pump())
        await until(lambda: any(m["type"] == "event" and m["event"]["seq"] == 1 for m in got))
        await a.send({"type": "delta", "session_id": sid, "message_id": "m#0", "kind": "text", "text": "ho"})
        await a.event(sid, 2, "permission_request", {"request_id": "r1", "kind": "permission", "tool_name": "Bash", "input": {"command": "ls"}, "title": "", "description": "", "can_always": False})
        await until(lambda: any(m["type"] == "notification" and m["notification"]["kind"] == "needs_input" for m in got))
        assert any(m["type"] == "delta" and m["text"] == "ho" for m in got)
        d = (await b.get(f"/api/sessions/{sid}")).json()
        assert d["pending_count"] == 1 and d["pending"][0]["data"]["input"]["command"] == "ls"
        assert (await b.post(f"/api/sessions/{sid}/respond", json={"request_id": "nope", "behavior": "allow"})).status_code == 409
        assert (await b.post(f"/api/sessions/{sid}/respond", json={"request_id": "r1", "behavior": "allow"})).status_code == 200
        assert a.calls[-1][0] == "session.respond" and a.calls[-1][1]["behavior"] == "allow"
        await a.event(sid, 3, "permission_resolved", {"request_id": "r1", "behavior": "allow", "always": False, "by": "app"})
        await a.event(sid, 3, "permission_resolved", {"request_id": "r1", "behavior": "allow", "always": False, "by": "app"})  # duplicate
        await a.event(sid, 4, "turn_end", {"subtype": "success", "is_error": False, "duration_ms": 1, "cost_usd": 0, "result": None})
        await until(lambda: any(m["type"] == "notification" and m["notification"]["kind"] == "finished" for m in got))
        t.cancel()
    ev = (await b.get(f"/api/sessions/{sid}/events?limit=2")).json()
    assert [e["seq"] for e in ev["events"]] == [3, 4] and ev["has_more"]
    ev = (await b.get(f"/api/sessions/{sid}/events?before=3")).json()
    assert [e["seq"] for e in ev["events"]] == [1, 2] and not ev["has_more"]
    import asyncpg

    c = await asyncpg.connect(env["PRC_DATABASE_URL"].replace("+asyncpg", ""))
    blob = b"".join(r["data"] for r in await c.fetch("select data from events")) + b"".join(r["title"] for r in await c.fetch("select title from sessions"))
    audit = " ".join(r["detail"] for r in await c.fetch("select detail from audit"))
    await c.close()
    assert b"secret-prompt-77" not in blob and "secret-prompt-77" not in audit
    actions = {x["action"] for x in (await b.get("/api/audit?limit=200")).json()}
    assert {"session.start", "session.respond", "device.paired", "device.connected"} <= actions


async def test_agent_refusal_removes_session(browser, agent):
    agent.fail = "Directorio no autorizado"
    r = await start(browser, agent)
    assert r.status_code == 409 and "Directorio" in r.json()["error"]["message"]
    assert (await browser.get(f"/api/sessions?device_id={agent.device_id}")).json() == []


async def test_offline_and_replay(browser, agent):
    sid = (await start(browser, agent)).json()["id"]
    await agent.event(sid, 1, "assistant_text", {"message_id": "a", "text": "x"})
    await until(lambda: (sid, 1) in agent.acks)
    await agent.ws.close()

    async def offline():
        return (await browser.get(f"/api/sessions/{sid}")).json()["state"] == "offline"
    await until(offline)
    assert (await browser.post(f"/api/sessions/{sid}/message", json={"text": "hola"})).json()["error"]["code"] == "device_offline"
    row = {"id": sid, "project_path": "/p/demo", "title": "t", "source": "managed", "state": "idle", "model": None, "permission_mode": "default", "cost_usd": 0}
    await agent.connect(sessions=[row])
    assert agent.welcome["acked"][sid] == 1
    await agent.event(sid, 2, "assistant_text", {"message_id": "b", "text": "y"})
    await until(lambda: (sid, 2) in agent.acks)
    assert (await browser.get(f"/api/sessions/{sid}")).json()["state"] == "idle"
    await agent.ws.close()
    await agent.connect(sessions=[])  # the agent lost it: it must not look alive

    async def ended():
        return (await browser.get(f"/api/sessions/{sid}")).json()["state"] == "ended"
    await until(ended)


async def test_device_isolation(browser, agent):
    sid = (await start(browser, agent)).json()["id"]
    browser.new_ip()
    other = FakeAgent("otra")
    p = await other.start_pair(browser)
    await browser.post(f"/api/pairing/{p['code']}/approve")
    await other.poll(browser)
    await other.connect()
    await other.event(sid, 1, "assistant_text", {"message_id": "a", "text": "forged"})
    await other.send({"type": "session", "session": {"id": sid, "project_path": "/x", "title": "forged", "source": "managed", "state": "ended", "permission_mode": "default"}})
    await until(lambda: (sid, 1) in other.acks)
    await asyncio.sleep(0.3)
    s = (await browser.get(f"/api/sessions/{sid}")).json()
    assert s["title"] != "forged" and s["last_seq"] == 0 and s["device_id"] == agent.device_id
    await other.ws.close()


async def test_revocation_is_immediate(browser, agent):
    sid = (await start(browser, agent)).json()["id"]
    assert (await browser.delete(f"/api/devices/{agent.device_id}")).status_code == 200
    await asyncio.wait_for(agent.ws.wait_closed(), 3)
    assert agent.ws.close_code == 4403
    assert (await browser.get(f"/api/sessions/{sid}")).status_code == 404
    try:
        await agent.connect()
        raise AssertionError("revoked device reconnected")
    except ConnectionClosed as e:
        assert e.rcvd.code == 4403


async def test_malformed_agent_messages_do_not_break_the_link(browser, agent):
    for m in ({"type": "event"}, {"type": "session", "session": {"id": "x"}}, {"type": "delta"}, {"type": "event", "event": {"session_id": str(uuid.uuid4()), "seq": 1, "type": "evil", "data": {}}}, {"type": "??"}):
        await agent.send(m)
    assert (await browser.get(f"/api/devices/{agent.device_id}/history")).json() == []


async def test_push_endpoint_allowlist(browser):
    for url, ok in (("https://fcm.googleapis.com/fcm/send/x", 200), ("http://fcm.googleapis.com/x", 400), ("https://127.0.0.1/x", 400), ("https://fcm.googleapis.com.evil.example/x", 400),
                    ("https://postgres:5432/", 400), ("https://fcm.googleapis.com@evil.example/", 400)):
        r = await browser.post("/api/push/subscriptions", json={"subscription": {"endpoint": url, "keys": {"p256dh": "a", "auth": "b"}}})
        assert r.status_code == ok, url


def test_health(server):
    assert httpx.get(BASE + "/api/health").json() == {"status": "ok"}
