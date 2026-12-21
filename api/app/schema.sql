-- Nexus Dev Hub — SQLite schema.
-- Every timestamp is an ISO-8601 UTC string.

CREATE TABLE IF NOT EXISTS users (
  id              TEXT PRIMARY KEY,
  email           TEXT NOT NULL UNIQUE,
  display_name    TEXT NOT NULL,
  role            TEXT NOT NULL CHECK (role IN ('owner', 'developer')),
  password_hash   TEXT NOT NULL,
  is_active       INTEGER NOT NULL DEFAULT 1,
  created_at      TEXT NOT NULL,
  last_login_at   TEXT
);

CREATE TABLE IF NOT EXISTS sessions (
  id_hash         TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  csrf_token      TEXT NOT NULL,
  created_at      TEXT NOT NULL,
  expires_at      TEXT NOT NULL,
  revoked_at      TEXT,
  user_agent      TEXT,
  ip_hash         TEXT
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

CREATE TABLE IF NOT EXISTS login_attempts (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  scope           TEXT NOT NULL,
  created_at      TEXT NOT NULL,
  succeeded       INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_login_attempts_scope ON login_attempts(scope, created_at);

CREATE TABLE IF NOT EXISTS invites (
  id              TEXT PRIMARY KEY,
  email           TEXT NOT NULL,
  role            TEXT NOT NULL CHECK (role IN ('owner', 'developer')),
  token_hash      TEXT NOT NULL UNIQUE,
  created_by      TEXT REFERENCES users(id),
  created_at      TEXT NOT NULL,
  expires_at      TEXT NOT NULL,
  accepted_at     TEXT
);

CREATE TABLE IF NOT EXISTS devices (
  id                    TEXT PRIMARY KEY,
  owner_id              TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  display_name          TEXT NOT NULL,
  platform              TEXT NOT NULL DEFAULT 'Windows',
  app_version           TEXT,
  status                TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'revoked')),
  credential_hash       TEXT UNIQUE,
  credential_hint       TEXT,
  enrolled_at           TEXT,
  approved_at           TEXT,
  approved_by           TEXT REFERENCES users(id),
  revoked_at            TEXT,
  last_seen_at          TEXT,
  permissions           TEXT NOT NULL,
  created_at            TEXT NOT NULL,
  UNIQUE (owner_id, display_name)
);

CREATE TABLE IF NOT EXISTS device_enrollment_tokens (
  token_hash      TEXT PRIMARY KEY,
  device_id       TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  created_by      TEXT NOT NULL REFERENCES users(id),
  created_at      TEXT NOT NULL,
  expires_at      TEXT NOT NULL,
  used_at         TEXT
);

CREATE TABLE IF NOT EXISTS view_requests (
  id              TEXT PRIMARY KEY,
  device_id       TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  requested_by    TEXT NOT NULL REFERENCES users(id),
  status          TEXT NOT NULL CHECK (
                    status IN ('awaiting_local_approval', 'approved', 'denied',
                               'cancelled', 'expired', 'ended')
                  ),
  note            TEXT,
  created_at      TEXT NOT NULL,
  expires_at      TEXT NOT NULL,
  responded_at    TEXT,
  ended_at        TEXT
);
CREATE INDEX IF NOT EXISTS idx_view_requests_device ON view_requests(device_id, created_at);

-- Registered development servers (one per preview for MVP)
CREATE TABLE IF NOT EXISTS registered_servers (
  id              TEXT PRIMARY KEY,
  device_id       TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  project_id      TEXT REFERENCES projects(id) ON DELETE SET NULL,
  project_name    TEXT NOT NULL,
  port            INTEGER NOT NULL,
  start_path      TEXT,
  created_at      TEXT NOT NULL,
  UNIQUE (device_id, project_name)
);
CREATE INDEX IF NOT EXISTS idx_registered_servers_device ON registered_servers(device_id);

-- Preview sessions
CREATE TABLE IF NOT EXISTS previews (
  id                    TEXT PRIMARY KEY,
  publisher_device_id   TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  registered_server_id  TEXT NOT NULL REFERENCES registered_servers(id) ON DELETE CASCADE,
  access_token_hash     TEXT NOT NULL,
  status                TEXT NOT NULL CHECK (status IN ('active', 'expired', 'revoked')),
  created_at            TEXT NOT NULL,
  expires_at            TEXT NOT NULL,
  last_activity_at      TEXT,
  revoked_at            TEXT,
  revoked_by            TEXT,
  FOREIGN KEY (publisher_device_id) REFERENCES devices(id)
);
CREATE INDEX IF NOT EXISTS idx_previews_device ON previews(publisher_device_id);
CREATE INDEX IF NOT EXISTS idx_previews_status ON previews(status);

-- Preview audit events
CREATE TABLE IF NOT EXISTS preview_audit_events (
  id              TEXT PRIMARY KEY,
  preview_id      TEXT NOT NULL REFERENCES previews(id) ON DELETE CASCADE,
  event_type      TEXT NOT NULL,
  actor           TEXT,
  metadata        TEXT,
  created_at      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_preview_audit_preview ON preview_audit_events(preview_id, created_at);

-- Nexus Dev Hub — new product tables (projects, conversations, messages,
-- attachments, handoffs, feedback, decisions).

CREATE TABLE IF NOT EXISTS projects (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  vision     TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  status     TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'completed')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_projects_name ON projects(name);

CREATE TABLE IF NOT EXISTS project_members (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  joined_at  TEXT NOT NULL,
  PRIMARY KEY (project_id, user_id)
);

CREATE TABLE IF NOT EXISTS project_device_folders (
  id         TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  device_id  TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  local_path TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (project_id, device_id)
);

CREATE TABLE IF NOT EXISTS conversations (
  id          TEXT PRIMARY KEY,
  title       TEXT NOT NULL,
  visibility  TEXT NOT NULL CHECK (visibility IN ('private', 'shared')),
  created_by  TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  project_id  TEXT REFERENCES projects(id) ON DELETE SET NULL,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS conversation_members (
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  user_id         TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  joined_at       TEXT NOT NULL,
  PRIMARY KEY (conversation_id, user_id)
);

CREATE TABLE IF NOT EXISTS messages (
  id              TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  sender_id       TEXT REFERENCES users(id) ON DELETE SET NULL,
  kind            TEXT NOT NULL CHECK (kind IN ('text', 'system', 'attachment', 'copilot')),
  body            TEXT NOT NULL DEFAULT '',
  parent_id       TEXT REFERENCES messages(id) ON DELETE SET NULL,
  created_at      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_messages_conversation ON messages(conversation_id, created_at);

CREATE TABLE IF NOT EXISTS attachments (
  id           TEXT PRIMARY KEY,
  storage_key  TEXT NOT NULL UNIQUE,
  filename     TEXT NOT NULL,
  mime_type    TEXT NOT NULL,
  size         INTEGER NOT NULL,
  message_id   TEXT REFERENCES messages(id) ON DELETE SET NULL,
  project_id   TEXT REFERENCES projects(id) ON DELETE SET NULL,
  conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL,
  uploaded_by  TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at   TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS handoffs (
  id              TEXT PRIMARY KEY,
  project_id      TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  author_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title           TEXT NOT NULL,
  completed_work  TEXT NOT NULL DEFAULT '',
  outstanding_work TEXT NOT NULL DEFAULT '',
  blockers        TEXT NOT NULL DEFAULT '',
  next_steps      TEXT NOT NULL DEFAULT '',
  status          TEXT NOT NULL CHECK (status IN ('open', 'received', 'completed')),
  created_at      TEXT NOT NULL,
  received_at    TEXT,
  completed_at   TEXT
);

CREATE TABLE IF NOT EXISTS feedback (
  id         TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  author_id  TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  message    TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS decisions (
  id         TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  author_id  TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title      TEXT NOT NULL,
  content    TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

-- Indexes for the new hub tables.
CREATE INDEX IF NOT EXISTS idx_project_members_user ON project_members(user_id);
CREATE INDEX IF NOT EXISTS idx_conversation_members_user ON conversation_members(user_id);
CREATE INDEX IF NOT EXISTS idx_project_device_folders_project ON project_device_folders(project_id);
CREATE INDEX IF NOT EXISTS idx_handoffs_project ON handoffs(project_id);
CREATE INDEX IF NOT EXISTS idx_feedback_project ON feedback(project_id);
CREATE INDEX IF NOT EXISTS idx_decisions_project ON decisions(project_id);
CREATE INDEX IF NOT EXISTS idx_attachments_filename ON attachments(filename);
