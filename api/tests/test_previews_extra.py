"""Live Previews hardening tests: duplicate servers, proxy limits and guards."""

from __future__ import annotations

import base64
import logging
import threading
import time

from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from app.db import connect
from app.routers import preview as preview_router
from conftest import DEVELOPER, OWNER, csrf_headers, devices_by_name, enrollment_device, login, logout


def _approved_device(client: TestClient, csrf: str):
    device = devices_by_name(client)["Chifundo's workstation"]
    token = enrollment_device(client, csrf, device["id"])["token"]
    reg = client.post(
        "/api/nexus/register",
        json={"enrollmentToken": token, "platform": "Windows", "appVersion": "0.1.0"},
    )
    assert reg.status_code == 201, reg.text
    cred = reg.json()["deviceToken"]
    approve = client.post(
        f"/api/devices/{device['id']}/approve", headers=csrf_headers(csrf)
    )
    assert approve.status_code == 200, approve.text
    return device, cred


def _create_preview(client: TestClient, csrf: str, project_name: str, port: int = 3000):
    device, cred = _approved_device(client, csrf)
    server = client.post(
        "/api/previews/servers",
        json={"projectName": project_name, "port": port, "deviceId": device["id"]},
        headers=csrf_headers(csrf),
    )
    assert server.status_code == 201, server.text
    preview = client.post(
        "/api/previews",
        json={
            "registeredServerId": server.json()["id"],
            "publisherDeviceId": device["id"],
        },
        headers=csrf_headers(csrf),
    )
    assert preview.status_code == 201, preview.text
    return preview.json(), device, cred


def test_duplicate_registered_server_returns_conflict(client: TestClient):
    csrf = login(client, OWNER)
    device, _ = _approved_device(client, csrf)
    body = {"projectName": "Duplicate", "port": 3100, "deviceId": device["id"]}
    first = client.post("/api/previews/servers", json=body, headers=csrf_headers(csrf))
    assert first.status_code == 201, first.text
    second = client.post("/api/previews/servers", json=body, headers=csrf_headers(csrf))
    assert second.status_code == 409, second.text
    assert "already registered" in second.json()["detail"]


def test_preview_url_points_to_real_viewer_proxy(client: TestClient):
    csrf = login(client, OWNER)
    preview, device, _ = _create_preview(client, csrf, "UrlProject")
    url = preview["previewUrl"]
    assert url.startswith(f"/api/previews/view/{preview['previewId']}/")
    assert f"token={preview['accessToken']}" in url
    # Without a connected publisher the proxy answers 503, not 404.
    response = client.get(url)
    assert response.status_code == 503, response.text


def test_viewer_proxy_rejects_file_uploads_and_file_scheme(client: TestClient):
    csrf = login(client, OWNER)
    preview, _, _ = _create_preview(client, csrf, "NoUploadProject")
    base = f"/api/previews/view/{preview['previewId']}/"
    token = preview["accessToken"]

    upload = client.post(
        base + "?token=" + token,
        files={"file": ("a.txt", b"data", "text/plain")},
    )
    assert upload.status_code == 415, upload.text
    assert "uploads are not allowed" in upload.json()["detail"]

    file_url = client.get(base + "?token=" + token + "&next=file:///C:/secret")
    assert file_url.status_code == 400, file_url.text


def test_viewer_proxy_rate_limits_ten_requests_per_second(client: TestClient):
    csrf = login(client, OWNER)
    preview, _, _ = _create_preview(client, csrf, "RateProject")
    url = preview["previewUrl"]
    statuses = [client.get(url).status_code for _ in range(10)]
    assert statuses == [503] * 10
    limited = client.get(url)
    assert limited.status_code == 429, limited.text
    assert limited.headers.get("Retry-After") == "1"


def test_viewer_proxy_ignores_cookie_csrf_for_token_route(client: TestClient):
    csrf = login(client, OWNER)
    preview, _, _ = _create_preview(client, csrf, "CsrfProject")
    preview_id = preview["previewId"]
    # Logged-in browser POST to the token-authenticated preview route without a
    # CSRF header must not fail with the cookie CSRF error.
    response = client.post(f"/api/previews/view/{preview_id}/?token=wrong")
    assert response.status_code == 401, response.text
    assert "CSRF" not in response.text


def test_publisher_websocket_rejects_invalid_credentials(client: TestClient):
    csrf = login(client, OWNER)
    preview, _, _ = _create_preview(client, csrf, "WsProject")
    preview_id = preview["previewId"]
    with client.websocket_connect(f"/api/previews/ws/publisher/{preview_id}") as ws:
        ws.send_json({"type": "auth", "device_token": "ndl_wrong", "access_token": "wrong"})
        try:
            ws.receive_json()
            raise AssertionError("expected the websocket to close")
        except WebSocketDisconnect as exc:
            assert exc.code == 4004


class _FakeTunnel:
    def __init__(self):
        self.sent = []

    async def send_json(self, msg):
        self.sent.append(msg)
        future = preview_router._pending_requests[msg["request_id"]]
        future.set_result(
            {
                "status": 200,
                "headers": {"content-type": "text/plain", "set-cookie": "dev_session=1"},
                "body": base64.b64encode(b"from local dev server").decode("ascii"),
            }
        )

    async def close(self):
        pass


def test_viewer_proxy_strips_viewer_secrets_and_dev_cookies(client: TestClient):
    csrf = login(client, OWNER)
    preview, _, _ = _create_preview(client, csrf, "ProxyProject")
    preview_id = preview["previewId"]
    token = preview["accessToken"]
    fake = _FakeTunnel()
    preview_router._publisher_tunnels[preview_id] = fake
    try:
        response = client.post(
            f"/api/previews/view/{preview_id}/api/echo?token={token}&hello=1",
            json={"hello": True},
        )
        assert response.status_code == 200, response.text
        assert response.content == b"from local dev server"
        assert "set-cookie" not in response.headers
        forwarded = fake.sent[0]
        assert forwarded["path"] == "/api/echo"
        assert forwarded["method"] == "POST"
        lowered = {k.lower() for k in forwarded["headers"]}
        assert "cookie" not in lowered
        assert "authorization" not in lowered
        assert "x-csrf-token" not in lowered
        assert "token" not in forwarded["query"]
        assert "hello=1" in forwarded["query"]
    finally:
        preview_router._publisher_tunnels.pop(preview_id, None)
        preview_router._request_times.pop(preview_id, None)
        preview_router._viewer_seen.discard(preview_id)


def test_viewer_proxy_requires_a_signed_in_founder(client: TestClient):
    csrf = login(client, OWNER)
    preview, _, _ = _create_preview(client, csrf, "SessionProject")
    url = preview["previewUrl"]
    logout(client, csrf)
    response = client.get(url)
    assert response.status_code == 401, response.text


def test_revoked_preview_proxy_returns_gone(client: TestClient):
    csrf = login(client, OWNER)
    preview, _, _ = _create_preview(client, csrf, "GoneProject")
    preview_id = preview["previewId"]
    token = preview["accessToken"]
    revoke = client.delete(f"/api/previews/{preview_id}", headers=csrf_headers(csrf))
    assert revoke.status_code == 204
    response = client.get(f"/api/previews/view/{preview_id}/?token={token}")
    assert response.status_code == 410, response.text


def _register_device(client: TestClient, csrf: str, device_name: str):
    device = devices_by_name(client)[device_name]
    token = enrollment_device(client, csrf, device["id"])["token"]
    reg = client.post(
        "/api/nexus/register",
        json={"enrollmentToken": token, "platform": "Windows", "appVersion": "0.1.0"},
    )
    assert reg.status_code == 201, reg.text
    cred = reg.json()["deviceToken"]
    approve = client.post(
        f"/api/devices/{device['id']}/approve", headers=csrf_headers(csrf)
    )
    assert approve.status_code == 200, approve.text
    return device, cred


def _invite_and_accept(client: TestClient, owner_csrf: str, email: str, name: str, password: str = "OutsiderPass123!"):
    invite = client.post(
        "/api/workspace/invites",
        json={"email": email, "role": "developer"},
        headers=csrf_headers(owner_csrf),
    )
    assert invite.status_code == 201, invite.text
    token = invite.json()["token"]
    logout(client, owner_csrf)
    accepted = client.post(
        "/api/auth/accept-invite",
        json={"token": token, "displayName": name, "password": password},
    )
    assert accepted.status_code == 201, accepted.text
    return {"email": email, "password": password, "name": name}


def _user_id_by_email(client: TestClient, csrf: str, email: str) -> str:
    members = client.get("/api/workspace/members", headers=csrf_headers(csrf)).json()["members"]
    return next(m["id"] for m in members if m["email"] == email)


def test_revoke_preview_closes_active_websocket_and_clears_state(client: TestClient):
    csrf = login(client, OWNER)
    preview, device, cred = _create_preview(client, csrf, "LiveCloseProject", port=3200)
    preview_id = preview["previewId"]
    access_token = preview["accessToken"]
    servers = client.get("/api/previews/servers", headers=csrf_headers(csrf)).json()["servers"]
    server_id = next(s["id"] for s in servers if s["projectName"] == "LiveCloseProject")

    disconnected = {}
    auth_reply = {}

    def _ws_worker():
        try:
            with client.websocket_connect(f"/api/previews/ws/publisher/{preview_id}") as ws:
                ws.send_json(
                    {
                        "type": "auth",
                        "device_token": cred,
                        "access_token": access_token,
                        "registered_server_id": server_id,
                        "port": 3200,
                    }
                )
                auth_reply["msg"] = ws.receive_json()
                ws.receive_json()
                disconnected["error"] = "did not disconnect"
        except WebSocketDisconnect as exc:
            disconnected["code"] = exc.code
        except Exception as exc:
            disconnected["error"] = repr(exc)

    thread = threading.Thread(target=_ws_worker, daemon=True)
    thread.start()
    deadline = time.monotonic() + 5.0
    while preview_id not in preview_router._publisher_tunnels and time.monotonic() < deadline:
        time.sleep(0.02)
    assert preview_id in preview_router._publisher_tunnels, f"tunnel did not connect: {auth_reply} {disconnected}"
    assert auth_reply["msg"]["type"] == "auth_ok"
    assert auth_reply["msg"]["registered_server_id"] == server_id
    assert auth_reply["msg"]["port"] == 3200

    revoke = client.delete(f"/api/previews/{preview_id}", headers=csrf_headers(csrf))
    assert revoke.status_code == 204
    thread.join(timeout=5.0)
    assert not thread.is_alive(), "WebSocket worker did not exit after revocation"
    assert "error" not in disconnected, disconnected
    assert preview_id not in preview_router._publisher_tunnels

    status = client.get(f"/api/previews/{preview_id}", headers=csrf_headers(csrf)).json()
    assert status["status"] == "revoked"
    assert status["publisherConnected"] is False
    proxy = client.get(f"/api/previews/view/{preview_id}/?token={access_token}")
    assert proxy.status_code == 410


def test_revoke_preview_persists_db_revocation_when_tunnel_close_raises(client: TestClient, caplog):
    csrf = login(client, OWNER)
    preview, _, _ = _create_preview(client, csrf, "CloseErrorProject", port=3210)
    preview_id = preview["previewId"]

    class _BrokenTunnel:
        async def close(self):
            raise RuntimeError("boom closing websocket")

    preview_router._publisher_tunnels[preview_id] = _BrokenTunnel()
    with caplog.at_level(logging.WARNING, logger="app.routers.preview"):
        revoke = client.delete(f"/api/previews/{preview_id}", headers=csrf_headers(csrf))
    assert revoke.status_code == 204
    assert preview_id not in preview_router._publisher_tunnels
    assert any("Failed to close publisher WebSocket" in rec.message for rec in caplog.records)
    status = client.get(f"/api/previews/{preview_id}", headers=csrf_headers(csrf)).json()
    assert status["status"] == "revoked"


def test_nexus_authorize_and_servers_validate_registered_server_and_device(client: TestClient):
    csrf = login(client, OWNER)
    owner_device, owner_cred = _approved_device(client, csrf)
    dev_device, dev_cred = _register_device(client, csrf, "Denzel's workstation")

    server = client.post(
        "/api/previews/servers",
        json={"projectName": "AuthzApp", "port": 3300, "deviceId": owner_device["id"]},
        headers=csrf_headers(csrf),
    ).json()
    preview = client.post(
        "/api/previews",
        json={"registeredServerId": server["id"], "publisherDeviceId": owner_device["id"]},
        headers=csrf_headers(csrf),
    ).json()

    listed = client.get(
        "/api/nexus/servers", headers={"Authorization": f"Bearer {owner_cred}"}
    )
    assert listed.status_code == 200, listed.text
    assert [s["port"] for s in listed.json()["servers"]] == [3300]

    ok = client.post(
        "/api/nexus/previews/authorize",
        json={"previewId": preview["previewId"], "accessToken": preview["accessToken"]},
        headers={"Authorization": f"Bearer {owner_cred}"},
    )
    assert ok.status_code == 200, ok.text
    assert ok.json()["registeredServerId"] == server["id"]
    assert ok.json()["port"] == 3300

    wrong_device = client.post(
        "/api/nexus/previews/authorize",
        json={"previewId": preview["previewId"], "accessToken": preview["accessToken"]},
        headers={"Authorization": f"Bearer {dev_cred}"},
    )
    assert wrong_device.status_code == 403

    wrong_token = client.post(
        "/api/nexus/previews/authorize",
        json={"previewId": preview["previewId"], "accessToken": "pt_wrong"},
        headers={"Authorization": f"Bearer {owner_cred}"},
    )
    assert wrong_token.status_code == 401

    missing = client.post(
        "/api/nexus/previews/authorize",
        json={"previewId": "nonexistent", "accessToken": preview["accessToken"]},
        headers={"Authorization": f"Bearer {owner_cred}"},
    )
    assert missing.status_code == 404


def test_publisher_websocket_validates_server_port_and_device_approval(client: TestClient):
    csrf = login(client, OWNER)
    preview, device, cred = _create_preview(client, csrf, "HandshakeProject", port=3400)
    preview_id = preview["previewId"]
    access_token = preview["accessToken"]
    servers = client.get("/api/previews/servers", headers=csrf_headers(csrf)).json()["servers"]
    server_id = next(s["id"] for s in servers if s["projectName"] == "HandshakeProject")

    for payload in (
        {"type": "auth", "device_token": cred, "access_token": access_token, "registered_server_id": server_id, "port": 9999},
        {"type": "auth", "device_token": cred, "access_token": access_token, "registered_server_id": "wrong-server", "port": 3400},
        {"type": "auth", "device_token": cred, "access_token": access_token},
    ):
        with client.websocket_connect(f"/api/previews/ws/publisher/{preview_id}") as ws:
            ws.send_json(payload)
            try:
                ws.receive_json()
                raise AssertionError(f"expected disconnect for {payload}")
            except WebSocketDisconnect as exc:
                assert exc.code == 4009

    # Pending device with a credential must be rejected.
    conn = connect()
    try:
        conn.execute("UPDATE devices SET status = 'pending' WHERE id = ?", (device["id"],))
        conn.commit()
    finally:
        conn.close()
    with client.websocket_connect(f"/api/previews/ws/publisher/{preview_id}") as ws:
        ws.send_json(
            {
                "type": "auth",
                "device_token": cred,
                "access_token": access_token,
                "registered_server_id": server_id,
                "port": 3400,
            }
        )
        try:
            ws.receive_json()
            raise AssertionError("expected unapproved device to be rejected")
        except WebSocketDisconnect as exc:
            assert exc.code == 4004


def test_preview_visibility_for_publisher_viewer_and_unauthorized_users(client: TestClient):
    owner_csrf = login(client, OWNER)
    owner_device, _ = _approved_device(client, owner_csrf)
    dev_id = _user_id_by_email(client, owner_csrf, DEVELOPER["email"])
    outsider = _invite_and_accept(client, owner_csrf, "outsider@test.local", "Outsider")
    logout(client, login(client, outsider))

    owner_csrf = login(client, OWNER)
    shared_project = client.post(
        "/api/projects",
        json={"name": "SharedSite", "vision": "shared", "collaborators": [dev_id]},
        headers=csrf_headers(owner_csrf),
    ).json()
    shared_server = client.post(
        "/api/previews/servers",
        json={"projectName": "SharedSite", "port": 3500, "deviceId": owner_device["id"], "projectId": shared_project["id"]},
        headers=csrf_headers(owner_csrf),
    ).json()
    shared_preview = client.post(
        "/api/previews",
        json={"registeredServerId": shared_server["id"], "publisherDeviceId": owner_device["id"]},
        headers=csrf_headers(owner_csrf),
    ).json()

    # Publisher sees it, with no token exposed.
    owner_list = client.get("/api/previews", headers=csrf_headers(owner_csrf)).json()["previews"]
    assert len(owner_list) == 1
    assert owner_list[0]["canRevoke"] is True
    assert "accessToken" not in owner_list[0]
    assert "previewUrl" not in owner_list[0]

    # Authorised project member (second founder) sees it, cannot revoke it.
    dev_csrf = login(client, DEVELOPER)
    dev_list = client.get("/api/previews", headers=csrf_headers(dev_csrf)).json()["previews"]
    assert [p["id"] for p in dev_list] == [shared_preview["previewId"]]
    assert dev_list[0]["canRevoke"] is False
    assert "accessToken" not in dev_list[0]
    assert client.get(f"/api/previews/{shared_preview['previewId']}", headers=csrf_headers(dev_csrf)).status_code == 200
    assert client.delete(f"/api/previews/{shared_preview['previewId']}", headers=csrf_headers(dev_csrf)).status_code == 403

    # Unrelated user / non-member cannot list, inspect or proxy it even with the token.
    out_csrf = login(client, outsider)
    assert client.get("/api/previews", headers=csrf_headers(out_csrf)).json()["previews"] == []
    assert client.get(f"/api/previews/{shared_preview['previewId']}", headers=csrf_headers(out_csrf)).status_code == 403
    assert client.get(shared_preview["previewUrl"]).status_code == 403


def test_viewer_proxy_strips_mixed_case_set_cookie_and_records_actor(client: TestClient):
    csrf = login(client, OWNER)
    owner_id = _user_id_by_email(client, csrf, OWNER["email"])
    preview, _, _ = _create_preview(client, csrf, "HeaderCaseProject", port=3600)
    preview_id = preview["previewId"]
    token = preview["accessToken"]

    class _MixedHeaderTunnel:
        def __init__(self):
            self.sent = []

        async def send_json(self, msg):
            self.sent.append(msg)
            preview_router._pending_requests[msg["request_id"]].set_result(
                {
                    "status": 200,
                    "headers": {
                        "Content-Type": "text/plain",
                        "Set-Cookie": "evil=1",
                        "X-Custom": "ok",
                    },
                    "body": base64.b64encode(b"hello").decode("ascii"),
                }
            )

        async def close(self):
            pass

    fake = _MixedHeaderTunnel()
    preview_router._publisher_tunnels[preview_id] = fake
    try:
        resp = client.get(f"/api/previews/view/{preview_id}/?token={token}")
        assert resp.status_code == 200
        assert "set-cookie" not in {k.lower() for k in resp.headers}
        assert resp.headers.get("x-custom") == "ok"

        opt = client.options(f"/api/previews/view/{preview_id}/api/check?token={token}")
        assert opt.status_code == 200
        assert fake.sent[-1]["method"] == "OPTIONS"

        # Repeated requests reuse the same short-lived token.
        again = client.get(f"/api/previews/view/{preview_id}/app.js?token={token}")
        assert again.status_code == 200

        audit = client.get(f"/api/previews/{preview_id}/audit", headers=csrf_headers(csrf)).json()["events"]
        accessed = [e for e in audit if e["eventType"] == "preview_accessed"]
        assert len(accessed) == 1
        assert accessed[0]["actor"] == owner_id
    finally:
        preview_router._publisher_tunnels.pop(preview_id, None)
        preview_router._clear_preview_state(preview_id)


def test_viewer_proxy_blocks_encoded_traversal_and_file_scheme(client: TestClient):
    csrf = login(client, OWNER)
    preview, _, _ = _create_preview(client, csrf, "TraversalProject", port=3700)
    preview_id = preview["previewId"]
    token = preview["accessToken"]

    for bad_path in (
        f"/api/previews/view/{preview_id}/%2e%2e/secret?token={token}",
        f"/api/previews/view/{preview_id}/%252e%252e/secret?token={token}",
        f"/api/previews/view/{preview_id}/a%5cb?token={token}",
        f"/api/previews/view/{preview_id}/a%255cb?token={token}",
        f"/api/previews/view/{preview_id}/?token={token}&next=file%3a%2f%2f%2fC%3a%2fsecret",
        f"/api/previews/view/{preview_id}/?token={token}&next=file%253a%252f%252f%252fC%3a%2fsecret",
    ):
        resp = client.get(bad_path)
        assert resp.status_code == 400, f"{bad_path} returned {resp.status_code}: {resp.text}"


def test_register_server_rejects_unowned_device_and_non_member_project(client: TestClient):
    owner_csrf = login(client, OWNER)
    owner_device, _ = _approved_device(client, owner_csrf)
    private_project = client.post(
        "/api/projects",
        json={"name": "OwnerOnlyProject", "vision": "private"},
        headers=csrf_headers(owner_csrf),
    ).json()

    dev_csrf = login(client, DEVELOPER)
    dev_device, _ = _register_device(client, login(client, OWNER), "Denzel's workstation")
    dev_csrf = login(client, DEVELOPER)

    unowned = client.post(
        "/api/previews/servers",
        json={"projectName": "Sneaky", "port": 3800, "deviceId": owner_device["id"]},
        headers=csrf_headers(dev_csrf),
    )
    assert unowned.status_code == 403

    non_member_project = client.post(
        "/api/previews/servers",
        json={"projectName": "SneakyProject", "port": 3801, "deviceId": dev_device["id"], "projectId": private_project["id"]},
        headers=csrf_headers(dev_csrf),
    )
    assert non_member_project.status_code == 403
