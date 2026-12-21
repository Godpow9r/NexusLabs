# Frontend plan: dashboard and workspace (Nexus Dev Hub)

Status: approved and implemented (2026-12-16); see `docs/implementation-progress.md`
for the current verified state, the completion pass and remaining work. This
document is the original plan.

## 1. Current state

- Dashboard shell: `developers/dashboard/index.html`, styles in
  `developers/dashboard/workspace.css`, logic in `developers/dashboard/workspace.js`.
- The shell uses hash routes. View ids are listed in `VIEWS` in
  `workspace.js`: `overview`, `devices`, `device`, `previews`, `projects`,
  `feedback`, `settings`.
- Current sidebar order: Overview, Devices, Live Previews, Projects
  (tag "Planned"), Feedback (tag "Planned"), Settings.
- Shared API client: `developers/shared/dev-api.js`
  (`NexusAPI.get`, `NexusAPI.post`, `NexusAPI.del`, `NexusAPI.setCsrf`).
- Hub API: `api/app/routers/hub.py`, router prefix `/api`.

## 2. Proposed sidebar order

1. Overview
2. Devices
3. Live Previews
4. Projects
5. Conversations
6. Search
7. Settings

Projects, Conversations and Search become real views. Feedback and Decisions
are shown inside the project workspace, not as top-level entries.

## 3. Routes

Existing: `#/overview`, `#/devices`, `#/device/:id`, `#/previews`,
`#/settings`.

New: `#/projects`, `#/projects/:id`, `#/conversations`,
`#/conversations/:id`, `#/search`.

Nested sections (messages, attachments, handoffs, feedback, decisions) are
rendered inside the parent view, not as separate routes.

## 4. Components

### Projects view

- `projectGallery`: grid of project cards. Each card shows name, description,
  member count and the project counts (handoffs, feedback, decisions,
  conversations).
- `projectForm`: create a project. Fields: name (1-80), vision (1-2000),
  description (0-2000), collaborators (multi-select of active users).
- `projectDetail`: project info, members list, folder mappings, and the
  embedded sections: conversations, handoffs, feedback, decisions.
- Project members can be added and removed by the project owner only.
- Folder mappings can be added with a device from the caller's own devices
  and a local path.

### Conversations view

- `conversationList`: list of conversations the user is a member of.
- `conversationForm`: create a conversation. Fields: title (1-120),
  visibility (private or shared), optional projectId, members (shared only).
- `conversationDetail`: message list, message composer, and attachments
  linked to the conversation or to a message in it.

### Attachments

- `attachmentForm` for upload. Uses a multipart request. Fields: file,
  and exactly one link: messageId, projectId or conversationId.
  Client checks before sending: allowed MIME types (pdf, javascript,
  json, xml, image/*, text/*) and size <= 5 MiB.
- `attachmentList`: download buttons for attachments the user is allowed to
  see. The API decides access; the UI only requests.

### Handoffs

- `handoffList`: cards with title, completed work, outstanding work,
  blockers, next steps and status.
- Actions: receive (only for open) and complete (only for received).

### Feedback

- `feedbackList` and `feedbackForm` (message: 1-2000).

### Decisions

- `decisionList` and `decisionForm` (title: 1-120, content: 0-5000).

### Search

- `searchBox` (query required) and results grouped into conversations,
  messages, projects, files, handoffs, feedback and decisions.

### Copilot

- `copilotPanel`: question input, optional conversation select (accessible
  ones only) and/or project select. Sends `POST /api/copilot/ask` and
  shows the answer, including the used context bits.

## 5. API connections

| Endpoint | Method | UI use |
| --- | --- | --- |
| `/api/projects` | POST | create project |
| `/api/projects` | GET | project gallery |
| `/api/projects/{id}` | GET | project detail |
| `/api/projects/{id}` | DELETE | delete project |
| `/api/projects/{id}/members` | POST | add members |
| `/api/projects/{id}/members/{userId}` | DELETE | remove member |
| `/api/projects/{id}/folders` | POST | add folder mapping (deviceId, localPath) |
| `/api/projects/{id}/folders/{folderId}` | DELETE | remove folder mapping |
| `/api/conversations` | POST | create conversation (title, visibility, projectId?, members?) |
| `/api/conversations` | GET | list my conversations |
| `/api/conversations/{id}` | GET | conversation detail |
| `/api/conversations/{id}/messages` | POST | send message (body required) |
| `/api/conversations/{id}/messages` | GET | list messages |
| `/api/attachments` | POST | upload file (multipart; messageId xor projectId xor conversationId) |
| `/api/attachments/{id}/download` | GET | download |
| `/api/projects/{id}/handoffs` | POST | create handoff (title, completedWork, outstandingWork, blockers, nextSteps) |
| `/api/projects/{id}/handoffs` | GET | list handoffs |
| `/api/projects/{id}/handoffs/{handoffId}/advance` | POST | advance (action: receive or complete) |
| `/api/projects/{id}/feedback` | POST | create feedback (message) |
| `/api/projects/{id}/feedback` | GET | list feedback |
| `/api/projects/{id}/decisions` | POST | create decision (title, content) |
| `/api/projects/{id}/decisions` | GET | list decisions |
| `/api/search?q=...` | GET | grouped search results |
| `/api/copilot/ask` | POST | ask with optional conversationId/projectId |

The shared client in `developers/shared/dev-api.js` is used for JSON calls.
For the attachment upload a small multipart helper is needed (FormData);
add it to the shared client without changing the JSON path.

## 6. Access-control requirements

These are enforced by the backend; the UI only calls the endpoints and shows
the returned errors.

- Every hub endpoint requires a valid session.
- Unsafe requests need the CSRF token (`X-CSRF-Token`); the shared client
  sends it after `NexusAPI.setCsrf`.
- Project access: the user must be in `project_members`. Otherwise the API
  returns 403 (or 404 if the project does not exist).
- Conversation access: the user must be in `conversation_members`.
- Private conversations have no extra members; sending a `members` list
  with visibility `private` is rejected with 400.
- Project owner only: delete project, add members, remove members.
- Folder mapping: the device must exist and be owned by the caller.
- Attachments: at most one link. A message link requires conversation
  access; a project link requires project access; a conversation link
  requires conversation access. Download inherits the access from the
  link.
- Handoffs require project access. Advance only allows open -> receive ->
  completed; other actions return 409.
- Feedback and decisions require project access.
- Search applies permissions in the query, so only accessible items are
  returned.
- Copilot: conversationId requires conversation access, projectId
  requires project access. The answer lists the used context bits.

## 7. Responsive layouts

- Keep the existing shell. Below 980px the sidebar is hidden behind the
  menu button; this already works for the current views.
- Reuse the existing CSS classes in `developers/dashboard/workspace.css`
  (`nd-grid`, `nd-card`, `nd-btn`, `nd-form`, `nd-alert`, `nd-toasts`,
  dialogs).
- Add a few hub-specific classes: a project grid
  (`repeat(auto-fit, minmax(260px, 1fr))`), message list rows, handoff
  cards, search result groups, and form stacks. Test at 320px width.

## 8. Acceptance tests

Follow the existing jsdom pattern in `tests/ui/device-request.test.mjs`:
load `developers/dashboard/index.html` and `developers/dashboard/workspace.js`
with a stubbed API, then assert rendering and the requests sent.

Test cases:

1. Sidebar order and route ids.
2. Project list renders from `GET /api/projects`.
3. Create project sends the correct JSON body and CSRF header.
4. Project detail shows members, folder mappings and counts.
5. Requesting a project without membership shows the 403 error.
6. Private conversation with a members list shows the 400 error.
7. Message list only shows accessible conversations; sending a message to
   an inaccessible conversation shows the error.
8. Attachment upload rejects size > 5 MiB and disallowed MIME types
   before sending; oversize is also rejected by the server (413).
9. Handoff advance transitions work; a wrong action returns 409.
10. Search only returns accessible items; empty query is rejected.
11. Copilot shows the answer with context bits.

Also re-run the backend suites: pytest (60 tests) and the existing UI
tests.

## 9. Still out of scope

- Nexus Link folder picking (Rust) for device-specific folder mapping.
- Attachment listing endpoints (only upload and download exist).
- Nexus Copilot has no external provider; it stays a read-only local
  responder.
- Real cross-network / tunnel verification.
