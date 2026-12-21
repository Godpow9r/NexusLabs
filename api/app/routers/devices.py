"""Device rostering, enrolment tokens, approval, revocation and view requests."""

from __future__ import annotations

import json
import sqlite3
from datetime import timedelta

from fastapi import APIRouter, Depends, HTTPException

from ..config import get_settings
from ..db import get_db
from ..schemas import EnrollmentIn, ViewRequestIn
from ..security import (
    digest,
    iso,
    minutes_from_now,
    new_enrollment_token,
    parse_ts,
    public_id,
    require_owner,
    require_user,
    utcnow,
)

router = APIRouter(prefix="/api/devices", tags=["devices"])

PERMISSIONS = {
    "screenView": "requires_local_approval",
    "remoteMouse": "not_granted",
    "remoteKeyboard": "not_granted",
    "fileAccess": "not_granted",
    "commandExecution": "not_granted",
    "previewSharing": "available",
    "credentialRevocable": True,
}

TEXT_LIMIT = 280


def _permissions() -> str:
    return json.dumps(PERMISSIONS, sort_keys=True)


def expire_view_requests(db: sqlite3.Connection) -> None:
    db.execute(
        "UPDATE view_requests SET status = 'expired'"
        " WHERE status IN ('awaiting_local_approval', 'approved') AND expires_at <= ?",
        (iso(utcnow()),),
    )
    db.commit()


def device_summary(row: sqlite3.Row) -> dict:
    settings = get_settings()
    now = utcnow()
    last_seen = parse_ts(row["last_seen_at"])
    has_credential = bool(row["credential_hash"])

    if row["status"] == "revoked":
        connection = ("revoked", "Access revoked")
    elif not has_credential:
        connection = ("unavailable", "Connection unavailable")
    elif row["status"] == "pending":
        connection = ("unavailable", "Waiting for approval")
    elif last_seen and (now - last_seen).total_seconds() <= settings.online_window_seconds:
        connection = ("online", "Online")
    elif last_seen:
        connection = ("offline", "Offline")
    else:
        connection = ("unavailable", "Connection unavailable")

    if row["status"] == "revoked":
        registration = ("revoked", "Registration revoked")
    elif not has_credential:
        registration = ("unregistered", "Not registered")
    elif row["status"] == "pending":
        registration = ("awaiting_approval", "Awaiting owner approval")
    else:
        registration = ("registered", "Approved device")

    return {
        "id": row["id"],
        "displayName": row["display_name"],
        "ownerId": row["owner_id"],
        "platform": row["platform"],
        "appVersion": row["app_version"],
        "status": row["status"],
        "createdAt": row["created_at"],
        "approvedAt": row["approved_at"],
        "revokedAt": row["revoked_at"],
        "enrolledAt": row["enrolled_at"],
        "lastSeenAt": row["last_seen_at"],
        "connection": {"state": connection[0], "label": connection[1]},
        "registration": {"state": registration[0], "label": registration[1]},
        "credential": {
            "issued": has_credential,
            "hint": row["credential_hint"],
        },
        "permissions": json.loads(row["permissions"]) if row["permissions"] else PERMISSIONS,
    }


def _get_device(db: sqlite3.Connection, device_id: str) -> sqlite3.Row:
    row = db.execute("SELECT * FROM devices WHERE id = ?", (device_id,)).fetchone()
    if row is None:
        raise HTTPException(status_code=404, detail="Device not found.")
    return row


def _can_manage_device(ctx: dict, device: sqlite3.Row) -> bool:
    return ctx["user"]["role"] == "owner" or device["owner_id"] == ctx["user"]["id"]


def _owner_name(db: sqlite3.Connection, owner_id: str) -> str:
    row = db.execute("SELECT display_name FROM users WHERE id = ?", (owner_id,)).fetchone()
    return row["display_name"] if row else "Unknown"


@router.get("")
def list_devices(ctx: dict = Depends(require_user), db: sqlite3.Connection = Depends(get_db)) -> dict:
    settings = get_settings()
    expire_view_requests(db)
    rows = db.execute(
        "SELECT devices.*, users.display_name AS owner_name FROM devices"
        " JOIN users ON users.id = devices.owner_id ORDER BY devices.created_at"
    ).fetchall()
    return {
        "devices": [
            {**device_summary(row), "ownerName": row["owner_name"]} for row in rows
        ],
        "serverTime": iso(utcnow()),
        "onlineWindowSeconds": settings.online_window_seconds,
        "permissionModel": PERMISSIONS,
    }


@router.get("/{device_id}")
def get_device(
    device_id: str, ctx: dict = Depends(require_user), db: sqlite3.Connection = Depends(get_db)
) -> dict:
    expire_view_requests(db)
    row = _get_device(db, device_id)
    settings = get_settings()
    pending = db.execute(
        "SELECT * FROM view_requests WHERE device_id = ? AND status = 'awaiting_local_approval'"
        " ORDER BY created_at DESC",
        (device_id,),
    ).fetchall()
    latest = db.execute(
        "SELECT * FROM view_requests WHERE device_id = ? ORDER BY created_at DESC LIMIT 5",
        (device_id,),
    ).fetchall()

    def request_view(request_row: sqlite3.Row) -> dict:
        requester = db.execute(
            "SELECT display_name FROM users WHERE id = ?", (request_row["requested_by"],)
        ).fetchone()
        return {
            "id": request_row["id"],
            "status": request_row["status"],
            "note": request_row["note"],
            "createdAt": request_row["created_at"],
            "expiresAt": request_row["expires_at"],
            "respondedAt": request_row["responded_at"],
            "endedAt": request_row["ended_at"],
            "requestedBy": requester["display_name"] if requester else "Unknown",
        }

    return {
        "device": {
            **device_summary(row),
            "ownerName": _owner_name(db, row["owner_id"]),
        },
        "viewRequests": [request_view(item) for item in latest],
        "pendingViewRequests": len(pending),
        "serverTime": iso(utcnow()),
        "onlineWindowSeconds": settings.online_window_seconds,
        "transport": {
            "screenStreaming": "not_implemented",
            "note": "View-only permission records only. No screen stream or remote control exists in this milestone.",
        },
    }


@router.post("/enrollment-tokens", status_code=201)
def create_enrollment_token(
    payload: EnrollmentIn,
    ctx: dict = Depends(require_user),
    db: sqlite3.Connection = Depends(get_db),
) -> dict:
    settings = get_settings()
    user = ctx["user"]

    if payload.device_id:
        device = _get_device(db, payload.device_id)
        if not _can_manage_device(ctx, device):
            raise HTTPException(status_code=403, detail="You cannot register this device.")
        if device["status"] == "revoked":
            raise HTTPException(
                status_code=409, detail="This device was revoked. Reset it before registering again."
            )
        if device["credential_hash"]:
            raise HTTPException(
                status_code=409,
                detail="This device already has a credential. Revoke it before issuing a new one.",
            )
    else:
        if not payload.display_name:
            raise HTTPException(status_code=400, detail="Give the workstation a name.")
        owner_id = payload.owner_id or user["id"]
        if owner_id != user["id"] and user["role"] != "owner":
            raise HTTPException(status_code=403, detail="Only the owner can register another founder's device.")
        owner = db.execute("SELECT id FROM users WHERE id = ?", (owner_id,)).fetchone()
        if owner is None:
            raise HTTPException(status_code=400, detail="Unknown founder account.")
        existing = db.execute(
            "SELECT * FROM devices WHERE owner_id = ? AND display_name = ?",
            (owner_id, payload.display_name),
        ).fetchone()
        if existing is not None:
            raise HTTPException(
                status_code=409, detail="A device with that name already exists for this founder."
            )
        device_id = public_id()
        db.execute(
            "INSERT INTO devices (id, owner_id, display_name, platform, status,"
            " permissions, created_at) VALUES (?, ?, ?, ?, 'pending', ?, ?)",
            (
                device_id,
                owner_id,
                payload.display_name,
                payload.platform or "Windows",
                _permissions(),
                iso(utcnow()),
            ),
        )
        db.commit()
        device = _get_device(db, device_id)

    token = new_enrollment_token()
    expires_at = minutes_from_now(settings.enrollment_ttl_minutes)
    db.execute(
        "INSERT INTO device_enrollment_tokens (token_hash, device_id, created_by,"
        " created_at, expires_at) VALUES (?, ?, ?, ?, ?)",
        (digest(token), device["id"], user["id"], iso(utcnow()), expires_at),
    )
    db.commit()
    return {
        "token": token,
        "deviceId": device["id"],
        "deviceName": device["display_name"],
        "expiresAt": expires_at,
        "ttlMinutes": settings.enrollment_ttl_minutes,
        "note": "Shown once. Enter it in Nexus Link on the workstation.",
    }


@router.post("/{device_id}/approve")
def approve_device(
    device_id: str, ctx: dict = Depends(require_owner), db: sqlite3.Connection = Depends(get_db)
) -> dict:
    device = _get_device(db, device_id)
    if device["status"] == "revoked":
        raise HTTPException(status_code=409, detail="Reset this device before approving it.")
    if not device["credential_hash"]:
        raise HTTPException(
            status_code=409, detail="The workstation must enrol through Nexus Link first."
        )
    db.execute(
        "UPDATE devices SET status = 'approved', approved_at = ?, approved_by = ? WHERE id = ?",
        (iso(utcnow()), ctx["user"]["id"], device_id),
    )
    db.commit()
    return {"device": device_summary(_get_device(db, device_id))}


@router.post("/{device_id}/revoke")
def revoke_device(
    device_id: str, ctx: dict = Depends(require_owner), db: sqlite3.Connection = Depends(get_db)
) -> dict:
    device = _get_device(db, device_id)
    if device["status"] == "revoked":
        return {"device": device_summary(device)}
    now = iso(utcnow())
    db.execute(
        "UPDATE devices SET status = 'revoked', revoked_at = ?, credential_hash = NULL,"
        " credential_hint = NULL, last_seen_at = NULL WHERE id = ?",
        (now, device_id),
    )
    db.execute(
        "UPDATE device_enrollment_tokens SET used_at = ?"
        " WHERE device_id = ? AND used_at IS NULL",
        (now, device_id),
    )
    db.execute(
        "UPDATE view_requests SET status = 'cancelled', ended_at = ?"
        " WHERE device_id = ? AND status IN ('awaiting_local_approval', 'approved')",
        (now, device_id),
    )
    db.commit()
    return {"device": device_summary(_get_device(db, device_id))}


@router.post("/{device_id}/reset")
def reset_device(
    device_id: str, ctx: dict = Depends(require_owner), db: sqlite3.Connection = Depends(get_db)
) -> dict:
    _get_device(db, device_id)
    now = iso(utcnow())
    db.execute(
        "UPDATE devices SET status = 'pending', credential_hash = NULL, credential_hint = NULL,"
        " revoked_at = NULL, approved_at = NULL, approved_by = NULL, last_seen_at = NULL"
        " WHERE id = ?",
        (device_id,),
    )
    db.execute(
        "UPDATE device_enrollment_tokens SET used_at = ?"
        " WHERE device_id = ? AND used_at IS NULL",
        (now, device_id),
    )
    db.commit()
    return {"device": device_summary(_get_device(db, device_id))}


@router.get("/{device_id}/view-requests")
def list_view_requests(
    device_id: str, ctx: dict = Depends(require_user), db: sqlite3.Connection = Depends(get_db)
) -> dict:
    expire_view_requests(db)
    _get_device(db, device_id)
    rows = db.execute(
        "SELECT view_requests.*, users.display_name AS requester FROM view_requests"
        " JOIN users ON users.id = view_requests.requested_by"
        " WHERE device_id = ? ORDER BY created_at DESC LIMIT 25",
        (device_id,),
    ).fetchall()
    return {
        "requests": [
            {
                "id": row["id"],
                "status": row["status"],
                "note": row["note"],
                "createdAt": row["created_at"],
                "expiresAt": row["expires_at"],
                "respondedAt": row["responded_at"],
                "endedAt": row["ended_at"],
                "requestedBy": row["requester"],
            }
            for row in rows
        ],
        "transport": "not_implemented",
    }


@router.post("/{device_id}/view-requests", status_code=201)
def create_view_request(
    device_id: str,
    payload: ViewRequestIn,
    ctx: dict = Depends(require_user),
    db: sqlite3.Connection = Depends(get_db),
) -> dict:
    expire_view_requests(db)
    device = _get_device(db, device_id)
    if device["status"] != "approved" or not device["credential_hash"]:
        raise HTTPException(
            status_code=409,
            detail="This workstation is not approved and connected, so it cannot receive a request.",
        )
    open_request = db.execute(
        "SELECT id FROM view_requests WHERE device_id = ?"
        " AND status = 'awaiting_local_approval' LIMIT 1",
        (device_id,),
    ).fetchone()
    if open_request is not None:
        raise HTTPException(
            status_code=409, detail="A request is already waiting for local approval."
        )

    settings = get_settings()
    request_id = public_id()
    minutes = min(payload.minutes, settings.view_request_ttl_minutes)
    db.execute(
        "INSERT INTO view_requests (id, device_id, requested_by, status, note,"
        " created_at, expires_at) VALUES (?, ?, ?, 'awaiting_local_approval', ?, ?, ?)",
        (
            request_id,
            device_id,
            ctx["user"]["id"],
            (payload.note or "")[:TEXT_LIMIT] or None,
            iso(utcnow()),
            iso(utcnow() + timedelta(minutes=minutes)),
        ),
    )
    db.commit()
    return {
        "request": {
            "id": request_id,
            "status": "awaiting_local_approval",
            "expiresAt": minutes_from_now(minutes),
        },
        "transport": {
            "screenStreaming": "not_implemented",
            "note": "The request is recorded for the workstation owner to approve locally. No stream starts.",
        },
    }


@router.post("/{device_id}/view-requests/{request_id}/cancel")
def cancel_view_request(
    device_id: str,
    request_id: str,
    ctx: dict = Depends(require_user),
    db: sqlite3.Connection = Depends(get_db),
) -> dict:
    device = _get_device(db, device_id)
    row = db.execute(
        "SELECT * FROM view_requests WHERE id = ? AND device_id = ?", (request_id, device_id)
    ).fetchone()
    if row is None:
        raise HTTPException(status_code=404, detail="Request not found.")
    if row["status"] not in ("awaiting_local_approval", "approved"):
        raise HTTPException(status_code=409, detail="This request is already closed.")
    if (
        row["requested_by"] != ctx["user"]["id"]
        and device["owner_id"] != ctx["user"]["id"]
        and ctx["user"]["role"] != "owner"
    ):
        raise HTTPException(status_code=403, detail="You cannot close this request.")

    db.execute(
        "UPDATE view_requests SET status = 'cancelled', ended_at = ? WHERE id = ?",
        (iso(utcnow()), request_id),
    )
    db.commit()
    return {"ok": True, "status": "cancelled"}


@router.get("/{device_id}/credential")
def credential_info(
    device_id: str, ctx: dict = Depends(require_owner), db: sqlite3.Connection = Depends(get_db)
) -> dict:
    device = _get_device(db, device_id)
    return {
        "deviceId": device["id"],
        "issued": bool(device["credential_hash"]),
        "hint": device["credential_hint"],
        "enrolledAt": device["enrolled_at"],
        "revocable": True,
        "storedAs": "sha256-digest",
    }
