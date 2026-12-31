-- SQLite cannot ADD COLUMN IF NOT EXISTS. Runtime ensureSchema adds cover_url
-- when missing and records this migration name in d1_migrations so a later
-- wrangler apply does not fail on a duplicate column.
ALTER TABLE documents ADD COLUMN cover_url TEXT;
