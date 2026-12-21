"""Attachment listing endpoint: authorization and metadata checks."""

from __future__ import annotations

from fastapi.testclient import TestClient

from conftest import DEVELOPER, OWNER, csrf_headers, login


def _upload(client: TestClient, csrf: str, filename: str, content: bytes, **link: str) -> dict:
    response = client.post(
        "/api/attachments",
        params=link,
        files={"file": (filename, content, "text/plain")},
        headers=csrf_headers(csrf),
    )
    assert response.status_code == 200, response.text
    return response.json()


def test_list_attachments_by_project(client: TestClient):
    csrf = login(client, OWNER)
    project = client.post(
        "/api/projects",
        json={"name": "Files project", "vision": "v"},
        headers=csrf_headers(csrf),
    ).json()
    uploaded = _upload(client, csrf, "notes.txt", b"hello", projectId=project["id"])

    listed = client.get(
        "/api/attachments",
        params={"projectId": project["id"]},
        headers=csrf_headers(csrf),
    )
    assert listed.status_code == 200, listed.text
    items = listed.json()["attachments"]
    assert len(items) == 1
    item = items[0]
    assert item["id"] == uploaded["id"]
    assert item["filename"] == "notes.txt"
    assert item["mimeType"] == "text/plain"
    assert item["size"] == 5
    assert item["storageUrl"] == f"/api/attachments/{uploaded['id']}/download"
    # Metadata only: no storage key, local path or filesystem detail.
    text = listed.text
    assert "storage_key" not in text
    assert "storageKey" not in text
    assert "uploads/" not in text

    download = client.get(item["storageUrl"])
    assert download.status_code == 200
    assert download.content == b"hello"


def test_list_attachments_requires_exactly_one_link(client: TestClient):
    csrf = login(client, OWNER)
    none = client.get("/api/attachments", headers=csrf_headers(csrf))
    assert none.status_code == 400, none.text
    both = client.get(
        "/api/attachments",
        params={"projectId": "a", "conversationId": "b"},
        headers=csrf_headers(csrf),
    )
    assert both.status_code == 400, both.text


def test_list_attachments_requires_project_membership(client: TestClient):
    csrf = login(client, OWNER)
    project = client.post(
        "/api/projects",
        json={"name": "Private project", "vision": "v"},
        headers=csrf_headers(csrf),
    ).json()
    _upload(client, csrf, "plan.txt", b"data", projectId=project["id"])

    dev_csrf = login(client, DEVELOPER)
    denied = client.get(
        "/api/attachments",
        params={"projectId": project["id"]},
        headers=csrf_headers(dev_csrf),
    )
    assert denied.status_code == 403, denied.text


def test_list_attachments_private_conversation_hidden(client: TestClient):
    csrf = login(client, OWNER)
    conv = client.post(
        "/api/conversations",
        json={"title": "Secret files", "visibility": "private"},
        headers=csrf_headers(csrf),
    ).json()
    message = client.post(
        f"/api/conversations/{conv['id']}/messages",
        json={"body": "file attached"},
        headers=csrf_headers(csrf),
    ).json()
    _upload(client, csrf, "secret.txt", b"secret", messageId=message["id"])
    _upload(client, csrf, "conv.txt", b"conv", conversationId=conv["id"])

    dev_csrf = login(client, DEVELOPER)
    for params in (
        {"conversationId": conv["id"]},
        {"messageId": message["id"]},
    ):
        denied = client.get(
            "/api/attachments", params=params, headers=csrf_headers(dev_csrf)
        )
        assert denied.status_code == 403, denied.text


def test_list_attachments_shared_conversation_member(client: TestClient):
    csrf = login(client, OWNER)
    members = client.get("/api/workspace/members", headers=csrf_headers(csrf)).json()["members"]
    dev_id = next(m["id"] for m in members if m["email"] == DEVELOPER["email"])
    conv = client.post(
        "/api/conversations",
        json={"title": "Shared files", "visibility": "shared", "members": [dev_id]},
        headers=csrf_headers(csrf),
    ).json()
    message = client.post(
        f"/api/conversations/{conv['id']}/messages",
        json={"body": "shared file"},
        headers=csrf_headers(csrf),
    ).json()
    uploaded = _upload(client, csrf, "shared.txt", b"shared", messageId=message["id"])

    dev_csrf = login(client, DEVELOPER)
    by_message = client.get(
        "/api/attachments",
        params={"messageId": message["id"]},
        headers=csrf_headers(dev_csrf),
    )
    assert by_message.status_code == 200, by_message.text
    assert [item["id"] for item in by_message.json()["attachments"]] == [uploaded["id"]]

    download = client.get(uploaded["storageUrl"])
    assert download.status_code == 200
    assert download.content == b"shared"


def test_list_attachments_isolated_per_link(client: TestClient):
    csrf = login(client, OWNER)
    conv_a = client.post(
        "/api/conversations",
        json={"title": "A", "visibility": "private"},
        headers=csrf_headers(csrf),
    ).json()
    conv_b = client.post(
        "/api/conversations",
        json={"title": "B", "visibility": "private"},
        headers=csrf_headers(csrf),
    ).json()
    _upload(client, csrf, "a.txt", b"a", conversationId=conv_a["id"])

    listed = client.get(
        "/api/attachments",
        params={"conversationId": conv_b["id"]},
        headers=csrf_headers(csrf),
    )
    assert listed.status_code == 200, listed.text
    assert listed.json()["attachments"] == []
