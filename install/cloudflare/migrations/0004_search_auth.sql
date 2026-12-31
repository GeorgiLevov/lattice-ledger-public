-- Singleton workspace user, search index, and the bounded local event log.

CREATE UNIQUE INDEX IF NOT EXISTS idx_users_singleton ON users ((1));

CREATE TABLE IF NOT EXISTS event_log (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  body TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE VIRTUAL TABLE IF NOT EXISTS documents_fts USING fts5(
  title,
  plain_text,
  content='documents',
  content_rowid='rowid'
);

CREATE TRIGGER IF NOT EXISTS documents_ai AFTER INSERT ON documents BEGIN
  INSERT INTO documents_fts(rowid, title, plain_text) VALUES (new.rowid, new.title, new.plain_text);
END;

CREATE TRIGGER IF NOT EXISTS documents_ad AFTER DELETE ON documents BEGIN
  INSERT INTO documents_fts(documents_fts, rowid, title, plain_text)
  VALUES ('delete', old.rowid, old.title, old.plain_text);
END;

CREATE TRIGGER IF NOT EXISTS documents_au AFTER UPDATE ON documents BEGIN
  INSERT INTO documents_fts(documents_fts, rowid, title, plain_text)
  VALUES ('delete', old.rowid, old.title, old.plain_text);
  INSERT INTO documents_fts(rowid, title, plain_text) VALUES (new.rowid, new.title, new.plain_text);
END;

INSERT INTO documents_fts(rowid, title, plain_text)
SELECT rowid, title, plain_text FROM documents
WHERE NOT EXISTS (SELECT 1 FROM documents_fts LIMIT 1);
