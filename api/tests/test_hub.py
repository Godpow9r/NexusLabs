"""Tests for projects, conversations, messages, attachments, handoffs,
feedback, decisions, search and the read-only Copilot."""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from conftest import DEVELOPER, OWNER, csrf_headers, login


def _members(client: TestClient) -> dict:
    response = client.get("/api/workspace/members", headers=csrf_headers(login(client, OWNER)))
    assert response.status_code == 200, response.text
    data = response.json()
    return {member["id"]: member for member in data["members"]}


def test_project_create_list_and_access(client: TestClient):
    csrf = login(client, OWNER)
    response = client.post(
        "/api/projects",
        json={"name": "Alpha", "vision": "Build a thing", "description": "desc"},
        headers=csrf_headers(csrf),
    )
    assert response.status_code == 201, response.text
    project = response.json()
    assert project["name"] == "Alpha"
    project_id = project["id"]

    listed = client.get("/api/projects", headers=csrf_headers(csrf))
    assert listed.status_code == 200
    assert len(listed.json()["projects"]) == 1

    detail = client.get(f"/api/projects/{project_id}", headers=csrf_headers(csrf))
    assert detail.status_code == 200
    assert detail.json()["name"] == "Alpha"

    # A developer who is not a member cannot see the project.
    dev_csrf = login(client, DEVELOPER)
    denied = client.get(f"/api/projects/{project_id}", headers=csrf_headers(dev_csrf))
    assert denied.status_code == 403


def test_project_collaborators_and_folder_mapping(client: TestClient):
    csrf = login(client, OWNER)

    response = client.post(
        "/api/projects",
        json={"name": "Beta", "vision": "Second project"},
        headers=csrf_headers(csrf),
    )
    assert response.status_code == 201, response.text
    project_id = response.json()["id"]

    # Find the developer user id.
    members_response = client.get("/api/workspace/members", headers=csrf_headers(csrf))
    assert members_response.status_code == 200, members_response.text
    members = members_response.json()["members"]
    dev_id = [m["id"] for m in members if m["id"] != members[0]["id"]][0]

    # Add the developer as a collaborator.
    response = client.post(
        f"/api/projects/{project_id}/members",
        json={"userIds": [dev_id]},
        headers=csrf_headers(csrf),
    )
    assert response.status_code == 200, response.text

    # The developer now has access.
    dev_csrf = login(client, DEVELOPER)
    detail = client.get(f"/api/projects/{project_id}", headers=csrf_headers(dev_csrf))
    assert detail.status_code == 200, detail.text

    # Add a device folder mapping for the developer's device.
    devices_response = client.get("/api/devices", headers=csrf_headers(dev_csrf))
    assert devices_response.status_code == 200, devices_response.text
    devices = devices_response.json()["devices"]
    assert devices, "expected seeded devices"
    device_id = [d["id"] for d in devices if "Denzel" in d["ownerName"]][0]

    response = client.post(
        f"/api/projects/{project_id}/folders",
        json={"deviceId": device_id, "localPath": "C:/work/beta"},
        headers=csrf_headers(dev_csrf),
    )
    assert response.status_code == 200, response.text
    folder = response.json()
    assert folder["localPath"] == "C:/work/beta"

    listed = client.get(f"/api/projects/{project_id}", headers=csrf_headers(dev_csrf))
    folders = listed.json()["folders"]
    assert len(folders) == 1


def test_conversation_private_and_shared(client: TestClient):
    csrf = login(client, OWNER)
    response = client.post(
        "/api/conversations",
        json={"title": "Private chat", "visibility": "private"},
        headers=csrf_headers(csrf),
    )
    assert response.status_code == 201, response.text
    conv = response.json()
    conv_id = conv["id"]
    assert conv["visibility"] == "private"
    assert len(conv["memberIds"]) == 1

    dev_csrf = login(client, DEVELOPER)
    denied = client.get(f"/api/conversations/{conv_id}", headers=csrf_headers(dev_csrf))
    assert denied.status_code == 403

    # Restore the owner session so the shared conversation is created with
    # the owner cookie and CSRF token.
    csrf = login(client, OWNER)

    # Shared conversation with the developer as a member.
    members_response = client.get("/api/workspace/members", headers=csrf_headers(csrf))
    assert members_response.status_code == 200, members_response.text
    members = members_response.json()["members"]
    dev_id = [m["id"] for m in members if m["id"] != members[0]["id"]][0]
    response = client.post(
        "/api/conversations",
        json={"title": "Shared chat", "visibility": "shared", "members": [dev_id]},
        headers=csrf_headers(csrf),
    )
    assert response.status_code == 201, response.text
    shared = response.json()
    assert dev_id in shared["memberIds"]

    detail = client.get(f"/api/conversations/{shared['id']}", headers=csrf_headers(dev_csrf))
    assert detail.status_code == 200, detail.text

    # Developer can post a message.
    dev_csrf = login(client, DEVELOPER)
    response = client.post(
        f"/api/conversations/{shared['id']}/messages",
        json={"body": "Hello from Denzel"},
        headers=csrf_headers(dev_csrf),
    )
    assert response.status_code == 200, response.text
    messages = client.get(
        f"/api/conversations/{shared['id']}/messages",
        headers=csrf_headers(dev_csrf),
    )
    assert messages.status_code == 200
    assert len(messages.json()["messages"]) == 1
    assert messages.json()["messages"][0]["body"] == "Hello from Denzel"


def test_handoff_lifecycle(client: TestClient):
    csrf = login(client, OWNER)
    project_response = client.post(
        "/api/projects",
        json={"name": "Handoff project", "vision": "V"},
        headers=csrf_headers(csrf),
    )
    assert project_response.status_code == 201
    project_id = project_response.json()["id"]

    response = client.post(
        f"/api/projects/{project_id}/handoffs",
        json={"title": "Pass work", "completed_work": "done part", "outstanding_work": "rest", "blockers": "", "next_steps": "finish"},
        headers=csrf_headers(csrf),
    )
    assert response.status_code == 201, response.text
    handoff = response.json()
    assert handoff["status"] == "open"

    received = client.post(
        f"/api/projects/{project_id}/handoffs/{handoff['id']}/advance",
        json={"action": "receive"},
        headers=csrf_headers(csrf),
    )
    assert received.status_code == 200, received.text
    assert received.json()["status"] == "received"

    completed = client.post(
        f"/api/projects/{project_id}/handoffs/{handoff['id']}/advance",
        json={"action": "complete"},
        headers=csrf_headers(csrf),
    )
    assert completed.status_code == 200, completed.text
    assert completed.json()["status"] == "completed"

    # Completing an open handoff must fail.
    response = client.post(
        "/api/projects",
        json={"name": "P2", "vision": "V"},
        headers=csrf_headers(csrf),
    )
    project_id2 = response.json()["id"]
    response = client.post(
        f"/api/projects/{project_id2}/handoffs",
        json={"title": "Second"},
        headers=csrf_headers(csrf),
    )
    handoff2 = response.json()
    bad = client.post(
        f"/api/projects/{project_id2}/handoffs/{handoff2['id']}/advance",
        json={"action": "complete"},
        headers=csrf_headers(csrf),
    )
    assert bad.status_code == 409


def test_feedback_and_decisions(client: TestClient):
    csrf = login(client, OWNER)
    project_response = client.post(
        "/api/projects",
        json={"name": "P3", "vision": "V"},
        headers=csrf_headers(csrf),
    )
    project_id = project_response.json()["id"]

    response = client.post(
        f"/api/projects/{project_id}/feedback",
        json={"message": "Looks good"},
        headers=csrf_headers(csrf),
    )
    assert response.status_code == 200, response.text

    response = client.post(
        f"/api/projects/{project_id}/decisions",
        json={"title": "Use FastAPI", "content": "Choose FastAPI"},
        headers=csrf_headers(csrf),
    )
    assert response.status_code == 200, response.text

    feedback = client.get(f"/api/projects/{project_id}/feedback", headers=csrf_headers(csrf))
    assert len(feedback.json()["feedback"]) == 1

    decisions = client.get(f"/api/projects/{project_id}/decisions", headers=csrf_headers(csrf))
    assert len(decisions.json()["decisions"]) == 1


def test_search(client: TestClient):
    csrf = login(client, OWNER)
    client.post(
        "/api/projects",
        json={"name": "Zeta", "vision": "A search target"},
        headers=csrf_headers(csrf),
    )
    result = client.get("/api/search", params={"q": "Zeta"}, headers=csrf_headers(csrf))
    assert result.status_code == 200, result.text
    data = result.json()
    assert any(item["name"] == "Zeta" for item in data["projects"])


def test_copilot_ask_with_conversation_context(client: TestClient):
    csrf = login(client, OWNER)
    conv_response = client.post(
        "/api/conversations",
        json={"title": "Copilot convo", "visibility": "private"},
        headers=csrf_headers(csrf),
    )
    conv = conv_response.json()
    client.post(
        f"/api/conversations/{conv['id']}/messages",
        json={"body": "We chose FastAPI"},
        headers=csrf_headers(csrf),
    )
    response = client.post(
        "/api/copilot/ask",
        json={"question": "What was decided?", "conversation_id": conv["id"]},
        headers=csrf_headers(csrf),
    )
    assert response.status_code == 200, response.text
    data = response.json()
    assert data["sources"], data
    assert "conversation" in data["sources"][0]["type"]
    assert "FastAPI" in data["answer"]


def test_attachment_upload_and_download(client: TestClient):
    csrf = login(client, OWNER)
    conv_response = client.post(
        "/api/conversations",
        json={"title": "Attach", "visibility": "private"},
        headers=csrf_headers(csrf),
    )
    conv = conv_response.json()
    message_response = client.post(
        f"/api/conversations/{conv['id']}/messages",
        json={"body": "Here is a file"},
        headers=csrf_headers(csrf),
    )
    message = message_response.json()

    response = client.post(
        "/api/attachments",
        params={"messageId": message["id"]},
        files={"file": ("notes.txt", b"hello world", "text/plain")},
        headers=csrf_headers(csrf),
    )
    assert response.status_code == 200, response.text
    attachment = response.json()
    assert attachment["filename"] == "notes.txt"
    assert attachment["mimeType"] == "text/plain"

    # The file is stored server-side and downloadable with the session.
    download = client.get(attachment["storageUrl"])
    assert download.status_code == 200, download.text
    assert download.content == b"hello world"

    # Disallowed mime type is rejected.
    bad = client.post(
        "/api/attachments",
        params={"messageId": message["id"]},
        files={"file": ("evil.exe", b"MZ", "application/x-msdownload")},
        headers=csrf_headers(csrf),
    )
    assert bad.status_code == 400


def test_project_collaborators_deduplicated(client: TestClient):
    csrf = login(client, OWNER)
    members = client.get("/api/workspace/members", headers=csrf_headers(csrf))
    assert members.status_code == 200, members.text
    all_members = members.json()["members"]
    dev_id = [m["id"] for m in all_members if m["id"] != all_members[0]["id"]][0]
    response = client.post(
        "/api/projects",
        json={"name": "Dup", "vision": "v", "collaborators": [dev_id, dev_id, all_members[0]["id"]]},
        headers=csrf_headers(csrf),
    )
    assert response.status_code == 201, response.text
    project = response.json()
    ids = {m["id"] for m in project["members"]}
    assert len(ids) == 2, ids
