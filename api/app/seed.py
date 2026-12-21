"""Create the two founder accounts and their workstation records.

Run from the `api/` directory:

    python -m app.seed

Passwords come from NEXUS_OWNER_PASSWORD / NEXUS_DEVELOPER_PASSWORD. When a
password is missing a strong random one is generated and printed **once** to this
terminal. Nothing is written to a file, a log or the repository.
"""

from __future__ import annotations

import os
import secrets
import sys

from .db import connect, init_db
from .security import hash_password, iso, utcnow, public_id

FOUNDERS = (
    {
        "prefix": "NEXUS_OWNER",
        "default_email": "chifundo@nexuslabs.test",
        "name": "Chifundo",
        "role": "owner",
        "device": "Chifundo's workstation",
    },
    {
        "prefix": "NEXUS_DEVELOPER",
        "default_email": "denzel@nexuslabs.test",
        "name": "Denzel",
        "role": "developer",
        "device": "Denzel's workstation",
    },
)

PERMISSIONS = (
    '{"commandExecution": "not_granted", "credentialRevocable": true, '
    '"fileAccess": "not_granted", "previewSharing": "planned", '
    '"remoteKeyboard": "not_granted", "remoteMouse": "not_granted", '
    '"screenView": "requires_local_approval"}'
)


def main() -> int:
    init_db()
    conn = connect()
    generated: list[tuple[str, str, str]] = []

    try:
        for founder in FOUNDERS:
            prefix = founder["prefix"]
            email = os.environ.get(f"{prefix}_EMAIL", founder["default_email"]).strip().lower()
            password = os.environ.get(f"{prefix}_PASSWORD", "").strip()
            if not password:
                password = secrets.token_urlsafe(15)
                generated.append((founder["name"], email, password))
            if len(password) < 12:
                print(
                    f"Refusing to continue: {prefix}_PASSWORD must be at least 12 characters.",
                    file=sys.stderr,
                )
                return 1

            existing = conn.execute(
                "SELECT id FROM users WHERE email = ?", (email,)
            ).fetchone()
            if existing is None:
                conn.execute(
                    "INSERT INTO users (id, email, display_name, role, password_hash,"
                    " is_active, created_at) VALUES (?, ?, ?, ?, ?, 1, ?)",
                    (
                        public_id(),
                        email,
                        founder["name"],
                        founder["role"],
                        hash_password(password),
                        iso(utcnow()),
                    ),
                )
                print(f"Created {founder['role']} account: {email}")
            else:
                print(f"Account already exists: {email}")

            user = conn.execute(
                "SELECT id FROM users WHERE email = ?", (email,)
            ).fetchone()
            device = conn.execute(
                "SELECT id FROM devices WHERE owner_id = ? AND display_name = ?",
                (user["id"], founder["device"]),
            ).fetchone()
            if device is None:
                conn.execute(
                    "INSERT INTO devices (id, owner_id, display_name, platform, status,"
                    " permissions, created_at) VALUES (?, ?, ?, 'Windows', 'pending', ?, ?)",
                    (
                        public_id(),
                        user["id"],
                        founder["device"],
                        PERMISSIONS,
                        iso(utcnow()),
                    ),
                )
                print(f"Created workstation record (not registered yet): {founder['device']}")

        conn.commit()
    finally:
        conn.close()

    print("")
    if generated:
        print("Generated passwords — save them now, they are not stored anywhere else:")
        for name, email, password in generated:
            print(f"  {name} ({email}): {password}")
        print("")
    print("Start the API and site:  uv run uvicorn app.main:app --port 8787")
    print("Sign in at:              http://127.0.0.1:8787/developers/login/")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
