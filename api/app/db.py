"""SQLite access. One short-lived connection per request, no ORM."""

from __future__ import annotations

import sqlite3
from pathlib import Path
from typing import Iterator

from .config import get_settings

SCHEMA_PATH = Path(__file__).with_name("schema.sql")


def connect() -> sqlite3.Connection:
    settings = get_settings()
    settings.db_path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(settings.db_path, timeout=15, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    conn.execute("PRAGMA journal_mode = WAL")
    conn.execute("PRAGMA busy_timeout = 5000")
    return conn


def init_db() -> None:
    conn = connect()
    try:
        conn.executescript(SCHEMA_PATH.read_text(encoding="utf-8"))
        # Additive migration for databases created before conversations had a
        # project link. CREATE TABLE IF NOT EXISTS will not alter existing rows.
        columns = [row[1] for row in conn.execute("PRAGMA table_info(conversations)")]
        if "project_id" not in columns:
            conn.execute(
                "ALTER TABLE conversations ADD COLUMN project_id TEXT"
                " REFERENCES projects(id) ON DELETE SET NULL"
            )
        # Additive migration: projects created before status existed default to
        # 'active'. No existing row is changed.
        project_columns = [
            row[1] for row in conn.execute("PRAGMA table_info(projects)")
        ]
        if "status" not in project_columns:
            conn.execute(
                "ALTER TABLE projects ADD COLUMN status TEXT NOT NULL DEFAULT 'active'"
            )
        # Additive migration: reply support on messages. Old rows keep NULL.
        message_columns = [
            row[1] for row in conn.execute("PRAGMA table_info(messages)")
        ]
        if "parent_id" not in message_columns:
            conn.execute(
                "ALTER TABLE messages ADD COLUMN parent_id TEXT"
                " REFERENCES messages(id) ON DELETE SET NULL"
            )
        # Additive migration: optional project link on registered_servers so
        # Live Previews respect project membership. Old rows keep NULL.
        server_columns = [
            row[1] for row in conn.execute("PRAGMA table_info(registered_servers)")
        ]
        if "project_id" not in server_columns:
            conn.execute(
                "ALTER TABLE registered_servers ADD COLUMN project_id TEXT"
                " REFERENCES projects(id) ON DELETE SET NULL"
            )
        conn.commit()
    finally:
        conn.close()


def get_db() -> Iterator[sqlite3.Connection]:
    conn = connect()
    try:
        yield conn
    finally:
        conn.close()
