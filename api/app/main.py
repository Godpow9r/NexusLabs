"""Nexus Dev Hub coordination API.

Runs beside the existing static website. It never replaces the public site:
the site stays plain HTML/CSS/JS, and this service adds authentication, device
identity and the private workspace API.

Local development can also serve the static site from this process so that the
browser sees one origin and the session cookie stays first-party.
"""

from __future__ import annotations

from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles

from . import __version__
from .config import REPO_ROOT, get_settings
from .db import connect, init_db
from .routers import auth, devices, hub, nexus, preview, workspace
from .security import csrf_is_valid

UNSAFE_METHODS = {"POST", "PUT", "PATCH", "DELETE"}
PUBLIC_FILES = {"index.html", "styles.css", "script.js", "favicon.svg"}
# These routes create a session or an account, so there is no session-bound CSRF
# token to check yet. The Origin allowlist still applies.
CSRF_EXEMPT = {"/api/auth/login", "/api/auth/accept-invite"}
# Routes that do not use cookie authentication: device-credential routes and the
# token-authenticated preview viewer proxy. The Origin allowlist still applies.
CSRF_EXEMPT_PREFIXES = ("/api/nexus/", "/api/previews/view/")


@asynccontextmanager
async def lifespan(_: FastAPI):
    init_db()
    yield


settings = get_settings()

app = FastAPI(
    title="Nexus Dev Hub API",
    version=__version__,
    description="Coordination API for the private Nexus Labs developer workspace.",
    lifespan=lifespan,
    docs_url="/api/docs" if not settings.is_production else None,
    redoc_url=None,
    openapi_url="/api/openapi.json" if not settings.is_production else None,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=list(settings.allowed_origins),
    allow_credentials=True,
    allow_methods=["GET", "POST", "DELETE", "OPTIONS"],
    allow_headers=["Content-Type", "X-CSRF-Token", "Authorization"],
    max_age=600,
)


@app.middleware("http")
async def security_boundary(request: Request, call_next):
    """Origin allowlist, CSRF check and baseline response headers."""
    path = request.url.path
    if request.method in UNSAFE_METHODS and path.startswith("/api/"):
        origin = request.headers.get("origin")
        if origin is not None and origin.rstrip("/") not in settings.allowed_origins:
            return JSONResponse({"detail": "Origin not allowed."}, status_code=403)

        cookie = request.cookies.get(settings.cookie_name)
        if cookie and path not in CSRF_EXEMPT and not path.startswith(CSRF_EXEMPT_PREFIXES):
            header_token = request.headers.get("x-csrf-token")
            conn = connect()
            try:
                valid = csrf_is_valid(conn, cookie, header_token)
            finally:
                conn.close()
            if not valid:
                return JSONResponse(
                    {"detail": "Missing or invalid CSRF token."}, status_code=403
                )

    response = await call_next(request)
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    response.headers.setdefault("X-Frame-Options", "DENY")
    response.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
    response.headers.setdefault("Cross-Origin-Opener-Policy", "same-origin")
    return response


# --------------------------------------------------------------------- API routes
app.include_router(auth.router)
app.include_router(workspace.router)
app.include_router(devices.router)
app.include_router(nexus.router)
app.include_router(preview.router)
app.include_router(hub.router)


@app.get("/api/health", tags=["meta"])
def health() -> dict:
    return {
        "status": "ok",
        "service": "nexus-dev-hub-api",
        "version": __version__,
        "environment": settings.env,
        "milestone": "device-identity-foundation",
    }


# ------------------------------------------------------------------ static website
# The existing website is served from the same files it always had. Only these
# paths are exposed, so source code, the SQLite database and `.env` stay private.
if settings.serve_site:

    @app.get("/developers", include_in_schema=False)
    def developers_redirect() -> RedirectResponse:
        return RedirectResponse(url="/developers/", status_code=308)

    @app.get("/developers/login", include_in_schema=False)
    def developers_login_redirect() -> RedirectResponse:
        return RedirectResponse(url="/developers/login/", status_code=308)

    @app.get("/developers/dashboard", include_in_schema=False)
    def developers_dashboard_redirect() -> RedirectResponse:
        return RedirectResponse(url="/developers/dashboard/", status_code=308)

    @app.get("/", include_in_schema=False)
    def site_index() -> FileResponse:
        return FileResponse(Path(REPO_ROOT / "index.html"))

    @app.get("/{filename}", include_in_schema=False)
    def public_root_file(filename: str) -> FileResponse:
        if filename not in PUBLIC_FILES:
            raise HTTPException(status_code=404, detail="Not found.")
        path = (REPO_ROOT / filename).resolve()
        if not path.is_file() or REPO_ROOT not in path.parents:
            raise HTTPException(status_code=404, detail="Not found.")
        return FileResponse(path)

    app.mount(
        "/developers",
        StaticFiles(directory=Path(REPO_ROOT / "developers"), html=True),
        name="developers",
    )
    app.mount(
        "/demos",
        StaticFiles(directory=Path(REPO_ROOT / "demos"), html=True),
        name="demos",
    )
    app.mount(
        "/brand",
        StaticFiles(directory=Path(REPO_ROOT / "brand"), html=True),
        name="brand",
    )
