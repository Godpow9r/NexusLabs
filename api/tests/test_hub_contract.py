"""Contract checks for fields the dashboard consumes."""

from __future__ import annotations

from fastapi.testclient import TestClient

from conftest import DEVELOPER, OWNER, csrf_headers, login


def test_project_status_and_progress_are_real(client: TestClient):
    csrf = login(client, OWNER)
    project = client.post(
        "/api/projects",
        json={"name": "Progress", "vision": "v"},
        headers=csrf_headers(csrf),
    ).json()
    assert project["status"] == "active"
    assert project["progress"]["handoffsTotal"] == 0
    assert project["progress"]["percent"] is None

    handoff = client.post(
        f"/api/projects/{project['id']}/handoffs",
        json={"title": "First"},
        headers=csrf_headers(csrf),
    ).json()
    detail = client.get(f"/api/projects/{project['id']}", headers=csrf_headers(csrf)).json()
    assert detail["progress"]["handoffsTotal"] == 1
    assert detail["progress"]["handoffsCompleted"] == 0
    assert detail["progress"]["percent"] == 0

    client.post(
        f"/api/projects/{project['id']}/handoffs/{handoff['id']}/advance",
        json={"action": "receive"},
        headers=csrf_headers(csrf),
    )
    client.post(
        f"/api/projects/{project['id']}/handoffs/{handoff['id']}/advance",
        json={"action": "complete"},
        headers=csrf_headers(csrf),
    )
    detail = client.get(f"/api/projects/{project['id']}", headers=csrf_headers(csrf)).json()
    assert detail["progress"]["handoffsCompleted"] == 1
    assert detail["progress"]["percent"] == 100


def test_frontend_camel_case_bodies_accepted(client: TestClient):
    csrf = login(client, OWNER)
    project = client.post(
        "/api/projects",
        json={"name": "Camel", "vision": "v"},
        headers=csrf_headers(csrf),
    ).json()

    conversation = client.post(
        "/api/conversations",
        json={"title": "Linked", "visibility": "private", "projectId": project["id"]},
        headers=csrf_headers(csrf),
    )
    assert conversation.status_code == 201, conversation.text
    assert conversation.json()["projectId"] == project["id"]

    handoff = client.post(
        f"/api/projects/{project['id']}/handoffs",
        json={
            "title": "Camel handoff",
            "completedWork": "done",
            "outstandingWork": "rest",
            "blockers": "none",
            "nextSteps": "ship",
        },
        headers=csrf_headers(csrf),
    )
    assert handoff.status_code == 201, handoff.text
    body = handoff.json()
    assert body["completedWork"] == "done"
    assert body["nextSteps"] == "ship"
    assert body["authorName"] == "Chifundo"

    copilot = client.post(
        "/api/copilot/ask",
        json={"question": "What is left?", "projectId": project["id"]},
        headers=csrf_headers(csrf),
    )
    assert copilot.status_code == 200, copilot.text
    assert copilot.json()["sources"][0]["type"] == "project"


def test_feedback_and_decision_include_author_name(client: TestClient):
    csrf = login(client, OWNER)
    project = client.post(
        "/api/projects",
        json={"name": "Authors", "vision": "v"},
        headers=csrf_headers(csrf),
    ).json()
    client.post(
        f"/api/projects/{project['id']}/feedback",
        json={"message": "Nice"},
        headers=csrf_headers(csrf),
    )
    client.post(
        f"/api/projects/{project['id']}/decisions",
        json={"title": "Decide", "content": "Because"},
        headers=csrf_headers(csrf),
    )
    feedback = client.get(
        f"/api/projects/{project['id']}/feedback", headers=csrf_headers(csrf)
    ).json()["feedback"]
    decisions = client.get(
        f"/api/projects/{project['id']}/decisions", headers=csrf_headers(csrf)
    ).json()["decisions"]
    assert feedback[0]["authorName"] == "Chifundo"
    assert decisions[0]["authorName"] == "Chifundo"


def test_duplicate_folder_mapping_conflict(client: TestClient):
    csrf = login(client, OWNER)
    project = client.post(
        "/api/projects",
        json={"name": "Folders", "vision": "v"},
        headers=csrf_headers(csrf),
    ).json()
    devices = client.get("/api/devices", headers=csrf_headers(csrf)).json()["devices"]
    own_device = next(d for d in devices if d["ownerId"] is not None and "Chifundo" in d["ownerName"])
    payload = {"deviceId": own_device["id"], "localPath": "C:/work/folder"}
    first = client.post(
        f"/api/projects/{project['id']}/folders",
        json=payload,
        headers=csrf_headers(csrf),
    )
    assert first.status_code == 200, first.text
    second = client.post(
        f"/api/projects/{project['id']}/folders",
        json=payload,
        headers=csrf_headers(csrf),
    )
    assert second.status_code == 409, second.text


def test_conversation_payload_includes_members_and_project(client: TestClient):
    csrf = login(client, OWNER)
    project = client.post(
        "/api/projects",
        json={"name": "Payload", "vision": "v"},
        headers=csrf_headers(csrf),
    ).json()
    members = client.get("/api/workspace/members", headers=csrf_headers(csrf)).json()["members"]
    dev_id = next(m["id"] for m in members if m["email"] == DEVELOPER["email"])
    conv = client.post(
        "/api/conversations",
        json={
            "title": "Team",
            "visibility": "shared",
            "projectId": project["id"],
            "members": [dev_id],
        },
        headers=csrf_headers(csrf),
    )
    assert conv.status_code == 201, conv.text
    detail = client.get(
        f"/api/conversations/{conv.json()['id']}", headers=csrf_headers(csrf)
    ).json()
    assert detail["projectId"] == project["id"]
    names = {m["id"]: m["displayName"] for m in detail["members"]}
    assert set(names) == {detail["createdBy"], dev_id}
    assert "Chifundo" in names.values()
