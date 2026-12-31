-- sessions.id stays TEXT. Auth may store a SHA-256 hash of the cookie token there.

CREATE TABLE IF NOT EXISTS login_attempts (
  id TEXT PRIMARY KEY,
  key TEXT NOT NULL,
  attempted_at TEXT NOT NULL,
  success INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_login_attempts_key_time ON login_attempts(key, attempted_at);
CREATE INDEX IF NOT EXISTS idx_assets_document ON assets(document_id);
