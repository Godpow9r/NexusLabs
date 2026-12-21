"""Security tests for the Nexus Dev Hub product endpoints."""

from __future__ import annotations

from fastapi.testclient import TestClient

from conftest import DEVELOPER, OWNER, csrf_headers, login, logout


def test_private_conversation_invisible_to_non_member(client: TestClient):
    csrf = login(client, OWNER)
    response = client.post(
        "/api/conversations",
        json={"title": "Secret", "visibility": "private"},
        headers=csrf_headers(csrf),
    )
    assert response.status_code == 201, response.text
    conv_id = response.json()["id"]

    client.post(
        f"/api/conversations/{conv_id}/messages",
        json={"body": "TOPSECRET"},
        headers=csrf_headers(csrf),
    )

    dev_csrf = login(client, DEVELOPER)
    denied = client.get(f"/api/conversations/{conv_id}", headers=csrf_headers(dev_csrf))
    assert denied.status_code == 403, denied.text

    # Search must not return the private conversation or its message.
    result = client.get("/api/search", params={"q": "TOPSECRET"}, headers=csrf_headers(dev_csrf))
    assert result.status_code == 200, result.text
    data = result.json()
    assert data["conversations"] == []
    assert data["messages"] == []


def test_project_access_without_membership(client: TestClient):
    csrf = login(client, OWNER)
    created = client.post(
        "/api/projects",
        json={"name": "Owner project", "vision": "v"},
        headers=csrf_headers(csrf),
    )
    assert created.status_code == 201, created.text
    project_id = created.json()["id"]

    dev_csrf = login(client, DEVELOPER)
    detail = client.get(f"/api/projects/{project_id}", headers=csrf_headers(dev_csrf))
    assert detail.status_code == 403, detail.text

    handoff = client.post(
        f"/api/projects/{project_id}/handoffs",
        json={"title": "H"},
        headers=csrf_headers(dev_csrf),
    )
    assert handoff.status_code == 403, handoff.text

    feedback = client.post(
        f"/api/projects/{project_id}/feedback",
        json={"message": "hi"},
        headers=csrf_headers(dev_csrf),
    )
    assert feedback.status_code == 403, feedback.text


def test_download_other_users_attachment_denied(client: TestClient):
    csrf = login(client, OWNER)
    conv = client.post(
        "/api/conversations",
        json={"title": "Attach conv", "visibility": "private"},
        headers=csrf_headers(csrf),
    )
    conv = conv.json()
    message = client.post(
        f"/api/conversations/{conv['id']}/messages",
        json={"body": "file please"},
        headers=csrf_headers(csrf),
    ).json()
    upload = client.post(
        "/api/attachments",
        params={"messageId": message["id"]},
        files={"file": ("a.txt", b"data", "text/plain")},
        headers=csrf_headers(csrf),
    )
    assert upload.status_code == 200, upload.text
    url = upload.json()["storageUrl"]

    dev_csrf = login(client, DEVELOPER)
    download = client.get(url, headers=csrf_headers(dev_csrf))
    assert download.status_code == 403, download.text


def test_advance_handoff_without_permission(client: TestClient):
    csrf = login(client, OWNER)
    project = client.post(
        "/api/projects",
        json={"name": "HP", "vision": "v"},
        headers=csrf_headers(csrf),
    )
    project_id = project.json()["id"]
    handoff = client.post(
        f"/api/projects/{project_id}/handoffs",
        json={"title": "H1"},
        headers=csrf_headers(csrf),
    )
    handoff_id = handoff.json()["id"]

    dev_csrf = login(client, DEVELOPER)
    advance = client.post(
        f"/api/projects/{project_id}/handoffs/{handoff_id}/advance",
        json={"action": "receive"},
        headers=csrf_headers(dev_csrf),
    )
    assert advance.status_code == 403, advance.text


def test_folder_mapping_for_device_not_owned(client: TestClient):
    csrf = login(client, OWNER)
    project = client.post(
        "/api/projects",
        json={"name": "FP", "vision": "v"},
        headers=csrf_headers(csrf),
    )
    project_id = project.json()["id"]

    devices_response = client.get("/api/devices", headers=csrf_headers(csrf))
    devices = devices_response.json()["devices"]
    dev_device = [d for d in devices if "Denzel" in d["ownerName"]][0]

    response = client.post(
        f"/api/projects/{project_id}/folders",
        json={"deviceId": dev_device["id"], "localPath": "C:/work/x"},
        headers=csrf_headers(csrf),
    )
    assert response.status_code == 403, response.text


def test_revoked_session_denied(client: TestClient):
    csrf = login(client, OWNER)
    logout(client, csrf)
    response = client.get("/api/workspace/members", headers=csrf_headers(csrf))
    assert response.status_code == 401, response.text


def test_expired_session_denied(client: TestClient):
    from app.db import connect

    csrf = login(client, OWNER)
    conn = connect()
    try:
        conn.execute(
            "UPDATE sessions SET expires_at = '2000-01-01T00:00:00'"
            " WHERE user_id = (SELECT id FROM users WHERE email = ?)",
            (OWNER["email"],),
        )
        conn.commit()
    finally:
        conn.close()
    response = client.get("/api/workspace/members", headers=csrf_headers(csrf))
    assert response.status_code == 401, response.text


def test_attachment_filename_traversal_sanitized(client: TestClient):
    csrf = login(client, OWNER)
    conv = client.post(
        "/api/conversations",
        json={"title": "Fconv", "visibility": "private"},
        headers=csrf_headers(csrf),
    ).json()
    message = client.post(
        f"/api/conversations/{conv['id']}/messages",
        json={"body": "attach"},
        headers=csrf_headers(csrf),
    ).json()
    response = client.post(
        "/api/attachments",
        params={"messageId": message["id"]},
        files={"file": ("../../evil.txt", b"x", "text/plain")},
        headers=csrf_headers(csrf),
    )
    assert response.status_code == 200, response.text
    assert response.json()["filename"] == "evil.txt"


def test_attachment_too_large_rejected(client: TestClient):
    csrf = login(client, OWNER)
    conv = client.post(
        "/api/conversations",
        json={"title": "Big", "visibility": "private"},
        headers=csrf_headers(csrf),
    ).json()
    message = client.post(
        f"/api/conversations/{conv['id']}/messages",
        json={"body": "big"},
        headers=csrf_headers(csrf),
    ).json()
    response = client.post(
        "/api/attachments",
        params={"messageId": message["id"]},
        files={"file": ("big.txt", b"a" * (5 * 1024 * 1024 + 1), "text/plain")},
        headers=csrf_headers(csrf),
    )
    assert response.status_code == 413, response.text


def test_private_conversation_rejects_members(client: TestClient):
    csrf = login(client, OWNER)
    response = client.post(
        "/api/conversations",
        json={"title": "P", "visibility": "private", "members": ["someone"]},
        headers=csrf_headers(csrf),
    )
    assert response.status_code == 400, response.text
