"""Local state: sessions, and the outbox of events the server has not confirmed yet."""
import json
import sqlite3
import time
from datetime import datetime, timezone
from pathlib import Path

SCHEMA = """
create table if not exists sessions(id text primary key, project_path text, title text, source text, state text, model text,
  permission_mode text, cost_usd real default 0, seq integer default 0, mirrored text default '');
create table if not exists outbox(id integer primary key autoincrement, session_id text, seq integer, body text);
create table if not exists links(session_id text primary key, cwd text, at real);
create table if not exists kv(k text primary key, v text);
"""
COLS = ("id", "project_path", "title", "source", "state", "model", "permission_mode", "cost_usd")


def utcnow() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def clean(text: str) -> str:
    """Lone surrogates come from invalid file names or output, and cannot be stored or sent."""
    return text.encode("utf-8", "replace").decode()


class Store:
    def __init__(self, path: Path):
        self.db = sqlite3.connect(path, isolation_level=None, timeout=10)
        self.db.row_factory = sqlite3.Row
        self.db.execute("pragma journal_mode=wal")
        self.db.executescript(SCHEMA)
        if path.exists():
            path.chmod(0o600)

    def session(self, sid: str) -> dict | None:
        r = self.db.execute("select * from sessions where id=?", (sid,)).fetchone()
        return dict(r) if r else None

    def sessions(self, live_only: bool = True) -> list[dict]:
        q = "select * from sessions" + (" where state not in ('ended','error')" if live_only else "")
        return [dict(r) for r in self.db.execute(q)]

    def upsert(self, sid: str, **f) -> dict:
        self.db.execute("insert or ignore into sessions(id,project_path,title,source,state,permission_mode) values(?,'','','managed','idle','default')", (sid,))
        f = {k: clean(v) if isinstance(v, str) else v for k, v in f.items()}
        if f:
            self.db.execute(f"update sessions set {','.join(k + '=?' for k in f)} where id=?", (*f.values(), sid))
        return self.session(sid)

    @staticmethod
    def public(s: dict) -> dict:
        return {k: s[k] for k in COLS}

    def add_event(self, sid: str, etype: str, data: dict) -> dict:
        self.db.execute("begin immediate")
        try:
            seq = self.db.execute("update sessions set seq=seq+1 where id=? returning seq", (sid,)).fetchone()[0]
            ev = {"session_id": sid, "seq": seq, "at": utcnow(), "type": etype, "data": data}
            body = clean(json.dumps(ev, ensure_ascii=False))
            ev = json.loads(body)
            self.db.execute("insert into outbox(session_id,seq,body) values(?,?,?)", (sid, seq, body))
            self.db.execute("commit")
        except BaseException:
            self.db.execute("rollback")
            raise
        return ev

    def ack(self, sid: str, seq: int) -> None:
        self.db.execute("delete from outbox where session_id=? and seq<=?", (sid, seq))

    def sync_acked(self, acked: dict[str, int]) -> None:
        """Never reuse a sequence number the server already holds, even if the local file was lost."""
        for sid, seq in acked.items():
            self.ack(sid, seq)
            self.db.execute("update sessions set seq=max(seq,?) where id=?", (seq, sid))

    def pending(self) -> list[dict]:
        return [json.loads(r[0]) for r in self.db.execute("select body from outbox order by id")]

    def link(self, sid: str, cwd: str) -> None:
        self.db.execute("insert or replace into links values(?,?,?)", (sid, cwd, time.time()))

    def take_links(self) -> list[dict]:
        rows = [dict(r) for r in self.db.execute("select * from links")]
        self.db.execute("delete from links")
        return rows

    def get(self, k: str, default=None):
        r = self.db.execute("select v from kv where k=?", (k,)).fetchone()
        return json.loads(r[0]) if r else default

    def set(self, k: str, v) -> None:
        self.db.execute("insert or replace into kv values(?,?)", (k, json.dumps(v)))
