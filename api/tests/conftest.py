"""Shared test fixtures. The database is a temporary file, never the dev database."""

from __future__ import annotations

import os
import tempfile
from pathlib import Path

TMP_DIR = Path(tempfile.mkdtemp(prefix="nexus-api-test-"))
os.environ["NEXUS_ENV"] = "test"
os.environ["NEXUS_DB_PATH"] = str(TMP_DIR / "test.db")
os.environ["NEXUS_COOKIE_SECURE"] = "false"
os.environ["NEXUS_SERVE_SITE"] = "false"
os.environ["NEXUS_ALLOWED_ORIGINS"] = "http://testserver"
os.environ["NEXUS_LOGIN_ATTEMPT_LIMIT"] = "5"
os.environ["NEXUS_LOGIN_WINDOW_MINUTES"] = "15"

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from app.db import connect, init_db  # noqa: E402
from app.main import app  # noqa: E402
from app.security import hash_password, iso, public_id, utcnow  # noqa: E402

OWNER = {
    "email": "chifundo@test.local",
    "password": "OwnerPassword123",
    "name": "Chifundo",
    "role": "owner",
}
DEVELOPER = {
    "email": "denzel@test.local",
    "password": "DenzelPassword123",
    "name": "Denzel",
    "role": "developer",
}

TABLES = (
    "preview_audit_events",
    "previews",
    "registered_servers",
    "view_requests",
    "device_enrollment_tokens",
    "devices",
    "sessions",
    "login_attempts",
    "invites",
    "users",
    "decisions",
    "feedback",
    "handoffs",
    "attachments",
    "messages",
    "conversation_members",
    "conversations",
    "project_device_folders",
    "project_members",
    "projects",
)


def _insert_user(conn, person: dict) -> str:
    user_id = public_id()
    conn.execute(
        "INSERT INTO users (id, email, display_name, role, password_hash, is_active,"
        " created_at) VALUES (?, ?, ?, ?, ?, 1, ?)",
        (
            user_id,
            person["email"],
            person["name"],
            person["role"],
            hash_password(person["password"]),
            iso(utcnow()),
        ),
    )
    return user_id


def _reset_database() -> None:
    conn = connect()
    try:
        for table in TABLES:
            conn.execute(f"DELETE FROM {table}")
        owner_id = _insert_user(conn, OWNER)
        developer_id = _insert_user(conn, DEVELOPER)
        permissions = '{"screenView": "requires_local_approval", "remoteMouse": "not_granted"}'
        for user_id, name in (
            (owner_id, "Chifundo's workstation"),
            (developer_id, "Denzel's workstation"),
        ):
            conn.execute(
                "INSERT INTO devices (id, owner_id, display_name, platform, status,"
                " permissions, created_at) VALUES (?, ?, ?, 'Windows', 'pending', ?, ?)",
                (public_id(), user_id, name, permissions, iso(utcnow())),
            )
        conn.commit()
    finally:
        conn.close()


@pytest.fixture(scope="session", autouse=True)
def _database() -> None:
    init_db()


@pytest.fixture()
def client() -> TestClient:
    with TestClient(app) as test_client:
        _reset_database()
        yield test_client


def csrf_headers(csrf_token: str) -> dict[str, str]:
    return {"X-CSRF-Token": csrf_token}


def login(client: TestClient, person: dict) -> str:
    response = client.post(
        "/api/auth/login",
        json={"email": person["email"], "password": person["password"]},
    )
    assert response.status_code == 200, response.text
    return response.json()["csrfToken"]


def logout(client: TestClient, csrf_token: str) -> None:
    response = client.post("/api/auth/logout", headers=csrf_headers(csrf_token))
    assert response.status_code == 204, response.text


def devices_by_name(client: TestClient) -> dict[str, dict]:
    response = client.get("/api/devices")
    assert response.status_code == 200, response.text
    return {device["displayName"]: device for device in response.json()["devices"]}


def enrollment_device(client: TestClient, csrf_token: str, device_id: str) -> dict:
    response = client.post(
        "/api/devices/enrollment-tokens",
        json={"deviceId": device_id},
        headers=csrf_headers(csrf_token),
    )
    assert response.status_code == 201, response.text
    return response.json()
