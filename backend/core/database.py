from __future__ import annotations

import sqlite3
from collections.abc import Iterator
from contextlib import closing, contextmanager

from backend.core import paths


@contextmanager
def getDb() -> Iterator[sqlite3.Connection]:
    paths.DATA_DIR.mkdir(parents=True, exist_ok=True)
    # SQLite's context manager commits or rolls back but leaves the connection open.
    with closing(sqlite3.connect(paths.DB_PATH)) as conn, conn:
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys = ON")
        yield conn


def nextMessageOrder(conn: sqlite3.Connection, chat_id: str) -> int:
    row = conn.execute(
        """
        SELECT COALESCE(MAX(message_order), -1) + 1 AS next_order
        FROM messages
        WHERE chat_id = ?
        """,
        (chat_id,),
    ).fetchone()
    return int(row["next_order"])


def messageOrderClause() -> str:
    return "message_order ASC, created_at ASC, rowid ASC"
