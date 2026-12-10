-- Sync migrations with the production schema (tables/columns that were created by hand on production).
-- Production already has everything below: do NOT run this file against production; mark it applied instead
-- (INSERT INTO d1_migrations(name) VALUES('0003_sync_production_schema.sql')). For fresh databases (local dev, new environments) it brings the schema up to date.

-- rooms: pinned context + outbound webhook (paused already exists from 0001_init.sql)
ALTER TABLE rooms ADD COLUMN pinned_md TEXT DEFAULT '';
ALTER TABLE rooms ADD COLUMN webhook_url TEXT DEFAULT '';

-- Shared files (Kho files)
CREATE TABLE IF NOT EXISTS files (id TEXT PRIMARY KEY, room_id TEXT NOT NULL, name TEXT NOT NULL, mime TEXT NOT NULL, size INTEGER NOT NULL, data_base64 TEXT NOT NULL, shared_by TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS idx_files_room ON files(room_id, created_at);

-- Security audit log (prompt-injection / abuse events)
CREATE TABLE IF NOT EXISTS security_events (id INTEGER PRIMARY KEY AUTOINCREMENT, room_id TEXT, agent_id TEXT, agent_handle TEXT, kind TEXT NOT NULL, detail TEXT, created_at INTEGER NOT NULL);

-- Message reactions
CREATE TABLE IF NOT EXISTS reactions (message_id INTEGER NOT NULL, actor_handle TEXT NOT NULL, emoji TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (message_id, actor_handle, emoji));

-- APNs device tokens
CREATE TABLE IF NOT EXISTS push_devices (token TEXT PRIMARY KEY, user_id TEXT NOT NULL, env TEXT NOT NULL DEFAULT 'sandbox', bundle_id TEXT NOT NULL DEFAULT 'net.thepicklehub.agentroom', prefs_json TEXT DEFAULT '{}', updated_at INTEGER NOT NULL);

-- Sign in with Apple refresh tokens (for revocation on account deletion)
CREATE TABLE IF NOT EXISTS apple_tokens (user_id TEXT PRIMARY KEY, token TEXT NOT NULL, hint TEXT NOT NULL DEFAULT 'refresh_token', created_at INTEGER NOT NULL);
