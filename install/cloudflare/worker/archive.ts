import {
  ARCHIVE_JSON_BODY_BYTES,
  ARCHIVE_VERSION,
  isUuid,
  parseFiles,
  parseFolders,
  parseManifest,
  parsePage,
  neutralizeArchiveUrls,
  rewriteOrigin,
  rewriteUnknown,
  type ArchiveFile,
  type ArchiveFolder,
  type ArchiveManifest,
} from "../src/archive/format";
import { sha256Hex } from "../src/archive/bytes";
import { sidebarOrderKey } from "./sidebar";
import { detectStorage, maxUploadBytes, readAsset, sanitizeFilename, sniffAllowedType } from "./assets";
import { isFolderIconId } from "./folderIcons";
import { HttpError, json, nowIso, readBytes, readJson } from "./http";
import {
  blocksToMarkdown,
  blocksToPlainText,
  extractDocumentLinks,
  markdownToBlocks,
  parseContentJson,
  sanitizeBlocks,
} from "./markdown";
import { STARTER_FOLDER_NAME, starterPageCatalog } from "./seed";
import type { AppEnv } from "./types";

const PAGE_LIMIT = 20;
const JOB_TTL_MS = 24 * 60 * 60 * 1000;
const D1_BIND_LIMIT = 100;
const COVER_URL_PATTERN =
  /^\/files\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
let starterPages: { title: string; icon: string; plainText: string }[] | null = null;

function starterCatalog() {
  starterPages ??= starterPageCatalog();
  return starterPages;
}

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS archive_jobs (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    status TEXT NOT NULL,
    manifest_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS archive_folders (
    job_id TEXT NOT NULL,
    id TEXT NOT NULL,
    parent_id TEXT,
    name TEXT NOT NULL,
    icon TEXT,
    sort_order INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (job_id, id)
  )`,
  `CREATE TABLE IF NOT EXISTS archive_pages (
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
  )`,
  `CREATE TABLE IF NOT EXISTS archive_files (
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
  )`,
  `CREATE TABLE IF NOT EXISTS archive_commit_guard (
    job_id TEXT PRIMARY KEY,
    ok INTEGER NOT NULL CHECK (ok = 1)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_archive_jobs_user ON archive_jobs(user_id, status)`,
];

type JobRow = {
  id: string;
  user_id: string;
  status: string;
  manifest_json: string;
  created_at: string;
  updated_at: string;
};

type PackedJob = { manifest: ArchiveManifest; files: ArchiveFile[] };

type FreshSnapshot =
  | { kind: "empty" }
  | {
      kind: "starter";
      pages: { id: string; title: string; icon: string | null; plainText: string; updatedAt: string }[];
    };

const archiveSchemaReady = new WeakSet<D1Database>();

export async function handleArchive(
  request: Request,
  env: AppEnv,
  userId: string,
): Promise<Response> {
  await ensureArchiveSchema(env.DB);
  assertArchiveMutationOrigin(request);
  const url = new URL(request.url);
  const path = url.pathname;

  if (path === "/api/archive/manifest" && request.method === "GET") {
    return json(await exportManifest(env.DB, userId), 200, undefined, request);
  }
  if (path === "/api/archive/folders" && request.method === "GET") {
    return json({ folders: await exportFolders(env.DB, userId) }, 200, undefined, request);
  }
  if (path === "/api/archive/pages" && request.method === "GET") {
    return json(await exportPages(env.DB, userId, url.searchParams.get("cursor")), 200, undefined, request);
  }
  if (path === "/api/archive/files" && request.method === "GET") {
    return json({ files: await exportFiles(env, userId) }, 200, undefined, request);
  }
  const fileMatch = path.match(/^\/api\/archive\/files\/([^/]+)$/);
  if (fileMatch && request.method === "GET") {
    return exportFileBytes(env, userId, pathId(fileMatch[1]));
  }
  if (path === "/api/archive/restore" && request.method === "GET") {
    return json(await restoreStatus(env.DB, userId), 200, undefined, request);
  }
  if (path === "/api/archive/restore/begin" && request.method === "POST") {
    const body = await readJson<{ manifest?: unknown; files?: unknown }>(request, ARCHIVE_JSON_BODY_BYTES);
    return json(await beginRestore(env, userId, body), 200, undefined, request);
  }
  const jobMatch = path.match(/^\/api\/archive\/restore\/([^/]+)(?:\/(.*))?$/);
  if (jobMatch) {
    const jobId = pathId(jobMatch[1]);
    const rest = jobMatch[2] ?? "";
    if (rest === "folders" && request.method === "POST") {
      const body = await readJson<{ folders?: unknown }>(request, ARCHIVE_JSON_BODY_BYTES);
      await putFolders(env, userId, jobId, body.folders);
      return json({ ok: true }, 200, undefined, request);
    }
    if (rest === "pages" && request.method === "POST") {
      const body = await readJson<{ pages?: unknown }>(request, ARCHIVE_JSON_BODY_BYTES);
      await putPages(env, userId, jobId, body.pages);
      return json({ ok: true }, 200, undefined, request);
    }
    const stagedFile = rest.match(/^files\/([^/]+)$/);
    if (stagedFile && request.method === "PUT") {
      await putFile(request, env, userId, jobId, pathId(stagedFile[1]));
      return json({ ok: true }, 200, undefined, request);
    }
    if (rest === "finalize" && request.method === "POST") {
      return json(await finalizeRestore(env, userId, jobId), 200, undefined, request);
    }
    if ((rest === "abort" && request.method === "POST") || (rest === "" && request.method === "DELETE")) {
      await abortRestore(env, userId, jobId);
      return json({ ok: true }, 200, undefined, request);
    }
  }

  throw new HttpError(404, "Not found", "not_found");
}

async function ensureArchiveSchema(db: D1Database): Promise<void> {
  if (archiveSchemaReady.has(db)) return;
  await db.batch(SCHEMA.map((sql) => db.prepare(sql)));
  const column = await db
    .prepare(`SELECT COUNT(*) AS n FROM pragma_table_info('archive_pages') WHERE name = 'link_targets'`)
    .first<{ n: number }>();
  if (Number(column?.n ?? 0) === 0) {
    await db.prepare(`ALTER TABLE archive_pages ADD COLUMN link_targets TEXT NOT NULL DEFAULT '[]'`).run();
  }
  archiveSchemaReady.add(db);
}

async function exportManifest(db: D1Database, userId: string) {
  const folders = await db
    .prepare(`SELECT id, updated_at FROM folders WHERE user_id = ? ORDER BY id`)
    .bind(userId)
    .all<{ id: string; updated_at: string }>();
  const pages = await db
    .prepare(`SELECT id, updated_at FROM documents WHERE user_id = ? ORDER BY id`)
    .bind(userId)
    .all<{ id: string; updated_at: string }>();
  const files = await db
    .prepare(`SELECT id, size FROM assets WHERE user_id = ? ORDER BY id`)
    .bind(userId)
    .all<{ id: string; size: number }>();
  const welcome = await db.prepare(`SELECT value FROM meta WHERE key = 'welcome_id'`).first<{ value: string }>();
  const order = await db.prepare("SELECT value FROM meta WHERE key = ?").bind(sidebarOrderKey(userId)).first<{ value: string }>();
  return {
    sidebarOrder: order ? JSON.parse(order.value) : undefined,
    formatVersion: ARCHIVE_VERSION,
    welcomeId: welcome?.value && isUuid(welcome.value) ? welcome.value : null,
    counts: {
      folders: folders.results.length,
      pages: pages.results.length,
      files: files.results.length,
    },
    snapshot: {
      folders: folders.results.map((row) => ({ id: row.id, updatedAt: row.updated_at })),
      pages: pages.results.map((row) => ({ id: row.id, updatedAt: row.updated_at })),
      files: files.results.map((row) => ({ id: row.id, size: row.size })),
    },
  };
}

async function exportFolders(db: D1Database, userId: string): Promise<ArchiveFolder[]> {
  const rows = await db
    .prepare(`SELECT * FROM folders WHERE user_id = ? ORDER BY sort_order ASC, name ASC`)
    .bind(userId)
    .all<{
      id: string;
      parent_id: string | null;
      name: string;
      icon: string | null;
      sort_order: number;
      created_at: string;
      updated_at: string;
    }>();
  return rows.results.map((row) => ({
    id: row.id,
    parentId: row.parent_id,
    name: row.name,
    icon: row.icon,
    sortOrder: row.sort_order,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }));
}

async function exportPages(db: D1Database, userId: string, cursor: string | null) {
  const after = cursor && isUuid(cursor) ? cursor : "";
  const rows = await db
    .prepare(
      `SELECT id, folder_id, title, icon, cover_url, content_json, markdown, plain_text, created_at, updated_at
       FROM documents WHERE user_id = ? AND id > ? ORDER BY id LIMIT ?`,
    )
    .bind(userId, after, PAGE_LIMIT + 1)
    .all<{
      id: string;
      folder_id: string | null;
      title: string;
      icon: string | null;
      cover_url: string | null;
      content_json: string;
      markdown: string;
      plain_text: string;
      created_at: string;
      updated_at: string;
    }>();
  const slice = rows.results.slice(0, PAGE_LIMIT);
  const pages = slice.map((row) => ({
    id: row.id,
    folderId: row.folder_id,
    title: row.title,
    icon: row.icon,
    coverUrl: row.cover_url,
    content: parseContentJson(row.content_json),
    markdown: row.markdown,
    plainText: row.plain_text,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }));
  return {
    pages,
    nextCursor: rows.results.length > PAGE_LIMIT ? slice[slice.length - 1]?.id : undefined,
  };
}

async function exportFiles(env: AppEnv, userId: string): Promise<ArchiveFile[]> {
  const rows = await env.DB.prepare(
    `SELECT id, document_id, filename, content_type, size, created_at FROM assets WHERE user_id = ? ORDER BY id`,
  )
    .bind(userId)
    .all<{
      id: string;
      document_id: string | null;
      filename: string;
      content_type: string;
      size: number;
      created_at: string;
    }>();
  return rows.results.map((row) => ({
    id: row.id,
    documentId: row.document_id,
    filename: row.filename,
    contentType: row.content_type,
    size: row.size,
    sha256: "",
    createdAt: row.created_at,
  }));
}

async function exportFileBytes(env: AppEnv, userId: string, id: string): Promise<Response> {
  const bytes = await assetBytes(env, userId, id);
  return new Response(bytes, {
    headers: {
      "content-type": "application/octet-stream",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  });
}

async function assetBytes(env: AppEnv, userId: string, id: string): Promise<Uint8Array> {
  const asset = await readAsset(env, userId, id);
  if (!asset) throw new HttpError(404, "File not found", "not_found");
  if (asset.body instanceof Uint8Array) return asset.body;
  if (asset.body instanceof ArrayBuffer) return new Uint8Array(asset.body);
  return new Uint8Array(await new Response(asset.body).arrayBuffer());
}

async function restoreStatus(db: D1Database, userId: string) {
  const restorable = await notebookIsFresh(db, userId);
  return {
    restorable,
    reason: restorable
      ? null
      : "Restore works only on a fresh notebook. Use a new install, or a notebook that still has only the untouched starter pages.",
  };
}

async function beginRestore(
  env: AppEnv,
  userId: string,
  body: { manifest?: unknown; files?: unknown },
) {
  if (!(await notebookIsFresh(env.DB, userId))) {
    throw new HttpError(
      409,
      "Restore works only on a fresh notebook. Use a new install, or a notebook that still has only the untouched starter pages.",
      "notebook_not_fresh",
    );
  }
  const manifest = parseArchive(() => parseManifest(body.manifest));
  if (manifest.formatVersion !== ARCHIVE_VERSION) {
    throw new HttpError(400, "This archive version is not supported", "incompatible_archive");
  }
  const files = parseArchive(() => parseFiles(body.files ?? []));
  if (files.length !== manifest.counts.files) {
    throw new HttpError(400, "File list does not match the manifest", "invalid_archive");
  }
  await expireJobs(env, userId);
  const jobId = crypto.randomUUID();
  const stamp = nowIso();
  await env.DB.prepare(
    `INSERT INTO archive_jobs (id, user_id, status, manifest_json, created_at, updated_at)
     VALUES (?, ?, 'staging', ?, ?, ?)`,
  )
    .bind(jobId, userId, JSON.stringify({ manifest, files }), stamp, stamp)
    .run();
  return { jobId, fresh: true };
}

async function putFolders(env: AppEnv, userId: string, jobId: string, value: unknown): Promise<void> {
  const db = env.DB;
  await requireJob(env, userId, jobId, "staging");
  const folders = parseArchive(() => parseFolders(value));
  const ids = new Set<string>();
  for (const folder of folders) {
    if (ids.has(folder.id)) throw new HttpError(400, "Archive has a duplicate folder id", "invalid_archive");
    ids.add(folder.id);
    if (folder.icon && !isFolderIconId(folder.icon)) {
      throw new HttpError(400, "Unknown folder icon", "invalid_icon");
    }
  }
  if (!folders.length) return;
  const statements: D1PreparedStatement[] = [stagingGuard(db, userId, jobId)];
  for (const group of chunkRows(folders, 8)) {
    const placeholders = group.map(() => "(?, ?, ?, ?, ?, ?, ?, ?)").join(", ");
    const binds: unknown[] = [];
    for (const folder of group) {
      binds.push(
        jobId,
        folder.id,
        folder.parentId,
        folder.name,
        folder.icon,
        folder.sortOrder,
        folder.createdAt,
        folder.updatedAt,
      );
    }
    statements.push(
      db
        .prepare(
          `INSERT OR REPLACE INTO archive_folders
           (job_id, id, parent_id, name, icon, sort_order, created_at, updated_at)
           VALUES ${placeholders}`,
        )
        .bind(...binds),
    );
  }
  statements.push(touchJob(db, jobId), clearStagingGuard(db, jobId));
  await runStagingBatch(env, userId, jobId, statements);
}

async function putPages(env: AppEnv, userId: string, jobId: string, value: unknown): Promise<void> {
  const db = env.DB;
  const job = await requireJob(env, userId, jobId, "staging");
  const packed = JSON.parse(job.manifest_json) as PackedJob;
  if (!Array.isArray(value)) throw new HttpError(400, "pages must be an array", "invalid_archive");
  const origin = packed.manifest.sourceOrigin;
  const rows: unknown[][] = [];
  for (const item of value) {
    const page = parseArchive(() => parsePage(item));
    if (!packed.manifest.snapshot.pages.some((entry) => entry.id === page.id)) {
      throw new HttpError(400, "Page is not listed in the manifest", "invalid_archive");
    }
    const restored = restorePageContent(page, origin);
    const coverUrl = page.coverUrl ? rewriteOrigin(page.coverUrl, origin) : null;
    if (coverUrl && !COVER_URL_PATTERN.test(coverUrl)) {
      throw new HttpError(400, "coverUrl must be null or a same-origin /files/<uuid> path", "invalid_cover");
    }
    rows.push([
      jobId,
      page.id,
      page.folderId,
      restored.title,
      page.icon,
      coverUrl,
      JSON.stringify(restored.content),
      restored.markdown,
      restored.plainText,
      JSON.stringify(extractDocumentLinks(restored.content, restored.markdown)),
      page.createdAt,
      page.updatedAt,
    ]);
  }
  if (!rows.length) return;
  const statements: D1PreparedStatement[] = [stagingGuard(db, userId, jobId)];
  for (const group of chunkRows(rows, 12)) {
    const placeholders = group.map(() => "(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").join(", ");
    statements.push(
      db
        .prepare(
          `INSERT OR REPLACE INTO archive_pages
           (job_id, id, folder_id, title, icon, cover_url, content_json, markdown, plain_text, link_targets, created_at, updated_at)
           VALUES ${placeholders}`,
        )
        .bind(...group.flat()),
    );
  }
  statements.push(touchJob(db, jobId), clearStagingGuard(db, jobId));
  await runStagingBatch(env, userId, jobId, statements);
}

async function putFile(
  request: Request,
  env: AppEnv,
  userId: string,
  jobId: string,
  fileId: string,
): Promise<void> {
  const job = await requireJob(env, userId, jobId, "staging");
  const packed = JSON.parse(job.manifest_json) as PackedJob;
  const meta = packed.files.find((file) => file.id === fileId);
  if (!meta) throw new HttpError(400, "File is not listed in the archive", "invalid_archive");
  const limit = await maxUploadBytes(env);
  if (meta.size > limit) {
    throw new HttpError(413, `File is larger than ${Math.round(limit / 1024)} KB`, "file_too_large");
  }
  const bytes = await readBytes(request, limit);
  if (bytes.byteLength <= 0) throw new HttpError(400, "File is empty", "empty_file");
  if (bytes.byteLength !== meta.size) throw new HttpError(400, "File size does not match the archive", "invalid_archive");
  const digest = await sha256Hex(bytes);
  if (digest !== meta.sha256) throw new HttpError(400, "File checksum does not match the archive", "invalid_archive");
  const contentType = sniffAllowedType(bytes);
  if (!contentType) throw new HttpError(400, "Only PNG, JPEG, GIF, WebP, and PDF uploads are allowed", "unsupported_type");
  const filename = sanitizeFilename(meta.filename || "upload");
  const live = await env.DB.prepare(`SELECT id FROM assets WHERE id = ? AND user_id = ?`)
    .bind(fileId, userId)
    .first<{ id: string }>();
  if (live) throw new HttpError(409, "A live file already uses this id", "file_conflict");
  const backend = await detectStorage(env);
  const wroteR2 = backend === "r2" && !!env.FILES;
  if (wroteR2) {
    await env.FILES!.put(`${userId}/${fileId}`, bytes, { httpMetadata: { contentType } });
  }
  try {
    await runStagingBatch(env, userId, jobId, [
      stagingGuard(env.DB, userId, jobId),
      wroteR2
        ? env.DB.prepare(
            `INSERT OR REPLACE INTO archive_files
             (job_id, id, document_id, filename, content_type, size, sha256, storage, data, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, 'r2', NULL, ?)`,
          ).bind(jobId, fileId, meta.documentId, filename, contentType, bytes.byteLength, digest, meta.createdAt)
        : env.DB.prepare(
            `INSERT OR REPLACE INTO archive_files
             (job_id, id, document_id, filename, content_type, size, sha256, storage, data, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, 'd1', ?, ?)`,
          ).bind(jobId, fileId, meta.documentId, filename, contentType, bytes.byteLength, digest, bytes, meta.createdAt),
      touchJob(env.DB, jobId),
      clearStagingGuard(env.DB, jobId),
    ]);
  } catch (error) {
    if (wroteR2) await deleteOrphanRestoreFile(env, userId, fileId);
    throw error;
  }
}

async function finalizeRestore(env: AppEnv, userId: string, jobId: string) {
  const job = await requireJob(env, userId, jobId);
  if (job.status === "committed") return { ok: true, pages: await countPages(env.DB, userId) };
  if (job.status !== "staging") {
    throw new HttpError(409, "This restore job is no longer active", "restore_inactive");
  }
  const packed = JSON.parse(job.manifest_json) as PackedJob;
  await assertRestoreComplete(env.DB, jobId, packed.manifest);
  const previousR2 = await env.DB.prepare(`SELECT id FROM assets WHERE user_id = ? AND storage = 'r2'`)
    .bind(userId)
    .all<{ id: string }>();
  const snapshot = await readFreshSnapshot(env.DB, userId);
  if (!snapshot) {
    throw new HttpError(409, "The notebook is no longer fresh", "notebook_not_fresh");
  }
  const stamp = nowIso();
  const restoreMs = Date.now();
  const welcomeId = packed.manifest.welcomeId;
  const statements: D1PreparedStatement[] = [
    freshnessGuard(env.DB, userId, jobId, snapshot),
    packed.manifest.sidebarGroups
      ? env.DB.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)")
        .bind(sidebarOrderKey(userId), JSON.stringify({ revision: crypto.randomUUID(), groups: packed.manifest.sidebarGroups }))
      : env.DB.prepare("DELETE FROM meta WHERE key = ?").bind(sidebarOrderKey(userId)),
    env.DB.prepare(
      `DELETE FROM document_links WHERE from_id IN (SELECT id FROM documents WHERE user_id = ?)
         OR to_id IN (SELECT id FROM documents WHERE user_id = ?)`,
    ).bind(userId, userId),
    env.DB.prepare(`DELETE FROM documents WHERE user_id = ?`).bind(userId),
    env.DB.prepare(`UPDATE folders SET parent_id = NULL WHERE user_id = ?`).bind(userId),
    env.DB.prepare(`DELETE FROM folders WHERE user_id = ?`).bind(userId),
    env.DB.prepare(`DELETE FROM assets WHERE user_id = ?`).bind(userId),
    env.DB.prepare(
      `INSERT INTO folders (id, user_id, parent_id, name, icon, sort_order, created_at, updated_at)
       SELECT id, ?, NULL, name, icon, sort_order, created_at, ? FROM archive_folders WHERE job_id = ?`,
    ).bind(userId, stamp, jobId),
    env.DB.prepare(
      `UPDATE folders SET parent_id = (
         SELECT parent_id FROM archive_folders WHERE job_id = ? AND archive_folders.id = folders.id
       ) WHERE user_id = ?`,
    ).bind(jobId, userId),
    env.DB.prepare(
      `INSERT INTO documents (id, user_id, folder_id, title, icon, cover_url, content_json, markdown, plain_text, created_at, updated_at)
       SELECT id, ?, folder_id, title, icon, cover_url, content_json, markdown, plain_text, created_at,
         strftime('%Y-%m-%dT%H:%M:%fZ', (? + DENSE_RANK() OVER (ORDER BY updated_at ASC)) / 1000.0, 'unixepoch')
       FROM archive_pages WHERE job_id = ?`,
    ).bind(userId, restoreMs, jobId),
    env.DB.prepare(
      `INSERT INTO assets (id, user_id, document_id, filename, content_type, size, storage, data, created_at)
       SELECT id, ?, document_id, filename, content_type, size, storage, data, created_at
       FROM archive_files WHERE job_id = ?`,
    ).bind(userId, jobId),
    env.DB.prepare(
      `INSERT INTO document_links (from_id, to_id)
       SELECT p.id, d.id
       FROM archive_pages p
       JOIN json_each(p.link_targets) j
       JOIN documents d ON d.id = j.value AND d.user_id = ?
       WHERE p.job_id = ? AND d.id != p.id`,
    ).bind(userId, jobId),
    env.DB.prepare(`INSERT OR REPLACE INTO meta (key, value) VALUES (?, '1')`).bind(`seeded:${userId}`),
    welcomeId
      ? env.DB.prepare(
          `INSERT OR REPLACE INTO meta (key, value)
           SELECT 'welcome_id', id FROM archive_pages WHERE job_id = ? AND id = ?`,
        ).bind(jobId, welcomeId)
      : env.DB.prepare(`DELETE FROM meta WHERE key = 'welcome_id'`),
    env.DB.prepare(`UPDATE archive_jobs SET status = 'committed', updated_at = ? WHERE id = ? AND status = 'staging'`).bind(
      stamp,
      jobId,
    ),
    env.DB.prepare(`DELETE FROM archive_commit_guard WHERE job_id = ?`).bind(jobId),
  ];
  try {
    await env.DB.batch(statements);
  } catch (error) {
    const current = await env.DB.prepare(`SELECT status FROM archive_jobs WHERE id = ? AND user_id = ?`)
      .bind(jobId, userId)
      .first<{ status: string }>();
    if (current?.status === "committed") return { ok: true, pages: await countPages(env.DB, userId) };
    if (!(await notebookIsFresh(env.DB, userId))) {
      throw new HttpError(409, "The notebook is no longer fresh", "notebook_not_fresh");
    }
    throw error;
  }

  if (!welcomeId) {
    await env.DB.prepare(`DELETE FROM meta WHERE key = 'welcome_id'`).run();
  } else {
    const kept = await env.DB.prepare(`SELECT value FROM meta WHERE key = 'welcome_id'`).first<{ value: string }>();
    if (kept?.value !== welcomeId) {
      await env.DB.prepare(`DELETE FROM meta WHERE key = 'welcome_id'`).run();
    }
  }

  const live = await env.DB.prepare(`SELECT id FROM assets WHERE user_id = ?`).bind(userId).all<{ id: string }>();
  const liveIds = new Set(live.results.map((row) => row.id));
  await deleteR2Keys(
    env,
    previousR2.results.filter((row) => !liveIds.has(row.id)).map((row) => `${userId}/${row.id}`),
  );
  await clearStaging(env.DB, jobId);
  return { ok: true, pages: packed.manifest.counts.pages };
}

async function abortRestore(env: AppEnv, userId: string, jobId: string): Promise<void> {
  const claimed = await env.DB.prepare(
    `UPDATE archive_jobs SET status = 'aborted', updated_at = ? WHERE id = ? AND user_id = ? AND status = 'staging'`,
  )
    .bind(nowIso(), jobId, userId)
    .run();
  if ((claimed.meta.changes ?? 0) === 0) return;
  const files = await env.DB.prepare(`SELECT id, storage FROM archive_files WHERE job_id = ?`)
    .bind(jobId)
    .all<{ id: string; storage: string }>();
  const live = await env.DB.prepare(`SELECT id FROM assets WHERE user_id = ?`).bind(userId).all<{ id: string }>();
  const liveIds = new Set(live.results.map((row) => row.id));
  const keys: string[] = [];
  for (const file of files.results) {
    if (file.storage !== "r2" || liveIds.has(file.id)) continue;
    keys.push(`${userId}/${file.id}`, stageKey(jobId, file.id));
  }
  await deleteR2Keys(env, keys);
  await clearStaging(env.DB, jobId);
}

async function notebookIsFresh(db: D1Database, userId: string): Promise<boolean> {
  return (await readFreshSnapshot(db, userId)) !== null;
}

async function restoreCommitted(db: D1Database, userId: string): Promise<boolean> {
  const row = await db
    .prepare(`SELECT 1 AS n FROM archive_jobs WHERE user_id = ? AND status = 'committed' LIMIT 1`)
    .bind(userId)
    .first<{ n: number }>();
  return Boolean(row);
}

async function readFreshSnapshot(db: D1Database, userId: string): Promise<FreshSnapshot | null> {
  const counts = await db
    .prepare(
      `SELECT
         (SELECT COUNT(*) FROM folders WHERE user_id = ?) AS folders,
         (SELECT COUNT(*) FROM documents WHERE user_id = ?) AS pages,
         (SELECT COUNT(*) FROM assets WHERE user_id = ?) AS files`,
    )
    .bind(userId, userId, userId)
    .first<{ folders: number; pages: number; files: number }>();
  const folders = Number(counts?.folders ?? 0);
  const pages = Number(counts?.pages ?? 0);
  const files = Number(counts?.files ?? 0);
  if (folders === 0 && pages === 0 && files === 0) return { kind: "empty" };
  if (await restoreCommitted(db, userId)) return null;
  if (files !== 0 || folders !== 1 || pages !== starterCatalog().length) return null;
  const folder = await db
    .prepare(`SELECT name FROM folders WHERE user_id = ?`)
    .bind(userId)
    .first<{ name: string }>();
  if (!folder || folder.name !== STARTER_FOLDER_NAME) return null;
  const docs = await db
    .prepare(`SELECT id, title, icon, plain_text, created_at, updated_at FROM documents WHERE user_id = ?`)
    .bind(userId)
    .all<{
      id: string;
      title: string;
      icon: string | null;
      plain_text: string;
      created_at: string;
      updated_at: string;
    }>();
  const byTitle = new Map(docs.results.map((row) => [row.title, row]));
  const matched = starterCatalog().every((page) => {
    const row = byTitle.get(page.title);
    return Boolean(
      row &&
        row.icon === page.icon &&
        stripIds(row.plain_text) === stripIds(page.plainText) &&
        row.created_at === row.updated_at,
    );
  });
  if (!matched) return null;
  return {
    kind: "starter",
    pages: docs.results.map((row) => ({
      id: row.id,
      title: row.title,
      icon: row.icon,
      plainText: row.plain_text,
      updatedAt: row.updated_at,
    })),
  };
}

function freshnessGuard(
  db: D1Database,
  userId: string,
  jobId: string,
  snapshot: FreshSnapshot,
): D1PreparedStatement {
  if (snapshot.kind === "empty") {
    return db
      .prepare(
        `INSERT INTO archive_commit_guard (job_id, ok)
         SELECT ?, CASE WHEN
           EXISTS (SELECT 1 FROM archive_jobs WHERE id = ? AND user_id = ? AND status = 'staging')
           AND (SELECT COUNT(*) FROM folders WHERE user_id = ?) = 0
           AND (SELECT COUNT(*) FROM documents WHERE user_id = ?) = 0
           AND (SELECT COUNT(*) FROM assets WHERE user_id = ?) = 0
         THEN 1 ELSE 0 END`,
      )
      .bind(jobId, jobId, userId, userId, userId, userId);
  }
  const pageChecks = snapshot.pages
    .map(
      () =>
        `(SELECT COUNT(*) FROM documents WHERE user_id = ? AND id = ? AND title = ? AND icon IS ? AND plain_text = ? AND created_at = updated_at AND updated_at = ?) = 1`,
    )
    .join(" AND ");
  const pageBinds = snapshot.pages.flatMap((page) => [
    userId,
    page.id,
    page.title,
    page.icon,
    page.plainText,
    page.updatedAt,
  ]);
  return db
    .prepare(
      `INSERT INTO archive_commit_guard (job_id, ok)
       SELECT ?, CASE WHEN
         EXISTS (SELECT 1 FROM archive_jobs WHERE id = ? AND user_id = ? AND status = 'staging')
         AND NOT EXISTS (SELECT 1 FROM archive_jobs WHERE user_id = ? AND status = 'committed')
         AND (SELECT COUNT(*) FROM folders WHERE user_id = ?) = 1
         AND (SELECT COUNT(*) FROM documents WHERE user_id = ?) = ?
         AND (SELECT COUNT(*) FROM assets WHERE user_id = ?) = 0
         AND EXISTS (SELECT 1 FROM folders WHERE user_id = ? AND name = ?)
         AND ${pageChecks}
       THEN 1 ELSE 0 END`,
    )
    .bind(
      jobId,
      jobId,
      userId,
      userId,
      userId,
      userId,
      snapshot.pages.length,
      userId,
      userId,
      STARTER_FOLDER_NAME,
      ...pageBinds,
    );
}

function stripIds(value: string): string {
  return value.replace(/\/d\/[0-9a-f\s-]+/gi, "/d/");
}

async function expireJobs(env: AppEnv, userId: string): Promise<void> {
  const cutoff = new Date(Date.now() - JOB_TTL_MS).toISOString();
  const stale = await env.DB.prepare(
    `SELECT id FROM archive_jobs WHERE user_id = ? AND status = 'staging' AND updated_at < ?`,
  )
    .bind(userId, cutoff)
    .all<{ id: string }>();
  const active = await env.DB.prepare(`SELECT id FROM archive_jobs WHERE user_id = ? AND status = 'staging'`)
    .bind(userId)
    .all<{ id: string }>();
  const ids = new Set([...stale.results, ...active.results].map((job) => job.id));
  for (const id of ids) await abortRestore(env, userId, id);
}

async function requireJob(env: AppEnv, userId: string, jobId: string, status?: string): Promise<JobRow> {
  const job = await env.DB
    .prepare(`SELECT * FROM archive_jobs WHERE id = ? AND user_id = ?`)
    .bind(jobId, userId)
    .first<JobRow>();
  if (!job) throw new HttpError(404, "Restore job not found", "not_found");
  if (job.status === "staging" && Date.parse(job.updated_at) < Date.now() - JOB_TTL_MS) {
    await abortRestore(env, userId, jobId);
    throw new HttpError(409, "This restore job has expired", "restore_expired");
  }
  if (status && job.status !== status) throw new HttpError(409, "Restore job is not accepting uploads", "restore_inactive");
  return job;
}

async function assertRestoreComplete(db: D1Database, jobId: string, manifest: ArchiveManifest): Promise<void> {
  const counts = await db
    .prepare(
      `SELECT
         (SELECT COUNT(*) FROM archive_folders WHERE job_id = ?) AS folders,
         (SELECT COUNT(*) FROM archive_pages WHERE job_id = ?) AS pages,
         (SELECT COUNT(*) FROM archive_files WHERE job_id = ?) AS files,
         (SELECT COUNT(*) FROM archive_pages p
            WHERE p.job_id = ? AND p.folder_id IS NOT NULL
              AND NOT EXISTS (
                SELECT 1 FROM archive_folders f WHERE f.job_id = p.job_id AND f.id = p.folder_id
              )) AS missing_folders,
         (SELECT COUNT(*) FROM archive_folders f
            WHERE f.job_id = ? AND f.parent_id IS NOT NULL
              AND NOT EXISTS (
                SELECT 1 FROM archive_folders p WHERE p.job_id = f.job_id AND p.id = f.parent_id
              )) AS missing_parents`,
    )
    .bind(jobId, jobId, jobId, jobId, jobId)
    .first<{
      folders: number;
      pages: number;
      files: number;
      missing_folders: number;
      missing_parents: number;
    }>();
  if (Number(counts?.folders ?? 0) !== manifest.counts.folders) {
    throw new HttpError(400, "Restore is missing folders", "incomplete_restore");
  }
  if (Number(counts?.pages ?? 0) !== manifest.counts.pages) {
    throw new HttpError(400, "Restore is missing pages", "incomplete_restore");
  }
  if (Number(counts?.files ?? 0) !== manifest.counts.files) {
    throw new HttpError(400, "Restore is missing files", "incomplete_restore");
  }
  if (Number(counts?.missing_folders ?? 0) > 0) {
    throw new HttpError(400, "A page folder is missing", "invalid_archive");
  }
  if (Number(counts?.missing_parents ?? 0) > 0) {
    throw new HttpError(400, "A folder parent is missing", "invalid_archive");
  }
  const folders = await db
    .prepare(`SELECT id, parent_id FROM archive_folders WHERE job_id = ?`)
    .bind(jobId)
    .all<{ id: string; parent_id: string | null }>();
  if (folderCycle(folders.results.map((row) => ({ id: row.id, parentId: row.parent_id })))) {
    throw new HttpError(400, "Archive folders contain a cycle", "invalid_archive");
  }
}

async function clearStaging(db: D1Database, jobId: string): Promise<void> {
  await db.batch([
    db.prepare(`DELETE FROM archive_folders WHERE job_id = ?`).bind(jobId),
    db.prepare(`DELETE FROM archive_pages WHERE job_id = ?`).bind(jobId),
    db.prepare(`DELETE FROM archive_files WHERE job_id = ?`).bind(jobId),
    db.prepare(`DELETE FROM archive_commit_guard WHERE job_id = ?`).bind(jobId),
  ]);
}

async function countPages(db: D1Database, userId: string): Promise<number> {
  const row = await db.prepare(`SELECT COUNT(*) AS n FROM documents WHERE user_id = ?`).bind(userId).first<{ n: number }>();
  return Number(row?.n ?? 0);
}

async function deleteR2Keys(env: AppEnv, keys: string[]): Promise<void> {
  if (!env.FILES || !keys.length) return;
  for (let i = 0; i < keys.length; i += 1000) {
    try {
      await env.FILES.delete(keys.slice(i, i + 1000));
    } catch {
      // Live restore already committed, or abort still clears staging tables.
    }
  }
}

function touchJob(db: D1Database, jobId: string): D1PreparedStatement {
  return db.prepare(`UPDATE archive_jobs SET updated_at = ? WHERE id = ? AND status = 'staging'`).bind(nowIso(), jobId);
}

function stagingGuard(db: D1Database, userId: string, jobId: string): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO archive_commit_guard (job_id, ok)
       SELECT ?, CASE WHEN EXISTS (
         SELECT 1 FROM archive_jobs WHERE id = ? AND user_id = ? AND status = 'staging'
       ) THEN 1 ELSE 0 END`,
    )
    .bind(stagingGuardId(jobId), jobId, userId);
}

function clearStagingGuard(db: D1Database, jobId: string): D1PreparedStatement {
  return db.prepare(`DELETE FROM archive_commit_guard WHERE job_id = ?`).bind(stagingGuardId(jobId));
}

function stagingGuardId(jobId: string): string {
  return jobId + ":staging";
}

async function runStagingBatch(
  env: AppEnv,
  userId: string,
  jobId: string,
  statements: D1PreparedStatement[],
): Promise<void> {
  try {
    await env.DB.batch(statements);
  } catch (error) {
    const job = await env.DB.prepare(`SELECT status FROM archive_jobs WHERE id = ? AND user_id = ?`)
      .bind(jobId, userId)
      .first<{ status: string }>();
    if (!job || job.status !== "staging") {
      throw new HttpError(409, "Restore job is not accepting uploads", "restore_inactive");
    }
    throw error;
  }
}

async function deleteOrphanRestoreFile(env: AppEnv, userId: string, fileId: string): Promise<void> {
  const live = await env.DB.prepare(`SELECT id FROM assets WHERE id = ? AND user_id = ?`)
    .bind(fileId, userId)
    .first<{ id: string }>();
  if (live) return;
  await deleteR2Keys(env, [`${userId}/${fileId}`]);
}

function stageKey(jobId: string, fileId: string): string {
  return `archive-staging/${jobId}/${fileId}`;
}

function pathId(raw: string): string {
  let id = raw;
  try {
    id = decodeURIComponent(raw);
  } catch {
    throw new HttpError(400, "Invalid id", "invalid_id");
  }
  if (!isUuid(id)) throw new HttpError(400, "Invalid id", "invalid_id");
  return id;
}

function folderCycle(folders: { id: string; parentId: string | null }[]): boolean {
  const parent = new Map(folders.map((folder) => [folder.id, folder.parentId]));
  for (const folder of folders) {
    const seen = new Set<string>();
    let current: string | null = folder.id;
    while (current) {
      if (seen.has(current)) return true;
      seen.add(current);
      current = parent.get(current) ?? null;
    }
  }
  return false;
}

function restorePageContent(page: { title: string; content: unknown[]; markdown: string }, origin: string) {
  const markdownInput = rewriteOrigin(page.markdown, origin);
  const source = page.content.length === 0 && markdownInput.trim()
    ? markdownToBlocks(markdownInput)
    : page.content;
  const content = sanitizeBlocks(neutralizeArchiveUrls(rewriteUnknown(source, origin)));
  const markdown = blocksToMarkdown(content);
  if (markdown.length > 500_000) throw new HttpError(400, "markdown must be at most 500000 characters", "markdown_too_long");
  const plain = blocksToPlainText(content) || markdown;
  if (plain.length > 500_000) throw new HttpError(400, "plainText must be at most 500000 characters", "plain_text_too_long");
  return {
    title: page.title.trim() || "Untitled",
    content,
    markdown,
    plainText: plain,
  };
}

function assertArchiveMutationOrigin(request: Request): void {
  if (request.method === "GET" || request.method === "HEAD" || request.method === "OPTIONS") return;
  const originHeader = request.headers.get("Origin");
  if (!originHeader) return;
  try {
    const incoming = new URL(originHeader);
    const target = new URL(request.url);
    // The Vite dev proxy rewrites Host, so loopback origins differ by port in development.
    const loopback = (url: URL) => url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if (loopback(incoming) && loopback(target)) return;
    if (incoming.origin !== target.origin) {
      throw new HttpError(403, "Wrong origin", "wrong_origin");
    }
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(403, "Wrong origin", "wrong_origin");
  }
}

function parseArchive<T>(fn: () => T): T {
  try {
    return fn();
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(400, error instanceof Error ? error.message : "Invalid archive", "invalid_archive");
  }
}

function chunkRows<T>(items: T[], columns: number): T[][] {
  const size = Math.max(1, Math.floor(D1_BIND_LIMIT / columns));
  const groups: T[][] = [];
  for (let i = 0; i < items.length; i += size) groups.push(items.slice(i, i + size));
  return groups;
}
