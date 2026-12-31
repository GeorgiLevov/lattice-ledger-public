-- SQLite cannot ADD COLUMN IF NOT EXISTS. Runtime ensureSchema adds icon
-- when missing and records this migration name in d1_migrations so a later
-- wrangler apply does not fail on a duplicate column.
ALTER TABLE folders ADD COLUMN icon TEXT;
