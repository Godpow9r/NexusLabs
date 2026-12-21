"""Additional workflow and permission tests added in the completion pass."""

from __future__ import annotations

from fastapi.testclient import TestClient

from conftest import DEVELOPER, OWNER, csrf_headers, login


def _project(client: TestClient, csrf: str, name: str = "Status project", **extra) -> dict:
    response = client.post(
        "/api/projects",
        json={"name": name, "vision": "v", **extra},
        headers=csrf_headers(csrf),
    )
    assert response.status_code == 201, response.text
    return response.json()


def _dev_id(client: TestClient, csrf: str) -> str:
    members = client.get("/api/workspace/members", headers=csrf_headers(csrf)).json()["members"]
    return next(m["id"] for m in members if m["email"] == DEVELOPER["email"])


# ------------------------------------------------------------- project status
def test_project_status_update_allowed_for_member_only(client: TestClient):
    csrf = login(client, OWNER)
    project = _project(client, csrf)
    response = client.post(
        f"/api/projects/{project['id']}/status",
        json={"status": "paused"},
        headers=csrf_headers(csrf),
    )
    assert response.status_code == 200, response.text
    assert response.json()["status"] == "paused"

    bad = client.post(
        f"/api/projects/{project['id']}/status",
        json={"status": "archived"},
        headers=csrf_headers(csrf),
    )
    assert bad.status_code == 422, bad.text

    dev_csrf = login(client, DEVELOPER)
    denied = client.post(
        f"/api/projects/{project['id']}/status",
        json={"status": "completed"},
        headers=csrf_headers(dev_csrf),
    )
    assert denied.status_code == 403, denied.text

    # A project member can update it.
    client.post(
        f"/api/projects/{project['id']}/members",
        json={"userIds": [_dev_id(client, login(client, OWNER))]},
        headers=csrf_headers(login(client, OWNER)),
    )
    dev_csrf = login(client, DEVELOPER)
    allowed = client.post(
        f"/api/projects/{project['id']}/status",
        json={"status": "completed"},
        headers=csrf_headers(dev_csrf),
    )
    assert allowed.status_code == 200, allowed.text
    assert allowed.json()["status"] == "completed"


def test_project_status_requires_csrf(client: TestClient):
    csrf = login(client, OWNER)
    project = _project(client, csrf)
    response = client.post(
        f"/api/projects/{project['id']}/status", json={"status": "paused"}
    )
    assert response.status_code == 403, response.text


# ----------------------------------------------------- folder path visibility
def test_folder_local_path_hidden_from_other_members(client: TestClient):
    csrf = login(client, OWNER)
    dev_id = _dev_id(client, csrf)
    project = _project(client, csrf, "Path privacy", collaborators=[dev_id])

    dev_csrf = login(client, DEVELOPER)
    devices = client.get("/api/devices", headers=csrf_headers(dev_csrf)).json()["devices"]
    dev_device = next(d for d in devices if "Denzel" in d["ownerName"])
    added = client.post(
        f"/api/projects/{project['id']}/folders",
        json={"deviceId": dev_device["id"], "localPath": "C:/Users/denzel/secret"},
        headers=csrf_headers(dev_csrf),
    )
    assert added.status_code == 200, added.text

    dev_view = client.get(f"/api/projects/{project['id']}", headers=csrf_headers(dev_csrf)).json()
    assert dev_view["folders"][0]["localPath"] == "C:/Users/denzel/secret"
    assert dev_view["folders"][0]["localPathVisible"] is True

    owner_csrf = login(client, OWNER)
    owner_view = client.get(f"/api/projects/{project['id']}", headers=csrf_headers(owner_csrf)).json()
    assert owner_view["folders"][0]["localPath"] is None
    assert owner_view["folders"][0]["localPathVisible"] is False
    assert "secret" not in str(owner_view)


def test_remove_project_folder_requires_device_ownership(client: TestClient):
    owner_csrf = login(client, OWNER)
    dev_id = _dev_id(client, owner_csrf)
    project = _project(client, owner_csrf, "Folder delete ownership", collaborators=[dev_id])

    dev_csrf = login(client, DEVELOPER)
    devices = client.get("/api/devices", headers=csrf_headers(dev_csrf)).json()["devices"]
    dev_device = next(d for d in devices if "Denzel" in d["ownerName"])
    folder = client.post(
        f"/api/projects/{project['id']}/folders",
        json={"deviceId": dev_device["id"], "localPath": "C:/Users/denzel/repo"},
        headers=csrf_headers(dev_csrf),
    ).json()

    # Another project member (even the workspace owner) cannot remove Denzel's mapping.
    owner_csrf = login(client, OWNER)
    denied = client.delete(
        f"/api/projects/{project['id']}/folders/{folder['id']}",
        headers=csrf_headers(owner_csrf),
    )
    assert denied.status_code == 403, denied.text

    # Unknown folder returns 404.
    missing = client.delete(
        f"/api/projects/{project['id']}/folders/missing-folder",
        headers=csrf_headers(owner_csrf),
    )
    assert missing.status_code == 404, missing.text

    # The owning device account can remove its own mapping.
    dev_csrf = login(client, DEVELOPER)
    removed = client.delete(
        f"/api/projects/{project['id']}/folders/{folder['id']}",
        headers=csrf_headers(dev_csrf),
    )
    assert removed.status_code == 200, removed.text
    after = client.get(f"/api/projects/{project['id']}", headers=csrf_headers(dev_csrf)).json()
    assert after["folders"] == []


# ---------------------------------------------------------- search and links
def test_search_only_returns_accessible_records_and_context(client: TestClient):
    csrf = login(client, OWNER)
    project = _project(client, csrf, "SearchOnly", description="vectorword")
    conv = client.post(
        "/api/conversations",
        json={"title": "Private search chat", "visibility": "private", "projectId": project["id"]},
        headers=csrf_headers(csrf),
    ).json()
    client.post(
        f"/api/conversations/{conv['id']}/messages",
        json={"body": "needle in private message"},
        headers=csrf_headers(csrf),
    )
    client.post(
        f"/api/projects/{project['id']}/handoffs",
        json={"title": "Handover", "completedWork": "needle done"},
        headers=csrf_headers(csrf),
    )
    client.post(
        f"/api/projects/{project['id']}/feedback",
        json={"message": "needle feedback"},
        headers=csrf_headers(csrf),
    )
    client.post(
        f"/api/projects/{project['id']}/decisions",
        json={"title": "Choice", "content": "needle content"},
        headers=csrf_headers(csrf),
    )

    owner_result = client.get(
        "/api/search", params={"q": "needle"}, headers=csrf_headers(csrf)
    ).json()
    assert owner_result["messages"][0]["conversationId"] == conv["id"]
    assert owner_result["handoffs"][0]["projectId"] == project["id"]
    assert owner_result["feedback"][0]["projectId"] == project["id"]
    assert owner_result["decisions"][0]["projectId"] == project["id"]
    assert owner_result["handoffs"][0]["projectName"] == "SearchOnly"

    dev_csrf = login(client, DEVELOPER)
    dev_result = client.get(
        "/api/search", params={"q": "needle"}, headers=csrf_headers(dev_csrf)
    ).json()
    for group in ("messages", "handoffs", "feedback", "decisions", "files"):
        assert dev_result[group] == [], group

    too_long = client.get(
        "/api/search", params={"q": "x" * 201}, headers=csrf_headers(csrf)
    )
    assert too_long.status_code == 400


# ------------------------------------------------------------- Copilot boundary
def test_copilot_reports_unconfigured_provider_and_enforces_context_access(client: TestClient):
    csrf = login(client, OWNER)
    project = _project(client, csrf, "Copilot project")
    conv = client.post(
        "/api/conversations",
        json={"title": "Copilot chat", "visibility": "private"},
        headers=csrf_headers(csrf),
    ).json()
    response = client.post(
        "/api/copilot/ask",
        json={"question": "What is left?", "projectId": project["id"], "conversationId": conv["id"]},
        headers=csrf_headers(csrf),
    )
    assert response.status_code == 200, response.text
    data = response.json()
    assert data["provider"] == "unconfigured"
    assert data["configured"] is False
    assert data["readOnly"] is True
    assert "No external AI provider is configured" in data["answer"]
    assert "no generated answer" in data["answer"]
    assert len(data["sources"]) == 2

    dev_csrf = login(client, DEVELOPER)
    for payload in (
        {"question": "x", "projectId": project["id"]},
        {"question": "x", "conversationId": conv["id"]},
    ):
        denied = client.post(
            "/api/copilot/ask", json=payload, headers=csrf_headers(dev_csrf)
        )
        assert denied.status_code == 403, denied.text


# --------------------------------------------------------------- message replies
def test_message_replies_quote_only_messages_in_the_same_conversation(client: TestClient):
    csrf = login(client, OWNER)
    conv = client.post(
        "/api/conversations",
        json={"title": "Reply chat", "visibility": "private"},
        headers=csrf_headers(csrf),
    ).json()
    other = client.post(
        "/api/conversations",
        json={"title": "Other chat", "visibility": "private"},
        headers=csrf_headers(csrf),
    ).json()
    first = client.post(
        f"/api/conversations/{conv['id']}/messages",
        json={"body": "First message"},
        headers=csrf_headers(csrf),
    ).json()
    assert first["parentId"] is None

    reply = client.post(
        f"/api/conversations/{conv['id']}/messages",
        json={"body": "Answer", "parentId": first["id"]},
        headers=csrf_headers(csrf),
    )
    assert reply.status_code == 200, reply.text
    assert reply.json()["parentId"] == first["id"]

    other_message = client.post(
        f"/api/conversations/{other['id']}/messages",
        json={"body": "Elsewhere"},
        headers=csrf_headers(csrf),
    ).json()
    bad = client.post(
        f"/api/conversations/{conv['id']}/messages",
        json={"body": "Cross reply", "parentId": other_message["id"]},
        headers=csrf_headers(csrf),
    )
    assert bad.status_code == 400, bad.text

    listed = client.get(
        f"/api/conversations/{conv['id']}/messages", headers=csrf_headers(csrf)
    ).json()["messages"]
    assert [m["parentId"] for m in listed] == [None, first["id"]]

    # A non-member still cannot post a reply in a private conversation.
    dev_csrf = login(client, DEVELOPER)
    denied = client.post(
        f"/api/conversations/{conv['id']}/messages",
        json={"body": "Intrude", "parentId": first["id"]},
        headers=csrf_headers(dev_csrf),
    )
    assert denied.status_code == 403, denied.text


# ------------------------------------------------------------ upload checks
def test_upload_checks_link_and_type_before_reading_body(client: TestClient):
    csrf = login(client, OWNER)
    project = _project(client, csrf, "Upload rules")

    no_link = client.post(
        "/api/attachments",
        files={"file": ("a.txt", b"x", "text/plain")},
        headers=csrf_headers(csrf),
    )
    assert no_link.status_code == 400

    two_links = client.post(
        "/api/attachments",
        params={"projectId": project["id"], "conversationId": "other"},
        files={"file": ("a.txt", b"x", "text/plain")},
        headers=csrf_headers(csrf),
    )
    assert two_links.status_code == 400

    wrong_type = client.post(
        "/api/attachments",
        params={"projectId": project["id"]},
        files={"file": ("evil.exe", b"MZ", "application/x-msdownload")},
        headers=csrf_headers(csrf),
    )
    assert wrong_type.status_code == 400

    # A non-member is refused before any file is stored.
    dev_csrf = login(client, DEVELOPER)
    denied = client.post(
        "/api/attachments",
        params={"projectId": project["id"]},
        files={"file": ("notes.txt", b"data", "text/plain")},
        headers=csrf_headers(dev_csrf),
    )
    assert denied.status_code == 403, denied.text
    owner_csrf = login(client, OWNER)
    listed = client.get(
        "/api/attachments",
        params={"projectId": project["id"]},
        headers=csrf_headers(owner_csrf),
    ).json()["attachments"]
    assert listed == []
