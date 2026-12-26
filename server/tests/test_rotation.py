import base64
import subprocess
import sys
import uuid

import asyncpg

NEW, OLD = (base64.b64encode(c * 32).decode() for c in (b"n", b"k"))


async def test_old_key_can_be_retired(env):
    c = await asyncpg.connect(env["PRC_DATABASE_URL"].replace("+asyncpg", ""))
    run = lambda keys, code: subprocess.run([sys.executable, "-c", code], env={**env, "PRC_DATA_KEYS": keys}, capture_output=True, text=True)
    name = "rot" + uuid.uuid4().hex[:6]
    write = f"""
import asyncio
from app.models import *
async def go():
    async with Db() as db:
        u = User(username='{name}', totp_secret='S3CRET'); db.add(u); await db.flush()
        d = Device(user_id=u.id, name='x', platform='x', public_key='{name}'.encode()); db.add(d); await db.flush()
        s = Session(device_id=d.id, project_path='/p', pending={{}}); db.add(s); await db.flush()
        for i in range(1201): db.add(Event(session_id=s.id, seq=i, at=now(), type='notice', data={{'n': i}}))
        await db.commit()
asyncio.run(go())"""
    read = f"""
import asyncio
from sqlalchemy import select
from app.models import *
async def go():
    async with Db() as db:
        u = await db.scalar(select(User).where(User.username == '{name}'))
        ev = list(await db.scalars(select(Event).join(Session).join(Device).where(Device.user_id == u.id)))
        print(u.totp_secret, len(ev), sum(e.data['n'] for e in ev))
asyncio.run(go())"""
    assert run(OLD, write).returncode == 0
    r = subprocess.run([sys.executable, "-m", "app.cli", "reencrypt"], env={**env, "PRC_DATA_KEYS": f"{NEW},{OLD}"}, capture_output=True, text=True)
    assert r.returncode == 0, r.stderr
    assert run(NEW, read).stdout.split() == ["S3CRET", "1201", str(sum(range(1201)))]
    assert run(OLD, read).returncode != 0
    await c.execute("delete from users where username=$1", name)
    await c.close()
    # Leave the shared test database readable for other tests.
    subprocess.run([sys.executable, "-m", "app.cli", "reencrypt"], env={**env, "PRC_DATA_KEYS": f"{OLD},{NEW}"}, check=True, capture_output=True)
