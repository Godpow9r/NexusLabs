# Nexus Link

Desktop companion for **Nexus Dev Hub**, installed on each founder's Windows
workstation. It registers a workstation once, keeps its device credential in the
Windows Credential Manager, reports presence, and shows a visible tray state.

> **Status: foundation, not a shipped build.** The Rust/Tauri project is written
> but was not compiled in the environment where this milestone was produced
> (no Rust toolchain, no MSVC build tools). Treat the binary as unverified.
> The UI and the API contract are complete; the desktop build is not.

## What it does

- Registers a workstation with a one-time enrolment token from Dev Hub.
- Keeps the device credential in the operating-system credential store
  (`keyring` → Windows Credential Manager). It is never written to a config file,
  a log or the window.
- Sends an authenticated heartbeat every 30 seconds.
- Shows connection state in the tray (connected / awaiting approval / not
  enrolled / API unreachable).
- Shows pending view-only requests and records a local approve or deny decision.
- Lets the owner disconnect and revoke the credential from the tray or window.
- User-controlled start with Windows (`tauri-plugin-autostart`), off by default.

## What it never does

- No screen capture, recording or streaming.
- No mouse or keyboard control.
- No shell or command execution.
- No file browsing or arbitrary folder access.
- No hidden or stealth mode. The tray icon is always visible.
- No automatic preview sharing. Sharing will always need an explicit local action.

## API contract

All calls use `Authorization: Bearer <device credential>`.

| Call | Purpose |
| --- | --- |
| `POST /api/nexus/register` | Exchange a one-time enrolment token for a device credential |
| `POST /api/nexus/heartbeat` | Report presence, receive pending requests |
| `GET /api/nexus/me` | Read this device's state |
| `POST /api/nexus/view-requests/{id}/respond` | Record the local approve/deny decision |
| `POST /api/nexus/disconnect` | Revoke this credential |
| `GET /api/nexus/contract` | Public description of the allowed calls |

## Build prerequisites

1. Rust (stable) with the MSVC toolchain, and Visual Studio Build Tools with
   "Desktop development with C++".
2. Node.js 18+ for the Tauri CLI.
3. Generate icons once:

   ```bash
   npx @tauri-apps/cli icon ../brand/mark-on-dark.svg
   ```

   The SVG sources are in the website's `brand/` folder.

## Run

```bash
cd nexus-link
npx @tauri-apps/cli dev
```

To make a Windows installer:

```bash
npx @tauri-apps/cli build
```

Start the Dev Hub API first (`api/`, see the root README). Set the API address in
the Nexus Link window. For a local run it is `http://127.0.0.1:8787`.

## Enrol a workstation (either founder)

1. Sign in to `/developers/dashboard/`.
2. Open **Devices → Register a workstation**.
3. Choose the workstation record (for example *Denzel's workstation*) and copy the
   one-time token. It expires in 15 minutes.
4. In Nexus Link, paste the token and select **Connect workstation**.
5. In Dev Hub, the device shows **Awaiting approval**. The workspace owner selects
   **Approve device**. Only then does the heartbeat mark it **Online**.

The token is a one-time enrolment secret. Do not send it in a public channel.
