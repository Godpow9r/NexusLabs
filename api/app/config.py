"""Runtime configuration for the Nexus Dev Hub API.

Every value comes from an environment variable so that no secret lives in the
repository. The defaults are development defaults and are safe for a local run
only: the session cookie is not marked Secure because local development is plain
HTTP. Set NEXUS_COOKIE_SECURE=true behind HTTPS.
"""

from __future__ import annotations

import os
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path

API_DIR = Path(__file__).resolve().parents[1]
REPO_ROOT = API_DIR.parent

DEFAULT_ORIGINS = (
    "http://127.0.0.1:8787",
    "http://localhost:8787",
    "http://127.0.0.1:8000",
    "http://localhost:8000",
)


def _bool(name: str, default: bool) -> bool:
    raw = os.environ.get(name)
    if raw is None or raw.strip() == "":
        return default
    return raw.strip().lower() in {"1", "true", "yes", "on"}


def _int(name: str, default: int) -> int:
    raw = os.environ.get(name)
    if raw is None or raw.strip() == "":
        return default
    try:
        return int(raw)
    except ValueError:
        return default


@dataclass(frozen=True)
class Settings:
    env: str
    db_path: Path
    allowed_origins: tuple[str, ...]
    cookie_name: str
    cookie_secure: bool
    session_hours: int
    enrollment_ttl_minutes: int
    view_request_ttl_minutes: int
    login_attempt_limit: int
    login_window_minutes: int
    online_window_seconds: int
    serve_site: bool
    preview_token_ttl_minutes: int
    preview_inactivity_seconds: int

    @property
    def is_production(self) -> bool:
        return self.env == "production"


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    origins_raw = os.environ.get("NEXUS_ALLOWED_ORIGINS", "")
    origins = tuple(
        origin.strip().rstrip("/")
        for origin in origins_raw.split(",")
        if origin.strip()
    )
    db_raw = os.environ.get("NEXUS_DB_PATH", "").strip()

    return Settings(
        env=os.environ.get("NEXUS_ENV", "development").strip().lower() or "development",
        db_path=Path(db_raw) if db_raw else API_DIR / "data" / "nexus.db",
        allowed_origins=origins or DEFAULT_ORIGINS,
        cookie_name=os.environ.get("NEXUS_COOKIE_NAME", "nexus_dev_session"),
        cookie_secure=_bool("NEXUS_COOKIE_SECURE", False),
        session_hours=max(1, min(_int("NEXUS_SESSION_HOURS", 12), 72)),
        enrollment_ttl_minutes=max(5, min(_int("NEXUS_ENROLLMENT_TTL_MINUTES", 15), 60)),
        view_request_ttl_minutes=max(5, min(_int("NEXUS_VIEW_REQUEST_TTL_MINUTES", 10), 30)),
        login_attempt_limit=max(3, min(_int("NEXUS_LOGIN_ATTEMPT_LIMIT", 8), 50)),
        login_window_minutes=max(1, min(_int("NEXUS_LOGIN_WINDOW_MINUTES", 15), 120)),
        online_window_seconds=max(30, min(_int("NEXUS_ONLINE_WINDOW_SECONDS", 90), 600)),
        serve_site=_bool("NEXUS_SERVE_SITE", True),
        preview_token_ttl_minutes=max(5, min(_int("NEXUS_PREVIEW_TOKEN_TTL_MINUTES", 15), 60)),
        preview_inactivity_seconds=max(60, min(_int("NEXUS_PREVIEW_INACTIVITY_SECONDS", 300), 3600)),
    )
