"""Migration compatibility: additive, idempotent and data-preserving."""

from __future__ import annotations

import sqlite3
from pathlib import Path

from app import db as app_db


def test_init_db_upgrades_pre_hub_database_without_losing_rows(tmp_path, monkeypatch):
    db_path = tmp_path / "legacy.db"
    conn = sqlite3.connect(db_path)
    conn.executescript(
        """
        CREATE TABLE users (
          id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE,
          display_name TEXT NOT NULL, role TEXT NOT NULL,
          password_hash TEXT NOT NULL, is_active INTEGER NOT NULL DEFAULT 1,
          created_at TEXT NOT NULL, last_login_at TEXT
        );
        CREATE TABLE projects (
          id TEXT PRIMARY KEY, name TEXT NOT NULL, vision TEXT NOT NULL,
          description TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE TABLE conversations (
          id TEXT PRIMARY KEY, title TEXT NOT NULL,
          visibility TEXT NOT NULL, created_by TEXT NOT NULL,
          created_at TEXT NOT NULL, updated_at TEXT NOT NULL
        );
        CREATE TABLE registered_servers (
          id TEXT PRIMARY KEY, device_id TEXT NOT NULL,
          project_name TEXT NOT NULL, port INTEGER NOT NULL,
          start_path TEXT, created_at TEXT NOT NULL
        );
        INSERT INTO users (id, email, display_name, role, password_hash, created_at)
          VALUES ('u1', 'a@test.local', 'Alice', 'owner', 'hash', '2026-01-01T00:00:00');
        INSERT INTO projects (id, name, vision, created_at, updated_at)
          VALUES ('p1', 'Legacy project', 'Old vision', '2026-01-01T00:00:00', '2026-01-01T00:00:00');
        INSERT INTO conversations (id, title, visibility, created_by, created_at, updated_at)
          VALUES ('c1', 'Legacy chat', 'private', 'u1', '2026-01-01T00:00:00', '2026-01-01T00:00:00');
        """
    )
    conn.commit()
    conn.close()

    monkeypatch.setattr(
        app_db,
        "get_settings",
        lambda: type("S", (), {"db_path": db_path})(),
    )
    app_db.init_db()
    app_db.init_db()  # idempotent

    conn = sqlite3.connect(db_path)
    conn.row_factory = sqlite3.Row
    try:
        project_cols = [row[1] for row in conn.execute("PRAGMA table_info(projects)")]
        conversation_cols = [row[1] for row in conn.execute("PRAGMA table_info(conversations)")]
        message_cols = [row[1] for row in conn.execute("PRAGMA table_info(messages)")]
        server_cols = [row[1] for row in conn.execute("PRAGMA table_info(registered_servers)")]
        assert "status" in project_cols
        assert "project_id" in conversation_cols
        assert "parent_id" in message_cols
        assert "project_id" in server_cols

        project = conn.execute("SELECT * FROM projects WHERE id = 'p1'").fetchone()
        assert project["name"] == "Legacy project"
        assert project["status"] == "active"

        conversation = conn.execute("SELECT * FROM conversations WHERE id = 'c1'").fetchone()
        assert conversation["title"] == "Legacy chat"
        assert conversation["project_id"] is None

        user = conn.execute("SELECT * FROM users WHERE id = 'u1'").fetchone()
        assert user["email"] == "a@test.local"

        # New hub tables exist after the upgrade.
        tables = {row[0] for row in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        for table in ("attachments", "handoffs", "feedback", "decisions", "messages"):
            assert table in tables
    finally:
        conn.close()

    # The check used a copy; the real database file is not touched here.
    assert Path(db_path).exists()
