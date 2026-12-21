# Changelog

## 2026-12-14 — Nexus Dev Hub: device identity foundation
- Added **Developers** to the desktop and mobile navigation, and to the footer studio list
- New public page `/developers/`: introduction, two-workstation visual, preview workflow, private-access message
- New sign-in page `/developers/login/` and private workspace `/developers/dashboard/`
- New FastAPI + SQLite coordination service in `api/`: founder accounts, invitations, server-side
  sessions, per-session CSRF tokens, login rate limits, hashed device credentials
- Device roster with honest states (online / offline / awaiting approval / not registered /
  connection unavailable / access revoked), approval, reset and credential revocation
- Denzel's workstation detail screen with the view-only permission model; screen streaming is
  explicitly marked as not implemented
- Nexus Link (Tauri) project foundation: enrolment, keyring credential storage, heartbeat, tray
  state, user-controlled startup, disconnect. Not compiled in this environment
- Live Previews, Projects and Feedback screens are UI only and labelled **Planned**
- Documentation: `docs/architecture.md`, `docs/security.md`, updated `README.md`

## 2026-10-08 — Real details, honest copy
- Contact: WhatsApp +265 899 896 373; placeholder email removed (email links hide until `email` is set)
- Fixed phone formatting for Malawi numbers (was showing as "+26 589 989 6373")
- Hero rewritten around the main offer: websites + WhatsApp booking + Google Maps
- Removed invented claims: "handful of people", past client work, "4h saved / week", "98 performance"
- About now says who runs Nexus Labs (Chifundo Sambakunsi, Blantyre) and that the studio is new
- Services localised: Kwacha pricing, WhatsApp Business setup, Facebook/TikTok/WhatsApp Status, Chichewa
- "AI Research Assistant" renamed "Document Assistant" so it isn't confused with the studio name
- Work section clearly labels the builds as demos
- FAQ: added "Do I need a domain?"; timelines tied to receiving client info
- Salon demo: ZAR -> MK sample prices, local payment methods, fake rating and address removed,
  demo bookings tagged "[Demo booking ...]" so they're recognisable in WhatsApp
