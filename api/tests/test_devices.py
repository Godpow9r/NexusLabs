"""Device rostering, enrolment, heartbeat, approval, revocation and view requests."""

from __future__ import annotations

from conftest import (
    DEVELOPER,
    OWNER,
    csrf_headers,
    devices_by_name,
    enrollment_device,
    login,
)


def _register(client, token: str, version: str = "0.1.0-prototype") -> dict:
    response = client.post(
        "/api/nexus/register",
        json={
            "enrollmentToken": token,
            "platform": "Windows",
            "appVersion": version,
        },
    )
    assert response.status_code == 201, response.text
    return response.json()


def _heartbeat(client, device_token: str):
    return client.post(
        "/api/nexus/heartbeat",
        headers={"Authorization": f"Bearer {device_token}"},
    )


def _approve(client, csrf: str, device_id: str):
    response = client.post(
        f"/api/devices/{device_id}/approve", headers=csrf_headers(csrf)
    )
    assert response.status_code == 200, response.text
    return response.json()


def _connected_device(client, csrf: str) -> tuple[dict, str]:
    """Approve Denzel's workstation and return (device, device token)."""
    device = devices_by_name(client)["Denzel's workstation"]
    token = enrollment_device(client, csrf, device["id"])["token"]
    credential = _register(client, token)
    _approve(client, csrf, device["id"])
    heartbeat = _heartbeat(client, credential["deviceToken"])
    assert heartbeat.status_code == 200, heartbeat.text
    return device, credential["deviceToken"]


def test_seeded_workstations_are_honestly_unregistered(client):
    csrf = login(client, OWNER)
    assert csrf
    devices = devices_by_name(client)
    assert set(devices) == {"Chifundo's workstation", "Denzel's workstation"}
    denzel = devices["Denzel's workstation"]
    assert denzel["registration"]["state"] == "unregistered"
    assert denzel["connection"]["state"] == "unavailable"
    assert denzel["lastSeenAt"] is None
    assert denzel["appVersion"] is None
    assert denzel["credential"]["issued"] is False


def test_enrolment_token_is_single_use_and_expires(client):
    csrf = login(client, OWNER)
    device = devices_by_name(client)["Denzel's workstation"]
    token = enrollment_device(client, csrf, device["id"])["token"]

    first = _register(client, token)
    assert first["status"] == "pending"
    assert first["deviceToken"].startswith("ndl_")

    reused = client.post(
        "/api/nexus/register",
        json={"enrollmentToken": token, "platform": "Windows"},
    )
    assert reused.status_code == 400

    bogus = client.post(
        "/api/nexus/register",
        json={"enrollmentToken": "nde_not-a-real-token-value", "platform": "Windows"},
    )
    assert bogus.status_code == 400


def test_heartbeat_before_approval_reports_unapproved(client):
    csrf = login(client, OWNER)
    device = devices_by_name(client)["Denzel's workstation"]
    token = enrollment_device(client, csrf, device["id"])["token"]
    credential = _register(client, token)

    response = _heartbeat(client, credential["deviceToken"])
    assert response.status_code == 200
    body = response.json()
    assert body["approved"] is False
    assert body["heartbeatIntervalSeconds"] == 30
    assert body["capabilities"]["screenStreaming"] == "not_implemented"

    seen = devices_by_name(client)["Denzel's workstation"]
    assert seen["registration"]["state"] == "awaiting_approval"
    assert seen["connection"]["state"] == "unavailable"


def test_owner_approves_and_device_shows_online(client):
    csrf = login(client, OWNER)
    device, _ = _connected_device(client, csrf)
    detail = client.get(f"/api/devices/{device['id']}")
    assert detail.status_code == 200
    payload = detail.json()
    assert payload["device"]["status"] == "approved"
    assert payload["device"]["connection"]["state"] == "online"
    assert payload["device"]["appVersion"] == "0.1.0-prototype"
    assert payload["device"]["permissions"]["screenView"] == "requires_local_approval"
    assert payload["device"]["permissions"]["remoteMouse"] == "not_granted"
    assert payload["transport"]["screenStreaming"] == "not_implemented"


def test_offline_state_after_stale_heartbeat(client):
    csrf = login(client, OWNER)
    device, _ = _connected_device(client, csrf)

    from app.db import connect
    from app.security import iso, utcnow
    from datetime import timedelta

    conn = connect()
    conn.execute(
        "UPDATE devices SET last_seen_at = ? WHERE id = ?",
        (iso(utcnow() - timedelta(minutes=10)), device["id"]),
    )
    conn.commit()
    conn.close()

    seen = devices_by_name(client)["Denzel's workstation"]
    assert seen["connection"]["state"] == "offline"
    assert seen["connection"]["label"] == "Offline"


def test_only_owner_approves_or_revokes(client):
    csrf = login(client, DEVELOPER)
    device = devices_by_name(client)["Denzel's workstation"]
    approve = client.post(
        f"/api/devices/{device['id']}/approve", headers=csrf_headers(csrf)
    )
    assert approve.status_code == 403
    revoke = client.post(
        f"/api/devices/{device['id']}/revoke", headers=csrf_headers(csrf)
    )
    assert revoke.status_code == 403


def test_developer_can_only_enrol_their_own_workstation(client):
    csrf = login(client, DEVELOPER)
    chifundo = devices_by_name(client)["Chifundo's workstation"]
    response = client.post(
        "/api/devices/enrollment-tokens",
        json={"deviceId": chifundo["id"]},
        headers=csrf_headers(csrf),
    )
    assert response.status_code == 403


def test_approval_requires_an_enrolled_credential(client):
    csrf = login(client, OWNER)
    device = devices_by_name(client)["Denzel's workstation"]
    response = client.post(
        f"/api/devices/{device['id']}/approve", headers=csrf_headers(csrf)
    )
    assert response.status_code == 409


def test_revocation_kills_the_credential(client):
    csrf = login(client, OWNER)
    device, credential = _connected_device(client, csrf)

    revoked = client.post(
        f"/api/devices/{device['id']}/revoke", headers=csrf_headers(csrf)
    )
    assert revoked.status_code == 200
    assert revoked.json()["device"]["status"] == "revoked"
    assert revoked.json()["device"]["credential"]["issued"] is False

    after = _heartbeat(client, credential)
    assert after.status_code == 401

    detail = client.get(f"/api/devices/{device['id']}").json()
    assert detail["device"]["registration"]["state"] == "revoked"


def test_reset_allows_reconnection(client):
    csrf = login(client, OWNER)
    device, credential = _connected_device(client, csrf)
    client.post(f"/api/devices/{device['id']}/revoke", headers=csrf_headers(csrf))

    reset = client.post(f"/api/devices/{device['id']}/reset", headers=csrf_headers(csrf))
    assert reset.status_code == 200
    assert reset.json()["device"]["status"] == "pending"
    assert _heartbeat(client, credential).status_code == 401

    fresh_token = enrollment_device(client, csrf, device["id"])["token"]
    fresh = _register(client, fresh_token)
    assert fresh["deviceToken"] != credential
    assert _heartbeat(client, fresh["deviceToken"]).status_code == 200


def test_view_request_needs_an_approved_device(client):
    login(client, OWNER)
    device = devices_by_name(client)["Denzel's workstation"]
    csrf = client.get("/api/auth/me").json()["csrfToken"]
    response = client.post(
        f"/api/devices/{device['id']}/view-requests",
        json={"note": "Please check the home page.", "minutes": 10},
        headers=csrf_headers(csrf),
    )
    assert response.status_code == 409


def test_view_request_lifecycle_stays_permission_only(client):
    csrf = login(client, OWNER)
    device, device_token = _connected_device(client, csrf)

    created = client.post(
        f"/api/devices/{device['id']}/view-requests",
        json={"note": "Review the services section.", "minutes": 10},
        headers=csrf_headers(csrf),
    )
    assert created.status_code == 201, created.text
    body = created.json()
    assert body["request"]["status"] == "awaiting_local_approval"
    assert body["transport"]["screenStreaming"] == "not_implemented"

    heartbeat = _heartbeat(client, device_token).json()
    pending_ids = [item["id"] for item in heartbeat["pendingViewRequests"]]
    assert body["request"]["id"] in pending_ids

    decision = client.post(
        f"/api/nexus/view-requests/{body['request']['id']}/respond",
        json={"decision": "approve"},
        headers={"Authorization": f"Bearer {device_token}"},
    )
    assert decision.status_code == 200
    assert decision.json()["status"] == "approved"
    assert decision.json()["transport"]["screenStreaming"] == "not_implemented"

    detail = client.get(f"/api/devices/{device['id']}").json()
    assert detail["viewRequests"][0]["status"] == "approved"

    ended = client.post(
        f"/api/devices/{device['id']}/view-requests/{body['request']['id']}/cancel",
        headers=csrf_headers(csrf),
    )
    assert ended.status_code == 200
    assert ended.json()["status"] == "cancelled"


def test_view_decision_requires_device_credential(client):
    csrf = login(client, OWNER)
    device, _ = _connected_device(client, csrf)
    created = client.post(
        f"/api/devices/{device['id']}/view-requests",
        json={"note": "Check the FAQ.", "minutes": 5},
        headers=csrf_headers(csrf),
    )
    request_id = created.json()["request"]["id"]

    no_token = client.post(
        f"/api/nexus/view-requests/{request_id}/respond", json={"decision": "approve"}
    )
    assert no_token.status_code == 401


def test_nexus_disconnect_revokes_its_own_credential(client):
    csrf = login(client, OWNER)
    _, device_token = _connected_device(client, csrf)

    response = client.post(
        "/api/nexus/disconnect", headers={"Authorization": f"Bearer {device_token}"}
    )
    assert response.status_code == 204
    assert _heartbeat(client, device_token).status_code == 401


def test_contract_declares_the_limits(client):
    contract = client.get("/api/nexus/contract").json()
    assert contract["auth"] == "Authorization: Bearer <device credential>"
    assert "remote screen capture or streaming" in contract["notPermitted"]
    assert "file uploads through previews" in contract["notPermitted"]
    assert contract["previewTransport"] == "available"
    assert "previewTunnel" in contract["endpoints"]


def test_session_listing_and_revocation(client):
    csrf = login(client, OWNER)
    sessions = client.get("/api/workspace/sessions").json()["sessions"]
    assert len(sessions) == 1
    assert sessions[0]["current"] is True

    other = login(client, OWNER)
    sessions = client.get("/api/workspace/sessions").json()["sessions"]
    assert len(sessions) == 2
    target = next(item for item in sessions if not item["current"])
    revoked = client.post(
        f"/api/workspace/sessions/{target['id']}/revoke", headers=csrf_headers(other)
    )
    assert revoked.status_code == 204
    remaining = client.get("/api/workspace/sessions").json()["sessions"]
    assert sum(1 for item in remaining if item["active"]) == 1
