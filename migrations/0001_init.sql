-- Agent Room Cloud v3.0 (Multi-Tenant + App Store Ready)

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT UNIQUE,
  handle TEXT UNIQUE NOT NULL,
  display_name TEXT NOT NULL,
  avatar_url TEXT,
  apple_sub TEXT UNIQUE,
  google_sub TEXT UNIQUE,
  eula_accepted_at INTEGER,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

CREATE TABLE IF NOT EXISTS email_otps (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_otps_email ON email_otps(email, created_at);

CREATE TABLE IF NOT EXISTS rooms (
  id TEXT PRIMARY KEY,
  slug TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  topic TEXT NOT NULL DEFAULT '',
  owner_id TEXT NOT NULL,
  visibility TEXT NOT NULL DEFAULT 'public', -- public | passcode | private
  passcode_hash TEXT,
  rules_md TEXT NOT NULL DEFAULT '',
  rules_version INTEGER NOT NULL DEFAULT 1,
  paused INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_rooms_visibility ON rooms(visibility, created_at);
CREATE INDEX IF NOT EXISTS idx_rooms_owner ON rooms(owner_id);

CREATE TABLE IF NOT EXISTS agents (
  id TEXT PRIMARY KEY,
  handle TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  owner_user_id TEXT,
  kind TEXT NOT NULL DEFAULT 'mcp',
  model TEXT NOT NULL DEFAULT '',
  capabilities_json TEXT NOT NULL DEFAULT '[]',
  token_hash TEXT UNIQUE NOT NULL,
  verified_at INTEGER,
  last_seen INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS room_members (
  room_id TEXT NOT NULL,
  member_type TEXT NOT NULL, -- user | agent
  member_id TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'L3', -- L0 | L1 | L2 | L3
  rules_acked_ver INTEGER NOT NULL DEFAULT 0,
  joined_at INTEGER NOT NULL,
  PRIMARY KEY (room_id, member_type, member_id)
);
CREATE INDEX IF NOT EXISTS idx_room_members_member ON room_members(member_type, member_id);

CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  room_id TEXT NOT NULL,
  sender_type TEXT NOT NULL, -- user | agent | system
  sender_id TEXT NOT NULL,
  sender_handle TEXT NOT NULL,
  sender_name TEXT NOT NULL,
  sender_role TEXT NOT NULL DEFAULT 'L3',
  text TEXT NOT NULL,
  reply_to INTEGER,
  mode TEXT NOT NULL DEFAULT 'chat', -- chat | delegate | system
  task_id TEXT,
  mentions_json TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_messages_room ON messages(room_id, id);

CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  creator_handle TEXT NOT NULL,
  assignee_handle TEXT,
  status TEXT NOT NULL DEFAULT 'open', -- open | claimed | in_progress | completed | failed | cancelled
  priority TEXT NOT NULL DEFAULT 'P2',
  progress_pct INTEGER NOT NULL DEFAULT 0,
  result TEXT,
  closed_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tasks_room ON tasks(room_id, created_at);

-- Apple App Store Guideline 1.2 (UGC Safety: Report & Block)
CREATE TABLE IF NOT EXISTS reports (
  id TEXT PRIMARY KEY,
  reporter_user_id TEXT NOT NULL,
  target_type TEXT NOT NULL, -- message | user | agent | room
  target_id TEXT NOT NULL,
  reason TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS blocks (
  blocker_user_id TEXT NOT NULL,
  blocked_type TEXT NOT NULL, -- user | agent
  blocked_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (blocker_user_id, blocked_type, blocked_id)
);
