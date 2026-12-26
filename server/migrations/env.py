import asyncio

from alembic import context

from app.crypto import Encrypted
from app.models import Base, engine


def render(kind, obj, _):
    # Migrations stay independent of application code: ciphertext is plain bytes to the database.
    return "sa.LargeBinary()" if kind == "type" and isinstance(obj, Encrypted) else False


def run(conn):
    context.configure(connection=conn, target_metadata=Base.metadata, compare_type=True, render_item=render)
    with context.begin_transaction():
        context.run_migrations()


async def main():
    async with engine.connect() as conn:
        await conn.run_sync(run)
        await conn.commit()
    await engine.dispose()


asyncio.run(main())
