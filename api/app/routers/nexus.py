"""Nexus Link endpoints. These authenticate with a device credential, not a cookie."""

from __future__ import annotations

import json
import sqlite3

from fastapi import APIRouter, Depends, HTTPException, Response

from ..config import get_settings
from ..db import get_db
from ..schemas import DeviceRegisterIn, PreviewAuthorizeIn, ViewDecisionIn
from ..security import (
    digest,
    iso,
    new_device_token,
    parse_ts,
    require_device,
    token_hint,
    utcnow,
)

router = APIRouter(prefix="/api/nexus", tags=["nexus-link"])


def _device_payload(device: sqlite3.Row, db: sqlite3.Connection) -> dict:
    owner = db.execute(
        "SELECT display_name, email FROM users WHERE id = ?", (device["owner_id"],)
    ).fetchone()
    return {
        "deviceId": device["id"],
        "displayName": device["display_name"],
        "platform": device["platform"],
        "appVersion": device["app_version"],
        "status": device["status"],
        "approved": device["status"] == "approved",
        "ownerName": owner["display_name"] if owner else "Unknown",
        "lastSeenAt": device["last_seen_at"],
        "permissions": json.loads(device["permissions"]) if device["permissions"] else {},
    }


@router.post("/register", status_code=201)
def register_device(payload: DeviceRegisterIn, db: sqlite3.Connection = Depends(get_db)) -> dict:
    token_row = db.execute(
        "SELECT * FROM device_enrollment_tokens WHERE token_hash = ?",
        (digest(payload.enrollment_token),),
    ).fetchone()
    if token_row is None or token_row["used_at"]:
        raise HTTPException(status_code=400, detail="Enrolment token is not valid or was already used.")
    expires = parse_ts(token_row["expires_at"])
    if expires is None or expires <= utcnow():
        raise HTTPException(status_code=400, detail="Enrolment token has expired.")

    device = db.execute(
        "SELECT * FROM devices WHERE id = ?", (token_row["device_id"],)
    ).fetchone()
    if device is None:
        raise HTTPException(status_code=400, detail="Enrolment token is not linked to a workstation.")
    if device["status"] == "revoked":
        raise HTTPException(
            status_code=409, detail="This workstation was revoked. Ask the owner to reset it."
        )

    credential = new_device_token()
    now = iso(utcnow())
    db.execute(
        "UPDATE devices SET credential_hash = ?, credential_hint = ?, enrolled_at = ?,"
        " app_version = ?, platform = ?, display_name = COALESCE(?, display_name)"
        " WHERE id = ?",
        (
            digest(credential),
            token_hint(credential),
            now,
            payload.app_version,
            payload.platform,
            payload.display_name,
            device["id"],
        ),
    )
    db.execute(
        "UPDATE device_enrollment_tokens SET used_at = ? WHERE token_hash = ?",
        (now, token_row["token_hash"]),
    )
    db.commit()

    device = db.execute("SELECT * FROM devices WHERE id = ?", (device["id"],)).fetchone()
    return {
        "deviceId": device["id"],
        "deviceToken": credential,
        "status": device["status"],
        "approved": device["status"] == "approved",
        "permissions": json.loads(device["permissions"]) if device["permissions"] else {},
        "note": "Store this credential in the operating-system credential store. It is shown once.",
    }


@router.get("/me")
def nexus_me(device: sqlite3.Row = Depends(require_device), db: sqlite3.Connection = Depends(get_db)) -> dict:
    return {"device": _device_payload(device, db), "serverTime": iso(utcnow())}


@router.post("/heartbeat")
def heartbeat(
    device: sqlite3.Row = Depends(require_device),
    db: sqlite3.Connection = Depends(get_db),
) -> dict:
    settings = get_settings()
    now = utcnow()
    last_seen = parse_ts(device["last_seen_at"])
    # Accept a heartbeat at most every 5 seconds to keep writes cheap.
    if last_seen is None or (now - last_seen).total_seconds() >= 5:
        db.execute(
            "UPDATE devices SET last_seen_at = ? WHERE id = ?",
            (iso(now), device["id"]),
        )
        db.commit()
        device = db.execute("SELECT * FROM devices WHERE id = ?", (device["id"],)).fetchone()

    db.execute(
        "UPDATE view_requests SET status = 'expired'"
        " WHERE device_id = ? AND status IN ('awaiting_local_approval', 'approved')"
        " AND expires_at <= ?",
        (device["id"], iso(now)),
    )
    db.commit()

    pending = db.execute(
        "SELECT * FROM view_requests WHERE device_id = ? AND status = 'awaiting_local_approval'"
        " ORDER BY created_at",
        (device["id"],),
    ).fetchall()

    return {
        "device": _device_payload(device, db),
        "approved": device["status"] == "approved",
        "serverTime": iso(now),
        "heartbeatIntervalSeconds": 30,
        "onlineWindowSeconds": settings.online_window_seconds,
        "pendingViewRequests": [
            {
                "id": row["id"],
                "note": row["note"],
                "createdAt": row["created_at"],
                "expiresAt": row["expires_at"],
            }
            for row in pending
        ],
        "capabilities": {
            "screenStreaming": "not_implemented",
            "remoteControl": "not_implemented",
            "previewTransport": "available",
        },
    }


@router.post("/view-requests/{request_id}/respond")
def respond_to_view_request(
    request_id: str,
    payload: ViewDecisionIn,
    device: sqlite3.Row = Depends(require_device),
    db: sqlite3.Connection = Depends(get_db),
) -> dict:
    row = db.execute(
        "SELECT * FROM view_requests WHERE id = ? AND device_id = ?",
        (request_id, device["id"]),
    ).fetchone()
    if row is None:
        raise HTTPException(status_code=404, detail="Request not found for this workstation.")
    if row["status"] != "awaiting_local_approval":
        raise HTTPException(status_code=409, detail="This request is not waiting for a decision.")
    if device["status"] != "approved":
        raise HTTPException(status_code=403, detail="This workstation is not approved.")

    now = iso(utcnow())
    status = "approved" if payload.decision == "approve" else "denied"
    db.execute(
        "UPDATE view_requests SET status = ?, responded_at = ? WHERE id = ?",
        (status, now, request_id),
    )
    db.commit()
    return {
        "id": request_id,
        "status": status,
        "respondedAt": now,
        "transport": {
            "screenStreaming": "not_implemented",
            "note": "The local decision is recorded. No screen stream starts in this milestone.",
        },
    }


@router.post("/disconnect", status_code=204)
def disconnect(
    device: sqlite3.Row = Depends(require_device),
    db: sqlite3.Connection = Depends(get_db),
) -> Response:
    now = iso(utcnow())
    db.execute(
        "UPDATE devices SET credential_hash = NULL, credential_hint = NULL, status = 'pending',"
        " approved_at = NULL, approved_by = NULL, last_seen_at = NULL WHERE id = ?",
        (device["id"],),
    )
    db.execute(
        "UPDATE view_requests SET status = 'cancelled', ended_at = ?"
        " WHERE device_id = ? AND status IN ('awaiting_local_approval', 'approved')",
        (now, device["id"]),
    )
    db.commit()
    return Response(status_code=204)


@router.get("/servers")
def list_device_servers(
    device: sqlite3.Row = Depends(require_device),
    db: sqlite3.Connection = Depends(get_db),
) -> dict:
    """Return authoritative registered development servers for this device."""
    rows = db.execute(
        "SELECT id, project_id, project_name, port, start_path, created_at"
        " FROM registered_servers WHERE device_id = ? ORDER BY created_at",
        (device["id"],),
    ).fetchall()
    return {
        "servers": [
            {
                "id": row["id"],
                "projectId": row["project_id"],
                "projectName": row["project_name"],
                "port": row["port"],
                "startPath": row["start_path"],
                "createdAt": row["created_at"],
            }
            for row in rows
        ]
    }


@router.post("/previews/authorize")
def authorize_preview_tunnel(
    payload: PreviewAuthorizeIn,
    device: sqlite3.Row = Depends(require_device),
    db: sqlite3.Connection = Depends(get_db),
) -> dict:
    """Validate a preview session and return its authoritative server and port.

    Nexus Link calls this with its keyring device credential before prompting
    the local user, so the workstation never trusts a browser-supplied port.
    """
    if device["status"] != "approved":
        raise HTTPException(status_code=403, detail="This workstation is not approved.")
    preview = db.execute(
        "SELECT * FROM previews WHERE id = ?", (payload.preview_id,)
    ).fetchone()
    if preview is None:
        raise HTTPException(status_code=404, detail="Preview not found.")
    if preview["status"] != "active":
        raise HTTPException(status_code=410, detail="Preview has ended.")
    if preview["publisher_device_id"] != device["id"]:
        raise HTTPException(status_code=403, detail="Preview does not belong to this device.")
    if preview["access_token_hash"] != digest(payload.access_token):
        raise HTTPException(status_code=401, detail="Invalid preview access token.")
    expires = parse_ts(preview["expires_at"])
    if expires is None or expires <= utcnow():
        db.execute("UPDATE previews SET status = 'expired' WHERE id = ?", (preview["id"],))
        db.commit()
        raise HTTPException(status_code=410, detail="Preview access token has expired.")
    server = db.execute(
        "SELECT * FROM registered_servers WHERE id = ?", (preview["registered_server_id"],)
    ).fetchone()
    if server is None or server["device_id"] != device["id"]:
        raise HTTPException(status_code=403, detail="Registered server does not belong to this device.")
    port = int(server["port"])
    if not (1024 <= port <= 65535):
        raise HTTPException(status_code=400, detail="Registered server port is out of range.")
    return {
        "previewId": preview["id"],
        "registeredServerId": server["id"],
        "projectId": server["project_id"],
        "projectName": server["project_name"],
        "port": port,
        "startPath": server["start_path"],
        "expiresAt": preview["expires_at"],
    }


@router.get("/contract")
def contract() -> dict:
    """Public description of what Nexus Link may and may not do in this milestone."""
    return {
        "product": "Nexus Link",
        "milestone": "Device identity foundation",
        "endpoints": {
            "register": "POST /api/nexus/register",
            "heartbeat": "POST /api/nexus/heartbeat",
            "me": "GET /api/nexus/me",
            "respond": "POST /api/nexus/view-requests/{id}/respond",
            "disconnect": "POST /api/nexus/disconnect",
            "servers": "GET /api/nexus/servers",
            "authorizePreview": "POST /api/nexus/previews/authorize",
            "previewTunnel": "WebSocket /api/previews/ws/publisher/{previewId}",
        },
        "auth": "Authorization: Bearer <device credential>",
        "heartbeatSeconds": 30,
        "permitted": [
            "register with a one-time enrolment token",
            "report presence every 30 seconds",
            "list pending view-only requests",
            "record a local approve or deny decision",
            "disconnect and revoke its own credential",
            "open a live preview tunnel after the dashboard request and local confirmation on this workstation",
        ],
        "notPermitted": [
            "remote screen capture or streaming",
            "remote mouse or keyboard control",
            "arbitrary command execution",
            "unrestricted file access",
            "reading the local network beyond the configured development server list",
            "file uploads through previews",
            "forwarding to any local port other than the shared development server",
        ],
        "previewTransport": "available",
    }
