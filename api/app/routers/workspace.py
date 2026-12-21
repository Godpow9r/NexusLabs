"""Workspace-level routes: members, invitations, sessions, overview."""

from __future__ import annotations

import sqlite3
from datetime import timedelta

from fastapi import APIRouter, Depends, HTTPException, Query, Response

from ..config import get_settings
from ..db import get_db
from ..schemas import InviteIn
from ..security import (
    digest,
    iso,
    new_enrollment_token,
    parse_ts,
    public_id,
    require_owner,
    require_user,
    utcnow,
)

router = APIRouter(prefix="/api/workspace", tags=["workspace"])

INVITE_TTL_DAYS = 7


def _member_row(db: sqlite3.Connection, row: sqlite3.Row) -> dict:
    devices = db.execute(
        "SELECT COUNT(*) AS total,"
        " SUM(CASE WHEN status = 'approved' THEN 1 ELSE 0 END) AS approved"
        " FROM devices WHERE owner_id = ?",
        (row["id"],),
    ).fetchone()
    return {
        "id": row["id"],
        "displayName": row["display_name"],
        "email": row["email"],
        "role": row["role"],
        "createdAt": row["created_at"],
        "lastLoginAt": row["last_login_at"],
        "deviceCount": int(devices["total"] or 0),
        "approvedDeviceCount": int(devices["approved"] or 0),
    }


@router.get("/overview")
def overview(ctx: dict = Depends(require_user), db: sqlite3.Connection = Depends(get_db)) -> dict:
    settings = get_settings()
    members = db.execute("SELECT * FROM users WHERE is_active = 1 ORDER BY created_at").fetchall()
    devices = db.execute("SELECT * FROM devices ORDER BY created_at").fetchall()
    active_sessions = db.execute(
        "SELECT COUNT(*) AS n FROM sessions WHERE revoked_at IS NULL AND expires_at > ?",
        (iso(utcnow()),),
    ).fetchone()
    pending = sum(1 for device in devices if device["status"] == "pending")
    approved = sum(1 for device in devices if device["status"] == "approved")
    revoked = sum(1 for device in devices if device["status"] == "revoked")

    return {
        "workspace": {
            "name": "Nexus Labs — Developers",
            "product": "Nexus Dev Hub",
            "milestone": "Collaborative workspace",
            "private": True,
            "registration": "invite-only",
        },
        "viewer": {
            "id": ctx["user"]["id"],
            "displayName": ctx["user"]["display_name"],
            "role": ctx["user"]["role"],
        },
        "counts": {
            "members": len(members),
            "sessions": int(active_sessions["n"] or 0),
            "devices": len(devices),
            "devicesApproved": approved,
            "devicesPending": pending,
            "devicesRevoked": revoked,
        },
        "members": [_member_row(db, member) for member in members],
        "capabilities": {
            "deviceIdentity": "available",
            "localApprovalRecords": "available",
            "screenStreaming": "planned",
            "previewTransport": "available",
            "projects": "available",
            "feedback": "available",
        },
        "serverTime": iso(utcnow()),
        "onlineWindowSeconds": settings.online_window_seconds,
    }


def _snippet(text: str | None, limit: int = 160) -> str:
    value = " ".join((text or "").split())
    if len(value) <= limit:
        return value
    return value[: limit - 1].rstrip() + "…"


@router.get("/activity")
def activity(
    limit: int = Query(40, ge=1, le=80),
    ctx: dict = Depends(require_user),
    db: sqlite3.Connection = Depends(get_db),
) -> dict:
    """Plain-language history of collaboration visible to the current user.

    Every query is scoped to projects and conversations the user belongs to.
    Previews are filtered with the same visibility rule as the previews API.
    """
    user = ctx["user"]
    user_id = user["id"]
    items: list[dict] = []

    def add(
        kind: str,
        at: str | None,
        source_id: str,
        actor_id: str | None,
        actor_name: str | None,
        **extra,
    ) -> None:
        if not at:
            return
        item = {
            "id": f"{kind}:{source_id}",
            "kind": kind,
            "at": at,
            "actorId": actor_id,
            "actorName": actor_name or None,
        }
        item.update(extra)
        items.append(item)

    for row in db.execute(
        "SELECT m.id, m.body, m.created_at, m.sender_id,"
        " u.display_name AS sender_name, c.id AS conversation_id,"
        " c.title AS conversation_title, c.project_id, p.name AS project_name"
        " FROM messages m"
        " JOIN conversations c ON c.id = m.conversation_id"
        " JOIN conversation_members cm"
        "   ON cm.conversation_id = c.id AND cm.user_id = ?"
        " LEFT JOIN users u ON u.id = m.sender_id"
        " LEFT JOIN projects p ON p.id = c.project_id"
        " ORDER BY m.created_at DESC LIMIT 40",
        (user_id,),
    ).fetchall():
        add(
            "message",
            row["created_at"],
            row["id"],
            row["sender_id"],
            row["sender_name"],
            detail=_snippet(row["body"]),
            title=row["conversation_title"],
            conversationId=row["conversation_id"],
            conversationTitle=row["conversation_title"],
            projectId=row["project_id"],
            projectName=row["project_name"],
        )

    for row in db.execute(
        "SELECT c.id, c.title, c.created_at, c.created_by,"
        " u.display_name AS creator_name, c.project_id, p.name AS project_name"
        " FROM conversations c"
        " JOIN conversation_members cm"
        "   ON cm.conversation_id = c.id AND cm.user_id = ?"
        " LEFT JOIN users u ON u.id = c.created_by"
        " LEFT JOIN projects p ON p.id = c.project_id"
        " ORDER BY c.created_at DESC LIMIT 20",
        (user_id,),
    ).fetchall():
        add(
            "conversation",
            row["created_at"],
            row["id"],
            row["created_by"],
            row["creator_name"],
            title=row["title"],
            conversationId=row["id"],
            conversationTitle=row["title"],
            projectId=row["project_id"],
            projectName=row["project_name"],
        )

    for row in db.execute(
        "SELECT h.id, h.title, h.status, h.created_at, h.received_at,"
        " h.completed_at, h.author_id, u.display_name AS author_name,"
        " h.project_id, p.name AS project_name"
        " FROM handoffs h"
        " JOIN project_members pm"
        "   ON pm.project_id = h.project_id AND pm.user_id = ?"
        " JOIN projects p ON p.id = h.project_id"
        " LEFT JOIN users u ON u.id = h.author_id"
        " ORDER BY h.created_at DESC LIMIT 30",
        (user_id,),
    ).fetchall():
        base = {
            "title": row["title"],
            "handoffId": row["id"],
            "projectId": row["project_id"],
            "projectName": row["project_name"],
        }
        add(
            "handoff",
            row["created_at"],
            row["id"],
            row["author_id"],
            row["author_name"],
            **base,
        )
        add(
            "handoff_received",
            row["received_at"],
            row["id"],
            None,
            None,
            **base,
        )
        add(
            "handoff_completed",
            row["completed_at"],
            row["id"],
            None,
            None,
            **base,
        )

    for row in db.execute(
        "SELECT f.id, f.message, f.created_at, f.author_id,"
        " u.display_name AS author_name, f.project_id, p.name AS project_name"
        " FROM feedback f"
        " JOIN project_members pm"
        "   ON pm.project_id = f.project_id AND pm.user_id = ?"
        " JOIN projects p ON p.id = f.project_id"
        " LEFT JOIN users u ON u.id = f.author_id"
        " ORDER BY f.created_at DESC LIMIT 20",
        (user_id,),
    ).fetchall():
        add(
            "feedback",
            row["created_at"],
            row["id"],
            row["author_id"],
            row["author_name"],
            detail=_snippet(row["message"]),
            projectId=row["project_id"],
            projectName=row["project_name"],
        )

    for row in db.execute(
        "SELECT d.id, d.title, d.content, d.created_at, d.author_id,"
        " u.display_name AS author_name, d.project_id, p.name AS project_name"
        " FROM decisions d"
        " JOIN project_members pm"
        "   ON pm.project_id = d.project_id AND pm.user_id = ?"
        " JOIN projects p ON p.id = d.project_id"
        " LEFT JOIN users u ON u.id = d.author_id"
        " ORDER BY d.created_at DESC LIMIT 20",
        (user_id,),
    ).fetchall():
        add(
            "decision",
            row["created_at"],
            row["id"],
            row["author_id"],
            row["author_name"],
            title=row["title"],
            detail=_snippet(row["content"]),
            projectId=row["project_id"],
            projectName=row["project_name"],
        )

    from .preview import _can_view_preview

    for row in db.execute(
        "SELECT p.id, p.status, p.created_at, p.revoked_at,"
        " d.owner_id, u.display_name AS owner_name,"
        " rs.project_id, rs.project_name"
        " FROM previews p"
        " JOIN devices d ON d.id = p.publisher_device_id"
        " JOIN registered_servers rs ON rs.id = p.registered_server_id"
        " LEFT JOIN users u ON u.id = d.owner_id"
        " ORDER BY p.created_at DESC LIMIT 20"
    ).fetchall():
        if not _can_view_preview(db, user, row["owner_id"], row["project_id"]):
            continue
        preview_base = {
            "title": row["project_name"],
            "previewId": row["id"],
            "projectId": row["project_id"],
            "projectName": row["project_name"],
        }
        add(
            "preview",
            row["created_at"],
            row["id"],
            row["owner_id"],
            row["owner_name"],
            **preview_base,
        )
        add(
            "preview_ended",
            row["revoked_at"],
            row["id"],
            None,
            None,
            **preview_base,
        )

    items.sort(key=lambda item: item["at"], reverse=True)
    return {"items": items[:limit], "serverTime": iso(utcnow())}


@router.get("/shared")
def shared_work(
    ctx: dict = Depends(require_user),
    db: sqlite3.Connection = Depends(get_db),
) -> dict:
    """Work in flight between the founders, scoped to the current user."""
    user_id = ctx["user"]["id"]

    handoffs = db.execute(
        "SELECT h.id, h.project_id, h.title, h.status, h.completed_work,"
        " h.outstanding_work, h.blockers, h.next_steps, h.author_id,"
        " h.created_at, h.received_at, h.completed_at,"
        " p.name AS project_name, u.display_name AS author_name"
        " FROM handoffs h"
        " JOIN project_members pm"
        "   ON pm.project_id = h.project_id AND pm.user_id = ?"
        " JOIN projects p ON p.id = h.project_id"
        " LEFT JOIN users u ON u.id = h.author_id"
        " WHERE h.status IN ('open', 'received')"
        " ORDER BY h.created_at DESC LIMIT 30",
        (user_id,),
    ).fetchall()

    files = db.execute(
        "SELECT a.id, a.filename, a.mime_type, a.size, a.message_id,"
        " a.project_id, a.conversation_id, a.uploaded_by, a.created_at,"
        " u.display_name AS uploaded_by_name, p.name AS project_name,"
        " c.title AS conversation_title, c.project_id AS conversation_project_id,"
        " cp.name AS conversation_project_name"
        " FROM attachments a"
        " LEFT JOIN users u ON u.id = a.uploaded_by"
        " LEFT JOIN projects p ON p.id = a.project_id"
        " LEFT JOIN conversations c ON c.id = a.conversation_id"
        " LEFT JOIN projects cp ON cp.id = c.project_id"
        " WHERE a.project_id IN ("
        "   SELECT project_id FROM project_members WHERE user_id = ?)"
        " OR a.conversation_id IN ("
        "   SELECT conversation_id FROM conversation_members WHERE user_id = ?)"
        " OR a.message_id IN ("
        "   SELECT m.id FROM messages m"
        "   JOIN conversation_members cm"
        "     ON cm.conversation_id = m.conversation_id AND cm.user_id = ?)"
        " ORDER BY a.created_at DESC, a.id DESC LIMIT 40",
        (user_id, user_id, user_id),
    ).fetchall()

    return {
        "workWaiting": [
            {
                "id": row["id"],
                "title": row["title"],
                "status": row["status"],
                "projectId": row["project_id"],
                "projectName": row["project_name"],
                "authorId": row["author_id"],
                "authorName": row["author_name"],
                "createdAt": row["created_at"],
                "receivedAt": row["received_at"],
                "completedAt": row["completed_at"],
            }
            for row in handoffs
        ],
        "files": [
            {
                "id": row["id"],
                "filename": row["filename"],
                "mimeType": row["mime_type"],
                "size": row["size"],
                "messageId": row["message_id"],
                "projectId": row["project_id"] or row["conversation_project_id"],
                "projectName": row["project_name"] or row["conversation_project_name"],
                "conversationId": row["conversation_id"],
                "conversationTitle": row["conversation_title"],
                "uploadedById": row["uploaded_by"],
                "uploadedByName": row["uploaded_by_name"],
                "createdAt": row["created_at"],
                "storageUrl": f"/api/attachments/{row['id']}/download",
            }
            for row in files
        ],
        "serverTime": iso(utcnow()),
    }


@router.get("/members")
def members(ctx: dict = Depends(require_user), db: sqlite3.Connection = Depends(get_db)) -> dict:
    rows = db.execute("SELECT * FROM users WHERE is_active = 1 ORDER BY created_at").fetchall()
    return {"members": [_member_row(db, row) for row in rows]}


@router.get("/invites")
def list_invites(ctx: dict = Depends(require_owner), db: sqlite3.Connection = Depends(get_db)) -> dict:
    rows = db.execute("SELECT * FROM invites ORDER BY created_at DESC").fetchall()
    result = []
    for row in rows:
        expires = parse_ts(row["expires_at"])
        result.append(
            {
                "id": row["id"],
                "email": row["email"],
                "role": row["role"],
                "createdAt": row["created_at"],
                "expiresAt": row["expires_at"],
                "acceptedAt": row["accepted_at"],
                "expired": bool(expires and expires <= utcnow()),
            }
        )
    return {"invites": result}


@router.post("/invites", status_code=201)
def create_invite(
    payload: InviteIn,
    ctx: dict = Depends(require_owner),
    db: sqlite3.Connection = Depends(get_db),
) -> dict:
    existing = db.execute(
        "SELECT id FROM users WHERE email = ?", (payload.email,)
    ).fetchone()
    if existing is not None:
        raise HTTPException(status_code=409, detail="That founder already has an account.")

    token = new_enrollment_token()
    invite_id = public_id()
    expires = utcnow() + timedelta(days=INVITE_TTL_DAYS)
    db.execute(
        "INSERT INTO invites (id, email, role, token_hash, created_by, created_at,"
        " expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        (
            invite_id,
            payload.email,
            payload.role,
            digest(token),
            ctx["user"]["id"],
            iso(utcnow()),
            iso(expires),
        ),
    )
    db.commit()
    # The raw token is returned once. It is not stored in plain text.
    return {
        "id": invite_id,
        "email": payload.email,
        "role": payload.role,
        "token": token,
        "expiresAt": iso(expires),
        "acceptPath": "/developers/login/#invite",
    }


@router.delete("/invites/{invite_id}", status_code=204)
def revoke_invite(
    invite_id: str,
    ctx: dict = Depends(require_owner),
    db: sqlite3.Connection = Depends(get_db),
) -> Response:
    row = db.execute("SELECT id FROM invites WHERE id = ?", (invite_id,)).fetchone()
    if row is None:
        raise HTTPException(status_code=404, detail="Invitation not found.")
    db.execute("DELETE FROM invites WHERE id = ?", (invite_id,))
    db.commit()
    return Response(status_code=204)


@router.get("/sessions")
def list_sessions(ctx: dict = Depends(require_user), db: sqlite3.Connection = Depends(get_db)) -> dict:
    is_owner = ctx["user"]["role"] == "owner"
    if is_owner:
        rows = db.execute(
            "SELECT sessions.*, users.display_name, users.email FROM sessions"
            " JOIN users ON users.id = sessions.user_id"
            " ORDER BY sessions.created_at DESC"
        ).fetchall()
    else:
        rows = db.execute(
            "SELECT sessions.*, users.display_name, users.email FROM sessions"
            " JOIN users ON users.id = sessions.user_id WHERE sessions.user_id = ?"
            " ORDER BY sessions.created_at DESC",
            (ctx["user"]["id"],),
        ).fetchall()

    sessions = []
    for row in rows:
        expires = parse_ts(row["expires_at"])
        sessions.append(
            {
                "id": row["id_hash"][:24],
                "owner": row["display_name"],
                "email": row["email"],
                "createdAt": row["created_at"],
                "expiresAt": row["expires_at"],
                "userAgent": row["user_agent"],
                "current": row["id_hash"] == ctx["session"]["id_hash"],
                "active": row["revoked_at"] is None
                and bool(expires and expires > utcnow()),
                "revokedAt": row["revoked_at"],
            }
        )
    return {"sessions": sessions}


@router.post("/sessions/{session_public_id}/revoke", status_code=204)
def revoke_session(
    session_public_id: str,
    ctx: dict = Depends(require_user),
    db: sqlite3.Connection = Depends(get_db),
) -> Response:
    rows = db.execute(
        "SELECT id_hash, user_id FROM sessions WHERE revoked_at IS NULL"
    ).fetchall()
    target = next(
        (row for row in rows if row["id_hash"][:24] == session_public_id), None
    )
    if target is None:
        raise HTTPException(status_code=404, detail="Session not found or already revoked.")
    if target["user_id"] != ctx["user"]["id"] and ctx["user"]["role"] != "owner":
        raise HTTPException(status_code=403, detail="You cannot revoke this session.")

    db.execute(
        "UPDATE sessions SET revoked_at = ? WHERE id_hash = ?",
        (iso(utcnow()), target["id_hash"]),
    )
    db.commit()
    return Response(status_code=204)
