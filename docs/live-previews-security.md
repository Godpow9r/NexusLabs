# Live Previews Security Analysis — Nexus Dev Hub

## 1. Overview

This document identifies the threat model, trust boundaries, and security acceptance criteria for the Live Website Previews feature. It is **not** a threat model for screen streaming or remote desktop — those are separate, future milestones.

The feature is: **one founder shares a locally running development website with another founder**, so the second founder can test it in their browser. All traffic flows through a coordination relay; no inbound router ports are opened, no UPnP is used, and no local network is exposed.

> Implementation status (2026-12-17): Phase 1 exists in `api/app/routers/preview.py`
> and in Nexus Link (`start_preview_tunnel` / `stop_preview_tunnel`). The viewer
> proxy requires a signed-in founder plus the preview token, strips secrets,
> blocks uploads and rate-limits 10 requests/second. The sections below remain
> the accepted design and acceptance criteria; cross-network operation, real
> Windows dialogs and a second physical workstation were not verified.

---

## 2. Assets and Trust Boundaries

### 2.1. Publisher Workstation (Nexus Link + local dev server)
- **Trust level:** High. This is the founder's own machine, owned and operated by an approved founder.
- **Assets:** Device credential (in Windows Keyring), registered development server (port + project name), preview session state.
- **Threats:** Malware on the publisher's machine, compromised Nexus Link binary, rogue process opening ports.

### 2.2. Viewer Workstation (browser, Dev Hub dashboard)
- **Trust level:** High. This is the other founder's machine, also approved.
- **Assets:** Session cookie, preview access token, browser TLS state.
- **Threats:** Malware in the viewer's browser, phishing via fake preview link.

### 2.3. Coordination / Relay Infrastructure
- **Trust level:** Medium. The relay forwards HTTP requests between the two founders. It is operated by Nexus Labs but is a separate trust domain from the workstations.
- **Assets:** Session records, preview metadata (session ID, publisher device ID, selected port, access-token hash), request/response metadata (method, path, timing, volume).
- **Threats:** Relay compromise, malicious insider at the relay host, DDoS on the relay.

### 2.4. Public Internet
- **Trust level:** Low. The public internet carries traffic between workstations and the relay.
- **Assets:** None that are trusted.
- **Threats:** Network eavesdropping, man-in-the-middle (mitigated by TLS).

---

## 3. Threat Summary

| Threat | Where | Likelihood | Impact | Mitigation |
|---|---|---|---|---|
| Relay inspects request bodies | Medium | Medium | The relay forwards TLS-terminated traffic; if the dev server uses HTTP, the relay sees the method+path but not the body any more than a forward proxy would. If the dev server uses HTTPS, the body is TLS-end-to-end encrypted. | Design review; document what the relay can/cannot see. |
| Publisher credential leaked | Low (if Keyring intact) | High | The device credential (`ndl_…`) lives in Windows Credential Manager. If the machine is compromised, all bets are off. | Preserve existing Keyring usage; no new credential storage. |
| Viewer forged preview link | Low | High | Preview links carry a short-lived raw token (`pt_…`) whose SHA-256 hash is stored in SQLite. Without a valid token (or after revocation/expiry), the proxy returns 401/410. | Short TTL (15 min), publisher-controlled revocation, session + token auth, repeated asset requests allowed only while active. |
| Relay DDoS | Medium | Medium | Rate limiting per session (10 req/s). Relay process has resource limits. | Rate limiting, connection limits, DoS protection at the edge. |
| Unrelated local port exposed | Low | High | Relay only forwards to the one registered port for that preview session. Other ports return 403/404. | Strict port binding in relay logic. |
| Session fixation via URL | Low | Medium | Access token is generated fresh per preview; URL expires. | Rotate token per session; discard used tokens. |
| Inactivity expiry not working | Low | Medium | Separate timer from access-token TTL. | Two independent timers; both must work. |

---

## 4. What the Relay Can Observe

- That a preview session was created and destroyed.
- The session ID (128-bit UUID, opaque).
- The publisher's device ID (hashed/opaque).
- The selected development port (e.g., `3000`, `8080`).
- Timestamp of each request/response.
- Data volume (roughly, via HTTP transfer-size headers).
- The **public IP addresses** of both the publisher and the viewer (the relay sees the source IP of each outbound WebSocket connection).
- **Full HTTP request and response contents** — only when the development server uses HTTP. The relay can read the method, path, headers and body of every request and response.

**The relay cannot see:**
- The **local (LAN) IP addresses** of either workstation (e.g., 192.168.x.x or 10.x.x.x). The relay sees only the public IP of each connection, not the internal network address.
- **Website request and response bodies** — only when the development server uses HTTPS. If the dev server serves HTTPS, the body is encrypted end-to-end between viewer and dev server. The relay still sees the method, path and timing.
- **Other local services or ports** beyond the one registered for the preview session.
- Any credentials, tokens or personal data embedded in website traffic beyond what the relay can read from unencrypted HTTP requests.

---

## 5. What the Relay Cannot See (by Design)

- Local network topology or other devices on the publisher's LAN.
- The local (LAN) IP addresses of either workstation.
- Website request and response bodies when the dev server uses HTTPS.
- Other local services or ports beyond the one registered.
- File system access, command execution, or remote control.
- Permanent secrets embedded in preview URLs (the access token is ephemeral).

---

## 6. TLS Coverage

| Connection | TLS? | Notes |
|---|---|---|
| Viewer ↔ Relay (preview URL) | **Yes** | HTTPS via the deployment's reverse proxy (Let's Encrypt, etc.). This is the only TLS the design claims. |
| Relay ↔ Publisher's dev server | **Depends** | If the dev server serves HTTPS, the relay can too. If the dev server is `http://127.0.0.1:3000`, the relay carries plain HTTP but cannot inspect the body any more than a forward proxy would. |
| End-to-end between founders | **Not claimed** | The relay is a trusted reverse proxy for the preview duration. No end-to-end encryption is claimed or required for the MVP, because: only approved founders can create/access previews; the TTL is short; the publisher can revoke immediately. |

**Important:** Do not claim that HTTPS alone provides end-to-end encryption between the two founders. The relay sits in the middle and transports the traffic. If the dev server uses HTTP local, the relay carries plain HTTP. If the dev server uses HTTPS, the body is encrypted between viewer and dev server, but the relay sees the method+path.

---

## 7. Relay Trust-Boundary Recommendation

The simplest secure architecture for the MVP:

- **Relay is a trusted reverse proxy** — it is operated by Nexus Labs, and the founders trust the service (analogous to trusting a code-hosting service or a collaboration tool).
- **No end-to-end encryption is claimed.** The security model relies on:
  - Founder authentication (session + device credential).
  - Preview access-token revocation and short TTL.
  - Publisher ability to end sharing at any time.
  - The relay never stores permanent secrets.
- **If end-to-end encryption is required in the future**, the architecture would need to change (e.g., the publisher's dev server would need to terminate TLS and the viewer would need a direct outbound-only connection, or the relay would need to encrypt tunnels). This is out of scope for milestone 1.

---

## 7b. Inactivity Policy (Confirmed)

- **5 minutes of no HTTP requests** through the relay → the preview session auto-closes.
- This is separate from the 15-minute access-token TTL. The access token may still be valid, but the session ends after 5 minutes of inactivity.
- The publisher can also end the session immediately at any time.

## 8. Preview Session Security Requirements (Acceptance Criteria)

A Live Preview is acceptable only if **all** of the following are verifiable:

- [ ] **Only approved founders** can access the workspace. Every preview route enforces `require_user` (valid session cookie) + `require_owner` or `require_device` (valid device credential).
- [ ] **Only authorized publishers** can create previews. The publisher's device must have `credential.issued = true` in the database; the selected port must match the device's registered development server.
- [ ] **Every preview** is associated with **one registered device** and **one selected development server**. Database foreign key: `previews.publisher_device_id → devices.id`. The relay refuses any request where the target port does not match.
- [ ] **The viewer cannot access unrelated local ports or services**. The relay only forwards to the one registered port for that session ID. Any other path returns 404.
- [ ] **No inbound router ports are required**. All connections are outbound from the publisher's Nexus Link to the relay; the relay initiates nothing into either local network.
- [ ] **Preview credentials can expire and be revoked**. 15-min access-token TTL, 5-min inactivity expiry, publisher-initiated immediate revocation (DELETE `/api/previews/{id}`).
- [ ] **The publisher can end sharing immediately**. Single action in Nexus Link or Dev Hub → access token invalidated → preview link returns 410 → active WebSocket connections terminated.
- [ ] **Device credentials remain protected by the operating system credential store**. Nexus Link uses Windows Keyring (`keyring` crate); no credentials in files or environment variables.
- [ ] **No permanent secrets appear in preview URLs**. The preview URL contains a session ID and a short-lived access token (`pt_…`, 15-min TTL) so the viewer's browser can fetch HTML, CSS, JS and other assets repeatedly during the active session; it is NOT single-use. Only the SHA-256 hash of the token is stored in the DB, the raw token is never returned by `GET /api/previews` or logged, and the publisher can revoke it immediately.
- [ ] **Session and access events are logged without logging credentials**. Audit log entries: `preview_started`, `preview_ended`, `preview_revoked`, `preview_accessed` (with authenticated `actor` user ID) — no token digests or raw credentials in log output. Note: `_viewer_seen` deduplicates `preview_accessed` per `(preview_id, user_id)` in API process memory only; an API restart may record another `preview_accessed` event on the next request.
- [ ] **Unauthorized requests are rejected**. Relay returns 401 (missing/expired token) or 403 (wrong device/port) if the access token does not match the session.
- [ ] **The preview does not silently enable remote desktop access**. The design document and code explicitly state: website sharing only; no screen capture; no remote mouse/keyboard control; no command execution.

---

## 9. Testing Requirements

Add the following test categories to the existing `api/tests/` suite:

1. **Preview creation** — owner creates a preview for a registered port; non-owner gets 403; device without credential gets 401.
2. **Access token validity** — short-lived token (`pt_…`) allows repeated asset requests within its 15-min TTL while the session is active, and returns 410 after expiry or revocation.
3. **Revocation** — publisher revokes preview; link returns 410; active WebSocket connections terminated; session status changes to `revoked`.
4. **Inactivity expiry** — no HTTP requests for 5+ minutes → session status changes to `expired`; link returns 410.
5. **Port restriction** — viewer requests a different port than the one registered for the session → relay returns 403/404.
6. **Unauthorized access** — request without access token → 401; request with token from wrong device → 403.
7. **Rate limiting** — >10 requests/second per session → 429 with `Retry-After`.
8. **Mixed-content check** — preview over HTTPS, dev server over HTTP → relay forwards; body not inspected.
9. **Concurrent viewer limit** — second viewer attempting to same session → 409 or "session at capacity".
10. **Audit log verification** — log entries exist for start/end/revoke, contain no credential material.

Run the existing test suite (`pytest api/tests/`) after each phase to confirm no regressions.

---

## 10. Known Limitations (from Existing Docs, preserved)

1. **No TLS in the local setup.** Run behind HTTPS (reverse proxy) in any real deployment and set `NEXUS_COOKIE_SECURE=true`.
2. **No email verification or password reset.** Owner-created invites only.
3. **Rate limiting is per process and per IP.** Add a shared limiter (Redis) for production.
4. **No CSP on the static pages.** Add later.
5. **SQLite is a single file.** Fits two founders; not multi-tenant.
6. **Nexus Link compiles but was not run interactively here.** `cargo check`, `cargo test` and `cargo build` pass in this environment; dialogs and the desktop window were not clicked through.
7. **Preview transport is an in-process Phase 1 relay.** The tunnel map, pending requests, rate-limit window and `_viewer_seen` deduplication set all live in API memory (lost on API restart; `_viewer_seen` is purely for audit deduplication, not authorization); cross-network and two-workstation use are not verified. The API now validates the registered server and port on both `POST /api/nexus/previews/authorize` and the publisher WebSocket handshake, and Nexus Link verifies the port against the API before prompting the local user.
8. **No full audit log.** Preview access/start/revoke events exist in `preview_audit_events`; other workspace actions are not logged.

---

## 11. Before a Real Deployment

- Serve the site and API over HTTPS; set `NEXUS_COOKIE_SECURE=true` and the right `NEXUS_ALLOWED_ORIGINS`.
- Move the database outside the web root and back it up.
- Add a shared rate limiter (Redis) and a content security policy.
- Keep the API private: it is not a public service.
- Review the threat model again when preview tunnelling lands.
- Ensure the relay process runs as a non-root user with limited filesystem access.
- Set up monitoring for abnormal request volumes or failed auth attempts.

---

## 11b. Unresolved Decisions — Founder Approval Required

The following decisions were agreed for the Phase 1 defaults below (relay in the API process, port 8787, one server at a time, no preview file uploads, browser-only viewer, no auto-reconnect). Each item keeps its recommended option for the record.

| # | Decision | Options | Recommendation |
|---|---|---|---|
| 1 | **Relay hosting** | A: Nexus Labs hosts the relay (same as API). B: Each founder runs their own relay. | **Option A** — simpler, lower maintenance for MVP. |
| 2 | **HTTPS in production** | A: Let's Encrypt on the API host. B: Custom domain with purchased cert. | **Option A** — free, automated renewal. |
| 3 | **Multiple registered servers** | A: One server at a time (as designed). B: Multiple servers, switchable. | **Option A** for MVP; B as later enhancement. |
| 4 | **File uploads through preview** | A: No file uploads in MVP. B: Allow small uploads. | **Option A** — security risk too high for MVP. |
| 5 | **Viewer client requirement** | A: Browser only (as designed). B: Lightweight client required. | **Option A** — lowest barrier to entry. |
| 6 | **Publisher dev server restarts** | A: Auto-detect and show error. B: Auto-reconnect. | **Option A** — simpler; B can be added later. |

**These six items must be explicitly approved or rejected by both founders before Phase 1 implementation starts.**

---

## 12. Summary

The Live Preview relay is a **trusted reverse proxy** for the duration of a short-lived preview session. Security relies on:

- Founder authentication (session + device credential).
- Preview access-token TTL (15 min) and inactivity expiry (5 min).
- Publisher-initiated immediate revocation.
- Strict port restriction (only the registered dev server is reachable).
- No inbound router ports or UPnP.
- TLS for the viewer-relay connection only.
- Relay never stores permanent secrets.

The threat model is **founder-centric**: both founders are trusted, the relay is a controlled service, and the local workstations are the strongest trust boundary. If either founder's machine is compromised, all security assurances fail — this is expected for any desktop software.

**End of security analysis.**