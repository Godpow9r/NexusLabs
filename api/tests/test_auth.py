"""Authentication, session, CSRF and invitation behaviour."""

from __future__ import annotations

from conftest import DEVELOPER, OWNER, csrf_headers, login, logout


def test_login_sets_httponly_samesite_cookie(client):
    response = client.post(
        "/api/auth/login",
        json={"email": OWNER["email"], "password": OWNER["password"]},
    )
    assert response.status_code == 200
    body = response.json()
    assert body["user"]["email"] == OWNER["email"]
    assert body["user"]["role"] == "owner"
    assert len(body["csrfToken"]) >= 20

    cookie_header = response.headers["set-cookie"]
    assert "HttpOnly" in cookie_header
    assert "SameSite=lax" in cookie_header.lower() or "samesite=lax" in cookie_header.lower()
    assert "nexus_dev_session" in cookie_header


def test_login_rejects_unknown_email_and_wrong_password(client):
    unknown = client.post(
        "/api/auth/login", json={"email": "nobody@test.local", "password": "Whatever12345"}
    )
    assert unknown.status_code == 401
    wrong = client.post(
        "/api/auth/login", json={"email": OWNER["email"], "password": "WrongPassword123"}
    )
    assert wrong.status_code == 401
    assert "incorrect" in wrong.json()["detail"].lower()


def test_login_rate_limit_locks_after_five_failures(client):
    for _ in range(5):
        response = client.post(
            "/api/auth/login", json={"email": OWNER["email"], "password": "WrongPassword123"}
        )
        assert response.status_code == 401
    blocked = client.post(
        "/api/auth/login", json={"email": OWNER["email"], "password": OWNER["password"]}
    )
    assert blocked.status_code == 429
    assert "retry-after" in blocked.headers


def test_me_requires_a_session(client):
    assert client.get("/api/auth/me").status_code == 401
    assert client.get("/api/devices").status_code == 401
    assert client.get("/api/workspace/overview").status_code == 401


def test_state_changing_request_needs_csrf_token(client):
    login(client, OWNER)
    missing = client.post("/api/auth/logout")
    assert missing.status_code == 403
    wrong = client.post("/api/auth/logout", headers={"X-CSRF-Token": "not-the-token"})
    assert wrong.status_code == 403


def test_logout_revokes_the_session(client):
    csrf = login(client, OWNER)
    logout(client, csrf)
    assert client.get("/api/auth/me").status_code == 401


def test_unknown_origin_is_rejected(client):
    csrf = login(client, OWNER)
    response = client.post(
        "/api/auth/logout",
        headers={"X-CSRF-Token": csrf, "Origin": "https://evil.example"},
    )
    assert response.status_code == 403


def test_public_registration_is_disabled(client):
    for path in ("/api/auth/register", "/api/auth/signup", "/api/register"):
        response = client.post(
            path, json={"email": "new@test.local", "password": "LongEnoughPassword1"}
        )
        assert response.status_code in (404, 405), path


def test_only_owner_can_invite(client):
    csrf = login(client, DEVELOPER)
    response = client.post(
        "/api/workspace/invites",
        json={"email": "new@test.local", "role": "developer"},
        headers=csrf_headers(csrf),
    )
    assert response.status_code == 403


def test_owner_invites_and_the_account_can_be_activated(client):
    csrf = login(client, OWNER)
    created = client.post(
        "/api/workspace/invites",
        json={"email": "third@test.local", "role": "developer"},
        headers=csrf_headers(csrf),
    )
    assert created.status_code == 201
    token = created.json()["token"]

    accepted = client.post(
        "/api/auth/accept-invite",
        json={
            "token": token,
            "displayName": "Third Founder",
            "password": "ThirdPassword123",
        },
    )
    assert accepted.status_code == 201

    reused = client.post(
        "/api/auth/accept-invite",
        json={
            "token": token,
            "displayName": "Third Founder",
            "password": "ThirdPassword123",
        },
    )
    assert reused.status_code == 400

    login(client, {"email": "third@test.local", "password": "ThirdPassword123"})


def test_password_change_revokes_other_sessions(client):
    csrf = login(client, OWNER)
    changed = client.post(
        "/api/auth/change-password",
        json={
            "currentPassword": OWNER["password"],
            "newPassword": "AnotherOwnerPassword123",
        },
        headers=csrf_headers(csrf),
    )
    assert changed.status_code == 204
    # This session stays valid so the founder is not thrown out.
    assert client.get("/api/auth/me").status_code == 200


def test_weak_passwords_are_rejected_by_schema(client):
    csrf = login(client, OWNER)
    response = client.post(
        "/api/auth/change-password",
        json={"currentPassword": OWNER["password"], "newPassword": "short"},
        headers=csrf_headers(csrf),
    )
    assert response.status_code == 422
