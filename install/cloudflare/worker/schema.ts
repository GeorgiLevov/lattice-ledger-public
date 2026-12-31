const STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    password_hash TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  )`,
  `CREATE TABLE IF NOT EXISTS api_keys (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    name TEXT NOT NULL,
    key_hash TEXT NOT NULL UNIQUE,
    prefix TEXT NOT NULL,
    created_at TEXT NOT NULL,
    last_used_at TEXT,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  )`,
  `CREATE TABLE IF NOT EXISTS folders (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    parent_id TEXT,
    name TEXT NOT NULL,
    icon TEXT,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (parent_id) REFERENCES folders(id) ON DELETE CASCADE
  )`,
  `CREATE TABLE IF NOT EXISTS documents (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    folder_id TEXT,
    title TEXT NOT NULL,
    icon TEXT,
    cover_url TEXT,
    content_json TEXT NOT NULL,
    markdown TEXT NOT NULL DEFAULT '',
    plain_text TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (folder_id) REFERENCES folders(id) ON DELETE SET NULL
  )`,
  `CREATE TABLE IF NOT EXISTS document_links (
    from_id TEXT NOT NULL,
    to_id TEXT NOT NULL,
    PRIMARY KEY (from_id, to_id),
    FOREIGN KEY (from_id) REFERENCES documents(id) ON DELETE CASCADE,
    FOREIGN KEY (to_id) REFERENCES documents(id) ON DELETE CASCADE
  )`,
  `CREATE TABLE IF NOT EXISTS assets (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    document_id TEXT,
    filename TEXT NOT NULL,
    content_type TEXT NOT NULL,
    size INTEGER NOT NULL,
    storage TEXT NOT NULL,
    data BLOB,
    created_at TEXT NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  )`,
  `CREATE TABLE IF NOT EXISTS meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS login_attempts (
    id TEXT PRIMARY KEY,
    key TEXT NOT NULL,
    attempted_at TEXT NOT NULL,
    success INTEGER NOT NULL DEFAULT 0
  )`,
  `CREATE TABLE IF NOT EXISTS event_log (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    body TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_folders_user_parent ON folders(user_id, parent_id)`,
  `CREATE INDEX IF NOT EXISTS idx_documents_user_folder ON documents(user_id, folder_id)`,
  `CREATE INDEX IF NOT EXISTS idx_documents_updated ON documents(user_id, updated_at)`,
  `CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id)`,
  `CREATE INDEX IF NOT EXISTS idx_api_keys_user ON api_keys(user_id)`,
  `CREATE INDEX IF NOT EXISTS idx_links_to ON document_links(to_id)`,
  `CREATE INDEX IF NOT EXISTS idx_assets_user ON assets(user_id)`,
  `CREATE INDEX IF NOT EXISTS idx_assets_document ON assets(document_id)`,
  `CREATE INDEX IF NOT EXISTS idx_login_attempts_key_time ON login_attempts(key, attempted_at)`,
];

const MIGRATION_NAMES = [
  "0001_init.sql",
  "0002_cover.sql",
  "0003_hardening.sql",
  "0004_search_auth.sql",
  "0005_search_backfill.sql",
  "0006_folder_icon.sql",
];

function namesCreatedBy(statements: readonly string[], pattern: RegExp): string[] {
  return statements.flatMap((sql) => {
    const match = sql.match(pattern);
    return match?.[1] ? [match[1]] : [];
  });
}

const REQUIRED_OBJECTS = [
  ...namesCreatedBy(STATEMENTS, /CREATE TABLE IF NOT EXISTS (\w+)/i),
  ...namesCreatedBy(STATEMENTS, /CREATE INDEX IF NOT EXISTS (\w+)/i),
  "documents_fts",
  "d1_migrations",
  "idx_users_singleton",
  "documents_ai",
  "documents_ad",
  "documents_au",
];

function placeholders(count: number): string {
  return Array.from({ length: count }, () => "?").join(", ");
}

const CURRENT_SCHEMA_SQL = `SELECT
  (SELECT COUNT(*) FROM sqlite_master WHERE name IN (${placeholders(REQUIRED_OBJECTS.length)})) AS objects,
  (SELECT COUNT(*) FROM pragma_table_info('documents') WHERE name = 'cover_url') AS cover,
  (SELECT COUNT(*) FROM pragma_table_info('folders') WHERE name = 'icon') AS icon,
  (SELECT COUNT(*) FROM d1_migrations WHERE name IN (${placeholders(MIGRATION_NAMES.length)})) AS migrations,
  (SELECT COUNT(*) FROM documents) AS docs,
  (SELECT COUNT(*) FROM documents_fts_docsize) AS indexed`;

let schemaReady = false;

export async function ensureSchema(db: D1Database): Promise<void> {
  if (schemaReady) return;
  const current = await readCurrentSchema(db);
  if (current) {
    if (current.docs !== current.indexed) {
      await db.prepare(`INSERT INTO documents_fts(documents_fts) VALUES('rebuild')`).run();
    }
    schemaReady = true;
    return;
  }
  await db.batch(STATEMENTS.map((sql) => db.prepare(sql)));
  await addCoverUrlIfMissing(db);
  await addFolderIconIfMissing(db);
  await ensureSingletonUserIndex(db);
  await ensureSearchIndex(db);
  await recordAppliedMigrations(db);
  schemaReady = true;
}

export function resetSchemaCache(): void {
  schemaReady = false;
}

async function readCurrentSchema(db: D1Database): Promise<{ docs: number; indexed: number } | null> {
  try {
    const row = await db
      .prepare(CURRENT_SCHEMA_SQL)
      .bind(...REQUIRED_OBJECTS, ...MIGRATION_NAMES)
      .first<{
        objects: number;
        cover: number;
        icon: number;
        migrations: number;
        docs: number;
        indexed: number;
      }>();
    if (!row) return null;
    if (Number(row.objects) !== REQUIRED_OBJECTS.length) return null;
    if (Number(row.cover) === 0 || Number(row.icon) === 0) return null;
    if (Number(row.migrations) !== MIGRATION_NAMES.length) return null;
    return { docs: Number(row.docs ?? 0), indexed: Number(row.indexed ?? 0) };
  } catch {
    return null;
  }
}

export async function schemaIsHealthy(db: D1Database): Promise<boolean> {
  try {
    await db.prepare(`SELECT cover_url FROM documents LIMIT 1`).all();
    await db.prepare(`SELECT icon FROM folders LIMIT 1`).all();
    return true;
  } catch {
    return false;
  }
}

async function addCoverUrlIfMissing(db: D1Database): Promise<void> {
  const column = await db
    .prepare(`SELECT COUNT(*) AS n FROM pragma_table_info('documents') WHERE name = 'cover_url'`)
    .first<{ n: number }>();
  if (Number(column?.n ?? 0) > 0) return;
  try {
    await db.prepare(`ALTER TABLE documents ADD COLUMN cover_url TEXT`).run();
  } catch (error) {
    if (!isDuplicateColumnError(error)) throw error;
  }
}

async function addFolderIconIfMissing(db: D1Database): Promise<void> {
  const column = await db
    .prepare(`SELECT COUNT(*) AS n FROM pragma_table_info('folders') WHERE name = 'icon'`)
    .first<{ n: number }>();
  if (Number(column?.n ?? 0) > 0) return;
  try {
    await db.prepare(`ALTER TABLE folders ADD COLUMN icon TEXT`).run();
  } catch (error) {
    if (!isDuplicateColumnError(error)) throw error;
  }
}

async function ensureSingletonUserIndex(db: D1Database): Promise<void> {
  try {
    await db.prepare(`CREATE UNIQUE INDEX IF NOT EXISTS idx_users_singleton ON users ((1))`).run();
  } catch {
    // Existing duplicate users are resolved by setupAccount; keep serving reads.
  }
}

async function ensureSearchIndex(db: D1Database): Promise<void> {
  await db
    .prepare(
      `CREATE VIRTUAL TABLE IF NOT EXISTS documents_fts USING fts5(
        title,
        plain_text,
        content='documents',
        content_rowid='rowid'
      )`,
    )
    .run();
  await db
    .prepare(
      `CREATE TRIGGER IF NOT EXISTS documents_ai AFTER INSERT ON documents BEGIN
         INSERT INTO documents_fts(rowid, title, plain_text) VALUES (new.rowid, new.title, new.plain_text);
       END`,
    )
    .run();
  await db
    .prepare(
      `CREATE TRIGGER IF NOT EXISTS documents_ad AFTER DELETE ON documents BEGIN
         INSERT INTO documents_fts(documents_fts, rowid, title, plain_text)
         VALUES ('delete', old.rowid, old.title, old.plain_text);
       END`,
    )
    .run();
  await db
    .prepare(
      `CREATE TRIGGER IF NOT EXISTS documents_au AFTER UPDATE ON documents BEGIN
         INSERT INTO documents_fts(documents_fts, rowid, title, plain_text)
         VALUES ('delete', old.rowid, old.title, old.plain_text);
         INSERT INTO documents_fts(rowid, title, plain_text) VALUES (new.rowid, new.title, new.plain_text);
       END`,
    )
    .run();
  await rebuildSearchIndexIfNeeded(db);
}

async function rebuildSearchIndexIfNeeded(db: D1Database): Promise<void> {
  const docs = await db.prepare(`SELECT COUNT(*) AS n FROM documents`).first<{ n: number }>();
  const indexed = await indexedDocumentCount(db);
  if (Number(docs?.n ?? 0) !== indexed) {
    await db.prepare(`INSERT INTO documents_fts(documents_fts) VALUES('rebuild')`).run();
  }
}

async function indexedDocumentCount(db: D1Database): Promise<number> {
  try {
    // External-content FTS5 makes COUNT(*) on documents_fts read the content
    // table, so an empty index still looks populated. documents_fts_docsize
    // has one row per indexed document.
    const row = await db.prepare(`SELECT COUNT(*) AS n FROM documents_fts_docsize`).first<{ n: number }>();
    return Number(row?.n ?? 0);
  } catch {
    return 0;
  }
}

async function recordAppliedMigrations(db: D1Database): Promise<void> {
  await db
    .prepare(
      `CREATE TABLE IF NOT EXISTS d1_migrations (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT UNIQUE,
        applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL
      )`,
    )
    .run();
  await db.batch(
    MIGRATION_NAMES.map((name) =>
    db.prepare(`INSERT OR IGNORE INTO d1_migrations (name) VALUES (?)`).bind(name),
  ),
  );
}

function isDuplicateColumnError(error: unknown): boolean {
  return /duplicate column name/i.test(errorText(error));
}

function errorText(error: unknown): string {
  const parts: string[] = [];
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current != null; depth++) {
    if (current instanceof Error) {
      parts.push(current.message);
      current = current.cause;
      continue;
    }
    if (typeof current === "object" && "message" in current) {
      parts.push(String((current as { message: unknown }).message));
      current = "cause" in current ? (current as { cause: unknown }).cause : null;
      continue;
    }
    parts.push(String(current));
    break;
  }
  return parts.join(" ");
}
