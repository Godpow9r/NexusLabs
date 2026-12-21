# Live Previews Architecture — Nexus Dev Hub

## 1. Core Decision: Website Sharing, Not Screen Sharing

**Live Previews means sharing a locally running website with another developer so they can open, interact with and test it through their browser.**

It does **not** mean sharing a live image of the developer's computer screen.

These are two separate features:

- **A. Live Website Previews** — the immediate priority (this document).
- **B. View-only Remote Screen Sharing** — a later, separate milestone (out of scope for this design).

Do not mix their architectures, interfaces, permissions or implementation plans.

Do not introduce screen capture, video encoding, frame transmission, QR-based screen-sharing tokens or screen-streaming endpoints into the Live Website Previews MVP.

Preserve our existing decision for remote access: view-only, with explicit approval on the workstation. Treat screen sharing as a separate future milestone.

---

## 2. Preserved Product Decisions

- **Founders:** Chifundo (owner) and Denzel (developer).
- **Nexus Link** remains the desktop companion Tauri/Rust application.
- **Live Previews:** automatic detection AND manual sharing.
- **Nexus Dev Hub** website stays as-is: static HTML + FastAPI coordination service.
- **Primary feature:** secure website preview sharing.
- **Backend:** existing FastAPI + SQLite foundation (no new databases).
- **Desktop companion:** existing Tauri + Rust Nexus Link (no code changes in this task).
- **Existing authentication and device identity** implementation must be preserved unchanged.
- **Public website** must not be replaced or redesigned.

---

## 3. Live Website Preview Workflow

1. A developer starts a development server locally (e.g., `localhost:3000`, `localhost:8080`).
2. The owner has previously registered that development server in Nexus Link (project name, local port, start path). No folder browsing, no arbitrary paths.
3. From the Dev Hub dashboard, the owner navigates to the **Live Previews** page.
4. The page lists **registered development servers** eligible for sharing.
5. The owner clicks **Share Preview** next to the selected server.
6. Nexus Link on the workstation receives the sharing request and prompts the owner: "Allow this workstation to share port X?". This is a **local approval** — no request leaves the workstation until the owner confirms.
7. The owner approves locally (via Nexus Link tray or UI).
8. Dev Hub creates a **private, temporary preview address** (e.g., `https://preview.nexuslabs.test/abc123…`).
9. The preview link is a **short-lived, one-time-use credential** tied to that specific device and port.
10. The other founder clicks the link, authenticates, and their browser opens the preview.
11. The viewer's browser makes **outbound-only requests** through the relay to the selected development server on the publisher's workstation.
12. The viewer can interact with the website through the preview — form submissions, button clicks, page navigation.
13. The publisher can **revoke access** at any time; the preview link immediately becomes invalid.
14. The preview automatically expires after its short TTL (see section 7).

**The viewer must not need access to the publisher's local network.** All traffic flows through the coordination/relay infrastructure.

**The preview connection exposes only the explicitly selected development server.** No other local ports, services or network interfaces are accessible.

---

## 4. Server Detection — Explicit Configuration Only

Do **not** scan available network interfaces or guess the best API server.

- The API address comes from **explicit environment or application configuration** (`NEXUS_API_BASE` in `.env`, or the setting saved in the app config).
- **Automatic preview detection** is **separate** from API server discovery.
- For automatic development-server detection:
  - Start with **explicitly registered projects** and supported development-server configurations.
  - Limit discovery to **approved local development services** that the owner has registered.
  - **Do not** scan unrelated network devices.
  - **Do not** assume every listening port is a website.
  - **Require developer confirmation** before sharing a detected server.
  - **Provide manual server registration and selection** as a fallback (the primary method).
- **What can realistically be detected on Windows:** The Nexus Link application can read its own config file (`config.json` in `app_config_dir`) where the owner has listed registered development servers (project name + local port). That is the only reliable detection method. Anything beyond that requires additional configuration.
- The app should display: "Registered servers for sharing: Project Alpha (port 3000), Project Beta (port 8080)" — these are the only servers the owner has approved for preview sharing.

---

## 5. Relay Architecture — Outbound-Only Tunnel

### Design Goal

A secure, outbound-only preview tunnel that routes requests from the viewer to the publisher's selected development server — without opening inbound router ports, configuring UPnP, or exposing unrelated local services.

### Architecture Components

**Publisher side (Nexus Link):**
- Establishes an **authenticated outbound connection** (WebSocket) to the coordination/preview infrastructure when a preview session is active.
- The connection is always initiated by the publisher; the infrastructure never pushes connections.
- The outbound connection carries the publisher's device credential and the selected development server port.
- When the viewer makes a request, the infrastructure forwards it through this existing outbound connection.

**Viewer side (Dev Hub dashboard):**
- The viewer clicks the preview link → authenticates → browser makes a **regular HTTPS request** to the preview address.
- The preview address resolves to the relay infrastructure.
- The relay forwards the request through the publisher's active outbound WebSocket connection.
- The response travels back through the same path.

**Coordination/Relay Infrastructure:**
- A **persistent WebSocket-based tunnel** (not repeated POST/GET polling of video frames — that is inappropriate for interactive website sharing).
- The relay stores only: session ID, publisher device ID, selected port, and a short-lived access token.
- The relay **never sees** the local IP addresses or internal network topology of either workstation.
- The relay **refuses non-HTTP protocols**, other ports, and other devices.

### Why Not POST/GET Frame Polling?

The previous proposal of repeatedly uploading video frames via `POST` and polling via `GET` is **not appropriate** for sharing an interactive website because:

- It treats the problem as screen-streaming, which is a different feature (out of scope).
- It would incur unnecessary bandwidth and latency for every page interaction.
- It cannot support the full set of HTTP methods (GET, POST, PUT, DELETE, etc.) needed for website testing.
- It would not preserve the feeling of a "live website" — every click would be a new frame upload.

### WebSocket Tunnel Advantages

- **Bidirectional** — the viewer can make any HTTP request (GET, POST, etc.) and get a real response.
- **Low latency** — one persistent connection, not round-trip per frame.
- **Standard HTTPS** — the viewer's browser talks to the relay over HTTPS; the relay tunnels to the publisher's local dev server over a trusted channel.
- **Natural request lifecycle** — each HTTP request has a clear start and end, no frame-timing concerns.

### WebSocket Tunnel Disadvantages

- Requires the publisher's Nexus Link to keep a WebSocket connection alive during the preview.
- The publisher's workstation must be online and Nexus Link running for the duration.
- If the publisher's network changes (IP change), the tunnel must reconnect.

### Recommended Transport

1. **Publisher:** When the owner approves sharing a server, Nexus Link opens a WebSocket to `wss://preview.nexuslabs.test/ws?session=XYZ&device=ABC`.
2. **Viewer:** Clicks the preview link → browser navigates to `https://preview.nexuslabs.test/preview?token=XYZ` → the page opens a WebSocket to the same endpoint.
3. **Relay:** Forwards HTTP requests from the viewer's browser to the publisher's registered development server via the persistent WebSocket.
4. **Responses** flow back through the same path.

---

## 6. Relay Privacy — Be Accurate

### What the Relay Can Observe

- That a preview session was created and destroyed.
- The session ID (cryptographic, 128-bit UUID).
- The publisher's device ID (hashed/opaque).
- The **selected development port** (e.g., `3000`, `8080`).
- The **timestamp** of each request and response volume.
- The **public IP addresses** of both the publisher and the viewer (the relay sees the source IP of each outbound WebSocket connection).
- **Full HTTP request and response contents** — only when the development server uses HTTP (`http://127.0.0.1:3000`). The relay can read the method, path, headers and body of every request and response.
- That data is flowing.

### What the Relay Cannot See

- The **local (LAN) IP addresses** of either workstation (e.g., 192.168.x.x or 10.x.x.x). The relay sees only the public IP of each connection, not the internal network address.
- **Website request and response bodies** — only when the development server uses HTTPS. If the dev server serves HTTPS, the body is encrypted end-to-end between viewer and dev server. The relay still sees the method, path and timing.
- **Other local services or ports** beyond the one registered for the preview session.
- Any credentials, tokens or personal data embedded in website traffic beyond what the relay can read from unencrypted HTTP requests.

### Inactivity Policy (Confirmed)

- **5 minutes of no HTTP requests** through the relay → the preview session auto-closes.
- This is separate from the 15-minute access-token TTL. The access token may still be valid, but the session ends after 5 minutes of inactivity.
- The publisher can also end the session immediately at any time.

### TLS Protection

- **Viewer ↔ Relay:** HTTPS (the preview link is HTTPS).
- **Relay ↔ Publisher's dev server:** The Nexus Link outbound connection uses the configured API base (typically `http://127.0.0.1:8787` or similar). If the dev server serves HTTPS, the relay can too. If it's HTTP local, the relay carries plain HTTP but **cannot inspect the body** any more than a proxy can.
- **End-to-end encryption** is not claimed. The relay is a **trusted reverse proxy** for the duration of the preview. This is acceptable because:
  - Only approved founders can create and access previews.
  - The preview TTL is short (minutes).
  - The publisher can revoke at any time.
  - No permanent secrets are embedded in preview URLs.

### Relay Trust Boundary

- The relay is **less trusted than the local workstation** but **more trusted than a random internet host**.
- It is a **co-location service** operated by Nexus Labs for founder collaboration.
- If the relay is compromised, the attacker can:
  - Intercept request metadata (method, path, timing, volume).
  - Force-disconnect a preview session.
  - **Cannot** inject arbitrary content into the viewer's browser or execute code on the publisher's machine.
  - **Cannot** learn the publisher's local IP or other local services.

### Simplest Secure Architecture

- Use the existing FastAPI coordination service + a lightweight WebSocket relay process.
- The relay runs on the same infrastructure as the API (same host, different port/path).
- TLS is provided by the deployment's reverse proxy (Let's Encrypt, etc.).
- No additional third-party relay hosting needed for the MVP.

---

## 7. Preview Session Security

### Timing Distinctions

Define three separate expiry mechanisms — do **not** use one arbitrary five-minute limit for all:

1. **Invitation-token expiry:** The token that invites a founder to the workspace. TTL: 7 days (existing, from `invites` table).
2. **Access-token expiry:** The short-lived credential that lets the viewer actually open the preview. TTL: **15 minutes** from creation, non-renewable without a new preview request.
3. **Preview inactivity expiry:** No activity on the preview for 5 minutes → session auto-closes. This is separate from the access-token TTL; the access token may still be valid but the session ends after 5 minutes of no HTTP requests.

### Session Lifecycle

- **Creation:** Owner selects a registered server → owner approves locally → Dev Hub creates access token (15 min TTL) → Dev Hub creates preview session (5 min inactivity TTL) → preview link is generated with the access token embedded.
- **Viewer access:** Viewer clicks link → authenticates → browser makes requests through the relay → relay forwards to publisher's dev server.
- **Revocation:** Publisher clicks "End Preview" in Nexus Link or Dev Hub → access token invalidated immediately → preview link returns 410 Gone → all active WebSocket connections terminated.
- **Expiry:** If the access token TTL (15 min) elapses without refresh, the preview link returns 410. If no HTTP requests pass through the relay for 5 minutes, the session closes.
- **Maximum concurrent viewers:** **One** per publisher at a time. The design explicitly does not support multiple simultaneous viewers for the MVP.
- **Request limits:** The relay enforces a maximum of 10 requests/second per session to prevent abuse. Excess requests receive 429.
- **File-upload restrictions:** **No file upload** through the preview tunnel in the MVP. The relay rejects `multipart/form-data` and `file://` URLs. File sharing is a later milestone.
- **WebSocket connection restrictions:** The viewer's WebSocket connection is tied to the access token. If the token expires, the WebSocket is terminated. The publisher can close the WebSocket from their side (Nexus Link) and all viewers are disconnected.

### Explicit Revocation

- Sessions must end when the publisher revokes them or the authorized session expires.
- Revocation is immediate: the preview link becomes invalid, active WebSocket connections are terminated, and the Dev Hub UI shows "Preview ended".

### Device Association

- Every preview is associated with **one registered device** (the publisher's Nexus Link workstation) and **one selected development server** (the port the owner registered).
- The viewer cannot change the target server or device during a preview session.

---

## 8. Required Interface Design

### Preserve Nexus Labs Branding

- Use existing brand tokens (Rainforest Sky dashboard theme, Inter typography).
- Do not create another website or separate developer portal.

### Dashboard — Live Previews Page (`#/previews`)

- **Available projects:** List of projects the owner has registered in Nexus Link (project name, associated dev server port). If no projects are registered, show a call-to-action: "Register a development server in Nexus Link to enable preview sharing."
- **Detected local development servers:** A simple list from the config — not a network scan. Display: "Registered servers for sharing: Project Alpha (port 3000), Project Beta (port 8080)". If none are registered, show empty state.
- **Manual server registration:** A button or link that opens a small form where the owner enters: project name, local port (e.g., 3000), and optional start path. Saves to Nexus Link config.
- **Share Preview action:** Next to each registered server, a **Share Preview** button. Clicking it triggers the local approval flow on the workstation.
- **Sharing approval and access details:** After the owner approves locally, show: "Preview shared — link valid for 15 minutes, expires after 5 minutes of inactivity." Copy link button.
- **Active preview status:** If a preview is active, show a banner: "Live preview active — port 3000 — owner has approved. End preview at any time."
- **Preview expiry information:** "Access token expires in 15 minutes. Session closes after 5 minutes of inactivity."
- **End Preview action:** Button to immediately end the current preview session.
- **Viewer feedback:** Labeled "Planned · next milestone" — not built yet. Do not implement.

### Clearly Label Unimplemented Features

- "Preview transport: planned, not built" (as already in the UI).
- "Live previews: planned, not built" on the Devices page transport tag.
- Any feature not yet implemented gets the "planned" label with an explanatory note.

### Other Pages (no changes needed)

- **Devices page:** Preserve existing view-only permission records, transport tag "not implemented".
- **Workspace overview:** Add `"previewTransport": "planned"` to capabilities (already planned in workspace.py).
- **Settings:** No changes required for this milestone.

---

## 9. Implementation Phases

### Phase 1 — Basic Preview Tunnel (2 weeks)

- **Manual server registration** in Nexus Link (project name + local port).
- **Explicit preview sharing:** Owner selects a registered server → local approval on workstation → Dev Hub generates access token (15 min TTL) → preview link generated.
- **Authenticated publisher connection:** Nexus Link opens WebSocket to relay when preview starts.
- **Private viewer access:** Viewer clicks link → authenticates → WebSocket connection established → HTTP requests forwarded.
- **Restricted request forwarding:** Relay forwards only HTTP requests to the one registered port. Other ports/paths are rejected.
- **Session expiry and revocation:** 15-min access-token TTL, 5-min inactivity expiry, publisher-initiated revocation.
- **Basic security tests:** Write tests for endpoint authorization, token expiry, revocation.

**Dependencies:** Existing FastAPI, SQLite, Tauri Nexus Link, WebSocket support in the relay.

**Complexity estimate:** Medium. Mainly new API endpoints and relay logic. No screen capture or video.

---

### Phase 2 — Automatic Detection (1 week)

- Supported development-server detection based on **registered projects only** (not network scanning).
- Project association with preview sessions.
- Developer confirmation UI when a detected server is selected for sharing.
- Improved preview management UI (show detected servers, allow selection).

**Dependencies:** Phase 1 completed; Nexus Link config file structure.

**Complexity estimate:** Low. Mostly UI and config changes; no new relay logic.

---

### Phase 3 — Collaboration (1 week)

- **Preview feedback** (comments, rating) — attached to a shared preview in a later milestone.
- **Comments** on preview sessions.
- **Review history** of who accessed and when.

**Dependencies:** Phase 1 completed.

**Complexity estimate:** Low. Mostly UI and API additions; no relay changes.

---

### Phase 4 — View-only Remote Screen Sharing (separate milestone)

- **Separate architecture** from Live Website Previews.
- Explicit local screen-sharing consent (user visibly grants screen capture).
- Visible active-session indicator in the tray and UI.
- Screen-viewing termination controls.
- No website-interaction capability — pure view-only.

**Dependencies:** None (out of scope for Live Previews MVP).

**Complexity estimate:** High. Requires screen capture, video encoding, and a different transport design.

---

## 10. Technical Feasibility Review

### Existing Components — Reuse

| Component | Reuse? | Notes |
|---|---|---|
| FastAPI application | Yes | Add new routes under `/api/previews` |
| SQLite database | Yes | Add `previews` table (no schema migration needed if using JSON/JSONB) |
| Tauri + Rust Nexus Link | Yes | Add commands; no screen capture code |
| Founder accounts (2) | Yes | Authentication unchanged |
| Device registration & credential management | Yes | Preserve existing |
| Session/cookie auth | Yes | Preserve existing |
| `require_device` dependency | Yes | Preserve existing |
| Dashboard frontend | Yes | Add Live Previews page section |

### Components to Extend

| Component | Extension Needed |
|---|---|
| API `routers/` | Add `preview.py` with: `POST /api/previews`, `GET /api/previews/{id}`, `DELETE /api/previews/{id}`, WebSocket handler |
| Database `schema.sql` | Add `previews` table (id, publisher_device_id, access_token, port, status, created_at, expires_at, last_activity_at) |
| Nexus Link `src/lib.rs` | Add commands: `start_preview`, `stop_preview`, UI tray menu items |
| Dashboard `workspace.js` | Add `#/previews` view, sharing UI, WebSocket client |
| `config.py` | Add `preview_ttl_minutes`, `preview_inactivity_seconds` settings |

### Likely Hosting & Bandwidth Costs

- **Development:** The relay can run on the same host as the API for local testing (no extra cost).
- **Production:** A lightweight WebSocket relay process. Bandwidth depends on traffic volume — typically modest for website testing (a few KB/sec per session).
- **Free-first architecture:** For the MVP, host the relay on the same infrastructure as the API (Heroku free tier, Fly.io small instance, Railway, Render — all have free tiers that support WebSockets).
- **What happens when direct connections are unavailable:** The preview simply cannot start. The UI shows "API offline" or "Relay unavailable". No fallback to P2P or direct connections for the MVP.

### Preference

- **Free-first for development:** Use `uvicorn` + `websockets` on the same host during development. No external relay needed until staging/production.
- **Do not pretend** that production relay bandwidth or hosting will always be free. Budget for a small relay process in production.

---

## 11. Security Acceptance Criteria

A Live Preview is acceptable only if **all** of the following are true:

- [ ] **Only approved founders** can access the workspace (`require_owner` + `require_user` enforced on all preview routes).
- [ ] **Only authorized publishers** can create previews (the selected device must have an issued credential; `device.credential.issued` must be true).
- [ ] **Every preview** is associated with **one registered device** and **one selected development server** (database foreign key constraint).
- [ ] **The viewer cannot access unrelated local ports or services** (relay rejects any request where the target port does not match the registered port for that preview session).
- [ ] **No inbound router ports are required** (all connections are outbound from the publisher; the relay initiates nothing).
- [ ] **Preview credentials can expire and be revoked** (15-min TTL, 5-min inactivity expiry, publisher-initiated immediate revocation).
- [ ] **The publisher can end sharing immediately** (single action in Nexus Link or Dev Hub → access token invalidated, link returns 410, WebSocket terminated).
- [ ] **Device credentials remain protected by the operating system credential store** (Nexus Link uses Windows Keyring; no credentials in files or environment variables).
- [ ] **No permanent secrets appear in preview URLs** (access token is short-lived, one-time-use; URL may contain session ID but not the actual credential).
- [ ] **Session and access events are logged without logging credentials** (audit log entries: `preview_started`, `preview_ended`, `preview_revoked`, `preview_accessed` — no token digests in logs).
- [ ] **Unauthorized requests are rejected** (relay returns 401/403 if the access token is missing, expired, or belongs to a different device).
- [ ] **The preview does not silently enable remote desktop access** (the design document and code explicitly state: website sharing only; no screen capture; no remote control).

**Include tests for these requirements** in the existing test suite (`api/tests/`).

---

## 12. Deliverables

Save the following documents:

1. **`docs/live-previews-architecture.md`** — this document (the corrected architecture).
2. **`docs/live-previews-security.md`** — the security analysis (generated below).
3. **Architecture diagram** (PNG or ASCII, embedded in the architecture doc).
4. **Publisher-to-relay-to-viewer data flow** (section 5 of this doc).
5. **Relay responsibility and trust-boundary explanation** (section 6 of this doc).
6. **API endpoint proposal** (list below).
7. **Database schema changes** (section on `previews` table).
8. **Nexus Link component changes** (Phase 1 items).
9. **Security threat model** (section 11 of this doc).
10. **Implementation milestones** (section 9 of this doc).
11. **Feasibility questions and unresolved decisions** for the founders (listed below).

### API Endpoint Proposal

| Method | Path | Auth | Description |
|---|---|---|---|
| `POST /api/previews` | Create preview session | Device credential | Owner selects registered server, local approval, returns access token + preview URL |
| `GET /api/previews/{session_id}` | Check preview status | Device credential | Returns: active, expired, revoked, port, inactivity timer |
| `DELETE /api/previews/{session_id}` | End preview session | Device publisher | Immediately invalidates access token, terminates WebSocket |
| `GET /ws/preview?session={id}` | WebSocket tunnel | Upgrade from device credential | Forwarder: viewer HTTP → relay → publisher dev server |
| `GET /api/previews` | List publisher's active previews | Device credential | Show currently active preview sessions |

### Database Schema Changes (new `previews` table)

```sql
CREATE TABLE IF NOT EXISTS previews (
    id TEXT PRIMARY KEY,                -- 128-bit UUID (hex), e.g. "a1b2c3d4e5f6"
    publisher_device_id TEXT NOT NULL,  -- FK to devices.id
    access_token_hash TEXT NOT NULL,    -- SHA-256 of the access token string
    selected_port INTEGER NOT NULL,     -- The registered dev server port
    status TEXT NOT NULL DEFAULT 'active', -- active, expired, revoked
    created_at TEXT NOT NULL,           -- ISO timestamp
    expires_at TEXT NOT NULL,           -- access-token TTL (15 min)
    last_activity_at TEXT,              -- for inactivity expiry (5 min)
    FOREIGN KEY (publisher_device_id) REFERENCES devices(id)
);
```

### Nexus Link Component Changes (Phase 1)

- New command: `start_preview(project_name, port) → Result<String, String>` — starts WebSocket tunnel, returns session ID.
- New command: `stop_preview(session_id) → Result<(), String>` — ends session, invalidates token.
- Tray menu items: "Start Preview", "End Preview" (visible only when a preview is active).
- Config: list of registered development servers (project name + port).
- Status field `is_previewing: bool` added to `Status` model, updated when preview starts/stops.

### Unresolved Decisions — Founder Approval Required

The following decisions must be agreed by both founders (Chifundo and Denzel) before implementation begins. Each item includes a recommended default.

| # | Decision | Options | Recommendation |
|---|---|---|---|
| 1 | **Relay hosting** | A: Nexus Labs hosts the relay (same as API). B: Each founder runs their own relay. | **Option A** — simpler, lower maintenance for MVP. |
| 2 | **HTTPS in production** | A: Let's Encrypt on the API host. B: Custom domain with purchased cert. | **Option A** — free, automated renewal. |
| 3 | **Multiple registered servers** | A: One server at a time (as designed). B: Multiple servers, switchable. | **Option A** for MVP; B as later enhancement. |
| 4 | **File uploads through preview** | A: No file uploads in MVP (as designed). B: Allow small uploads. | **Option A** — security risk too high for MVP. |
| 5 | **Viewer client requirement** | A: Browser only (as designed). B: Lightweight client required. | **Option A** — lowest barrier to entry. |
| 6 | **Publisher dev server restarts** | A: Auto-detect and show error. B: Auto-reconnect. | **Option A** — simpler; B can be added later. |

**These six items must be explicitly approved or rejected by both founders before Phase 1 implementation starts.**

---

## 13. Summary — Team Review Required

Before any implementation begins, the team must agree on the following:

- **Live Previews = website sharing, not screen sharing.** This is the foundational product decision.
- **Relay architecture:** WebSocket tunnel (not POST/GET frame polling). Agreement on the transport design.
- **Server detection:** Explicit configuration only — no network scanning. Accepted.
- **Preview TTL values:** 15-min access-token TTL, 5-min inactivity expiry. Agreed.
- **One concurrent viewer per publisher:** Accepted for MVP.
- **No file uploads through preview tunnel:** Accepted for MVP.
- **Relay hosting model:** Free-first (same host as API for dev; small paid instance for prod). Needs founder decision.
- **HTTPS in production:** Needs founder decision on certificate management.
- **Security acceptance criteria:** All 11 points must be met. Tests to be written.

**Once these are agreed**, proceed to Phase 1 implementation: manual server registration, explicit preview sharing, authenticated tunnel, session management.

**No code changes** may be made until the above items are resolved and the two deliverable documents are saved.