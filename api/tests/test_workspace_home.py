"""Tests for the personal workspace views: shared work and activity feeds.

Both endpoints are read-only and must never leak records from projects or
conversations the signed-in person does not belong to.
"""

from __future__ import annotations

from fastapi.testclient import TestClient

from conftest import DEVELOPER, OWNER, csrf_headers, login


def _member_ids(client: TestClient, csrf: str) -> dict[str, str]:
    response = client.get("/api/workspace/members", headers=csrf_headers(csrf))
    assert response.status_code == 200, response.text
    return {member["displayName"]: member["id"] for member in response.json()["members"]}


def _create_project(client: TestClient, csrf: str, name: str, collaborators: list[str]):
    response = client.post(
        "/api/projects",
        json={
            "name": name,
            "vision": f"{name} vision",
            "description": f"{name} description",
            "collaborators": collaborators,
        },
        headers=csrf_headers(csrf),
    )
    assert response.status_code == 201, response.text
    return response.json()


def _create_conversation(
    client: TestClient,
    csrf: str,
    title: str,
    visibility: str,
    members: list[str] | None = None,
    project_id: str | None = None,
):
    payload: dict = {"title": title, "visibility": visibility}
    if members:
        payload["members"] = members
    if project_id:
        payload["projectId"] = project_id
    response = client.post(
        "/api/conversations", json=payload, headers=csrf_headers(csrf)
    )
    assert response.status_code == 201, response.text
    return response.json()


def _post_message(client: TestClient, csrf: str, conversation_id: str, body: str):
    response = client.post(
        f"/api/conversations/{conversation_id}/messages",
        json={"body": body},
        headers=csrf_headers(csrf),
    )
    assert response.status_code == 200, response.text
    return response.json()


def test_activity_and_shared_require_authentication(client: TestClient):
    assert client.get("/api/workspace/activity").status_code == 401
    assert client.get("/api/workspace/shared").status_code == 401


def test_activity_is_scoped_to_projects_and_conversations(client: TestClient):
    owner_csrf = login(client, OWNER)
    ids = _member_ids(client, owner_csrf)
    denzel_id = ids["Denzel"]

    shared_project = _create_project(
        client, owner_csrf, "Shared Atlas", [denzel_id]
    )
    private_project = _create_project(client, owner_csrf, "Owner only", [])

    shared_conv = _create_conversation(
        client,
        owner_csrf,
        "Atlas chatter",
        "shared",
        members=[denzel_id],
        project_id=shared_project["id"],
    )
    private_conv = _create_conversation(
        client, owner_csrf, "Owner diary", "private"
    )

    _post_message(client, owner_csrf, shared_conv["id"], "Shared plan is ready")
    _post_message(client, owner_csrf, private_conv["id"], "PRIVATE-OWNER-NOTE")

    client.post(
        f"/api/projects/{shared_project['id']}/handoffs",
        json={"title": "Shared handoff"},
        headers=csrf_headers(owner_csrf),
    )
    client.post(
        f"/api/projects/{private_project['id']}/handoffs",
        json={"title": "Private handoff"},
        headers=csrf_headers(owner_csrf),
    )
    client.post(
        f"/api/projects/{shared_project['id']}/feedback",
        json={"message": "Shared feedback"},
        headers=csrf_headers(owner_csrf),
    )
    client.post(
        f"/api/projects/{shared_project['id']}/decisions",
        json={"title": "Shared decision", "content": "Go with option A"},
        headers=csrf_headers(owner_csrf),
    )

    owner_feed = client.get("/api/workspace/activity", headers=csrf_headers(owner_csrf))
    assert owner_feed.status_code == 200, owner_feed.text
    owner_items = owner_feed.json()["items"]
    owner_text = " ".join(
        str(item.get(key) or "")
        for item in owner_items
        for key in ("title", "detail", "projectName", "conversationTitle")
    )
    assert "PRIVATE-OWNER-NOTE" in owner_text
    assert "Private handoff" in owner_text
    assert "Shared decision" in owner_text

    dev_csrf = login(client, DEVELOPER)
    dev_feed = client.get(
        "/api/workspace/activity",
        params={"limit": 80},
        headers=csrf_headers(dev_csrf),
    )
    assert dev_feed.status_code == 200, dev_feed.text
    dev_items = dev_feed.json()["items"]
    dev_text = " ".join(
        str(item.get(key) or "")
        for item in dev_items
        for key in ("title", "detail", "projectName", "conversationTitle")
    )
    assert "Shared plan is ready" in dev_text
    assert "Shared handoff" in dev_text
    assert "Shared feedback" in dev_text
    assert "Shared decision" in dev_text
    assert "PRIVATE-OWNER-NOTE" not in dev_text
    assert "Owner diary" not in dev_text
    assert "Private handoff" not in dev_text
    assert "Owner only" not in dev_text

    for item in dev_items:
        assert item.get("projectId") != private_project["id"]
        assert item.get("conversationId") != private_conv["id"]


def test_activity_limit_is_bounded(client: TestClient):
    csrf = login(client, OWNER)
    response = client.get(
        "/api/workspace/activity",
        params={"limit": 5},
        headers=csrf_headers(csrf),
    )
    assert response.status_code == 200, response.text
    assert response.json()["items"] == []
    assert client.get(
        "/api/workspace/activity", params={"limit": 0}, headers=csrf_headers(csrf)
    ).status_code == 422
    assert client.get(
        "/api/workspace/activity", params={"limit": 81}, headers=csrf_headers(csrf)
    ).status_code == 422


def test_shared_work_lists_only_accessible_handoffs_and_files(client: TestClient):
    owner_csrf = login(client, OWNER)
    ids = _member_ids(client, owner_csrf)
    denzel_id = ids["Denzel"]

    shared_project = _create_project(client, owner_csrf, "Shared Launch", [denzel_id])
    private_project = _create_project(client, owner_csrf, "Owner Skunkworks", [])

    shared_handoff = client.post(
        f"/api/projects/{shared_project['id']}/handoffs",
        json={"title": "Shared launch handoff"},
        headers=csrf_headers(owner_csrf),
    )
    assert shared_handoff.status_code == 201, shared_handoff.text
    private_handoff = client.post(
        f"/api/projects/{private_project['id']}/handoffs",
        json={"title": "Private skunkworks handoff"},
        headers=csrf_headers(owner_csrf),
    )
    assert private_handoff.status_code == 201, private_handoff.text

    shared_file = client.post(
        "/api/attachments",
        params={"projectId": shared_project["id"]},
        files={"file": ("shared.txt", b"shared notes", "text/plain")},
        headers=csrf_headers(owner_csrf),
    )
    assert shared_file.status_code == 200, shared_file.text
    private_file = client.post(
        "/api/attachments",
        params={"projectId": private_project["id"]},
        files={"file": ("private.txt", b"private notes", "text/plain")},
        headers=csrf_headers(owner_csrf),
    )
    assert private_file.status_code == 200, private_file.text

    shared_conv = _create_conversation(
        client,
        owner_csrf,
        "Launch chat",
        "shared",
        members=[denzel_id],
        project_id=shared_project["id"],
    )
    private_conv = _create_conversation(
        client, owner_csrf, "Private diary", "private"
    )
    shared_message = _post_message(
        client, owner_csrf, shared_conv["id"], "Message with a file"
    )
    conversation_file = client.post(
        "/api/attachments",
        params={"conversationId": shared_conv["id"]},
        files={"file": ("launch-note.txt", b"launch note", "text/plain")},
        headers=csrf_headers(owner_csrf),
    )
    assert conversation_file.status_code == 200, conversation_file.text
    private_message = _post_message(
        client, owner_csrf, private_conv["id"], "Private message"
    )
    private_message_file = client.post(
        "/api/attachments",
        params={"messageId": private_message["id"]},
        files={"file": ("secret.txt", b"secret", "text/plain")},
        headers=csrf_headers(owner_csrf),
    )
    assert private_message_file.status_code == 200, private_message_file.text

    dev_csrf = login(client, DEVELOPER)
    dev_shared = client.get("/api/workspace/shared", headers=csrf_headers(dev_csrf))
    assert dev_shared.status_code == 200, dev_shared.text
    dev_data = dev_shared.json()

    handoff_titles = {item["title"] for item in dev_data["workWaiting"]}
    assert "Shared launch handoff" in handoff_titles
    assert "Private skunkworks handoff" not in handoff_titles

    file_names = {item["filename"] for item in dev_data["files"]}
    assert "shared.txt" in file_names
    assert "launch-note.txt" in file_names
    assert "private.txt" not in file_names
    assert "secret.txt" not in file_names

    for item in dev_data["workWaiting"]:
        assert item["projectId"] == shared_project["id"]
    for item in dev_data["files"]:
        assert item["filename"] not in {"private.txt", "secret.txt"}
        assert "storageKey" not in item
        assert "storage_key" not in item
        assert item["storageUrl"].startswith("/api/attachments/")
        assert item["projectName"] == "Shared Launch"

    # The owner sees their own private work too (sign in again as the owner).
    owner_csrf = login(client, OWNER)
    owner_shared = client.get("/api/workspace/shared", headers=csrf_headers(owner_csrf))
    assert owner_shared.status_code == 200, owner_shared.text
    owner_data = owner_shared.json()
    owner_files = {item["filename"] for item in owner_data["files"]}
    assert {"shared.txt", "launch-note.txt", "private.txt", "secret.txt"} <= owner_files
    owner_handoffs = {item["title"] for item in owner_data["workWaiting"]}
    assert "Private skunkworks handoff" in owner_handoffs
    assert "Shared launch handoff" in owner_handoffs

    # Completed work leaves the "waiting" list for everyone.
    handoff_id = shared_handoff.json()["id"]
    dev_csrf = login(client, DEVELOPER)
    first = client.post(
        f"/api/projects/{shared_project['id']}/handoffs/{handoff_id}/advance",
        json={"action": "receive"},
        headers=csrf_headers(dev_csrf),
    )
    assert first.status_code == 200, first.text
    second = client.post(
        f"/api/projects/{shared_project['id']}/handoffs/{handoff_id}/advance",
        json={"action": "complete"},
        headers=csrf_headers(dev_csrf),
    )
    assert second.status_code == 200, second.text
    after = client.get("/api/workspace/shared", headers=csrf_headers(dev_csrf)).json()
    assert "Shared launch handoff" not in {item["title"] for item in after["workWaiting"]}
    assert shared_message["id"]
