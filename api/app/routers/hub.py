"""Projects, conversations, messages, attachments, handoffs, feedback,
decisions, global search and the read-only Nexus Copilot.

Access rules:
- Project access: the user must be in project_members.
- Conversation access: the user must be in conversation_members.
- Private conversations have no extra members beyond the creator.
- Attachments inherit access from the message, project or conversation link.
"""

from __future__ import annotations

import sqlite3
import uuid
from pathlib import Path

from fastapi import APIRouter, Depends, File, HTTPException, UploadFile
from fastapi.responses import FileResponse

from .. import copilot
from ..config import get_settings
from ..db import get_db
from ..schemas import (
    CopilotAskIn,
    ConversationCreateIn,
    FeedbackCreateIn,
    HandoffAdvanceIn,
    HandoffCreateIn,
    MessageIn,
    ProjectCreateIn,
    ProjectFolderIn,
    ProjectMemberAddIn,
    ProjectStatusIn,
    DecisionCreateIn,
)
from ..security import iso, public_id, require_owner, require_user, utcnow

router = APIRouter(prefix="/api", tags=["hub"])

ALLOWED_MIME_EXACT = {
    "application/pdf",
    "application/javascript",
    "application/json",
    "application/xml",
    "application/x-javascript",
}
ALLOWED_MIME_PREFIXES = ("image/", "text/")
MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024


def _now() -> str:
    return iso(utcnow())


def _user_payload(row: sqlite3.Row) -> dict:
    return {
        "id": row["id"],
        "displayName": row["display_name"],
        "email": row["email"],
        "role": row["role"],
    }


def _require_project_access(
    db: sqlite3.Connection, user_id: str, project_id: str
) -> sqlite3.Row:
    row = db.execute(
        "SELECT * FROM projects WHERE id = ?", (project_id,)
    ).fetchone()
    if row is None:
        raise HTTPException(status_code=404, detail="Project not found.")
    member = db.execute(
        "SELECT 1 FROM project_members WHERE project_id = ? AND user_id = ?",
        (project_id, user_id),
    ).fetchone()
    if member is None:
        raise HTTPException(
            status_code=403,
            detail="You do not have access to this project.",
        )
    return row


def _require_conversation_access(
    db: sqlite3.Connection, user_id: str, conversation_id: str
) -> sqlite3.Row:
    row = db.execute(
        "SELECT * FROM conversations WHERE id = ?", (conversation_id,)
    ).fetchone()
    if row is None:
        raise HTTPException(status_code=404, detail="Conversation not found.")
    member = db.execute(
        "SELECT 1 FROM conversation_members WHERE conversation_id = ? AND user_id = ?",
        (conversation_id, user_id),
    ).fetchone()
    if member is None:
        raise HTTPException(
            status_code=403,
            detail="You do not have access to this conversation.",
        )
    return row


# ---------------------------------------------------------------------- projects


def _project_detail(
    db: sqlite3.Connection, user_id: str, project_id: str
) -> dict:
    _require_project_access(db, user_id, project_id)
    project = db.execute(
        "SELECT * FROM projects WHERE id = ?", (project_id,)
    ).fetchone()
    members = db.execute(
        "SELECT u.id, u.display_name, u.email, u.role"
        " FROM project_members pm JOIN users u ON u.id = pm.user_id"
        " WHERE pm.project_id = ? ORDER BY u.created_at",
        (project_id,),
    ).fetchall()
    folders = db.execute(
        "SELECT f.id, f.device_id, f.local_path, f.created_at, d.owner_id AS device_owner_id,"
        " d.display_name AS device_name"
        " FROM project_device_folders f LEFT JOIN devices d ON d.id = f.device_id"
        " WHERE f.project_id = ? ORDER BY f.created_at",
        (project_id,),
    ).fetchall()
    counts = {}
    for key in ("handoffs", "feedback", "decisions", "conversations"):
        row = db.execute(
            f"SELECT COUNT(*) AS n FROM {key} WHERE project_id = ?",
            (project_id,),
        ).fetchone()
        counts[key] = int(row["n"] or 0)
    # Progress is derived only from real handoff records. When a project has
    # no handoffs, percent is null and the UI says so.
    handoff_stats = db.execute(
        "SELECT COUNT(*) AS total,"
        " SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) AS completed"
        " FROM handoffs WHERE project_id = ?",
        (project_id,),
    ).fetchone()
    handoffs_total = int(handoff_stats["total"] or 0)
    handoffs_completed = int(handoff_stats["completed"] or 0)
    progress = {
        "basis": "handoffsCompleted",
        "handoffsCompleted": handoffs_completed,
        "handoffsTotal": handoffs_total,
        "percent": round(handoffs_completed * 100 / handoffs_total) if handoffs_total else None,
    }
    return {
        "id": project["id"],
        "name": project["name"],
        "vision": project["vision"],
        "description": project["description"],
        "status": project["status"],
        "createdAt": project["created_at"],
        "updatedAt": project["updated_at"],
        "progress": progress,
        "members": [_user_payload(member) for member in members],
        # A local path is shown only to the account that owns the device. Other
        # project members see that the device has a mapping, not its path.
        "folders": [
            {
                "id": folder["id"],
                "deviceId": folder["device_id"],
                "deviceName": folder["device_name"],
                "localPathVisible": folder["device_owner_id"] == user_id,
                "localPath": (
                    folder["local_path"]
                    if folder["device_owner_id"] == user_id
                    else None
                ),
                "createdAt": folder["created_at"],
            }
            for folder in folders
        ],
        "counts": counts,
    }


@router.post("/projects", status_code=201)
def create_project(
    payload: ProjectCreateIn,
    ctx: dict = Depends(require_user),
    db: sqlite3.Connection = Depends(get_db),
) -> dict:
    user = ctx["user"]
    now = _now()
    project_id = public_id()
    db.execute(
        "INSERT INTO projects (id, name, vision, description, created_at, updated_at)"
        " VALUES (?, ?, ?, ?, ?, ?)",
        (project_id, payload.name, payload.vision, payload.description, now, now),
    )
    db.execute(
        "INSERT INTO project_members (project_id, user_id, joined_at) VALUES (?, ?, ?)",
        (project_id, user["id"], now),
    )
    member_ids = {user["id"]}
    for user_id in payload.collaborators:
        if user_id in member_ids:
            continue
        row = db.execute(
            "SELECT * FROM users WHERE id = ? AND is_active = 1", (user_id,)
        ).fetchone()
        if row is None:
            raise HTTPException(
                status_code=400, detail=f"Unknown collaborator: {user_id}"
            )
        member_ids.add(user_id)
        db.execute(
            "INSERT INTO project_members (project_id, user_id, joined_at) VALUES (?, ?, ?)",
            (project_id, user_id, now),
        )
    db.commit()
    return _project_detail(db, user["id"], project_id)


@router.get("/projects")
def list_projects(
    ctx: dict = Depends(require_user),
    db: sqlite3.Connection = Depends(get_db),
) -> dict:
    user_id = ctx["user"]["id"]
    rows = db.execute(
        "SELECT p.id FROM projects p"
        " JOIN project_members pm ON pm.project_id = p.id"
        " WHERE pm.user_id = ? ORDER BY p.created_at",
        (user_id,),
    ).fetchall()
    return {
        "projects": [
            _project_detail(db, user_id, row["id"]) for row in rows
        ]
    }


@router.get("/projects/{project_id}")
def get_project(
    project_id: str,
    ctx: dict = Depends(require_user),
    db: sqlite3.Connection = Depends(get_db),
) -> dict:
    return _project_detail(db, ctx["user"]["id"], project_id)


@router.post("/projects/{project_id}/status")
def update_project_status(
    project_id: str,
    payload: ProjectStatusIn,
    ctx: dict = Depends(require_user),
    db: sqlite3.Connection = Depends(get_db),
) -> dict:
    """Set the project status (active, paused or completed). Project members only."""
    _require_project_access(db, ctx["user"]["id"], project_id)
    db.execute(
        "UPDATE projects SET status = ?, updated_at = ? WHERE id = ?",
        (payload.status, _now(), project_id),
    )
    db.commit()
    return _project_detail(db, ctx["user"]["id"], project_id)


@router.delete("/projects/{project_id}")
def delete_project(
    project_id: str,
    ctx: dict = Depends(require_owner),
    db: sqlite3.Connection = Depends(get_db),
) -> dict:
    existing = db.execute(
        "SELECT id FROM projects WHERE id = ?", (project_id,)
    ).fetchone()
    if existing is None:
        raise HTTPException(status_code=404, detail="Project not found.")
    db.execute("DELETE FROM projects WHERE id = ?", (project_id,))
    db.commit()
    return {"ok": True}


@router.post("/projects/{project_id}/members")
def add_project_members(
    project_id: str,
    payload: ProjectMemberAddIn,
    ctx: dict = Depends(require_owner),
    db: sqlite3.Connection = Depends(get_db),
) -> dict:
    _require_project_access(db, ctx["user"]["id"], project_id)
    now = _now()
    for user_id in payload.userIds:
        row = db.execute(
            "SELECT * FROM users WHERE id = ? AND is_active = 1", (user_id,)
        ).fetchone()
        if row is None:
            raise HTTPException(
                status_code=400, detail=f"Unknown user: {user_id}"
            )
        exists = db.execute(
            "SELECT 1 FROM project_members WHERE project_id = ? AND user_id = ?",
            (project_id, user_id),
        ).fetchone()
        if exists is None:
            db.execute(
                "INSERT INTO project_members (project_id, user_id, joined_at)"
                " VALUES (?, ?, ?)",
                (project_id, user_id, now),
            )
    db.commit()
    return _project_detail(db, ctx["user"]["id"], project_id)


@router.delete("/projects/{project_id}/members/{user_id}")
def remove_project_member(
    project_id: str,
    user_id: str,
    ctx: dict = Depends(require_owner),
    db: sqlite3.Connection = Depends(get_db),
) -> dict:
    project = db.execute(
        "SELECT id FROM projects WHERE id = ?", (project_id,)
    ).fetchone()
    if project is None:
        raise HTTPException(status_code=404, detail="Project not found.")
    target = db.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()
    if target is None:
        raise HTTPException(status_code=404, detail="User not found.")
    if target["role"] == "owner":
        raise HTTPException(
            status_code=400,
            detail="The workspace owner cannot be removed from a project.",
        )
    db.execute("DELETE FROM project_members WHERE project_id = ? AND user_id = ?",
                (project_id, user_id))
    db.commit()
    return {"ok": True}


@router.post("/projects/{project_id}/folders")
def add_project_folder(
    project_id: str,
    payload: ProjectFolderIn,
    ctx: dict = Depends(require_user),
    db: sqlite3.Connection = Depends(get_db),
) -> dict:
    _require_project_access(db, ctx["user"]["id"], project_id)
    if not payload.device_id or not payload.local_path:
        raise HTTPException(
            status_code=400, detail="deviceId and localPath are required."
        )
    device = db.execute(
        "SELECT * FROM devices WHERE id = ?", (payload.device_id,)
    ).fetchone()
    if device is None:
        raise HTTPException(status_code=404, detail="Device not found.")
    if device["owner_id"] != ctx["user"]["id"]:
        raise HTTPException(
            status_code=403,
            detail="Only the device owner can map this device folder.",
        )
    existing = db.execute(
        "SELECT id FROM project_device_folders WHERE project_id = ? AND device_id = ?",
        (project_id, payload.device_id),
    ).fetchone()
    if existing is not None:
        raise HTTPException(
            status_code=409,
            detail="This device already has a folder mapped for this project.",
        )
    now = _now()
    folder_id = public_id()
    db.execute(
        "INSERT INTO project_device_folders (id, project_id, device_id, local_path, created_at)"
        " VALUES (?, ?, ?, ?, ?)",
        (folder_id, project_id, payload.device_id, payload.local_path, now),
    )
    db.commit()
    return {
        "id": folder_id,
        "deviceId": payload.device_id,
        "localPath": payload.local_path,
        "createdAt": now,
    }


@router.delete("/projects/{project_id}/folders/{folder_id}")
def remove_project_folder(
    project_id: str,
    folder_id: str,
    ctx: dict = Depends(require_user),
    db: sqlite3.Connection = Depends(get_db),
) -> dict:
    _require_project_access(db, ctx["user"]["id"], project_id)
    folder = db.execute(
        "SELECT f.id, d.owner_id AS device_owner_id"
        " FROM project_device_folders f"
        " LEFT JOIN devices d ON d.id = f.device_id"
        " WHERE f.id = ? AND f.project_id = ?",
        (folder_id, project_id),
    ).fetchone()
    if folder is None:
        raise HTTPException(status_code=404, detail="Folder mapping not found.")
    if folder["device_owner_id"] != ctx["user"]["id"]:
        raise HTTPException(
            status_code=403,
            detail="Only the device owner can remove this device folder.",
        )
    db.execute(
        "DELETE FROM project_device_folders WHERE id = ? AND project_id = ?",
        (folder_id, project_id),
    )
    db.commit()
    return {"ok": True}


# --------------------------------------------------------------- conversations


def _conversation_detail(
    db: sqlite3.Connection, user_id: str, conversation_id: str
) -> dict:
    _require_conversation_access(db, user_id, conversation_id)
    row = db.execute(
        "SELECT * FROM conversations WHERE id = ?", (conversation_id,)
    ).fetchone()
    member_rows = db.execute(
        "SELECT u.id, u.display_name FROM conversation_members cm"
        " JOIN users u ON u.id = cm.user_id"
        " WHERE cm.conversation_id = ? ORDER BY cm.joined_at",
        (conversation_id,),
    ).fetchall()
    member_ids = [member["id"] for member in member_rows]
    message_count = db.execute(
        "SELECT COUNT(*) AS n FROM messages WHERE conversation_id = ?",
        (conversation_id,),
    ).fetchone()["n"]
    return {
        "id": row["id"],
        "title": row["title"],
        "visibility": row["visibility"],
        "createdBy": row["created_by"],
        "projectId": row["project_id"],
        "createdAt": row["created_at"],
        "memberIds": member_ids,
        "members": [
            {"id": member["id"], "displayName": member["display_name"]}
            for member in member_rows
        ],
        "messageCount": int(message_count or 0),
    }


@router.post("/conversations", status_code=201)
def create_conversation(
    payload: ConversationCreateIn,
    ctx: dict = Depends(require_user),
    db: sqlite3.Connection = Depends(get_db),
) -> dict:
    user = ctx["user"]
    now = _now()
    if payload.visibility == "private" and payload.members:
        raise HTTPException(
            status_code=400,
            detail="Private conversations have no extra members.",
        )
    if payload.project_id:
        _require_project_access(db, user["id"], payload.project_id)
    conv_id = public_id()
    members = [user["id"]]
    if payload.visibility == "shared":
        for user_id in payload.members:
            row = db.execute(
                "SELECT * FROM users WHERE id = ? AND is_active = 1", (user_id,)
            ).fetchone()
            if row is None:
                raise HTTPException(
                    status_code=400, detail=f"Unknown user: {user_id}"
                )
            if user_id not in members:
                members.append(user_id)
    db.execute(
        "INSERT INTO conversations (id, title, visibility, created_by, project_id, created_at, updated_at)"
        " VALUES (?, ?, ?, ?, ?, ?, ?)",
        (conv_id, payload.title, payload.visibility, user["id"], payload.project_id, now, now),
    )
    for user_id in members:
        db.execute(
            "INSERT INTO conversation_members (conversation_id, user_id, joined_at)"
            " VALUES (?, ?, ?)",
            (conv_id, user_id, now),
        )
    db.commit()
    member_payload = []
    for user_id in members:
        person = db.execute(
            "SELECT display_name FROM users WHERE id = ?", (user_id,)
        ).fetchone()
        member_payload.append(
            {
                "id": user_id,
                "displayName": person["display_name"] if person else "Unknown",
            }
        )
    return {
        "id": conv_id,
        "title": payload.title,
        "visibility": payload.visibility,
        "createdBy": user["id"],
        "projectId": payload.project_id,
        "createdAt": now,
        "memberIds": members,
        "members": member_payload,
        "messageCount": 0,
    }


@router.get("/conversations")
def list_conversations(
    ctx: dict = Depends(require_user),
    db: sqlite3.Connection = Depends(get_db),
) -> dict:
    user_id = ctx["user"]["id"]
    rows = db.execute(
        "SELECT c.* FROM conversations c"
        " JOIN conversation_members cm ON cm.conversation_id = c.id"
        " WHERE cm.user_id = ? ORDER BY c.created_at",
        (user_id,),
    ).fetchall()
    return {"conversations": [_conversation_detail(db, user_id, row["id"]) for row in rows]}


@router.get("/conversations/{conversation_id}")
def get_conversation(
    conversation_id: str,
    ctx: dict = Depends(require_user),
    db: sqlite3.Connection = Depends(get_db),
) -> dict:
    return _conversation_detail(db, ctx["user"]["id"], conversation_id)


@router.post("/conversations/{conversation_id}/messages")
def add_message(
    conversation_id: str,
    payload: MessageIn,
    ctx: dict = Depends(require_user),
    db: sqlite3.Connection = Depends(get_db),
) -> dict:
    _require_conversation_access(db, ctx["user"]["id"], conversation_id)
    body = payload.body or ""
    if not body.strip():
        raise HTTPException(status_code=400, detail="Message body is required.")
    parent_id = payload.parent_id or None
    if parent_id:
        parent = db.execute(
            "SELECT id FROM messages WHERE id = ? AND conversation_id = ?",
            (parent_id, conversation_id),
        ).fetchone()
        if parent is None:
            raise HTTPException(
                status_code=400,
                detail="Reply target is not in this conversation.",
            )
    message_id = public_id()
    now = _now()
    db.execute(
        "INSERT INTO messages (id, conversation_id, sender_id, kind, body, parent_id, created_at)"
        " VALUES (?, ?, ?, 'text', ?, ?, ?)",
        (message_id, conversation_id, ctx["user"]["id"], body, parent_id, now),
    )
    db.commit()
    row = db.execute(
        "SELECT * FROM messages WHERE id = ?", (message_id,)
    ).fetchone()
    sender = db.execute(
        "SELECT * FROM users WHERE id = ?", (row["sender_id"],)
    ).fetchone()
    return {
        "id": row["id"],
        "conversationId": conversation_id,
        "senderId": row["sender_id"],
        "senderName": sender["display_name"] if sender else None,
        "kind": row["kind"],
        "body": row["body"],
        "parentId": row["parent_id"],
        "createdAt": row["created_at"],
    }


@router.get("/conversations/{conversation_id}/messages")
def list_messages(
    conversation_id: str,
    ctx: dict = Depends(require_user),
    db: sqlite3.Connection = Depends(get_db),
) -> dict:
    _require_conversation_access(db, ctx["user"]["id"], conversation_id)
    rows = db.execute(
        "SELECT m.* FROM messages m WHERE m.conversation_id = ?"
        " ORDER BY m.created_at, m.rowid",
        (conversation_id,),
    ).fetchall()
    result = []
    for row in rows:
        sender = db.execute(
            "SELECT display_name FROM users WHERE id = ?", (row["sender_id"],)
        ).fetchone()
        result.append(
            {
                "id": row["id"],
                "conversationId": conversation_id,
                "senderId": row["sender_id"],
                "senderName": sender["display_name"] if sender else None,
                "kind": row["kind"],
                "body": row["body"],
                "parentId": row["parent_id"],
                "createdAt": row["created_at"],
            }
        )
    return {"messages": result}


# ---------------------------------------------------------------- attachments


def _allowed_mime_type(mime: str) -> bool:
    mime = (mime or "").strip().lower()
    if mime in ALLOWED_MIME_EXACT:
        return True
    return mime.startswith(ALLOWED_MIME_PREFIXES)


@router.post("/attachments")
async def upload_attachment(
    file: UploadFile = File(...),
    messageId: str | None = None,
    projectId: str | None = None,
    conversationId: str | None = None,
    ctx: dict = Depends(require_user),
    db: sqlite3.Connection = Depends(get_db),
) -> dict:
    user = ctx["user"]
    links = [value for value in (messageId, projectId, conversationId) if value]
    if not links:
        raise HTTPException(
            status_code=400,
            detail="Attach to a message, project or conversation.",
        )
    if len(links) > 1:
        raise HTTPException(
            status_code=400,
            detail="Choose at most one link.",
        )
    mime = (file.content_type or "").strip().lower()
    if not _allowed_mime_type(mime):
        raise HTTPException(status_code=400, detail=f"File type not allowed: {mime or 'unknown'}")
    # Check the link and access before reading the payload.
    if messageId:
        message = db.execute(
            "SELECT * FROM messages WHERE id = ?", (messageId,)
        ).fetchone()
        if message is None:
            raise HTTPException(status_code=404, detail="Message not found.")
        _require_conversation_access(db, user["id"], message["conversation_id"])
    elif projectId:
        _require_project_access(db, user["id"], projectId)
    elif conversationId:
        _require_conversation_access(db, user["id"], conversationId)
    declared_size = getattr(file, "size", None)
    if declared_size is not None and declared_size > MAX_ATTACHMENT_BYTES:
        raise HTTPException(status_code=413, detail="File is too large.")
    # Read at most one byte past the limit so a large upload cannot exhaust memory.
    content = await file.read(MAX_ATTACHMENT_BYTES + 1)
    if len(content) > MAX_ATTACHMENT_BYTES:
        raise HTTPException(status_code=413, detail="File is too large.")
    filename = (Path(file.filename or "upload").name or "upload").replace("\x00", "")
    filename = filename[:200] or "upload"
    settings = get_settings()
    upload_dir = settings.db_path.parent / "uploads"
    upload_dir.mkdir(parents=True, exist_ok=True)
    suffix = Path(filename).suffix
    if not suffix or not all(ch.isalnum() for ch in suffix[1:]):
        suffix = ""
    storage_key = f"uploads/{uuid.uuid4().hex}{suffix}"
    (upload_dir / storage_key.split("/")[-1]).write_bytes(content)
    attachment_id = public_id()
    now = _now()
    db.execute(
        "INSERT INTO attachments (id, storage_key, filename, mime_type, size,"
        " message_id, project_id, conversation_id, uploaded_by, created_at)"
        " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        (
            attachment_id,
            storage_key,
            filename,
            mime,
            len(content),
            messageId,
            projectId,
            conversationId,
            user["id"],
            now,
        ),
    )
    db.commit()
    return {
        "id": attachment_id,
        "filename": filename,
        "mimeType": mime,
        "size": len(content),
        "storageUrl": f"/api/attachments/{attachment_id}/download",
        "messageId": messageId,
        "projectId": projectId,
        "conversationId": conversationId,
        "createdAt": now,
    }


@router.get("/attachments")
def list_attachments(
    messageId: str | None = None,
    projectId: str | None = None,
    conversationId: str | None = None,
    ctx: dict = Depends(require_user),
    db: sqlite3.Connection = Depends(get_db),
) -> dict:
    """List attachment metadata for one authorised link.

    Access is checked against the message, project or conversation before any
    row is read. Storage keys are never returned.
    """
    user = ctx["user"]
    links = [value for value in (messageId, projectId, conversationId) if value]
    if not links:
        raise HTTPException(
            status_code=400,
            detail="Choose a project, conversation or message.",
        )
    if len(links) > 1:
        raise HTTPException(
            status_code=400,
            detail="Choose at most one link.",
        )
    if messageId:
        message = db.execute(
            "SELECT * FROM messages WHERE id = ?", (messageId,)
        ).fetchone()
        if message is None:
            raise HTTPException(status_code=404, detail="Message not found.")
        _require_conversation_access(db, user["id"], message["conversation_id"])
        column, value = "a.message_id", messageId
    elif projectId:
        _require_project_access(db, user["id"], projectId)
        column, value = "a.project_id", projectId
    else:
        _require_conversation_access(db, user["id"], conversationId)
        column, value = "a.conversation_id", conversationId
    rows = db.execute(
        "SELECT a.id, a.filename, a.mime_type, a.size, a.message_id, a.project_id,"
        " a.conversation_id, a.uploaded_by, a.created_at, u.display_name AS uploaded_by_name"
        " FROM attachments a LEFT JOIN users u ON u.id = a.uploaded_by"
        f" WHERE {column} = ? ORDER BY a.created_at, a.id",
        (value,),
    ).fetchall()
    return {"attachments": [_attachment_payload(row) for row in rows]}


def _attachment_payload(row: sqlite3.Row) -> dict:
    return {
        "id": row["id"],
        "filename": row["filename"],
        "mimeType": row["mime_type"],
        "size": row["size"],
        "messageId": row["message_id"],
        "projectId": row["project_id"],
        "conversationId": row["conversation_id"],
        "uploadedById": row["uploaded_by"],
        "uploadedByName": row["uploaded_by_name"],
        "createdAt": row["created_at"],
        "storageUrl": f"/api/attachments/{row['id']}/download",
    }


@router.get("/attachments/{attachment_id}/download")
def download_attachment(
    attachment_id: str,
    ctx: dict = Depends(require_user),
    db: sqlite3.Connection = Depends(get_db),
) -> FileResponse:
    user = ctx["user"]
    attachment = db.execute(
        "SELECT * FROM attachments WHERE id = ?", (attachment_id,)
    ).fetchone()
    if attachment is None:
        raise HTTPException(status_code=404, detail="Attachment not found.")
    if attachment["message_id"]:
        message = db.execute(
            "SELECT * FROM messages WHERE id = ?", (attachment["message_id"],)
        ).fetchone()
        if message is None:
            raise HTTPException(status_code=404, detail="Message not found.")
        _require_conversation_access(db, user["id"], message["conversation_id"])
    elif attachment["project_id"]:
        project = db.execute(
            "SELECT id FROM projects WHERE id = ?", (attachment["project_id"],)
        ).fetchone()
        if project is None:
            raise HTTPException(status_code=404, detail="Project not found.")
        _require_project_access(db, user["id"], attachment["project_id"])
    elif attachment["conversation_id"]:
        conversation = db.execute(
            "SELECT id FROM conversations WHERE id = ?", (attachment["conversation_id"],)
        ).fetchone()
        if conversation is None:
            raise HTTPException(status_code=404, detail="Conversation not found.")
        _require_conversation_access(db, user["id"], attachment["conversation_id"])
    settings = get_settings()
    path = settings.db_path.parent / "uploads" / attachment["storage_key"].split("/")[-1]
    if not path.exists():
        raise HTTPException(status_code=404, detail="Attachment file is missing.")
    return FileResponse(path=path, media_type=attachment["mime_type"], filename=attachment["filename"])


# ------------------------------------------------------------------- handoffs


def _handoff_payload(row: sqlite3.Row, author_name: str | None = None) -> dict:
    return {
        "id": row["id"],
        "projectId": row["project_id"],
        "authorId": row["author_id"],
        "authorName": author_name,
        "title": row["title"],
        "completedWork": row["completed_work"],
        "outstandingWork": row["outstanding_work"],
        "blockers": row["blockers"],
        "nextSteps": row["next_steps"],
        "status": row["status"],
        "createdAt": row["created_at"],
        "receivedAt": row["received_at"],
        "completedAt": row["completed_at"],
    }


@router.post("/projects/{project_id}/handoffs", status_code=201)
def create_handoff(
    project_id: str,
    payload: HandoffCreateIn,
    ctx: dict = Depends(require_user),
    db: sqlite3.Connection = Depends(get_db),
) -> dict:
    _require_project_access(db, ctx["user"]["id"], project_id)
    handoff_id = public_id()
    now = _now()
    db.execute(
        "INSERT INTO handoffs (id, project_id, author_id, title, completed_work,"
        " outstanding_work, blockers, next_steps, status, created_at)"
        " VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'open', ?)",
        (
            handoff_id,
            project_id,
            ctx["user"]["id"],
            payload.title,
            payload.completed_work,
            payload.outstanding_work,
            payload.blockers,
            payload.next_steps,
            now,
        ),
    )
    db.commit()
    row = db.execute(
        "SELECT * FROM handoffs WHERE id = ?", (handoff_id,)
    ).fetchone()
    return _handoff_payload(row, ctx["user"]["display_name"])


@router.get("/projects/{project_id}/handoffs")
def list_handoffs(
    project_id: str,
    ctx: dict = Depends(require_user),
    db: sqlite3.Connection = Depends(get_db),
) -> dict:
    _require_project_access(db, ctx["user"]["id"], project_id)
    rows = db.execute(
        "SELECT * FROM handoffs WHERE project_id = ? ORDER BY created_at",
        (project_id,),
    ).fetchall()
    names = {
        row["id"]: row["display_name"]
        for row in db.execute("SELECT id, display_name FROM users").fetchall()
    }
    return {
        "handoffs": [
            _handoff_payload(row, names.get(row["author_id"])) for row in rows
        ]
    }


@router.post("/projects/{project_id}/handoffs/{handoff_id}/advance")
def advance_handoff(
    project_id: str,
    handoff_id: str,
    payload: HandoffAdvanceIn,
    ctx: dict = Depends(require_user),
    db: sqlite3.Connection = Depends(get_db),
) -> dict:
    _require_project_access(db, ctx["user"]["id"], project_id)
    row = db.execute(
        "SELECT * FROM handoffs WHERE id = ? AND project_id = ?",
        (handoff_id, project_id),
    ).fetchone()
    if row is None:
        raise HTTPException(status_code=404, detail="Handoff not found.")
    if payload.action == "receive":
        if row["status"] != "open":
            raise HTTPException(
                status_code=409,
                detail="Only an open handoff can be received.",
            )
        db.execute(
            "UPDATE handoffs SET status = 'received', received_at = ? WHERE id = ?",
            (_now(), handoff_id),
        )
    else:
        if row["status"] != "received":
            raise HTTPException(
                status_code=409,
                detail="Only a received handoff can be completed.",
            )
        db.execute(
            "UPDATE handoffs SET status = 'completed', completed_at = ? WHERE id = ?",
            (_now(), handoff_id),
        )
    db.commit()
    updated = db.execute(
        "SELECT * FROM handoffs WHERE id = ?", (handoff_id,)
    ).fetchone()
    return _handoff_payload(updated, db.execute(
        "SELECT display_name FROM users WHERE id = ?", (updated["author_id"],)
    ).fetchone()["display_name"])


# ------------------------------------------------------------------- feedback


@router.post("/projects/{project_id}/feedback")
def create_feedback(
    project_id: str,
    payload: FeedbackCreateIn,
    ctx: dict = Depends(require_user),
    db: sqlite3.Connection = Depends(get_db),
) -> dict:
    _require_project_access(db, ctx["user"]["id"], project_id)
    feedback_id = public_id()
    now = _now()
    db.execute(
        "INSERT INTO feedback (id, project_id, author_id, message, created_at)"
        " VALUES (?, ?, ?, ?, ?)",
        (feedback_id, project_id, ctx["user"]["id"], payload.message, now),
    )
    db.commit()
    row = db.execute(
        "SELECT * FROM feedback WHERE id = ?", (feedback_id,)
    ).fetchone()
    return {
        "id": row["id"],
        "projectId": row["project_id"],
        "authorId": row["author_id"],
        "authorName": ctx["user"]["display_name"],
        "message": row["message"],
        "createdAt": row["created_at"],
    }


@router.get("/projects/{project_id}/feedback")
def list_feedback(
    project_id: str,
    ctx: dict = Depends(require_user),
    db: sqlite3.Connection = Depends(get_db),
) -> dict:
    _require_project_access(db, ctx["user"]["id"], project_id)
    rows = db.execute(
        "SELECT f.*, u.display_name AS author_name FROM feedback f"
        " LEFT JOIN users u ON u.id = f.author_id"
        " WHERE f.project_id = ? ORDER BY f.created_at",
        (project_id,),
    ).fetchall()
    return {"feedback": [
        {"id": row["id"], "projectId": row["project_id"], "authorId": row["author_id"], "authorName": row["author_name"], "message": row["message"], "createdAt": row["created_at"]}
        for row in rows
    ]}


# ----------------------------------------------------------------- decisions


@router.post("/projects/{project_id}/decisions")
def create_decision(
    project_id: str,
    payload: DecisionCreateIn,
    ctx: dict = Depends(require_user),
    db: sqlite3.Connection = Depends(get_db),
) -> dict:
    _require_project_access(db, ctx["user"]["id"], project_id)
    decision_id = public_id()
    now = _now()
    db.execute(
        "INSERT INTO decisions (id, project_id, author_id, title, content, created_at)"
        " VALUES (?, ?, ?, ?, ?, ?)",
        (decision_id, project_id, ctx["user"]["id"], payload.title, payload.content, now),
    )
    db.commit()
    row = db.execute(
        "SELECT * FROM decisions WHERE id = ?", (decision_id,)
    ).fetchone()
    return {
        "id": row["id"],
        "projectId": row["project_id"],
        "authorId": row["author_id"],
        "authorName": ctx["user"]["display_name"],
        "title": row["title"],
        "content": row["content"],
        "createdAt": row["created_at"],
    }


@router.get("/projects/{project_id}/decisions")
def list_decisions(
    project_id: str,
    ctx: dict = Depends(require_user),
    db: sqlite3.Connection = Depends(get_db),
) -> dict:
    _require_project_access(db, ctx["user"]["id"], project_id)
    rows = db.execute(
        "SELECT d.*, u.display_name AS author_name FROM decisions d"
        " LEFT JOIN users u ON u.id = d.author_id"
        " WHERE d.project_id = ? ORDER BY d.created_at",
        (project_id,),
    ).fetchall()
    return {"decisions": [
        {"id": row["id"], "projectId": row["project_id"], "authorId": row["author_id"], "authorName": row["author_name"], "title": row["title"], "content": row["content"], "createdAt": row["created_at"]}
        for row in rows
    ]}


# --------------------------------------------------------------------- search


@router.get("/search")
def search(
    q: str,
    ctx: dict = Depends(require_user),
    db: sqlite3.Connection = Depends(get_db),
) -> dict:
    term = (q or "").strip()
    if not term:
        raise HTTPException(status_code=400, detail="Search query is required.")
    if len(term) > 200:
        raise HTTPException(status_code=400, detail="Search query is too long.")
    pattern = f"%{term}%"
    user_id = ctx["user"]["id"]
    result = {
        "conversations": [],
        "messages": [],
        "projects": [],
        "files": [],
        "handoffs": [],
        "feedback": [],
        "decisions": [],
    }

    conv_rows = db.execute(
        "SELECT c.id, c.title FROM conversations c"
        " JOIN conversation_members cm ON cm.conversation_id = c.id"
        " WHERE cm.user_id = ? AND c.title LIKE ?",
        (user_id, pattern),
    ).fetchall()
    result["conversations"] = [
        {"id": row["id"], "title": row["title"]} for row in conv_rows
    ]

    message_rows = db.execute(
        "SELECT m.id, m.body, m.conversation_id, c.title AS conversation_title"
        " FROM messages m"
        " JOIN conversation_members cm ON cm.conversation_id = m.conversation_id"
        " JOIN conversations c ON c.id = m.conversation_id"
        " WHERE cm.user_id = ? AND m.body LIKE ?",
        (user_id, pattern),
    ).fetchall()
    result["messages"] = [
        {
            "id": row["id"],
            "body": row["body"][:200],
            "conversationId": row["conversation_id"],
            "conversationTitle": row["conversation_title"],
        }
        for row in message_rows
    ]

    project_rows = db.execute(
        "SELECT p.id, p.name, p.description FROM projects p"
        " JOIN project_members pm ON pm.project_id = p.id"
        " WHERE pm.user_id = ? AND (p.name LIKE ? OR p.description LIKE ? OR p.vision LIKE ?)",
        (user_id, pattern, pattern, pattern),
    ).fetchall()
    result["projects"] = [
        {"id": row["id"], "name": row["name"], "description": (row["description"] or "")[:200]}
        for row in project_rows
    ]

    file_rows = db.execute(
        "SELECT a.id, a.filename FROM attachments a"
        " WHERE a.filename LIKE ? AND ("
        "  (a.message_id IS NOT NULL AND a.message_id IN (SELECT m.id FROM messages m"
        "    JOIN conversation_members cm ON cm.conversation_id = m.conversation_id"
        "    WHERE cm.user_id = ?))"
        "  OR (a.project_id IS NOT NULL AND a.project_id IN (SELECT p.id FROM projects p"
        "    JOIN project_members pm ON pm.project_id = p.id WHERE pm.user_id = ?))"
        "  OR (a.conversation_id IS NOT NULL AND a.conversation_id IN (SELECT c.id FROM conversations c"
        "    JOIN conversation_members cm ON cm.conversation_id = c.id WHERE cm.user_id = ?))"
        ")",
        (pattern, user_id, user_id, user_id),
    ).fetchall()
    result["files"] = [{"id": row["id"], "filename": row["filename"]} for row in file_rows]

    handoff_rows = db.execute(
        "SELECT h.id, h.title, h.project_id, p.name AS project_name FROM handoffs h"
        " JOIN projects p ON p.id = h.project_id"
        " JOIN project_members pm ON pm.project_id = h.project_id"
        " WHERE pm.user_id = ? AND (h.title LIKE ? OR h.completed_work LIKE ?"
        " OR h.outstanding_work LIKE ? OR h.blockers LIKE ? OR h.next_steps LIKE ?)",
        (user_id, pattern, pattern, pattern, pattern, pattern),
    ).fetchall()
    result["handoffs"] = [
        {
            "id": row["id"],
            "title": row["title"],
            "projectId": row["project_id"],
            "projectName": row["project_name"],
        }
        for row in handoff_rows
    ]

    feedback_rows = db.execute(
        "SELECT f.id, f.message, f.project_id, p.name AS project_name FROM feedback f"
        " JOIN projects p ON p.id = f.project_id"
        " JOIN project_members pm ON pm.project_id = f.project_id"
        " WHERE pm.user_id = ? AND f.message LIKE ?",
        (user_id, pattern),
    ).fetchall()
    result["feedback"] = [
        {
            "id": row["id"],
            "message": row["message"][:200],
            "projectId": row["project_id"],
            "projectName": row["project_name"],
        }
        for row in feedback_rows
    ]

    decision_rows = db.execute(
        "SELECT d.id, d.title, d.project_id, p.name AS project_name FROM decisions d"
        " JOIN projects p ON p.id = d.project_id"
        " JOIN project_members pm ON pm.project_id = d.project_id"
        " WHERE pm.user_id = ? AND (d.title LIKE ? OR d.content LIKE ?)",
        (user_id, pattern, pattern),
    ).fetchall()
    result["decisions"] = [
        {
            "id": row["id"],
            "title": row["title"],
            "projectId": row["project_id"],
            "projectName": row["project_name"],
        }
        for row in decision_rows
    ]

    return result


# -------------------------------------------------------------------- Copilot


@router.post("/copilot/ask")
def copilot_ask(
    payload: CopilotAskIn,
    ctx: dict = Depends(require_user),
    db: sqlite3.Connection = Depends(get_db),
) -> dict:
    user = ctx["user"]
    sources = []
    context_bits = []

    if payload.conversation_id:
        conversation = _require_conversation_access(db, user["id"], payload.conversation_id)
        messages = db.execute(
            "SELECT * FROM messages WHERE conversation_id = ? ORDER BY created_at, id",
            (payload.conversation_id,),
        ).fetchall()
        for message in messages[-20:]:
            sender = db.execute(
                "SELECT display_name FROM users WHERE id = ?", (message["sender_id"],)
            ).fetchone()
            context_bits.append(
                "message from " + (sender["display_name"] if sender else "unknown") + ": "
                + message["body"]
            )
        sources.append(
            {
                "type": "conversation",
                "id": payload.conversation_id,
                "name": conversation["title"],
                "count": len(messages),
            }
        )

    if payload.project_id:
        _require_project_access(db, user["id"], payload.project_id)
        project = db.execute(
            "SELECT * FROM projects WHERE id = ?", (payload.project_id,)
        ).fetchone()
        decisions = db.execute(
            "SELECT * FROM decisions WHERE project_id = ? ORDER BY created_at",
            (payload.project_id,),
        ).fetchall()
        feedback = db.execute(
            "SELECT * FROM feedback WHERE project_id = ? ORDER BY created_at",
            (payload.project_id,),
        ).fetchall()
        handoffs = db.execute(
            "SELECT * FROM handoffs WHERE project_id = ? ORDER BY created_at",
            (payload.project_id,),
        ).fetchall()
        for decision in decisions:
            context_bits.append("decision " + decision["title"] + ": " + decision["content"])
        for item in feedback:
            context_bits.append("feedback: " + item["message"])
        for handoff in handoffs:
            context_bits.append("handoff " + handoff["title"] + " (" + handoff["status"] + ")")
        sources.append(
            {
                "type": "project",
                "id": payload.project_id,
                "name": project["name"],
                "decisions": len(decisions),
                "feedback": len(feedback),
                "handoffs": len(handoffs),
            }
        )

    provider = copilot.get_provider()
    answer = provider.respond(payload.question, context_bits, sources)
    return {
        "answer": answer,
        "sources": sources,
        "contextCount": len(context_bits),
        "provider": provider.name,
        "configured": provider.configured,
        "readOnly": provider.read_only,
    }
