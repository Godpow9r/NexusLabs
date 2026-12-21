# Nexus Dev Hub — security model

This document states what is implemented, what it protects, and what it does not.
The login screen alone is not a security claim.

## Accounts

- Two founder accounts exist: Chifundo (owner) and Denzel (developer).
- Public signup does not exist. There is no route for it, and a test asserts that
  `/api/auth/register`, `/api/auth/signup` and `/api/register` return 404/405.
- New accounts come from an owner-created invitation: a 7-day, single-use token
  whose SHA-256 digest is stored. The founder chooses their own password.
- Passwords must be 12–200 characters, are hashed with **Argon2id**
  (`argon2-cffi`, 19 MiB, 2 passes, 1 lane) and are re-hashed on sign-in when the
  parameters change.

## Sessions

- Sign-in creates a random 32-byte token. Only its SHA-256 digest is stored.
- The cookie is `HttpOnly`, `SameSite=Lax`, `Path=/`, and `Secure` when
  `NEXUS_COOKIE_SECURE=true`. It has a fixed `Max-Age`.
- Absolute expiry: 12 hours by default (`NEXUS_SESSION_HOURS`).
- Logout, password change and Settings can revoke sessions server-side. A revoked
  session fails on the next request because every private route reads the session
  row, not a client claim.
- No token is stored in `localStorage`, `sessionStorage` or a readable cookie. Page
  scripts never see the session value.

## CSRF and origins

- Every session has its own CSRF token. All state-changing cookie-authenticated
  requests must send it in `X-CSRF-Token`; the server compares it in constant time.
- Login and invitation acceptance are exempt from the CSRF check because they
  create the session. They are still covered by the origin check.
- State-changing requests with an `Origin` header outside
  `NEXUS_ALLOWED_ORIGINS` are rejected with 403.
- Bearer-authenticated `/api/nexus/*` routes are not cookie routes, so CSRF does
  not apply to them. They need a device credential instead.

## Sign-in rate limiting

- Failures are counted per hashed `email|ip` scope in a 15-minute window.
- After 8 failures (configurable), the API answers 429 with `Retry-After`, even for
  a correct password, until the window passes.
- A failed attempt and a missing account run a hash verification, so timing does
  not reveal whether an email exists.
- The client IP comes from the direct connection. Behind a proxy, configure the
  proxy rather than trusting `X-Forwarded-For`.

## Authorization

- `require_user` validates the session and an active account.
- `require_owner` adds a role check for invitations, device approval, revocation,
  reset and workspace-level session revocation.
- Developers can enrol and manage only their own workstations.
- Every private route depends on one of those checks. The dashboard never decides
  access by itself.

## Device credentials

- A device credential (`ndl_…`) is issued once by `POST /api/nexus/register` after
  a valid, unexpired, single-use enrolment token (`nde_…`, 15 minutes).
- Only the SHA-256 digest and the last four characters are stored.
- The owner can revoke it at any time. Revocation deletes the digest, cancels open
  requests and stops the heartbeat immediately (401).
- Nexus Link stores the credential in the Windows Credential Manager through the
  `keyring` crate. Disconnecting deletes it locally and calls
  `/api/nexus/disconnect`.
- Enrolment tokens are secrets too: they appear once in the dashboard, are not
  logged, and are not placed in URLs.

## Workstation access model

Implemented now: view-only permission **records**. A request is stored as
`awaiting_local_approval` and can only be moved forward by the device credential
that belongs to that workstation. The UI labels the transport
`not_implemented`.

Product rules that the code enforces as data, and the transport must keep:

- Screen viewing only.
- No remote mouse control.
- No remote keyboard control.
- No arbitrary command execution.
- No unrestricted file access.
- Local approval on the target workstation for every session.
- The workstation owner can terminate a session.
- Device credentials are revocable.

Screen capture, remote control, shells and file browsing are not implemented and
have no code path in the desktop app.

## Dev Hub collaboration boundaries

- Projects: membership is checked on every project route against
  `project_members`. Adding/removing members and deleting a project require the
  workspace owner. The workspace owner cannot be removed from a project.
- Conversations: membership is checked against `conversation_members`. A
  private conversation has no extra members beyond its creator; sending a
  `members` list for a private conversation is rejected with 400. Messages and
  attachments inherit access from the conversation.
- Replies: a message can quote only a message in the same conversation (400
  otherwise). All access rules still apply.
- Attachments: maximum 5 MiB, limited MIME allowlist (PDF, JavaScript, JSON,
  XML, image/*, text/*). Link/access/type/size are checked before the body is
  read; reads are capped at limit + 1 bytes. Stored filenames are path-stripped
  and the storage key is a random UUID. Listing returns metadata only (no
  storage key or path). Downloads require a session and inherit link access.
  The dashboard only fetches text previews through the authenticated client;
  images use the authenticated download URL.
- Device folders: mappings are stored per project and device. Only the device
  owner account can add a mapping, and the API returns `localPath` only to that
  account; other project members see `localPath: null` and `localPathVisible:
  false`. Nexus Link returns a folder path only through the native picker
  command after the user chooses a folder; it never lists or uploads contents.
- Live Previews: preview tokens are random 128-bit values; only their SHA-256
  hash is stored. The link is shown once at creation, expires after 15 minutes,
  and the session expires after 5 minutes of inactivity or on revocation. The
  viewer proxy requires a signed-in founder session AND the preview token,
  rejects `multipart/form-data` uploads and `file://` targets, limits each
  session to 10 requests per second, strips `cookie`, `authorization`,
  `x-csrf-token` and the `token` query parameter before forwarding, strips
  `set-cookie` from dev-server responses, and audits the first access. The
  publisher tunnel accepts only a device credential + preview token tied to
  the same device and preview, and Nexus Link forwards only relative paths to
  `127.0.0.1:<registered port>` after local user confirmation. The cookie CSRF
  check does not apply to the device-credential routes under `/api/nexus/` or
  the token-authenticated viewer proxy under `/api/previews/view/`; both still
  pass the Origin allowlist check for unsafe methods and do not act on cookie
  authority alone.
- Nexus Copilot: read-only. There is no external AI provider and no generated
  answer is claimed. It uses only context the signed-in user is authorised to
  read. Provider boundary lives in `api/app/copilot.py`; API keys must stay on
  the server.
- Search: permission joins run in SQL for every category; a non-member gets
  empty groups, not other users' records.

## Website boundaries

- `/developers/` is public and shows no project data, device metadata, founder
  activity or workspace settings.
- The dashboard shell is a static file. It holds no private data; all data comes
  from authenticated API responses.
- The API process serves only a short allowlist of static paths. `api/`, `docs/`,
  `.env` and `api/data/` are not reachable.

## Known limitations

1. **No TLS in the local setup.** Run behind HTTPS (reverse proxy) in any real
   deployment and set `NEXUS_COOKIE_SECURE=true`.
2. **No email verification or password reset.** The owner creates invites and can
   remove an account by database action only. A reset flow needs an email service.
3. **Rate limiting is per process and per IP.** A distributed attacker or a proxy
   pool is not covered. Add a shared limiter (for example Redis) for production.
4. **No CSP on the static pages.** The existing demo pages use inline styles and
   scripts. Add a strict CSP when the demos move out of the public folder.
5. **SQLite is a single file.** It fits two founders; it is not a multi-tenant
   database.
6. **Nexus Link compiles but has not been run interactively here.** `cargo
   check`, `cargo test` and `cargo build` pass with a temporary target directory;
   the Windows dialogs, webview capability and tray window were not clicked
   through.
7. **Preview transport is an in-process Phase 1 relay.** The viewer proxy and
   publisher tunnel exist, but cross-network operation was not tested, the
   tunnel map is lost on API restart, and the API does not re-check the port
   argument from Nexus Link against the registered server (the local confirmation
   dialog shows the port to the publisher).
8. **No full audit log.** Preview access/start/revoke events exist in
   `preview_audit_events`; other workspace actions are not logged.
9. **No attachment virus scanning or content disarmament.** Uploaded files are
   type/size checked and served with `Content-Disposition: attachment` (images
   and text previews are displayed via the authenticated client). Do not open
   untrusted downloads on a shared workstation.

## Before a real deployment

- Serve the site and API over HTTPS; set `NEXUS_COOKIE_SECURE=true` and the right
  `NEXUS_ALLOWED_ORIGINS`.
- Set real founder passwords with `python -m app.seed` environment variables.
- Move the database outside the web root and back it up.
- Add a shared rate limiter and a content security policy.
- Keep the API private: it is not a public service.
- Review the threat model again when preview tunnelling lands.
