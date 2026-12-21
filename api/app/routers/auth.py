"""Authentication: login, logout, session identity, password, invitations."""

from __future__ import annotations

import sqlite3
from datetime import timedelta

from fastapi import APIRouter, Depends, HTTPException, Request, Response

from ..config import get_settings
from ..db import get_db
from ..schemas import AcceptInviteIn, ChangePasswordIn, LoginIn
from ..security import (
    _DUMMY_HASH,
    create_session,
    hash_password,
    iso,
    login_scope,
    needs_rehash,
    new_session_token,
    parse_ts,
    public_user,
    recent_failures,
    record_attempt,
    require_user,
    utcnow,
    verify_password,
)

router = APIRouter(prefix="/api/auth", tags=["auth"])


def _set_session_cookie(response: Response, raw_token: str) -> None:
    settings = get_settings()
    response.set_cookie(
        key=settings.cookie_name,
        value=raw_token,
        max_age=settings.session_hours * 3600,
        httponly=True,
        secure=settings.cookie_secure,
        samesite="lax",
        path="/",
    )


@router.post("/login")
def login(
    payload: LoginIn,
    request: Request,
    response: Response,
    db: sqlite3.Connection = Depends(get_db),
) -> dict:
    settings = get_settings()
    email = payload.email.lower()
    client_ip = request.client.host if request.client else "unknown"
    scope = login_scope(email, client_ip)

    if recent_failures(db, scope, settings.login_window_minutes) >= settings.login_attempt_limit:
        raise HTTPException(
            status_code=429,
            detail="Too many sign-in attempts. Wait a few minutes and try again.",
            headers={"Retry-After": str(settings.login_window_minutes * 60)},
        )

    user = db.execute(
        "SELECT * FROM users WHERE email = ? AND is_active = 1", (email,)
    ).fetchone()

    # Always run a hash verification so a missing account and a wrong password
    # take a similar amount of time.
    stored = user["password_hash"] if user else _DUMMY_HASH
    password_ok = verify_password(stored, payload.password)

    if user is None or not password_ok:
        record_attempt(db, scope, False)
        raise HTTPException(status_code=401, detail="Email or password is incorrect.")

    record_attempt(db, scope, True)
    db.execute("DELETE FROM login_attempts WHERE scope = ? AND succeeded = 0", (scope,))
    if needs_rehash(user["password_hash"]):
        db.execute(
            "UPDATE users SET password_hash = ? WHERE id = ?",
            (hash_password(payload.password), user["id"]),
        )
    db.execute(
        "UPDATE users SET last_login_at = ? WHERE id = ?", (iso(utcnow()), user["id"])
    )
    db.commit()

    raw_token, csrf_token, expires_at = create_session(
        db,
        user["id"],
        request.headers.get("user-agent", ""),
        client_ip,
    )
    _set_session_cookie(response, raw_token)
    fresh = db.execute("SELECT * FROM users WHERE id = ?", (user["id"],)).fetchone()
    return {
        "user": public_user(fresh),
        "csrfToken": csrf_token,
        "sessionExpiresAt": expires_at,
    }


@router.get("/me")
def me(ctx: dict = Depends(require_user)) -> dict:
    return {
        "user": public_user(ctx["user"]),
        "csrfToken": ctx["session"]["csrf_token"],
        "sessionExpiresAt": ctx["session"]["expires_at"],
    }


@router.post("/logout", status_code=204)
def logout(
    response: Response,
    ctx: dict = Depends(require_user),
    db: sqlite3.Connection = Depends(get_db),
) -> Response:
    db.execute(
        "UPDATE sessions SET revoked_at = ? WHERE id_hash = ?",
        (iso(utcnow()), ctx["session"]["id_hash"]),
    )
    db.commit()
    response.delete_cookie(get_settings().cookie_name, path="/")
    return Response(status_code=204)


@router.post("/change-password", status_code=204)
def change_password(
    payload: ChangePasswordIn,
    ctx: dict = Depends(require_user),
    db: sqlite3.Connection = Depends(get_db),
) -> Response:
    user = ctx["user"]
    if not verify_password(user["password_hash"], payload.currentPassword):
        raise HTTPException(status_code=400, detail="The current password is not correct.")
    if payload.currentPassword == payload.newPassword:
        raise HTTPException(status_code=400, detail="Choose a different password.")

    db.execute(
        "UPDATE users SET password_hash = ? WHERE id = ?",
        (hash_password(payload.newPassword), user["id"]),
    )
    # Keep this session, revoke every other one.
    db.execute(
        "UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND id_hash != ? AND revoked_at IS NULL",
        (iso(utcnow()), user["id"], ctx["session"]["id_hash"]),
    )
    db.commit()
    return Response(status_code=204)


@router.post("/accept-invite", status_code=201)
def accept_invite(payload: AcceptInviteIn, db: sqlite3.Connection = Depends(get_db)) -> dict:
    from ..security import digest

    invite = db.execute(
        "SELECT * FROM invites WHERE token_hash = ?", (digest(payload.token),)
    ).fetchone()
    if invite is None or invite["accepted_at"]:
        raise HTTPException(status_code=400, detail="This invitation is not valid.")
    expires = parse_ts(invite["expires_at"])
    if expires is None or expires <= utcnow():
        raise HTTPException(status_code=400, detail="This invitation has expired.")

    existing = db.execute(
        "SELECT id FROM users WHERE email = ?", (invite["email"],)
    ).fetchone()
    if existing is not None:
        raise HTTPException(
            status_code=409,
            detail="An account already exists for this email. Ask the owner for a password reset.",
        )

    user_id = new_session_token()[:24]
    db.execute(
        "INSERT INTO users (id, email, display_name, role, password_hash, is_active,"
        " created_at) VALUES (?, ?, ?, ?, ?, 1, ?)",
        (
            user_id,
            invite["email"],
            payload.displayName,
            invite["role"],
            hash_password(payload.password),
            iso(utcnow()),
        ),
    )
    db.execute(
        "UPDATE invites SET accepted_at = ? WHERE id = ?", (iso(utcnow()), invite["id"])
    )
    db.commit()
    return {"ok": True, "email": invite["email"]}


@router.get("/session-policy")
def session_policy() -> dict:
    """Public, non-secret facts the sign-in screen may show."""
    settings = get_settings()
    return {
        "sessionHours": settings.session_hours,
        "attemptLimit": settings.login_attempt_limit,
        "windowMinutes": settings.login_window_minutes,
        "registration": "invite-only",
        "cookie": {
            "httpOnly": True,
            "secure": settings.cookie_secure,
            "sameSite": "lax",
        },
        "expiresIn": iso(utcnow() + timedelta(hours=settings.session_hours)),
    }
