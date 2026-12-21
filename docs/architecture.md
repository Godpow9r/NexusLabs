# Nexus Dev Hub — architecture

## Where it sits

The public website stays what it always was: plain HTML, CSS and JavaScript with
no build step. Nexus Dev Hub is an extension of that site plus a separate
coordination service.

```
                       ┌────────────────────────────────────────┐
  visitor / founder →  │  Static website (index.html, demos/…)   │
                       │  /                public homepage       │
                       │  /developers/     public introduction   │
                       │  /developers/login/       sign in       │
                       │  /developers/dashboard/   private shell │
                       └───────────────┬────────────────────────┘
                                       │ fetch, session cookie
                                       ▼
                       ┌────────────────────────────────────────┐
                       │  FastAPI coordination service (api/)    │
                       │  /api/auth/*        sessions, CSRF      │
                       │  /api/workspace/*   members, invites    │
                       │  /api/devices/*     roster, approval    │
                       │  /api/nexus/*       Nexus Link devices  │
                       └───────────────┬────────────────────────┘
                                       │ sqlite3 (stdlib)
                                       ▼
                       ┌────────────────────────────────────────┐
                       │  SQLite: api/data/nexus.db              │
                       └────────────────────────────────────────┘
```

Local development can serve the static files from the FastAPI process
(`NEXUS_SERVE_SITE=true`, the default). That keeps one origin, so the session
cookie is first-party and no CORS dance is needed. In any other setup, the static
files stay on the static host and the API runs separately; the page calls
`window.NEXUS_API_BASE` if it is set.

The API process exposes **only** these static paths: `/`, the four root files,
`/developers/*`, `/demos/*` and `/brand/*`. Source code, `api/`, `docs/` and the
SQLite database are never served.

## Why a separate service

The website is static, so it cannot check a password, hold a session or approve a
device. Frontend-only "auth" would be a fake lock. A small FastAPI service next
to the static site is the least disruptive path: the website files remain valid
on any static host, and nothing about the public pages depends on the API. If the
API is down, the public site still works; only `/developers/login/` and the
dashboard show an honest error.

## Browser pages

| Route | File | Access |
| --- | --- | --- |
| `/` | `index.html` | Public |
| `/developers/` | `developers/index.html` | Public introduction |
| `/developers/login/` | `developers/login/index.html` | Public form, real auth |
| `/developers/dashboard/` | `developers/dashboard/index.html` | Private shell; data only from the API |

The dashboard is one shell with hash routes:
`#/overview`, `#/devices`, `#/devices/<id>`, `#/previews`, `#/projects`,
`#/projects/<id>`, `#/conversations`, `#/conversations/<id>`, `#/search`,
`#/settings`. Feedback and Decisions live inside the project workspace.

Every private view loads its data from the API after checking
`GET /api/auth/me`. A static file can be fetched by anyone, so the page itself
holds no private data and every API route re-checks the session and the founder
role.

## Shared frontend design

- `styles.css` provides the brand, typography (Inter), buttons, header, footer and
  the mobile navigation panel. Developer pages load it unchanged.
- `developers/developers.css` adds the public introduction layout.
- `developers/login/login.css` adds the sign-in card.
- `developers/dashboard/workspace.css` defines the Rainforest Sky dashboard tokens
  inside `.nd-body`. The public site's global theme is not changed.
- `developers/shared/dev-api.js` is the only network client. It adds the CSRF
  header on unsafe methods and keeps no token in browser storage.

## API surface

| Method | Path | Who |
| --- | --- | --- |
| POST | `/api/auth/login` | Public, rate limited |
| GET | `/api/auth/me` | Session |
| POST | `/api/auth/logout` | Session + CSRF |
| POST | `/api/auth/change-password` | Session + CSRF |
| POST | `/api/auth/accept-invite` | Public, valid invite token |
| GET | `/api/auth/session-policy` | Public, non-secret facts |
| GET | `/api/workspace/overview` | Session |
| GET | `/api/workspace/members` | Session |
| GET/POST | `/api/workspace/invites` | Owner |
| DELETE | `/api/workspace/invites/{id}` | Owner |
| GET | `/api/workspace/sessions` | Session (owner sees all) |
| POST | `/api/workspace/sessions/{id}/revoke` | Session (own or owner) |
| GET | `/api/devices` | Session |
| GET | `/api/devices/{id}` | Session |
| POST | `/api/devices/enrollment-tokens` | Session (own device, or owner) |
| POST | `/api/devices/{id}/approve` | Owner |
| POST | `/api/devices/{id}/revoke` | Owner |
| POST | `/api/devices/{id}/reset` | Owner |
| GET/POST | `/api/devices/{id}/view-requests` | Session |
| POST | `/api/devices/{id}/view-requests/{rid}/cancel` | Requester, device owner or owner |
| GET | `/api/devices/{id}/credential` | Owner |
| POST | `/api/nexus/register` | One-time enrolment token |
| POST | `/api/nexus/heartbeat` | Device credential |
| GET | `/api/nexus/me` | Device credential |
| POST | `/api/nexus/view-requests/{id}/respond` | Device credential |
| POST | `/api/nexus/disconnect` | Device credential |
| GET | `/api/nexus/contract` | Public description |
| GET/POST | `/api/projects`, `/api/projects/{id}`, `/status`, `/members`, `/folders` | Session; project members (owner for members/delete) |
| GET/POST | `/api/conversations`, messages, `/api/attachments` list/upload/download | Session; conversation membership |
| GET/POST | handoffs, feedback, decisions under `/api/projects/{id}` | Session; project membership |
| GET | `/api/search` | Session (permission-filtered in SQL) |
| POST | `/api/copilot/ask` | Session; authorized context only; no provider configured |
| GET/POST/DELETE | `/api/previews`, `/api/previews/servers`, `/audit` | Session; own devices (owner for others' devices) |
| GET | `/api/previews/view/{id}/{path}` | Signed-in founder + short-lived preview token |
| WS | `/api/previews/ws/publisher/{id}` | Preview token + device credential |
| GET | `/api/health` | Public |

## Data model

`users` — two founder accounts. Role is `owner` or `developer`. `password_hash`
holds an Argon2id string.

`sessions` — SHA-256 digest of the session cookie, the user, a per-session CSRF
token, issue and expiry time, revocation time, user agent and hashed client IP.

`login_attempts` — hashed `email|ip` scope, timestamp and success flag for the
rate limiter. Old rows are pruned.

`invites` — email, role, SHA-256 digest of the invitation token, expiry, creator,
acceptance time. The raw token is returned once and never stored.

`devices` — one row per workstation: owner, display name, platform, app version,
status (`pending` / `approved` / `revoked`), SHA-256 digest and last four
characters of the device credential, enrolment and approval timestamps,
`last_seen_at`, and a JSON permission map.

`device_enrollment_tokens` — one-time token digest bound to a device, with a
15-minute expiry and a used timestamp.

`view_requests` — permission records only: requester, note, status
(`awaiting_local_approval`, `approved`, `denied`, `cancelled`, `expired`,
`ended`), expiry and decision timestamps. No stream exists behind them.

Hub tables (all additive, created with `IF NOT EXISTS` and idempotent
migrations in `api/app/db.py`): `projects` (with `status`), `project_members`,
`project_device_folders`, `conversations` (with `project_id`), 
`conversation_members`, `messages` (with `parent_id` for replies), 
`attachments`, `handoffs`, `feedback`, `decisions`. Attachment files live under
`<db folder>/uploads/`, never in the public web root.

Live Previews tables: `registered_servers`, `previews` (stores only the
access-token SHA-256 hash, status, expiry and activity timestamps),
`preview_audit_events`. The tunnel map lives in API process memory.

## Device lifecycle

```
owner creates device record ──► enrollment token (15 min, one use)
                                      │
                        Nexus Link    ▼
                            POST /api/nexus/register
                                      │
                          status pending + credential
                                      │
                              owner approves
                                      ▼
                    status approved ──► heartbeat every 30 s
                                      │
                    online if last_seen ≤ 90 s, else offline
                                      │
             owner revokes ──► credential deleted, requests cancelled
                                      │
             owner resets  ──► pending, new token needed
```

Derived states shown in the UI: **Online**, **Offline**, **Awaiting approval**,
**Not registered**, **Connection unavailable**, **Access revoked**. Nothing is
simulated: a missing credential or a stale heartbeat produces the honest state.

## Planned preview transport (design only)

Not built in this milestone. The intended interface:

- Nexus Link holds an allowlist of development servers the owner registered
  (project name, local port, start path). No folder browsing.
- `POST /api/previews` would create a preview record with a 128-bit access token,
  a project, a device, an expiry between 15 minutes and 4 hours and an owner
  approval recorded locally.
- Access would be proxied by a small relay restricted to that one upstream port
  on that one device, with the token checked on every request.
- `DELETE /api/previews/{id}` and automatic expiry would close the route.
- The relay would refuse non-HTTP protocols, the local network, other ports and
  other devices.

## Milestone boundary

Built: website integration, founder auth, dashboard shell, device identity,
approval, revocation, heartbeat, last-seen, view-only permission records,
settings, project workspaces, conversations (shared/private, replies),
attachments (upload, listing, authenticated download, image/text preview),
handoffs, feedback, decisions, permission-aware search, read-only Nexus
Copilot boundary, Live Website Previews Phase 1 (registered servers, preview
sessions, outbound publisher tunnel in Nexus Link, token-authenticated viewer
proxy), and the native folder picker command in Nexus Link.

Not built: screen streaming, remote control, command execution, arbitrary
file access, Nexus Intelligence, an external Copilot provider, public signup,
deployment. Cross-network preview operation is not verified.
