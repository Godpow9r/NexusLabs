"""Passwords, sessions, CSRF checks, rate limits and auth dependencies.

Design notes
- Passwords use Argon2id (RFC 9106 low-memory profile) through argon2-cffi.
- The session cookie holds a random 32-byte token. Only its SHA-256 digest is
  stored, so a database leak does not hand out live sessions.
- Each session carries its own CSRF token. State-changing requests that carry
  the session cookie must send it back in the X-CSRF-Token header.
- Device credentials are random bearer tokens, also stored as digests only.
"""

from __future__ import annotations

import hashlib
import secrets
import sqlite3
from datetime import datetime, timedelta, timezone
from typing import Any

from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerificationError, VerifyMismatchError
from fastapi import Depends, HTTPException, Request, status

from .config import get_settings
from .db import get_db

# RFC 9106 second recommended option: 19 MiB, 2 passes, 1 lane.
_hasher = PasswordHasher(
    time_cost=2, memory_cost=19456, parallelism=1, hash_len=32, salt_len=16
)
_DUMMY_HASH = _hasher.hash(secrets.token_urlsafe(12))

DEVICE_TOKEN_PREFIX = "ndl_"
ENROLLMENT_TOKEN_PREFIX = "nde_"


# ---------------------------------------------------------------- time helpers
def utcnow() -> datetime:
    return datetime.now(timezone.utc)


def iso(moment: datetime) -> str:
    return moment.astimezone(timezone.utc).replace(microsecond=0).isoformat()


def parse_ts(value: str | None) -> datetime | None:
    if not value:
        return None
    text = value.replace("Z", "+00:00")
    parsed = datetime.fromisoformat(text)
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=timezone.utc)


def minutes_from_now(minutes: int) -> str:
    return iso(utcnow() + timedelta(minutes=minutes))


# ------------------------------------------------------------------- primitives
def hash_password(password: str) -> str:
    return _hasher.hash(password)


def verify_password(password_hash: str, password: str) -> bool:
    try:
        return _hasher.verify(password_hash, password)
    except (VerifyMismatchError, VerificationError, InvalidHashError):
        return False


def needs_rehash(password_hash: str) -> bool:
    try:
        return _hasher.check_needs_rehash(password_hash)
    except InvalidHashError:
        return True


def digest(value: str) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def constant_time_equals(left: str, right: str) -> bool:
    return secrets.compare_digest(left.encode("utf-8"), right.encode("utf-8"))


def new_session_token() -> str:
    return secrets.token_urlsafe(32)


def new_csrf_token() -> str:
    return secrets.token_urlsafe(32)


def new_device_token() -> str:
    return DEVICE_TOKEN_PREFIX + secrets.token_urlsafe(32)


def new_enrollment_token() -> str:
    return ENROLLMENT_TOKEN_PREFIX + secrets.token_urlsafe(24)


def public_id() -> str:
    return secrets.token_hex(12)


def token_hint(token: str) -> str:
    return token[-4:]


# ---------------------------------------------------------------------- sessions
def create_session(
    db: sqlite3.Connection,
    user_id: str,
    user_agent: str,
    client_ip: str,
) -> tuple[str, str, str]:
    settings = get_settings()
    raw = new_session_token()
    csrf = new_csrf_token()
    created = utcnow()
    expires = created + timedelta(hours=settings.session_hours)

    db.execute("DELETE FROM sessions WHERE expires_at <= ?", (iso(created),))
    db.execute(
        "INSERT INTO sessions (id_hash, user_id, csrf_token, created_at, expires_at,"
        " user_agent, ip_hash) VALUES (?, ?, ?, ?, ?, ?, ?)",
        (
            digest(raw),
            user_id,
            csrf,
            iso(created),
            iso(expires),
            user_agent[:300] or "unknown",
            digest(client_ip) if client_ip else None,
        ),
    )
    db.commit()
    return raw, csrf, iso(expires)


def session_for_cookie(db: sqlite3.Connection, raw_cookie: str | None) -> sqlite3.Row | None:
    if not raw_cookie:
        return None
    row = db.execute(
        "SELECT * FROM sessions WHERE id_hash = ?", (digest(raw_cookie),)
    ).fetchone()
    if row is None or row["revoked_at"]:
        return None
    expires = parse_ts(row["expires_at"])
    if expires is None or expires <= utcnow():
        return None
    return row


def csrf_is_valid(db: sqlite3.Connection, raw_cookie: str | None, header_token: str | None) -> bool:
    session = session_for_cookie(db, raw_cookie)
    if session is None or not header_token:
        return False
    return constant_time_equals(session["csrf_token"], header_token)


# ------------------------------------------------------------------ rate limiting
def login_scope(email: str, client_ip: str) -> str:
    return digest(f"{email.strip().lower()}|{client_ip or 'unknown'}")[:40]


def recent_failures(db: sqlite3.Connection, scope: str, window_minutes: int) -> int:
    since = iso(utcnow() - timedelta(minutes=window_minutes))
    row = db.execute(
        "SELECT COUNT(*) AS n FROM login_attempts"
        " WHERE scope = ? AND succeeded = 0 AND created_at >= ?",
        (scope, since),
    ).fetchone()
    return int(row["n"] if row else 0)


def record_attempt(db: sqlite3.Connection, scope: str, succeeded: bool) -> None:
    db.execute(
        "INSERT INTO login_attempts (scope, created_at, succeeded) VALUES (?, ?, ?)",
        (scope, iso(utcnow()), 1 if succeeded else 0),
    )
    db.execute(
        "DELETE FROM login_attempts WHERE created_at < ?",
        (iso(utcnow() - timedelta(days=2)),),
    )
    db.commit()


# ----------------------------------------------------------------- dependencies
def public_user(row: sqlite3.Row) -> dict[str, Any]:
    return {
        "id": row["id"],
        "email": row["email"],
        "displayName": row["display_name"],
        "role": row["role"],
        "createdAt": row["created_at"],
        "lastLoginAt": row["last_login_at"],
    }


def require_user(request: Request, db: sqlite3.Connection = Depends(get_db)) -> dict[str, Any]:
    settings = get_settings()
    session = session_for_cookie(db, request.cookies.get(settings.cookie_name))
    if session is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Sign in to use the developer workspace.",
        )
    user = db.execute(
        "SELECT * FROM users WHERE id = ? AND is_active = 1", (session["user_id"],)
    ).fetchone()
    if user is None:
        raise HTTPException(status_code=401, detail="Account is not active.")
    return {"session": session, "user": user}


def require_owner(ctx: dict[str, Any] = Depends(require_user)) -> dict[str, Any]:
    if ctx["user"]["role"] != "owner":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only the workspace owner can do this.",
        )
    return ctx


def require_device(request: Request, db: sqlite3.Connection = Depends(get_db)) -> sqlite3.Row:
    header = request.headers.get("authorization", "")
    if not header.lower().startswith("bearer "):
        raise HTTPException(status_code=401, detail="Device credential required.")
    token = header[7:].strip()
    if not token.startswith(DEVICE_TOKEN_PREFIX) or len(token) < 20:
        raise HTTPException(status_code=401, detail="Device credential required.")
    device = db.execute(
        "SELECT * FROM devices WHERE credential_hash = ?", (digest(token),)
    ).fetchone()
    if device is None:
        raise HTTPException(status_code=401, detail="Device credential is not valid.")
    if device["status"] == "revoked":
        raise HTTPException(status_code=401, detail="Device access has been revoked.")
    return device
