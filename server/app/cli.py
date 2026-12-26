"""Server administration. Run inside the container: `python -m app.cli --help`."""
import argparse
import asyncio
import base64
import os
import re
import secrets
import sys
from datetime import timedelta


def genkeys() -> None:
    from cryptography.hazmat.primitives import serialization as ser
    from cryptography.hazmat.primitives.asymmetric import ec

    k = ec.generate_private_key(ec.SECP256R1())
    b64 = lambda b: base64.urlsafe_b64encode(b).rstrip(b"=").decode()
    print("PRC_DATA_KEYS=" + base64.b64encode(os.urandom(32)).decode())
    print("PRC_VAPID_PRIVATE_KEY=" + b64(k.private_numbers().private_value.to_bytes(32, "big")))
    print("PRC_VAPID_PUBLIC_KEY=" + b64(k.public_key().public_bytes(ser.Encoding.X962, ser.PublicFormat.UncompressedPoint)))
    print("POSTGRES_PASSWORD=" + secrets.token_urlsafe(32))


async def enroll(username: str, create: bool, reset: bool) -> int:
    from sqlalchemy import delete, func, select

    from .config import get_settings
    from .models import Audit, Db, Login, Passkey, RecoveryCode, User, now
    from .security import sha

    username = username.lower()
    if not re.fullmatch(r"[a-z0-9._-]{2,64}", username):
        print("Username: 2 to 64 characters, letters, digits, dot, dash or underscore.", file=sys.stderr)
        return 1
    async with Db() as db:
        user = await db.scalar(select(User).where(User.username == username))
        if create:
            if user or await db.scalar(select(func.count()).select_from(User)):
                print("The owner already exists. Use `recover`.", file=sys.stderr)
                return 1
            user = User(username=username)
            db.add(user)
            await db.flush()
        elif not user:
            print("No such user.", file=sys.stderr)
            return 1
        if reset:
            for t in (Login, Passkey, RecoveryCode):
                await db.execute(delete(t).where(t.user_id == user.id))
            user.password_hash = user.totp_secret = None
        token = secrets.token_urlsafe(32)
        user.enroll_hash, user.enroll_expires = sha(token), now() + timedelta(minutes=30)
        db.add(Audit(user_id=user.id, action="enroll.link_created", detail={"reset": reset}))
        await db.commit()
    print(f"Open this link within 30 minutes. It works once:\n\n{get_settings().origin}/enroll#token={token}\n")
    return 0


async def after_restore(remove: str | None) -> int:
    """A backup also brings back access that was revoked after it was made."""
    from sqlalchemy import delete, select

    from sqlalchemy.orm import load_only

    from .models import Db, Device, Login, Pairing, Passkey, RecoveryCode, iso
    from .routes.devices import fingerprint

    async with Db() as db:
        if remove is None:  # first of all, so it holds even if something below fails
            for t in (Login, RecoveryCode, Pairing):
                await db.execute(delete(t))
            await db.commit()
        items = [("Computadora", d, f"{d.name} · vinculada {iso(d.created_at)} · {fingerprint(d.public_key)}") for d in await db.scalars(select(Device).options(load_only(Device.name, Device.created_at, Device.public_key)).order_by(Device.created_at, Device.id))]
        items += [("Passkey", p, f"{p.name} · creada {iso(p.created_at)}") for p in await db.scalars(select(Passkey).order_by(Passkey.created_at, Passkey.id))]
        if remove is not None:
            for i in {int(x) for x in remove.split() if x.isdigit()}:
                if 1 <= i <= len(items):
                    await db.delete(items[i - 1][1])
                    print(f"Quitado: {items[i - 1][2]}")
            await db.commit()
            return 0
        print("Se cerraron todas las sesiones y se anularon los códigos de recuperación del backup.\nAccesos restaurados:")
        for i, (kind, _, text) in enumerate(items, 1):
            print(f"  {i}. {kind}: {text}")
    return 0


async def reencrypt() -> int:
    """Rewrite every encrypted value with the first key, so older keys can be removed from PRC_DATA_KEYS."""
    from sqlalchemy import select, update

    from .crypto import Encrypted
    from .models import Base, Db

    total = 0
    async with Db() as db:
        for table in Base.metadata.sorted_tables:
            cols = [c for c in table.columns if isinstance(c.type, Encrypted)]
            keys = list(table.primary_key.columns)
            if not cols:
                continue
            last = None
            while True:
                q = select(*keys, *cols).order_by(*keys).limit(500)
                if last is not None:
                    from sqlalchemy import tuple_

                    q = q.where(tuple_(*keys) > tuple_(*last))
                rows = (await db.execute(q)).all()
                if not rows:
                    break
                for r in rows:
                    where = [k == r[i] for i, k in enumerate(keys)]
                    await db.execute(update(table).where(*where).values({c: r[len(keys) + i] for i, c in enumerate(cols)}))
                total += len(rows)
                last = rows[-1][:len(keys)]
                await db.commit()
    print(f"Re-encrypted {total} rows.")
    return 0


def main() -> int:
    p = argparse.ArgumentParser(prog="app.cli")
    sub = p.add_subparsers(dest="cmd", required=True)
    sub.add_parser("genkeys", help="print new secrets for .env")
    sub.add_parser("create-owner", help="create the only user and print its enrolment link").add_argument("username")
    r = sub.add_parser("recover", help="print a new enrolment link for the owner")
    r.add_argument("username")
    r.add_argument("--reset", action="store_true", help="also remove current passkeys, password and logins")
    sub.add_parser("reencrypt", help="rewrite all encrypted data with the first key (stop the server first)")
    sub.add_parser("after-restore", help="drop access that a restored backup brought back").add_argument("--remove", help="numbers of the listed items to revoke")
    a = p.parse_args()
    if a.cmd == "genkeys":
        genkeys()
        return 0
    if a.cmd == "after-restore":
        return asyncio.run(after_restore(a.remove))
    if a.cmd == "reencrypt":
        return asyncio.run(reencrypt())
    return asyncio.run(enroll(a.username, a.cmd == "create-owner", getattr(a, "reset", False)))


if __name__ == "__main__":
    sys.exit(main())
