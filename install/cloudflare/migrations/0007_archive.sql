CREATE TABLE IF NOT EXISTS archive_jobs (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  status TEXT NOT NULL,
  manifest_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS archive_folders (
  job_id TEXT NOT NULL,
  id TEXT NOT NULL,
  parent_id TEXT,
  name TEXT NOT NULL,
  icon TEXT,
  sort_order INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (job_id, id)
);

CREATE TABLE IF NOT EXISTS archive_pages (
  job_id TEXT NOT NULL,
  id TEXT NOT NULL,
  folder_id TEXT,
  title TEXT NOT NULL,
  icon TEXT,
  cover_url TEXT,
  content_json TEXT NOT NULL,
  markdown TEXT NOT NULL,
  plain_text TEXT NOT NULL,
  link_targets TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (job_id, id)
);

CREATE TABLE IF NOT EXISTS archive_files (
  job_id TEXT NOT NULL,
  id TEXT NOT NULL,
  document_id TEXT,
  filename TEXT NOT NULL,
  content_type TEXT NOT NULL,
  size INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  storage TEXT NOT NULL,
  data BLOB,
  created_at TEXT NOT NULL,
  PRIMARY KEY (job_id, id)
);

CREATE TABLE IF NOT EXISTS archive_commit_guard (
  job_id TEXT PRIMARY KEY,
  ok INTEGER NOT NULL CHECK (ok = 1)
);

CREATE INDEX IF NOT EXISTS idx_archive_jobs_user ON archive_jobs(user_id, status);
