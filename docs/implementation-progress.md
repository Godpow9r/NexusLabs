# Nexus Dev Hub - implementation progress

> Note: the first part of this file records the first implementation pass.
> The "Completion pass" section at the end is current where an earlier line says
> replies, preview links, folder path privacy or Nexus Link preview commands
> are missing.

## What is implemented (backend)

The Nexus Dev Hub product backend is implemented in `api/app/routers/hub.py`
(router prefix `/api`). All endpoints require a valid session (except the
health endpoint). State-changing requests keep the existing CSRF and
Origin rules from `api/app/main.py`.

Endpoints:

- Projects: `POST /api/projects`, `GET /api/projects`,
  `GET /api/projects/{id}`, `DELETE /api/projects/{id}`,
  `POST /api/projects/{id}/members`, `DELETE /api/projects/{id}/members/{userId}`,
  `POST /api/projects/{id}/folders`, `DELETE /api/projects/{id}/folders/{folderId}`.
- Conversations: `POST /api/conversations`, `GET /api/conversations`,
  `GET /api/conversations/{id}`, `POST /api/conversations/{id}/messages`,
  `GET /api/conversations/{id}/messages`.
- Messages: create and list, per conversation access.
- Attachments: `POST /api/attachments` (multipart file, messageId/projectId/
  conversationId link), `GET /api/attachments` (list metadata for exactly one
  linked message, project or conversation; membership is checked first;
  no storage key or filesystem path is returned),
  `GET /api/attachments/{id}/download`.
- Handoffs: create, list, advance (`open -> received -> completed`) under
  `/api/projects/{id}/handoffs`.
- Feedback: create and list under `/api/projects/{id}/feedback`.
- Decisions: create and list under `/api/projects/{id}/decisions`.
- Search: `GET /api/search?q=...` (conversations, messages, projects, files,
  handoffs, feedback, decisions) with database-level permission joins.
- Copilot: `POST /api/copilot/ask`. It is a read-only responder that uses
  only authorized context the caller selects. There is no external AI
  provider configured, so it does not claim to be an AI service; it lists
  the context it used in the answer.

Payload additions made for the dashboard (all additive):

- Project detail now includes `status` and `progress`. Progress is computed
  only from real handoff records: `handoffsCompleted`, `handoffsTotal` and
  `percent` (`null` when there are no handoffs). No percentage is invented.
- Conversation detail now includes `projectId`, `createdBy` and `members`
  (`id`, `displayName`).
- Handoffs, feedback and decisions include `authorName`.
- `GET /api/previews` items include `registeredServerId` and
  `publisherConnected` (live tunnel state from the API process).
- Request bodies accept both camelCase and the existing snake_case names for
  `projectId`, `completedWork`, `outstandingWork`, `nextSteps`,
  `conversationId` and `projectId` (Copilot). Existing snake_case callers are
  unchanged.
- Adding a second folder mapping for the same project and device returns 409
  instead of a server error.
- Workspace overview capabilities now report `previewTransport`, `projects`
  and `feedback` as `available`; `screenStreaming` remains `planned`.

Access rules (enforced in the router, not only in the UI):

- Project access: user must be in `project_members`.
- Conversation access: user must be in `conversation_members`.
- Private conversations have no extra members beyond the creator.
- Private messages are only visible through conversations the user can access.
- Folder mappings require the device to exist and to be owned by the caller.
- Removing the workspace owner from a project is rejected.
- Attachment listing enforces access on the linked record before reading any
  attachment row.

Request schemas were added in `api/app/schemas.py`
(`ProjectCreateIn`, `ProjectFolderIn`, `ConversationCreateIn`, `MessageIn`,
`HandoffCreateIn`, `HandoffAdvanceIn`, `FeedbackCreateIn`, `DecisionCreateIn`,
`CopilotAskIn`, `ProjectMemberAddIn`).

## What is implemented (frontend)

Dashboard files: `developers/dashboard/index.html`,
`developers/dashboard/workspace.js`, `developers/dashboard/workspace.css`.
The shared client `developers/shared/dev-api.js` gained `NexusAPI.upload`
(multipart FormData with the CSRF header, no JSON Content-Type change).

Sidebar order (exact): Overview, Devices, Live Previews, Projects,
Conversations, Search, Settings. Feedback and Decisions live inside the
project workspace, not in the sidebar. The public site, Developers
introduction, login and dashboard shell are preserved.

Routing: `#/overview`, `#/devices`, `#/devices/:id`, `#/previews`,
`#/projects`, `#/projects/:id`, `#/conversations`, `#/conversations/:id`,
`#/search`, `#/settings`.

- Project gallery: two-column desktop grid, at most 16 visible cards, with
  name, description, status, real handoff-based progress, member count and
  counts. Empty, loading and error states are separate.
- Project workspace tabs: Overview, Conversations, Files, Live Previews,
  Handoffs, Feedback, Decisions, Activity, Nexus Intelligence.
  - Overview: facts, progress, members (owner-only add/remove controls),
    device folder mappings, owner-only delete.
  - Nexus Intelligence: clearly labelled "Under development" placeholder.
    No backend or project memory exists.
  - Activity: built only from real handoff, feedback, decision and project
    conversation records.
- Device folders: the mapping control is the "Select folder with Nexus Link"
  button. When the page runs inside Nexus Link it calls the native Tauri
  command `pick_project_folder`. Outside Nexus Link the button is disabled
  and explained. There is no manual path entry field and no browser file
  input for folders. Folder mappings stay per device.
- Conversations: list (API-filtered), create form (title, shared/private,
  optional project, shared participants), message list with sender name and
  timestamp, composer with optional attachment, conversation-level files,
  @Nexus invocation that asks Copilot about the conversation. Private
  conversations hide the participant picker and send no `members` list.
  Threaded replies are not supported by the API and the UI says so.
- Attachments: listing via `GET /api/attachments`, authenticated download
  links, image thumbnail previews (download URL), client checks for size
  (5 MiB) and MIME type before sending, server 413/400 errors shown.
- Handoffs: cards with authorship, timestamps and details; Receive and
  Complete actions follow the API lifecycle; 409 errors are shown.
- Feedback and Decisions: list and create forms inside the project workspace.
- Search: required query (empty query is rejected before sending), grouped
  results for the seven categories, empty and error states.
- Nexus Copilot: "Ask Nexus Copilot" in Conversations and in a conversation,
  project and/or conversation context selection, answer with sources and
  context count. Clearly marked as a read-only local responder with no
  external AI provider configured.
- Live Previews: registered servers, Share preview, preview sessions with
  real API status, "Nexus Link connected/not connected", expiry and last
  activity, End preview, and a server registration form. A preview is never
  called active unless the API status is active; "waiting for Nexus Link" is
  shown when `publisherConnected` is false.

Styling reuses existing classes and Rainforest Sky tokens. New hub classes
add the two-column gallery (collapses to one column at 760px), tabs, message
rows, file rows, handoff cards, search groups and form checks. Small-width
breakpoints at 760px, 620px and 360px reduce padding. Real-browser layout at
320px has not been visually verified.

## Nexus Link changes (Rust/Tauri)

- `tauri-plugin-dialog = "2"` added; `tokio` gains the `sync` feature.
- New command `pick_project_folder`: opens the native Windows folder dialog
  (an existing folder can be chosen; Windows lets the user create a new folder
  in the dialog). It returns only `{ path, deviceId, displayName }` or
  `null` when cancelled. It never lists, reads or uploads folder contents.
- `open_dashboard` now opens the dashboard in a Nexus Link webview window
  labelled `dashboard` (falling back to an error message if the window cannot
  be created) so the page can call the controlled native command.
- Capability file adds the `dashboard` window, `dialog:default`, and remote
  URL patterns for `http://127.0.0.1:8787/*` and `http://localhost:8787/*`.
  Only the app's own commands are exposed.
- `cargo check` passes. The native dialog itself and the remote webview
  capability have not been exercised interactively in this environment.

## Database changes

New tables in `api/app/schema.sql` (all `CREATE TABLE IF NOT EXISTS`):
`projects`, `project_members`, `project_device_folders`, `conversations`,
`conversation_members`, `messages`, `attachments`, `handoffs`, `feedback`,
`decisions`.

Additive migrations in `api/app/db.py:init_db` (idempotent):

- `conversations.project_id` added when missing.
- `projects.status` added when missing with default `'active'`.

Indexes: `idx_project_members_user`, `idx_conversation_members_user`,
`idx_project_device_folders_project`, `idx_handoffs_project`,
`idx_feedback_project`, `idx_decisions_project`, `idx_attachments_filename`.

Migration self-check on a copy of `api/data/nexus.db` (the shipped database
had no hub tables yet): users 2, sessions 1, devices 2, invites 0,
login_attempts 1 and view_requests 1 were identical before and after; the new
tables were created; the `projects.status` column is present; a second
`init_db()` changed nothing. The original database file was not changed by
this check.

## Tests

Current baseline and result:

- API tests: `cd api && ./.venv/Scripts/python.exe -m pytest tests/` ->
  **71 passed**, 1 warning (Starlette `httpx` deprecation).
  - Existing suites unchanged: `test_auth.py`, `test_devices.py`,
    `test_previews.py`, `test_site.py`, `test_hub.py` (9),
    `test_hub_security.py` (10).
  - `test_attachments.py` (6): listing by project, exactly-one-link rule,
    project membership denial, private conversation/message denial, shared
    member access and download, per-link isolation.
  - `test_hub_contract.py` (5): real progress from handoffs, camelCase request
    bodies, author names, duplicate folder 409, conversation members/project.
- UI tests: `cd tests/ui && node --test` -> **20 passed**.
  - Existing device-request test still passes.
  - `hub-navigation-projects.test.mjs` (7): sidebar order, gallery data and
    progress, 16-card cap, project create JSON+CSRF, project detail and
    intelligence placeholder, 403 state, native picker mapping contract.
  - `hub-conversations-files.test.mjs` (6): conversation list and private
    creation body, API 400 error, messages and sending, 403 conversation,
    attachment listing/validation/upload, server 413 handling.
  - `hub-workflow.test.mjs` (7): handoff lifecycle and 409, feedback and
    decisions, grouped search and error states, Copilot response/sources,
    Live Previews status and controls.
- Rust: `cargo check` in `nexus-link/src-tauri` passes (run with a temporary
  `CARGO_TARGET_DIR` because the existing project target folder had a stale
  build-directory error). No installer was built.

## Verification status

Automated and checked:

- API suite, UI suite, JavaScript syntax checks (`node --check`), Rust
  type/build check, additive migration check on a copy of the database.

Not verified in this environment:

- Real-browser rendering, desktop two-column gallery appearance, mobile and
  320px layout, and horizontal overflow (only CSS rules and jsdom DOM tests
  were checked; jsdom does not compute layout).
- Interactive native Windows folder dialog and the remote webview capability
  at runtime.
- Real cross-network preview tunnel end to end; preview link navigation.
- Public website appearance (unchanged files, not re-rendered here).

## Known limitations and blockers

- Threaded message replies: the API has no reply/parent field, so the UI has
  no reply control and states this.
- Handoff recipient: the API allows any project member to advance an open
  handoff; there is no designated recipient field to restrict it further.
- Project status is stored and displayed (`active` default); there is no
  endpoint or UI to change it yet.
- Attachment listing exists per single link; there is no attachment delete
  endpoint and no search inside files beyond filename matching.
- Nexus Copilot has no external provider; it stays a read-only local responder
  and is labelled unconfigured.
- Preview URLs returned by `POST /api/previews` are not served by a page in
  this build; the UI shows session status and does not present a preview link
  as working.
- Nexus Link has not been built or run as a Windows application here; only
  `cargo check` passed. Native folder picking requires the dashboard to be
  opened from Nexus Link.
- Remote webview capability allows only localhost:8787 origins; other API
  origins need a capability update.
- Git repository still has only the baseline commit; all work in this pass is
  uncommitted by instruction.

## Remaining work

- Real cross-network / tunnel verification and a working preview viewer route.
- External AI provider for Nexus Copilot (requires approved credentials).
- Nexus Intelligence backend and project memory (placeholder only).
- Reply threads if required (schema + API + UI).
- Designated handoff recipient and project status editing if required.
- Real-browser visual review at desktop and 320px mobile widths.

## Completion pass - 2026-12-17 (autonomous run)

### Features implemented or corrected

- **Message replies**: additive `messages.parent_id` column and migration.
  `POST /api/conversations/{id}/messages` accepts `parentId` (or `parent_id`);
  the parent must belong to the same conversation (400 otherwise). Add/list
  payloads include `parentId`; message order is `created_at, rowid`.
  UI has Reply, Cancel reply, a quoted parent block and replies reset per
  conversation. Access rules are unchanged.
- **Project status editing**: `POST /api/projects/{id}/status` with
  `{status: active|paused|completed}` for project members (CSRF protected,
  invalid value 422, non-member 403). Overview shows a status form.
- **Folder path privacy**: `GET /api/projects/{id}` returns `localPath` only to
  the account that owns the mapped device; other project members get
  `localPath: null`, `localPathVisible: false` and `deviceName`. The UI shows
  "Path hidden" instead of another founder's local path.
- **Search**: messages include `conversationId`/`conversationTitle`; handoffs,
  feedback and decisions include `projectId`/`projectName`; handoff text fields
  and decision content are searchable; queries over 200 characters return 400.
  UI results link to the conversation or project.
- **Attachments**: upload checks link, access, MIME type and declared size
  before reading the body and reads at most limit + 1 bytes. Text-like files
  (`text/*`, JSON, XML, JavaScript) have an authenticated Preview panel
  (20,000 character cap); images keep thumbnails; PDFs stay download-only.
- **Copilot boundary**: new `api/app/copilot.py` with a `CopilotProvider`
  protocol and `UnconfiguredProvider`. `/api/copilot/ask` adds `provider`,
  `configured` and `readOnly`; it is still read-only with no external provider
  and no generated answer.
- **Live Previews**: `previewUrl` now points to the real token proxy
  `/api/previews/view/{id}/?token=...`. Duplicate server registration returns
  409. The viewer proxy now requires a signed-in founder session plus the
  preview token, rejects `multipart/form-data` uploads (415) and `file://`
  targets (400), rate limits to 10 requests/second per session (429 with
  `Retry-After`), strips `cookie`, `authorization`, `x-csrf-token` and the
  `token` query parameter before forwarding, strips `set-cookie` from dev-server
  responses, and records a `preview_accessed` audit event once per session. The
  token proxy is exempt from the cookie CSRF check (Origin check still applies)
  because it does not authenticate by cookie alone. The dashboard keeps the
  one-time preview link in memory only, shows "Open preview" only when the
  publisher tunnel is connected, and never writes the token to storage.
- **Nexus Link**: removed the broken `start_preview`/`stop_preview` commands
  (they called cookie-authenticated API routes with a device Bearer token and
  passed a project name where the API needs a server id). Added
  `start_preview_tunnel` and `stop_preview_tunnel`: the dashboard passes the
  preview id, one-time token and port; Nexus Link requires the keyring device
  credential, shows a native local confirmation dialog, then opens the
  authenticated outbound WebSocket tunnel. The tunnel accepts only relative
  paths (no `//`, `file://`, `..` or backslashes), filters headers (drops
  host/connection/cookie/authorization/x-csrf-token and CR/LF values), rejects
  unknown methods, maps https API bases to `wss://`, and closes cleanly when
  stopped. Tray "Open Dev Hub" now opens the in-app dashboard window. The
  `/api/nexus/contract` and heartbeat publish `previewTransport: "available"`.
- **Docs**: `architecture.md`, `security.md`, `live-previews-security.md` and
  `frontend-hub-plan.md` status updated to match the implementation.

### Files added this pass

- `api/app/copilot.py`
- `api/tests/test_hub_workflows.py`
- `api/tests/test_previews_extra.py`
- `api/tests/test_migration.py`
- `tests/ui/hub-refinements.test.mjs`

### Files changed in this pass

- Backend: `api/app/db.py`, `api/app/main.py`, `api/app/schema.sql`,
  `api/app/schemas.py`, `api/app/routers/hub.py`, `api/app/routers/preview.py`,
  `api/app/routers/nexus.py`, `api/tests/test_devices.py`.
- Frontend: `developers/shared/dev-api.js`, `developers/dashboard/workspace.js`,
  `developers/dashboard/workspace.css`.
- Rust: `nexus-link/src-tauri/src/lib.rs`.
- Docs: `docs/architecture.md`, `docs/security.md`,
  `docs/live-previews-security.md`, `docs/frontend-hub-plan.md`,
  `docs/implementation-progress.md`.

### Database changes this pass

- `messages.parent_id TEXT REFERENCES messages(id) ON DELETE SET NULL` added in
  `schema.sql` and as an idempotent `ALTER TABLE` migration in `db.py`. Old rows
  keep `NULL`.

### Verification (this pass)

- API: `cd api && ./.venv/Scripts/python.exe -m pytest tests/` -> **88 passed**,
  1 warning (Starlette `httpx` deprecation).
  - New tests cover: migration upgrade from a pre-hub database and idempotency;
    project status permissions/CSRF/validation; folder path privacy; search
    permission grouping and query cap; Copilot provider metadata and context
    authorization; upload link/type/access ordering; message replies and
    cross-conversation rejection; duplicate preview server 409; preview proxy
    URL, upload/file:// denial, rate limit, CSRF exemption, signed-in founder
    requirement, secret/cookie/token stripping, revoked 410, invalid publisher
    WebSocket credentials.
- UI: `cd tests/ui && node --test` -> **28 passed**. New file covers project
  status update, hidden folder paths, text attachment preview, search links,
  native preview tunnel start/stop, cancelled tunnel cleanup, Copilot provider
  metadata and message replies.
- Rust: `cargo test` -> 3 passed (lib unit tests for WS URL mapping, path guard
  and header filter); `cargo check` passed; `cargo build` (dev profile)
  succeeded. Commands used
  `CARGO_TARGET_DIR="C:/Users/chifu/AppData/Local/Temp/nexus-target"` because
  the project target folder had a stale permission error; the temporary target
  folder was deleted after the checks. No Windows installer was built.
- Migration check on a copy of `api/data/nexus.db`: all pre-existing rows were
  preserved (users 2, sessions 1, devices 2, login_attempts 1, view_requests 1);
  new hub tables were created; `projects.status`, `conversations.project_id` and
  `messages.parent_id` exist; running `init_db()` twice changed nothing. The
  shipped database file was not changed by this check.
- Secret scan of `api/app`, `developers`, `nexus-link/src-tauri/src`, `docs` and
  `tests`: no API keys, private keys or real device credential patterns. No
  `localStorage`, `sessionStorage` or `document.cookie` use in the frontend.

### Decisions made autonomously

- Handoff advancement stays available to any project member (existing API
  rule); no designated recipient field was added.
- Project status can be changed by any project member; member management and
  project deletion stay workspace-owner only.
- Folder path visibility is limited to the device owner account, not the
  workspace owner, because the path belongs to that workstation.
- The preview tunnel is started only by the dashboard through a controlled
  Nexus Link command after a native confirmation dialog, because the API
  creates previews with the founder's cookie session while Nexus Link holds
  only the device credential.
- Preview viewer access requires a signed-in founder session plus the preview
  token, matching the security document.

### Known defects, limits and unverified items

- Cross-network preview sharing, two physical workstations and the real Windows
  folder/preview dialogs were not verified. The proxy was tested with an
  in-process stub tunnel, not a real WebSocket end to end.
- The API does not re-validate the port passed by Nexus Link against the
  registered server; the publisher's local dialog shows the port before
  approval. Tunnel state is in API memory and is lost on API restart.
- Real-browser layout at desktop and 320px widths, and horizontal overflow,
  were not visually checked. Only CSS rules and jsdom DOM tests exist.
- Nexus Link compatibility: the dashboard webview capability allows only
  `http://127.0.0.1:8787/*` and `http://localhost:8787/*`; another API origin
  needs a capability update.
- Nexus Intelligence remains a labelled "Under development" placeholder.
- Nexus Copilot remains unconfigured; no external provider is connected.
- No PDF in-dashboard preview (download only); no virus scanning on uploads.

### Remaining work

- Manual Windows verification of Nexus Link dialogs, dashboard webview and a
  real two-workstation preview through a shared relay.
- Real-browser visual review at desktop and 320px widths.
- External AI provider for Nexus Copilot (requires approved credentials).
- Nexus Intelligence backend (explicitly out of scope for now).
- Optional: designated handoff recipient, persistent tunnel/relay process
  independent of API memory.

## Security fix and regression milestone - 2026-12-19

### Bugs fixed and root causes

1. **Preview revocation did not close active WebSocket**
   - Root cause: `revoke_preview` in `api/app/routers/preview.py` was a
     synchronous `def` endpoint running in FastAPI's worker thread pool and
     called `asyncio.ensure_future(tunnel.close())` without a running event
     loop, silently swallowing the error.
   - Fix: Converted `revoke_preview` to `async def` so it executes on the
     application's asyncio event loop. Database revocation and audit commit
     first so new viewer requests return `410` immediately even if closing the
     socket fails. Added `_pending_by_preview` tracking and `_clear_preview_state`
     to fail in-flight waiting futures on revocation, and logged close errors
     via `logging` instead of swallowing them.

2. **Missing authoritative registered server and port validation**
   - Root cause: `publisher_tunnel` did not verify the registered server row or
     port in the WebSocket handshake, and Nexus Link's `start_preview_tunnel`
     trusted the dashboard-supplied `port` without checking the API.
   - Fix: Added device-credential endpoints `GET /api/nexus/servers` and
     `POST /api/nexus/previews/authorize` in `api/app/routers/nexus.py`.
     `start_preview_tunnel` in `nexus-link/src-tauri/src/lib.rs` now validates
     the preview with the API using the keyring device credential, checks any
     optional dashboard-supplied port against the authoritative API port
     (`verify_preview_port`), displays the API-verified project name and port
     in the native confirmation dialog, sends `registered_server_id` and `port`
     in the WebSocket auth frame, and waits for a matching `auth_ok` response.
     `publisher_tunnel` verifies the registered server belongs to the approved
     device, validates the port (`1024..=65535`), rejects mismatched or missing
     server/port fields with close code `4009`, and replies with `auth_ok`.
     No second local server registry is used for authorization. Also required
     `credential_hash IS NOT NULL` in `register_server`'s default-device lookup
     and validated port range in `create_preview`.

3. **Folder mapping deletion did not check device ownership**
   - Root cause: `remove_project_folder` in `api/app/routers/hub.py` checked
     only project membership, allowing any project member to delete another
     founder's device folder mapping.
   - Fix: Joined `project_device_folders` with `devices`, returned `404` for
     missing mappings and `403` unless `device_owner_id == ctx["user"]["id"]`,
     matching `add_project_folder`.

4. **Live Preview visibility mismatch**
   - Root cause: `list_previews` filtered strictly by `d.owner_id = ?`, hiding
     shared previews from the authorised second founder.
   - Fix: Added additive nullable `registered_servers.project_id` column
     (`schema.sql` + idempotent migration in `db.py` + optional `projectId` on
     `RegisteredServerIn` validated against project membership). Added
     `_can_view_preview`: the device owner always sees their own previews;
     project-linked previews are visible only to the device owner and members
     of that project (and `viewer_proxy` enforces `403` for non-members even
     with a valid token); unlinked previews remain restricted to the device owner
     and workspace owner so unrelated accounts cannot see private previews.
     No access tokens or preview URLs are returned by `list_previews` or
     `get_preview_status`. `canRevoke` is included so `workspace.js` hides
     "End preview" for authorised viewers who cannot revoke.

5. **Additional Live Preview hardening**
   - Case-insensitive request/response header stripping (`_strip_headers`) in
     `preview.py`, also dropping CR/LF header injection attempts.
   - Consistent `OPTIONS` method policy: Nexus Link now allows the same 7
     methods as `viewer_proxy` (`GET`, `POST`, `PUT`, `DELETE`, `PATCH`, `HEAD`,
     `OPTIONS`) via `is_allowed_preview_method` and rejects others.
   - `publisher_tunnel` now requires `status = 'approved'` when matching
     `credential_hash`.
   - Encoded traversal and `file://` blocking in both `preview.py`
     (`_is_safe_preview_path`, `_has_file_scheme` over raw + up to 3 decoded
     passes) and `lib.rs` (`safe_preview_path` with pure-Rust percent decoding),
     blocking `%2e%2e`, `%252e%252e`, `%5c`, `%255c`, `%2f%2f`, `%00`, CR/LF,
     and encoded `file://`.
   - `preview_accessed` audit events now record `actor = ctx["user"]["id"]`.
   - `_viewer_seen` is now keyed by `(preview_id, user_id)` and explicitly
     documented as per-process in-memory deduplication only (an API restart may
     emit a duplicate audit event; it is never used for authorization).
   - Updated `docs/live-previews-security.md` to describe the preview token
     accurately as a short-lived reusable token (15-min TTL for repeated asset
     requests while active), not single-use.

### Files changed in this milestone

- Backend: `api/app/schema.sql`, `api/app/db.py`, `api/app/schemas.py`,
  `api/app/routers/hub.py`, `api/app/routers/nexus.py`,
  `api/app/routers/preview.py`.
- Frontend: `developers/dashboard/workspace.js` (hide "End preview" when
  `canRevoke === false`).
- Rust: `nexus-link/src-tauri/src/lib.rs`.
- Tests: `api/tests/test_previews_extra.py`, `api/tests/test_hub_workflows.py`,
  `api/tests/test_migration.py`, `tests/ui/hub-refinements.test.mjs`.
- Docs: `docs/live-previews-security.md`, `docs/implementation-progress.md`.

### Tests added and verified results

- **API (`api/.venv/Scripts/python.exe -m pytest tests/`)**: **97 passed**,
  1 warning (Starlette `httpx` deprecation) in 21.28s.
  - Added 9 regression tests: real active WebSocket closure on revoke; DB
    revocation persisted when `tunnel.close()` raises (with logged warning);
    `GET /api/nexus/servers` and `POST /api/nexus/previews/authorize` validation
    (valid, wrong device, wrong token, missing); publisher WebSocket handshake
    validation (wrong port, wrong server, missing fields, pending device);
    preview visibility (publisher, authorised project member, unrelated
    outsider incl. proxy `403`, no tokens leaked); mixed-case `Set-Cookie`
    stripping, `OPTIONS` forwarding, repeated token use, and `preview_accessed`
    actor logging; encoded/double-encoded traversal and `file://` rejection;
    `POST /api/previews/servers` rejecting unowned device and non-member
    project; `remove_project_folder` enforcing device ownership (`403`/`404`/owner
    success); legacy `registered_servers.project_id` migration check.
- **UI (`cd tests/ui && node --test`)**: **29 passed** in 3.10s.
  - Added test verifying `End preview` is omitted when `canRevoke` is `false`.
- **Rust (`cargo test --lib` + `cargo build` with temp `CARGO_TARGET_DIR`)**:
  **5 passed**; dev build succeeded in 29.54s.
  - Expanded `safe_preview_path` tests (encoded/double-encoded traversal,
    backslashes, `//`, `file://`, null bytes); added
    `verify_preview_port_enforces_authoritative_match` and
    `allowed_preview_methods_match_viewer_proxy`.
- **Migration check on a copy of `api/data/nexus.db`**: all 10 existing table
  row counts preserved, 20 tables present, `registered_servers.project_id`,
  `messages.parent_id`, `projects.status` and `conversations.project_id`
  verified, second `init_db()` idempotent. Live `api/data/nexus.db` SHA-256
  unchanged (`d22d101ca5607be4`).

### Unresolved issues and manual verification still pending

- In-memory tunnel map, pending requests, rate-limit window and `_viewer_seen`
  are lost on API restart (single-process Phase 1 limitation).
- `POST /api/previews/servers` UI form does not yet expose an optional project
  selector; project-linked server registration works via the API.
- The existing `nexus-link/src-tauri/target` directory still hits Windows
  `os error 2`; builds used a clean `CARGO_TARGET_DIR`.
- `nexus-link/src-tauri/capabilities/default.json` still allows only
  `http://127.0.0.1:8787/*` and `http://localhost:8787/*`.
- Real-browser visual inspection (desktop and 320px mobile), real Windows
  testing of Nexus Link (tray, dashboard window, native folder picker, preview
  confirmation dialog), and real two-computer cross-network Live Preview testing
  remain unverified.
- External Nexus Copilot provider, Nexus Intelligence, optional designated
  handoff recipient, and upload virus scanning remain future work.

## Real-browser QA and takeover verification - 2026-12-19

### Defects found and fixed

1. **Project workspace horizontal overflow at 768x1024**
   - Root cause: `.nd-content` grid track and `.nd-view` children defaulted to
     `min-width: auto`, so wide project workspace content pushed the document
     width to 889px inside a 768px viewport.
   - Fix: `grid-template-columns: minmax(0, 1fr)` on `.nd-content` and
     `min-width: 0` on `.nd-view` in `developers/dashboard/workspace.css`.
   - Regression: static CSS assertions in
     `tests/ui/hub-navigation-projects.test.mjs`; real-browser checks at
     768x1024 now measure zero horizontal overflow.
2. **Mobile devices table stretched the document width**
   - Root cause: the visually hidden "Actions" header in the devices table
     uses `.nd-sr-only` (`position: absolute`). Without a positioned scroll
     wrapper ancestor it escaped `.nd-table-wrap` and extended document
     `scrollWidth` to 667px at a 390px viewport even though the table itself
     scrolled inside its wrapper.
   - Fix: `position: relative` on `.nd-table-wrap` in `workspace.css`.
   - Regression: CSS assertion in `tests/ui/hub-navigation-projects.test.mjs`;
     real-browser checks at 390x844 and 320x700 now measure document
     `scrollWidth` equal to viewport width with the table scroll confined to
     its wrapper.

### Real-browser verification (isolated data)

- Local server: `http://127.0.0.1:8787` (`NEXUS_ENV=development`,
  `NEXUS_SERVE_SITE=true`, `NEXUS_COOKIE_SECURE=false`). Owner and developer
  accounts from the existing local `api/.env` signed in through the normal
  `/developers/login/` form with session cookie, CSRF token and normal
  authorization; no auth bypass, hardcoded password or disabled CSRF.
- Database isolation: the server and all writes used a fresh copy at
  `%TEMP%\opencode\nexus-browser\nexus.db` (uploads under
  `%TEMP%\opencode\nexus-browser\uploads`). The API and migrations were never
  started against `api/data/nexus.db`. Final SHA-256 of the original database
  is unchanged:
  `D22D101CA5607BE4FBA948BB84B03A2B792B9C9E347A973A64767B3635C63065`.
- `qa1.mjs` (owner workflow): **25/25 passed** - login/logout, every sidebar
  link, empty and populated search, project creation/deletion/status,
  member add/remove, shared and private conversations, messages/replies,
  project and message attachments with preview/download, allowed/rejected
  file types, handoffs `open -> received -> completed` with progress,
  feedback, decisions, Copilot unconfigured response, invite creation,
  device detail and pending-device server registration rejection (409).
- `qa2.mjs` (multi-user permissions and previews): **17/17 passed** -
  developer login, gallery/member isolation, 403 UI and API denials for
  private project/conversation, shared conversation access, every project
  tab, permission-aware search, optional project selector (`projectId` sent
  only when linked; unassociated server omits it), non-member project
  rejection (403), preview visibility/canRevoke, token never present in
  DOM/storage/lists/status, proxy 401/403/503 behavior, third-user invite
  activation and membership gating. This supersedes the earlier note that
  the server registration form lacked an optional project selector.
- `qa3.mjs` (preview lifecycle): **12/12 passed** - UI enrollment token
  issuance and normal `/api/nexus/register` exchange, UI approval, approved
  owner workstation selectable in Live Previews, project-linked server
  registration, preview waiting state with link hidden until an authenticated
  localhost Node WebSocket publisher tunnel connects, `Open preview` click
  loading the test stub through the viewer proxy with token query and
  cookie/authorization/CSRF headers stripped, project preview tab status,
  End preview revocation (204, WebSocket closed with code 1000, proxy 410),
  TTL expiry and inactivity expiry (API `expired`, proxy 410, no End action).
  This was a synthetic localhost publisher tunnel, not Nexus Link or a
  cross-network connection.
- `qa4.mjs` (responsive and state layout): **79/79 passed**, **125 layout
  checks**, **0 layout issues** across six real Chromium viewports:
  `1920x1080`, `1440x900`, `1280x800`, `768x1024`, `390x844`, `320x700`.
  Verified sticky/sidebar layout, off-canvas drawer open/Escape/link
  auto-close, two-column project gallery on desktop and 768px, one-column at
  390px and 320px, all 9 project tabs, conversation messages/attachments/
  composer, search empty/populated, preview banner/rows/form, devices table
  scroll containment, settings, project/conversation/enroll/confirm dialogs,
  mobile project API error state and recovery, empty handoffs, and login at
  320px. No uncaught page errors. Expected network noise: pre-login 401
  `/api/auth/me`, deliberate route-intercepted 500 `/api/projects` for the
  error-state test, and one aborted external `fonts.gstatic.com` font fetch.
  Earlier browser runs also had expected intentional 401/403/503/409/410
  responses and a stub-tunnel favicon 404.
- Evidence: 78 evidence screenshots and 3 intermediate failure-debug
  captures in `screenshots/browser-qa-2026-12-19/`; raw QA scripts and JSON
  results remain outside the repo in `%TEMP%\opencode\nexus-browser/`.

### Final automated checks (same working tree)

- API: `api/.venv/Scripts/python.exe -m pytest tests/` -> **97 passed**,
  1 warning (Starlette `httpx` deprecation).
- UI: `cd tests/ui && node --test` -> **30 passed, 0 failed** (including the
  new responsive CSS regression assertions).
- Syntax: `node --check` passed for 3 frontend JS files and 6 UI test `.mjs`
  files.
- Rust was not changed during this QA pass and was not re-run. Earlier
  recorded results remain: `cargo test --lib` 5 passed and a clean
  `CARGO_TARGET_DIR` dev build succeeded.
- Original `api/data/nexus.db` SHA-256 verified unchanged (hash above).
- Secret scan of tracked/untracked repo text files against local dev
  passwords and temporary QA tokens found no matches.
- Working tree reviewed: 26 tracked modified files and the existing
  untracked files remain uncommitted; no commits, resets, cleanups, pushes or
  deployments were performed.

### Still requires manual verification

- Real Windows Nexus Link application runtime: tray, in-app dashboard
  webview, native folder picker, native preview confirmation dialog, and a
  real publisher tunnel started by Nexus Link instead of the localhost Node
  test tunnel. The existing `nexus-link/src-tauri/target` stale-build issue
  remains for manual builds.
- Real two-computer / cross-network Live Preview testing (separate relay
  path, firewall/NAT, real dev server, simultaneous asset requests and
  expiry/revocation under real network conditions).
- Residual minor preview UX notes (not changed in this pass): the server
  registration form lists owner-visible workstations including pending ones
  and relies on the API 409 rejection; share messaging says "shown once" /
  "one-time" while the link is actually kept in memory and only displayed
  after the tunnel connects; `loadPreviews()` does not refresh `state.devices`
  if a device is approved in another browser tab.
- External Nexus Copilot provider, Nexus Intelligence, and upload virus
  scanning remain future work.

## Developers redesign - Rainforest Sky simplification (2026-12-20)

Scope: the private Developers workspace only (`developers/dashboard/`). The
public Nexus Labs site, API authorization model, Nexus Link runtime and database
schema were not redesigned in this pass. The goal was "simple on the surface,
powerful underneath": keep every real workflow and security control, but move
technical setup behind optional disclosures and make the primary tasks obvious.

### What became simpler

- **Navigation and shell.** Seven plain destinations - Overview, Computers,
  Live Previews, Projects, Conversations, Search, Settings - replace the denser
  previous dashboard. Desktop keeps a 256 px sticky sidebar; tablet/mobile use
  an off-canvas drawer with Escape and link auto-close. The Rainforest Sky
  green palette, surfaces, controls and focus states are consistent across all
  views, with reduced-motion support.
- **Overview answers the working questions first.** The old numeric stat tiles
  are gone from the main view. The page now leads with "What are we working
  on?", Continue working (up to two projects with real handoff progress),
  Needs attention (pending computers, previews waiting for Nexus Link, or a
  Connect this computer action), Recent conversations and Live previews.
- **Guided "Connect this computer".** A single dialog creates a real one-time
  enrollment code through `POST /api/devices/enrollment-tokens`; Nexus Link
  exchanges it through the normal `POST /api/nexus/register`; the owner then
  approves the computer in Computers. No mock device or credential was added.
- **Projects stay two-column on desktop.** The gallery is two columns above
  760 px and one column below, per the existing responsive contract. The
  project workspace keeps nine focused tabs: Overview, Conversations, Files,
  Live Previews, Handoffs, Feedback, Decisions, Activity, Nexus Intelligence.
  Technical project controls stay under collapsed Advanced settings.
- **Live Previews is now a short path.** The page opens with one central
  "Share preview" action, a plain status banner, "Your previews" rows with
  Ready/Needs setup and one Share button per row, and "Shared previews" with
  Copy link, Open preview and End preview. Preview server registration, port,
  start path and device binding live in the optional, collapsed Advanced
  settings. Ports, registered-server lists and publisher-tunnel terminology no
  longer appear in the main view.
- **Honest preview states.** A new share first says "Preview started - waiting
  for Nexus Link" and keeps the link and token out of the UI until the
  authenticated publisher WebSocket connects. Only then does "Live preview
  active", the one-time shareable link, Open preview and End preview appear.
  A developer viewer sees that the preview is ready but never receives the
  publisher link, token or End control. End preview closes the publisher
  WebSocket, clears the link and the old URL is refused.
- **Plain workflow wording.** Handoffs read Open (waiting to be received),
  Received (acknowledged) and Completed (finished). Feedback, decisions,
  conversation replies, private/shared visibility, search empty states and
  error messages use direct language instead of internal identifiers.
- **Conversations and files.** The chat layout keeps real replies with quoted
  parent messages, text/image attachment upload, authenticated preview and
  download, private conversations visible only to their owner, and shared
  conversations limited to members.
- **Search.** One query groups results into Projects, Conversations, Messages,
  Files, Handoffs, Feedback and Decisions, with an explicit empty-query message
  and a friendly no-results state.

### Kept visible (not hidden behind Advanced settings)

Security and state notices stay in the main flow: pending/approved/revoked
computer status, "Not set up yet", preview waiting/active/expired/revoked
states, permission denials, API errors, private-conversation wording, file
access rules and the one-time-code warning. Advanced settings contain only
optional technical setup, not safety-critical information.

### Defects found and fixed during real-browser verification

1. **Owner guidance could be hidden by a teammate's computer.** The Live
   Previews setup card and Share preview gating counted any approved device the
   owner could administer, including another founder's approved laptop. They
   now check the current user's own approved device, so a pending owner
   workstation still shows "Connect a computer first" and Share preview opens
   guided setup. Regression: `owner without their own computer still sees
   guided setup when a teammate's computer is approved`.
2. **Computers could show stale status after external enrollment.** Returning
   to `#/devices` rendered cached state, so a computer registered through
   Nexus Link outside the dashboard could still read "Not set up yet" until a
   full reload. The devices route now refreshes from `/api/devices`.
   Regression: `opening Computers refreshes device status so external Nexus
   Link registration is visible`.
3. **Anchor buttons inherited muted link colour.** The workspace rule
   `.nd-body a { color: inherit; }` out-ranked component colours, making text
   on green anchor buttons low-contrast. It is now `:where(.nd-body) a`, so
   `.nd-btn`, `.nd-row-link` and similar component colours win. CSS regression
   assertions were added to `tests/ui/hub-redesign.test.mjs`.
4. **Brief low-contrast flash on button mount.** The primary button no longer
   transitions `color` (only background, border and opacity), avoiding a
   momentary inherited grey text on the green surface.

### Real-browser verification (isolated data)

- Server: `http://127.0.0.1:8787` with `NEXUS_ENV=development`,
  `NEXUS_SERVE_SITE=true`, `NEXUS_COOKIE_SECURE=false`, using the isolated
  database `%TEMP%\opencode\nexus-browser\nexus.db` and uploads under the same
  folder. Owner and developer signed in through the normal
  `/developers/login/` form with session cookie and CSRF token; no bypass.
- `qa-redesign.mjs` (real Chromium, `playwright-core`): **33/33 checks passed**,
  **117 layout checks**, **0 layout issues**, **0 uncaught page errors**.
  Covered owner and developer login, overview content, guided one-time-code
  enrollment plus real `/api/nexus/register` exchange, UI approval, two
  projects with collaborator membership, nine project tabs, handoff
  Open -> Received -> Completed transitions, feedback, decision, shared and
  private conversations, message with attachment, reply quoting, file upload
  with authenticated preview toggle, grouped search and empty states, preview
  server registration through Advanced settings, multi-preview choice, row
  Share, honest waiting state with no link/token, real authenticated localhost
  WebSocket publisher tunnel, one-time link display, real clipboard Copy link,
  Open preview through the viewer proxy in a browser tab with token, cookie,
  authorization and CSRF headers stripped before forwarding, developer access
  without link/token/End control, private-conversation 403, End preview
  revocation (API `revoked`, WebSocket close code 1000, old link HTTP 401),
  and console/network audit.
- Six real viewports: `1920x1080`, `1440x900`, `1280x800`, `768x1024`,
  `390x844`, `320x700`. Verified sticky desktop sidebar, mobile drawer
  open/Escape/navigate/close with all seven links fitting, two-column gallery
  at 1920/1440/1280/768 and one-column at 390/320, all project tabs,
  conversations, active previews, computers, device detail, search, settings,
  and project/Connect dialogs as in-viewport scrollable panels at 768/390/320.
- Evidence: **75 screenshots** in
  `screenshots/browser-qa-2026-12-19-after/`. Raw scripts and JSON results
  remain outside the repo in `%TEMP%\opencode\nexus-browser/`
  (`qa-redesign.mjs`, `after_results.json`, `after_layout.json`,
  `after_events.json`, `after_run.log`).
- This was a synthetic localhost Node WebSocket publisher tunnel, not the real
  Nexus Link application and not a cross-network connection.

### Final automated checks (same working tree)

- API: `api/.venv/Scripts/python.exe -m pytest tests/` -> **97 passed**, 1
  warning (Starlette `httpx` deprecation).
- UI: `node --test tests/ui/*.test.mjs` -> **39 passed, 0 failed**, including
  nine redesign tests in `tests/ui/hub-redesign.test.mjs` and the existing
  responsive CSS contracts.
- Syntax: `node --check` passed for `developers/dashboard/workspace.js` and
  `developers/shared/dev-api.js`.
- Original `api/data/nexus.db` SHA-256 rechecked and unchanged:
  `D22D101CA5607BE4FBA948BB84B03A2B792B9C9E347A973A64767B3635C63065`.
- All redesign changes remain uncommitted; no commits, resets, cleanups,
  pushes or deployments were performed.

### Still requires manual verification

- Real Windows Nexus Link runtime: tray, in-app dashboard webview, native
  folder picker, native preview confirmation and a publisher tunnel started by
  Nexus Link itself.
- Real two-computer / cross-network preview: separate relay path, firewall/NAT,
  a real local dev server, simultaneous asset requests, and expiry/revocation
  under real network conditions.
- External Nexus Copilot provider, Nexus Intelligence and upload virus
  scanning remain future work.

### Known limitations

- Preview share links are intentionally kept in dashboard memory only. After a
  dashboard reload, an active preview is still listed, but its link is no
  longer displayed; reuse a previously copied link or share the preview again.
- Preview setup still depends on a computer running Nexus Link. The redesign
  does not add a hosted relay or remote-machine fallback.
