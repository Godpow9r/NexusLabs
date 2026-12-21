"""Live Website Previews — server registration, sessions, relay tunnel.

This router implements Phase 1 of Live Website Previews. It provides:
- Registered development server management (CRUD)
- Preview session creation, status, revocation
- Authenticated outbound WebSocket tunnel for publishers
- HTTP proxy for viewers through the publisher tunnel
- Session expiry and inactivity timeout
- Audit events

All endpoints enforce authentication and authorization.
"""

from __future__ import annotations

import asyncio
import base64
import json
import logging
import sqlite3
import time
import uuid
from datetime import timedelta
from urllib.parse import parse_qsl, unquote, urlencode

from fastapi import APIRouter, Depends, HTTPException, Request, Response, WebSocket, WebSocketDisconnect
from fastapi.responses import Response as FastAPIResponse

from ..config import get_settings
from ..db import get_db
from ..schemas import PreviewCreateIn, RegisteredServerIn
from ..security import (
    digest,
    iso,
    parse_ts,
    public_id,
    require_user,
    utcnow,
)

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/previews", tags=["previews"])

# In-memory publisher tunnel connections: preview_id -> WebSocket.
# Single-process Phase 1 limitation: tunnel state is lost on API restart.
_publisher_tunnels: dict[str, WebSocket] = {}
# Pending request futures: request_id -> Future
_pending_requests: dict[str, asyncio.Future] = {}
# Pending request IDs grouped by preview_id so revocation cancels waiting calls.
_pending_by_preview: dict[str, set[str]] = {}
# Lock for tunnel access and revocation cleanup.
_tunnel_lock = asyncio.Lock()
# Per-preview request timestamps for the viewer rate limit (10 req/s).
_request_times: dict[str, list[float]] = {}
# Per-process set of (preview_id, user_id) pairs that already recorded a
# `preview_accessed` audit event. Because this is kept in API memory rather than
# a shared store, an API restart may emit a duplicate `preview_accessed` event
# on the next request; it is not used for authorization.
_viewer_seen: set[tuple[str, str]] = set()

PREVIEW_TOKEN_TTL_MINUTES = 15
PREVIEW_INACTIVITY_SECONDS = 300
MAX_REQUEST_SIZE = 10 * 1024 * 1024  # 10 MB
RATE_LIMIT_REQUESTS_PER_SECOND = 10

_REQUEST_BLOCKED_HEADERS = {
    "host", "connection", "keep-alive", "proxy-authenticate",
    "proxy-authorization", "te", "trailers", "transfer-encoding",
    "upgrade", "cookie", "authorization", "x-csrf-token",
}
_RESPONSE_BLOCKED_HEADERS = {
    "connection", "keep-alive", "proxy-authenticate", "proxy-authorization",
    "te", "trailers", "transfer-encoding", "upgrade", "content-encoding",
    "content-length", "set-cookie",
}


# ---------------------------------------------------------------- helpers
def _audit(db: sqlite3.Connection, preview_id: str, event_type: str, actor: str | None = None, metadata: dict | None = None) -> None:
    db.execute(
        "INSERT INTO preview_audit_events (id, preview_id, event_type, actor, metadata, created_at) VALUES (?, ?, ?, ?, ?, ?)",
        (public_id(), preview_id, event_type, actor, json.dumps(metadata) if metadata else None, iso(utcnow())),
    )
    db.commit()


def _expire_inactive_previews(db: sqlite3.Connection) -> None:
    """Mark previews as expired if inactive for too long."""
    settings = get_settings()
    cutoff = iso(utcnow() - timedelta(seconds=settings.preview_inactivity_seconds))
    db.execute(
        "UPDATE previews SET status = 'expired' WHERE status = 'active' AND last_activity_at IS NOT NULL AND last_activity_at <= ?",
        (cutoff,),
    )
    # Also expire if access token TTL elapsed
    db.execute(
        "UPDATE previews SET status = 'expired' WHERE status = 'active' AND expires_at <= ?",
        (iso(utcnow()),),
    )
    db.commit()


def _get_preview(db: sqlite3.Connection, preview_id: str) -> sqlite3.Row | None:
    return db.execute("SELECT * FROM previews WHERE id = ?", (preview_id,)).fetchone()


def _get_registered_server(db: sqlite3.Connection, server_id: str) -> sqlite3.Row | None:
    return db.execute("SELECT * FROM registered_servers WHERE id = ?", (server_id,)).fetchone()


def _validate_port(port: int) -> bool:
    """Only allow non-privileged, non-system ports."""
    return 1024 <= port <= 65535


def _decode_variants(value: str, max_passes: int = 3) -> list[str]:
    """Return the raw string and up to max_passes URL-decoded variants."""
    variants = [value]
    current = value
    for _ in range(max_passes):
        decoded = unquote(current)
        if decoded == current:
            break
        variants.append(decoded)
        current = decoded
    return variants


def _has_file_scheme(value: str) -> bool:
    if not value:
        return False
    return any("file:" in variant.lower() for variant in _decode_variants(value))


def _is_safe_preview_path(raw_path: str) -> bool:
    """Reject traversal, backslashes, scheme URLs and control bytes (incl. encoded)."""
    candidate = "/" + (raw_path or "").lstrip("/") if raw_path else "/"
    for variant in _decode_variants(candidate):
        lower = variant.lower()
        if (
            "\x00" in variant
            or "\r" in variant
            or "\n" in variant
            or "\\" in variant
            or "://" in variant
            or "file:" in lower
            or variant.startswith("//")
        ):
            return False
        if ".." in variant.split("/"):
            return False
    return True


def _strip_headers(headers: dict, blocked: set[str]) -> dict[str, str]:
    """Drop blocked headers case-insensitively and reject CR/LF injection."""
    clean: dict[str, str] = {}
    for key, value in headers.items():
        if not isinstance(key, str) or not isinstance(value, str):
            continue
        if "\r" in key or "\n" in key or "\r" in value or "\n" in value:
            continue
        if key.lower() in blocked:
            continue
        clean[key] = value
    return clean


def _can_view_preview(
    db: sqlite3.Connection,
    user: dict,
    device_owner_id: str,
    project_id: str | None,
) -> bool:
    """Determine whether user may see a preview in list/status endpoints.

    - The device owner (publisher) can always see their own previews.
    - If the registered server is linked to a project, only project members
      (and the device owner) can see it.
    - If unlinked (no project_id), only the device owner and workspace owner
      can see it, so unrelated developer accounts never see private previews.
    """
    if device_owner_id == user["id"]:
        return True
    if project_id:
        member = db.execute(
            "SELECT 1 FROM project_members WHERE project_id = ? AND user_id = ?",
            (project_id, user["id"]),
        ).fetchone()
        return member is not None
    return user["role"] == "owner"


def _clear_preview_state(preview_id: str) -> None:
    """Drop rate-limit, viewer-seen and pending future state for a preview."""
    _request_times.pop(preview_id, None)
    for key in [k for k in _viewer_seen if k[0] == preview_id]:
        _viewer_seen.discard(key)
    request_ids = _pending_by_preview.pop(preview_id, set())
    for request_id in request_ids:
        future = _pending_requests.pop(request_id, None)
        if future is not None and not future.done():
            future.set_exception(Exception("Preview session was revoked."))


# ---------------------------------------------------------------- registered servers
@router.post("/servers", status_code=201)
def register_server(
    payload: RegisteredServerIn,
    ctx: dict = Depends(require_user),
    db: sqlite3.Connection = Depends(get_db),
) -> dict:
    """Register a development server for a device. Owner only for now."""
    if payload.device_id:
        device = db.execute("SELECT * FROM devices WHERE id = ?", (payload.device_id,)).fetchone()
        if device is None:
            raise HTTPException(status_code=404, detail="Device not found.")
        if device["owner_id"] != ctx["user"]["id"] and ctx["user"]["role"] != "owner":
            raise HTTPException(status_code=403, detail="You cannot register a server for this device.")
        if device["status"] != "approved" or not device["credential_hash"]:
            raise HTTPException(status_code=409, detail="Device must be approved and enrolled.")
    else:
        device = db.execute(
            "SELECT * FROM devices WHERE owner_id = ? AND status = 'approved' AND credential_hash IS NOT NULL LIMIT 1",
            (ctx["user"]["id"],),
        ).fetchone()
        if device is None:
            raise HTTPException(status_code=400, detail="No approved device found for this user. Enrol and approve a workstation first.")

    device_id = device["id"]

    if payload.project_id:
        project = db.execute(
            "SELECT id FROM projects WHERE id = ?", (payload.project_id,)
        ).fetchone()
        if project is None:
            raise HTTPException(status_code=404, detail="Project not found.")
        member = db.execute(
            "SELECT 1 FROM project_members WHERE project_id = ? AND user_id = ?",
            (payload.project_id, ctx["user"]["id"]),
        ).fetchone()
        if member is None:
            raise HTTPException(status_code=403, detail="You do not have access to this project.")

    if not _validate_port(payload.port):
        raise HTTPException(status_code=400, detail="Port must be between 1024 and 65535.")

    server_id = public_id()
    created_at = iso(utcnow())
    try:
        db.execute(
            "INSERT INTO registered_servers (id, device_id, project_id, project_name, port, start_path, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
            (server_id, device_id, payload.project_id, payload.project_name, payload.port, payload.start_path, created_at),
        )
        db.commit()
    except sqlite3.IntegrityError:
        raise HTTPException(
            status_code=409,
            detail="A server with that project name is already registered for this device.",
        )

    return {
        "id": server_id,
        "projectId": payload.project_id,
        "projectName": payload.project_name,
        "port": payload.port,
        "startPath": payload.start_path,
        "deviceId": device_id,
        "createdAt": created_at,
    }


@router.get("/servers")
def list_servers(
    ctx: dict = Depends(require_user),
    db: sqlite3.Connection = Depends(get_db),
) -> dict:
    """List registered servers for the current user's devices."""
    rows = db.execute(
        "SELECT rs.*, d.display_name AS device_name FROM registered_servers rs "
        "JOIN devices d ON d.id = rs.device_id "
        "WHERE d.owner_id = ? ORDER BY rs.created_at",
        (ctx["user"]["id"],),
    ).fetchall()
    return {
        "servers": [
            {
                "id": row["id"],
                "projectId": row["project_id"],
                "projectName": row["project_name"],
                "port": row["port"],
                "startPath": row["start_path"],
                "deviceId": row["device_id"],
                "deviceName": row["device_name"],
                "createdAt": row["created_at"],
            }
            for row in rows
        ]
    }


@router.delete("/servers/{server_id}", status_code=204)
def delete_server(
    server_id: str,
    ctx: dict = Depends(require_user),
    db: sqlite3.Connection = Depends(get_db),
) -> Response:
    """Delete a registered server. Owner only."""
    server = _get_registered_server(db, server_id)
    if server is None:
        raise HTTPException(status_code=404, detail="Registered server not found.")

    device = db.execute("SELECT * FROM devices WHERE id = ?", (server["device_id"],)).fetchone()
    if device is None or (device["owner_id"] != ctx["user"]["id"] and ctx["user"]["role"] != "owner"):
        raise HTTPException(status_code=403, detail="You cannot delete this server.")

    db.execute("DELETE FROM registered_servers WHERE id = ?", (server_id,))
    db.commit()
    return Response(status_code=204)


# ---------------------------------------------------------------- preview sessions
@router.post("", status_code=201)
def create_preview(
    payload: PreviewCreateIn,
    ctx: dict = Depends(require_user),
    db: sqlite3.Connection = Depends(get_db),
) -> dict:
    """Create a new preview session. Requires an approved device with credential."""
    # Verify device
    device = db.execute("SELECT * FROM devices WHERE id = ?", (payload.publisher_device_id,)).fetchone()
    if device is None:
        raise HTTPException(status_code=404, detail="Device not found.")
    if device["status"] != "approved" or not device["credential_hash"]:
        raise HTTPException(status_code=409, detail="Device must be approved and enrolled.")
    if device["owner_id"] != ctx["user"]["id"] and ctx["user"]["role"] != "owner":
        raise HTTPException(status_code=403, detail="You cannot create previews for this device.")

    # Verify registered server
    server = _get_registered_server(db, payload.registered_server_id)
    if server is None:
        raise HTTPException(status_code=404, detail="Registered server not found.")
    if server["device_id"] != payload.publisher_device_id:
        raise HTTPException(status_code=400, detail="Server does not belong to this device.")
    if not _validate_port(int(server["port"])):
        raise HTTPException(status_code=400, detail="Registered server port is out of range.")

    # Check for existing active preview for this device
    existing = db.execute(
        "SELECT id FROM previews WHERE publisher_device_id = ? AND status = 'active'",
        (payload.publisher_device_id,),
    ).fetchone()
    if existing is not None:
        raise HTTPException(status_code=409, detail="An active preview already exists for this device. End it first.")

    settings = get_settings()
    preview_id = public_id()
    access_token = "pt_" + uuid.uuid4().hex
    access_token_hash = digest(access_token)
    now = utcnow()
    expires_at = now + timedelta(minutes=settings.preview_token_ttl_minutes)

    db.execute(
        "INSERT INTO previews (id, publisher_device_id, registered_server_id, access_token_hash, status, created_at, expires_at, last_activity_at) VALUES (?, ?, ?, ?, 'active', ?, ?, ?)",
        (preview_id, payload.publisher_device_id, payload.registered_server_id, access_token_hash, iso(now), iso(expires_at), iso(now)),
    )
    _audit(db, preview_id, "preview_started", ctx["user"]["id"], {"port": server["port"], "project": server["project_name"]})
    db.commit()

    preview_url = f"/api/previews/view/{preview_id}/?token={access_token}"

    return {
        "previewId": preview_id,
        "accessToken": access_token,
        "previewUrl": preview_url,
        "expiresAt": iso(expires_at),
        "inactivityTimeoutSeconds": settings.preview_inactivity_seconds,
        "port": server["port"],
        "projectName": server["project_name"],
        "status": "active",
    }


@router.get("")
def list_previews(
    ctx: dict = Depends(require_user),
    db: sqlite3.Connection = Depends(get_db),
) -> dict:
    """List previews the current user is authorised to see (never returns tokens)."""
    _expire_inactive_previews(db)
    user = ctx["user"]
    rows = db.execute(
        "SELECT p.*, rs.project_id, rs.project_name, rs.port,"
        " d.display_name AS device_name, d.owner_id AS device_owner_id "
        "FROM previews p "
        "JOIN registered_servers rs ON rs.id = p.registered_server_id "
        "JOIN devices d ON d.id = p.publisher_device_id "
        "ORDER BY p.created_at DESC"
    ).fetchall()
    visible = [
        row
        for row in rows
        if _can_view_preview(db, user, row["device_owner_id"], row["project_id"])
    ]
    return {
        "previews": [
            {
                "id": row["id"],
                "status": row["status"],
                "projectId": row["project_id"],
                "projectName": row["project_name"],
                "port": row["port"],
                "deviceName": row["device_name"],
                "registeredServerId": row["registered_server_id"],
                "publisherConnected": row["id"] in _publisher_tunnels,
                "canRevoke": row["device_owner_id"] == user["id"] or user["role"] == "owner",
                "createdAt": row["created_at"],
                "expiresAt": row["expires_at"],
                "lastActivityAt": row["last_activity_at"],
                "revokedAt": row["revoked_at"],
            }
            for row in visible
        ]
    }


@router.get("/{preview_id}")
def get_preview_status(
    preview_id: str,
    ctx: dict = Depends(require_user),
    db: sqlite3.Connection = Depends(get_db),
) -> dict:
    """Get preview session status (never returns the preview access token)."""
    _expire_inactive_previews(db)
    preview = _get_preview(db, preview_id)
    if preview is None:
        raise HTTPException(status_code=404, detail="Preview not found.")

    device = db.execute("SELECT * FROM devices WHERE id = ?", (preview["publisher_device_id"],)).fetchone()
    server = _get_registered_server(db, preview["registered_server_id"])
    if device is None or not _can_view_preview(
        db, ctx["user"], device["owner_id"], server["project_id"] if server else None
    ):
        raise HTTPException(status_code=403, detail="You cannot view this preview.")

    return {
        "previewId": preview["id"],
        "status": preview["status"],
        "projectId": server["project_id"] if server else None,
        "port": server["port"] if server else None,
        "projectName": server["project_name"] if server else None,
        "createdAt": preview["created_at"],
        "expiresAt": preview["expires_at"],
        "lastActivityAt": preview["last_activity_at"],
        "revokedAt": preview["revoked_at"],
        "publisherConnected": preview["id"] in _publisher_tunnels,
        "canRevoke": device["owner_id"] == ctx["user"]["id"] or ctx["user"]["role"] == "owner",
    }


@router.delete("/{preview_id}", status_code=204)
async def revoke_preview(
    preview_id: str,
    ctx: dict = Depends(require_user),
    db: sqlite3.Connection = Depends(get_db),
) -> Response:
    """Revoke a preview session immediately and close any active publisher tunnel."""
    preview = _get_preview(db, preview_id)
    if preview is None:
        raise HTTPException(status_code=404, detail="Preview not found.")

    device = db.execute("SELECT * FROM devices WHERE id = ?", (preview["publisher_device_id"],)).fetchone()
    if device is None or (device["owner_id"] != ctx["user"]["id"] and ctx["user"]["role"] != "owner"):
        raise HTTPException(status_code=403, detail="You cannot revoke this preview.")

    # Persist revocation before closing the socket so new viewer requests return
    # 410 immediately even if closing the WebSocket encounters an error.
    if preview["status"] == "active":
        now = iso(utcnow())
        db.execute(
            "UPDATE previews SET status = 'revoked', revoked_at = ?, revoked_by = ? WHERE id = ?",
            (now, ctx["user"]["id"], preview_id),
        )
        _audit(db, preview_id, "preview_revoked", ctx["user"]["id"])
        db.commit()

    # Runs on FastAPI's asyncio event loop (async def), so awaiting the tunnel
    # close is event-loop-safe.
    async with _tunnel_lock:
        tunnel = _publisher_tunnels.pop(preview_id, None)
        _clear_preview_state(preview_id)

    if tunnel is not None:
        try:
            await tunnel.close()
        except Exception:
            logger.warning(
                "Failed to close publisher WebSocket for revoked preview %s",
                preview_id,
                exc_info=True,
            )

    return Response(status_code=204)


# ---------------------------------------------------------------- publisher WebSocket tunnel
@router.websocket("/ws/publisher/{preview_id}")
async def publisher_tunnel(websocket: WebSocket, preview_id: str):
    """Publisher's Nexus Link connects here to establish the tunnel."""
    await websocket.accept()

    # Authenticate via query param or first message
    # Expect first message: {"type": "auth", "device_token": "ndl_...", "access_token": "..."}
    try:
        auth_msg = await asyncio.wait_for(websocket.receive_json(), timeout=10.0)
    except asyncio.TimeoutError:
        await websocket.close(code=4001, reason="Auth timeout")
        return

    if auth_msg.get("type") != "auth":
        await websocket.close(code=4002, reason="Expected auth message")
        return

    device_token = auth_msg.get("device_token", "")
    access_token = auth_msg.get("access_token", "")

    if not device_token.startswith("ndl_") or not access_token:
        await websocket.close(code=4003, reason="Invalid credentials")
        return

    # Validate device credential (must belong to an approved device)
    from ..security import digest as sec_digest
    device = None
    db = None
    try:
        from ..db import connect
        db = connect()
        device = db.execute(
            "SELECT * FROM devices WHERE credential_hash = ? AND status = 'approved'",
            (sec_digest(device_token),),
        ).fetchone()
    except Exception:
        logger.exception("Failed to validate publisher device credential")

    if device is None:
        if db:
            db.close()
        await websocket.close(code=4004, reason="Invalid or unapproved device credential")
        return

    # Validate preview
    preview = None
    try:
        preview = db.execute("SELECT * FROM previews WHERE id = ?", (preview_id,)).fetchone()
    except Exception:
        logger.exception("Failed to load preview %s", preview_id)

    if preview is None or preview["status"] != "active":
        if db:
            db.close()
        await websocket.close(code=4005, reason="Preview not active")
        return

    if preview["publisher_device_id"] != device["id"]:
        if db:
            db.close()
        await websocket.close(code=4006, reason="Device mismatch")
        return

    if preview["access_token_hash"] != sec_digest(access_token):
        if db:
            db.close()
        await websocket.close(code=4007, reason="Invalid access token")
        return

    # Validate access token not expired
    from ..security import parse_ts, utcnow
    expires = parse_ts(preview["expires_at"])
    if expires is None or expires <= utcnow():
        if db:
            db.close()
        await websocket.close(code=4008, reason="Access token expired")
        return

    # Validate registered server and claimed port against the authoritative DB row.
    server = None
    try:
        server = db.execute(
            "SELECT * FROM registered_servers WHERE id = ?",
            (preview["registered_server_id"],),
        ).fetchone()
    except Exception:
        logger.exception("Failed to load registered server for preview %s", preview_id)

    if server is None or server["device_id"] != device["id"] or not _validate_port(int(server["port"])):
        if db:
            db.close()
        await websocket.close(code=4009, reason="Registered server invalid or mismatched")
        return

    claimed_server_id = auth_msg.get("registered_server_id")
    claimed_port = auth_msg.get("port")
    if (
        claimed_server_id != server["id"]
        or not isinstance(claimed_port, int)
        or isinstance(claimed_port, bool)
        or claimed_port != int(server["port"])
    ):
        if db:
            db.close()
        await websocket.close(code=4009, reason="Server or port mismatch")
        return

    if db:
        db.close()

    # Register tunnel and confirm authoritative server/port to Nexus Link.
    async with _tunnel_lock:
        _publisher_tunnels[preview_id] = websocket

    await websocket.send_json(
        {
            "type": "auth_ok",
            "preview_id": preview_id,
            "registered_server_id": server["id"],
            "port": int(server["port"]),
            "project_name": server["project_name"],
        }
    )

    _audit_with_new_conn(preview_id, "publisher_connected", device["id"])

    try:
        while True:
            data = await websocket.receive_json()
            msg_type = data.get("type")

            if msg_type == "response":
                request_id = data.get("request_id")
                future = _pending_requests.pop(request_id, None)
                if future is not None and not future.done():
                    future.set_result(data)

            elif msg_type == "error":
                request_id = data.get("request_id")
                future = _pending_requests.pop(request_id, None)
                if future is not None and not future.done():
                    future.set_exception(Exception(data.get("error", "Unknown error")))

            elif msg_type == "ping":
                await websocket.send_json({"type": "pong"})

    except WebSocketDisconnect:
        pass
    finally:
        async with _tunnel_lock:
            if _publisher_tunnels.get(preview_id) is websocket:
                del _publisher_tunnels[preview_id]
                _clear_preview_state(preview_id)
        _audit_with_new_conn(preview_id, "publisher_disconnected", device["id"])
        # Mark preview as expired if publisher disconnected
        try:
            from ..db import connect
            db = connect()
            db.execute(
                "UPDATE previews SET status = 'expired' WHERE id = ? AND status = 'active'",
                (preview_id,),
            )
            db.commit()
            db.close()
        except Exception:
            pass


def _audit_with_new_conn(preview_id: str, event_type: str, actor: str | None = None) -> None:
    try:
        from ..db import connect
        db = connect()
        _audit(db, preview_id, event_type, actor)
        db.close()
    except Exception:
        pass


# ---------------------------------------------------------------- viewer HTTP proxy
@router.api_route("/view/{preview_id}/{path:path}", methods=["GET", "POST", "PUT", "DELETE", "PATCH", "OPTIONS", "HEAD"])
async def viewer_proxy(
    preview_id: str,
    path: str,
    request: Request,
    _ctx: dict = Depends(require_user),
    db: sqlite3.Connection = Depends(get_db),
):
    """Proxy viewer HTTP requests through the publisher tunnel.

    The viewer must have a valid Dev Hub session (signed-in founder) AND the
    short-lived preview access token. The publisher must be connected.
    """
    # File uploads, file:// targets and encoded path traversal are rejected.
    content_type = request.headers.get("content-type", "").lower()
    if content_type.startswith("multipart/form-data"):
        raise HTTPException(
            status_code=415, detail="File uploads are not allowed through previews."
        )
    raw_path_bytes = request.scope.get("raw_path") or b""
    raw_path_text = raw_path_bytes.decode("latin-1", errors="ignore")
    query_text = str(request.url.query)
    if _has_file_scheme(path or "") or _has_file_scheme(raw_path_text) or _has_file_scheme(query_text):
        raise HTTPException(status_code=400, detail="file:// targets are not allowed.")
    if not _is_safe_preview_path(path or "") or (raw_path_text and not _is_safe_preview_path(raw_path_text)):
        raise HTTPException(status_code=400, detail="Invalid preview path.")

    # Get access token from query param
    access_token = request.query_params.get("token")
    if not access_token:
        # Try header
        auth_header = request.headers.get("authorization", "")
        if auth_header.lower().startswith("bearer "):
            access_token = auth_header[7:].strip()

    if not access_token:
        raise HTTPException(status_code=401, detail="Access token required.")

    # Validate preview
    _expire_inactive_previews(db)
    preview = _get_preview(db, preview_id)
    if preview is None:
        raise HTTPException(status_code=404, detail="Preview not found.")
    if preview["status"] != "active":
        raise HTTPException(status_code=410, detail="Preview has ended.")

    # Validate access token
    if preview["access_token_hash"] != digest(access_token):
        raise HTTPException(status_code=401, detail="Invalid access token.")

    # Check expiry
    expires = parse_ts(preview["expires_at"])
    if expires is None or expires <= utcnow():
        db.execute("UPDATE previews SET status = 'expired' WHERE id = ?", (preview_id,))
        db.commit()
        raise HTTPException(status_code=410, detail="Preview access token has expired.")

    # Enforce project membership when the registered server is project-scoped.
    server = _get_registered_server(db, preview["registered_server_id"])
    if server is None:
        raise HTTPException(status_code=500, detail="Registered server not found.")
    if server["project_id"]:
        device = db.execute(
            "SELECT owner_id FROM devices WHERE id = ?", (preview["publisher_device_id"],)
        ).fetchone()
        if device is None or not _can_view_preview(
            db, _ctx["user"], device["owner_id"], server["project_id"]
        ):
            raise HTTPException(status_code=403, detail="You do not have access to this preview.")

    # Rate limit: 10 requests per second per preview session.
    now_mono = time.monotonic()
    window = [t for t in _request_times.get(preview_id, []) if now_mono - t < 1.0]
    if len(window) >= RATE_LIMIT_REQUESTS_PER_SECOND:
        _request_times[preview_id] = window
        raise HTTPException(
            status_code=429,
            detail="Too many preview requests. Slow down.",
            headers={"Retry-After": "1"},
        )
    window.append(now_mono)
    _request_times[preview_id] = window

    # Check publisher tunnel
    tunnel = _publisher_tunnels.get(preview_id)
    if tunnel is None:
        raise HTTPException(status_code=503, detail="Publisher is not connected.")

    # Update last activity
    db.execute(
        "UPDATE previews SET last_activity_at = ? WHERE id = ?",
        (iso(utcnow()), preview_id),
    )
    db.commit()
    viewer_key = (preview_id, _ctx["user"]["id"])
    if viewer_key not in _viewer_seen:
        _viewer_seen.add(viewer_key)
        _audit(db, preview_id, "preview_accessed", _ctx["user"]["id"])

    # Read request body
    body_bytes = await request.body()
    if len(body_bytes) > MAX_REQUEST_SIZE:
        raise HTTPException(status_code=413, detail="Request too large.")

    # Build request message
    request_id = str(uuid.uuid4())
    # Remove hop-by-hop headers and viewer secrets case-insensitively. The Dev
    # Hub session cookie, CSRF token and authorization headers must never reach
    # the publisher's development server.
    headers = _strip_headers(dict(request.headers), _REQUEST_BLOCKED_HEADERS)

    # Do not forward the preview access token (or any token parameter) to the
    # development server.
    forward_query = urlencode(
        [
            (key, value)
            for key, value in parse_qsl(query_text, keep_blank_values=True)
            if key.lower() != "token"
        ]
    )
    msg = {
        "type": "request",
        "request_id": request_id,
        "method": request.method,
        "path": "/" + path if path else "/",
        "query": forward_query,
        "headers": headers,
        "body": base64.b64encode(body_bytes).decode("ascii") if body_bytes else "",
    }

    # Create future for response
    loop = asyncio.get_running_loop()
    future = loop.create_future()
    _pending_requests[request_id] = future
    _pending_by_preview.setdefault(preview_id, set()).add(request_id)

    try:
        try:
            await tunnel.send_json(msg)
        except Exception:
            raise HTTPException(status_code=503, detail="Failed to send request to publisher.")

        # Wait for response with timeout
        try:
            response_data = await asyncio.wait_for(future, timeout=30.0)
        except asyncio.TimeoutError:
            raise HTTPException(status_code=504, detail="Publisher did not respond in time.")
        except Exception as e:
            raise HTTPException(status_code=502, detail=f"Publisher error: {str(e)}")
    finally:
        _pending_requests.pop(request_id, None)
        bucket = _pending_by_preview.get(preview_id)
        if bucket is not None:
            bucket.discard(request_id)
            if not bucket:
                _pending_by_preview.pop(preview_id, None)

    # Build response
    status_code = response_data.get("status", 200)
    # Remove hop-by-hop headers and cookies from the dev server
    # case-insensitively so it cannot overwrite the viewer's Dev Hub session.
    resp_headers = _strip_headers(
        response_data.get("headers", {}) if isinstance(response_data.get("headers"), dict) else {},
        _RESPONSE_BLOCKED_HEADERS,
    )

    body_b64 = response_data.get("body", "")
    if body_b64:
        body = base64.b64decode(body_b64)
    else:
        body = b""

    return FastAPIResponse(content=body, status_code=status_code, headers=resp_headers)


# ---------------------------------------------------------------- audit log
@router.get("/{preview_id}/audit")
def get_audit_log(
    preview_id: str,
    ctx: dict = Depends(require_user),
    db: sqlite3.Connection = Depends(get_db),
) -> dict:
    """Get audit events for a preview."""
    preview = _get_preview(db, preview_id)
    if preview is None:
        raise HTTPException(status_code=404, detail="Preview not found.")

    device = db.execute("SELECT * FROM devices WHERE id = ?", (preview["publisher_device_id"],)).fetchone()
    if device is None or (device["owner_id"] != ctx["user"]["id"] and ctx["user"]["role"] != "owner"):
        raise HTTPException(status_code=403, detail="You cannot view this audit log.")

    rows = db.execute(
        "SELECT * FROM preview_audit_events WHERE preview_id = ? ORDER BY created_at",
        (preview_id,),
    ).fetchall()
    return {
        "events": [
            {
                "id": row["id"],
                "eventType": row["event_type"],
                "actor": row["actor"],
                "metadata": json.loads(row["metadata"]) if row["metadata"] else None,
                "createdAt": row["created_at"],
            }
            for row in rows
        ]
    }
