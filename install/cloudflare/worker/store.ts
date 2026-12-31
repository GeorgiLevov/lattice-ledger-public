import { deleteAssetsForDocument } from "./assets";
import { sectionRange } from "../src/sections";
import { sha256Hex } from "./crypto";
import { HttpError, nextRevision, nowIso } from "./http";
import { sidebarOrderKey } from "./sidebar";
import {
  blocksToMarkdown,
  blocksToPlainText,
  extractDocumentLinks,
  markdownNeedsRichRepair,
  markdownToBlocks,
  parseContentJson,
  sanitizeBlocks,
} from "./markdown";
import { isFolderIconId } from "./folderIcons";
import type { AppEnv, Block, DocumentRow, DocumentSummary, FolderRow } from "./types";

const MAX_TITLE_LENGTH = 500;
const MAX_ICON_LENGTH = 64;
const MAX_MARKDOWN_LENGTH = 500_000;
const MAX_PLAIN_TEXT_LENGTH = 500_000;
const MAX_CONTENT_JSON_LENGTH = 1_000_000;
const LIST_DOCUMENTS_LIMIT = 500;
const COVER_URL_PATTERN =
  /^\/files\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function listFolders(db: D1Database, userId: string): Promise<FolderRow[]> {
  const result = await db
    .prepare(`SELECT * FROM folders WHERE user_id = ? ORDER BY sort_order ASC, name ASC, id ASC`)
    .bind(userId)
    .all<FolderRow>();
  return result.results;
}

export async function createFolder(
  db: D1Database,
  userId: string,
  input: { name?: string; parentId?: string | null; icon?: string | null },
): Promise<FolderRow> {
  const name = (input.name || "Untitled folder").trim() || "Untitled folder";
  if (input.parentId) await requireFolder(db, userId, input.parentId);
  const icon = normalizeFolderIcon(input.icon);
  const stamp = nowIso();
  const folder: FolderRow = {
    id: crypto.randomUUID(),
    user_id: userId,
    parent_id: input.parentId || null,
    name,
    icon,
    sort_order: 0,
    created_at: stamp,
    updated_at: stamp,
  };
  await db
    .prepare(
      `INSERT INTO folders (id, user_id, parent_id, name, icon, sort_order, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(folder.id, userId, folder.parent_id, folder.name, folder.icon, folder.sort_order, stamp, stamp)
    .run();
  return folder;
}

export async function updateFolder(
  db: D1Database,
  userId: string,
  id: string,
  input: { name?: string; parentId?: string | null; icon?: string | null },
): Promise<FolderRow> {
  const folder = await requireFolder(db, userId, id);
  if (input.parentId) {
    if (input.parentId === id) throw new HttpError(400, "A folder cannot contain itself", "invalid_parent");
    await requireFolder(db, userId, input.parentId);
    if (await isDescendant(db, userId, input.parentId, id)) {
      throw new HttpError(400, "A folder cannot move into one of its children", "invalid_parent");
    }
  }
  const name = input.name !== undefined ? input.name.trim() || folder.name : folder.name;
  const parentId = input.parentId !== undefined ? input.parentId : folder.parent_id;
  const icon = input.icon !== undefined ? normalizeFolderIcon(input.icon) : folder.icon;
  const stamp = nowIso();
  await db
    .prepare(`UPDATE folders SET name = ?, parent_id = ?, icon = ?, updated_at = ? WHERE id = ? AND user_id = ?`)
    .bind(name, parentId, icon, stamp, id, userId)
    .run();
  return { ...folder, name, parent_id: parentId, icon, updated_at: stamp };
}

export async function deleteFolder(db: D1Database, userId: string, id: string): Promise<void> {
  await requireFolder(db, userId, id);
  await db.prepare(`UPDATE documents SET folder_id = NULL WHERE folder_id = ? AND user_id = ?`).bind(id, userId).run();
  await db.prepare(`UPDATE folders SET parent_id = NULL WHERE parent_id = ? AND user_id = ?`).bind(id, userId).run();
  await db.prepare(`DELETE FROM folders WHERE id = ? AND user_id = ?`).bind(id, userId).run();
}

type PageOptions = { folderId?: string | null; query?: string; cursor?: string | null };

function pageCursor(scope: string, last: DocumentSummary) {
  return JSON.stringify([scope, last.updatedAt, last.id]);
}

function parseCursor(cursor: string, scope: string): [string, string] {
  const invalid = new HttpError(400, "Invalid page cursor", "invalid_cursor");
  if (cursor.length > 4096) throw invalid;
  let tuple: unknown;
  try {
    tuple = JSON.parse(cursor);
  } catch {
    throw invalid;
  }
  if (!Array.isArray(tuple) || tuple.length !== 3 || tuple[0] !== scope ||
      typeof tuple[1] !== "string" || tuple[1].length > 40 ||
      typeof tuple[2] !== "string" || tuple[2].length > 80) throw invalid;
  return [tuple[1], tuple[2]];
}

function pageScope(userId: string, folderId: string | null | undefined, query: string) {
  return JSON.stringify([userId, folderId === undefined ? "*" : folderId, query]);
}

export async function documentPage(db: D1Database, userId: string, options: PageOptions = {}) {
  const { folderId, cursor } = options;
  const query = options.query?.trim().toLowerCase() ?? "";
  const limit = query ? 50 : LIST_DOCUMENTS_LIMIT;
  const scope = pageScope(userId, folderId, query);
  const clauses = ["d.user_id = ?"];
  const params: (string | null)[] = [userId];
  if (folderId !== undefined) {
    clauses.push("d.folder_id IS ?");
    params.push(folderId);
  }
  if (cursor != null) {
    clauses.push("(d.updated_at, d.id) < (?, ?)");
    params.push(...parseCursor(cursor, scope));
  }

  async function read(fullText: string | null) {
    const join = fullText ? "JOIN documents_fts ON d.rowid = documents_fts.rowid" : "";
    const filter = fullText ? "AND documents_fts MATCH ?" :
      query ? "AND (lower(d.title) LIKE ? ESCAPE '\\' OR lower(d.plain_text) LIKE ? ESCAPE '\\')" : "";
    const pattern = `%${escapeLike(query)}%`;
    const searchParams = fullText ? [fullText] : query ? [pattern, pattern] : [];
    const rows = await db.prepare(
      `SELECT d.id, d.folder_id, d.title, d.icon, d.created_at, d.updated_at
       FROM documents d ${join}
       WHERE ${clauses.join(" AND ")} ${filter}
       ORDER BY d.updated_at DESC, d.id DESC LIMIT ?`,
    ).bind(...params, ...searchParams, limit + 1).all<Parameters<typeof toSummary>[0]>();
    const documents = rows.results.slice(0, limit).map(toSummary);
    const nextCursor = rows.results.length > limit ? pageCursor(scope, documents[limit - 1]) : undefined;
    return { documents, nextCursor };
  }

  const fullText = toFtsQuery(query);
  if (fullText) {
    try {
      return await read(fullText);
    } catch {
      // Keep search available on databases without the FTS migration.
    }
  }
  return read(null);
}

export async function listDocuments(db: D1Database, userId: string, folderId?: string | null) {
  return (await documentPage(db, userId, { folderId })).documents;
}

export async function searchDocuments(db: D1Database, userId: string, query: string) {
  return (await documentPage(db, userId, { query })).documents;
}

export async function getDocument(db: D1Database, userId: string, id: string) {
  const row = await repairRichMarkdown(db, await requireDocument(db, userId, id));
  const [links, backlinks] = await Promise.all([
    db
      .prepare(
        `SELECT d.id, d.title, d.icon
         FROM document_links l
         JOIN documents d ON d.id = l.to_id
         JOIN documents src ON src.id = l.from_id
         WHERE l.from_id = ? AND src.user_id = ? AND d.user_id = ?`,
      )
      .bind(id, userId, userId)
      .all<{ id: string; title: string; icon: string | null }>(),
    db
      .prepare(
        `SELECT d.id, d.title, d.icon
         FROM document_links l
         JOIN documents d ON d.id = l.from_id
         JOIN documents dest ON dest.id = l.to_id
         WHERE l.to_id = ? AND dest.user_id = ? AND d.user_id = ?`,
      )
      .bind(id, userId, userId)
      .all<{ id: string; title: string; icon: string | null }>(),
  ]);
  return {
    ...serializeDocument(row),
    links: links.results,
    backlinks: backlinks.results,
  };
}

export async function createDocument(
  db: D1Database,
  userId: string,
  input: {
    title?: string;
    icon?: string | null;
    coverUrl?: string | null;
    folderId?: string | null;
    content?: Block[];
    markdown?: string;
  },
) {
  const folderId = normalizeFolderId(input.folderId);
  if (folderId) await requireFolder(db, userId, folderId);
  const content = input.content !== undefined ? assertBlocks(sanitizeBlocks(input.content)) : undefined;
  const markdownInput = input.markdown !== undefined ? assertMarkdown(input.markdown) : undefined;
  const blocks = normalizeBlocks(content, markdownInput);
  const markdown = capMarkdown(blocksToMarkdown(blocks));
  const stamp = nowIso();
  const id = crypto.randomUUID();
  const title = normalizeTitle(input.title, "Untitled");
  const icon = normalizeIcon(input.icon);
  const coverUrl = normalizeCoverUrl(input.coverUrl);
  const contentJson = capContentJson(JSON.stringify(blocks));
  const plainText = capPlainText(blocksToPlainText(blocks) || markdown);
  await db
    .prepare(
      `INSERT INTO documents (id, user_id, folder_id, title, icon, cover_url, content_json, markdown, plain_text, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(id, userId, folderId ?? null, title, icon, coverUrl, contentJson, markdown, plainText, stamp, stamp)
    .run();
  await syncLinks(db, userId, id, blocks, markdown, stamp);
  return getDocument(db, userId, id);
}

export async function updateDocument(
  db: D1Database,
  userId: string,
  id: string,
  input: {
    title?: string;
    icon?: string | null;
    coverUrl?: string | null;
    folderId?: string | null;
    content?: Block[];
    markdown?: string;
    plainText?: string;
    expectedUpdatedAt?: string;
    force?: boolean;
  },
) {
  const current = await requireDocument(db, userId, id);
  assertExpectedUpdatedAt(input.expectedUpdatedAt, current.updated_at, input.force === true);
  const folderIdInput = normalizeFolderId(input.folderId);
  if (folderIdInput) await requireFolder(db, userId, folderIdInput);

  // Markdown-only writes are converted on the server into rich blocks so callouts,
  // columns, and toggles survive. Unchanged markdown keeps the stored blocks.
  const content = input.content !== undefined ? assertBlocks(sanitizeBlocks(input.content)) : undefined;
  const markdownInput = input.markdown !== undefined ? assertMarkdown(input.markdown) : undefined;
  const existingBlocks = parseContentJson(current.content_json);
  const blocks =
    content !== undefined
      ? content
      : markdownInput !== undefined
        ? markdownInput === current.markdown
          ? existingBlocks
          : markdownToBlocks(markdownInput)
        : existingBlocks;
  // Editor autosave sends BlockNote's lossy markdown, which drops callout,
  // toggle, and column fences. Canonical markdown is always derived from blocks.
  const markdown = capMarkdown(
    content !== undefined || markdownInput !== undefined ? blocksToMarkdown(blocks) : current.markdown,
  );
  const title = input.title !== undefined ? normalizeTitle(input.title, "Untitled") : current.title;
  const icon = input.icon !== undefined ? normalizeIcon(input.icon) : current.icon;
  const coverUrl = input.coverUrl !== undefined ? normalizeCoverUrl(input.coverUrl) : current.cover_url;
  const folderId = folderIdInput !== undefined ? folderIdInput : current.folder_id;
  const plainText = capPlainText(
    content !== undefined
      ? blocksToPlainText(blocks) || markdown
      : input.plainText !== undefined && input.plainText !== ""
        ? assertPlainText(input.plainText)
        : blocksToPlainText(blocks) || markdown,
  );
  const contentJson = capContentJson(JSON.stringify(blocks));
  const stamp = nextRevision(current.updated_at);
  const cas = input.force !== true;
  const update = cas
    ? db
        .prepare(
          `UPDATE documents
           SET title = ?, icon = ?, cover_url = ?, folder_id = ?, content_json = ?, markdown = ?, plain_text = ?, updated_at = ?
           WHERE id = ? AND user_id = ? AND updated_at = ?`,
        )
        .bind(
          title,
          icon,
          coverUrl,
          folderId,
          contentJson,
          markdown,
          plainText,
          stamp,
          id,
          userId,
          current.updated_at,
        )
    : db
        .prepare(
          `UPDATE documents
           SET title = ?, icon = ?, cover_url = ?, folder_id = ?, content_json = ?, markdown = ?, plain_text = ?, updated_at = ?
           WHERE id = ? AND user_id = ?`,
        )
        .bind(title, icon, coverUrl, folderId, contentJson, markdown, plainText, stamp, id, userId);
  const result = await update.run();
  if (cas && result.meta.changes === 0) {
    throw new HttpError(409, "Document was updated elsewhere", "conflict");
  }
  await syncLinks(db, userId, id, blocks, markdown, stamp);
  return getDocument(db, userId, id);
}

type Extraction = {
  operationId: string;
  headingId: string;
  expectedUpdatedAt: string;
  folderId: string | null;
  title: string;
};

function projectPage(blocks: Block[]) {
  const content = capContentJson(JSON.stringify(blocks));
  const markdown = capMarkdown(blocksToMarkdown(blocks));
  const plainText = capPlainText(blocksToPlainText(blocks) || markdown);
  const links = JSON.stringify(extractDocumentLinks(blocks, markdown));
  return { content, markdown, plainText, links };
}

export async function extractSection(db: D1Database, userId: string, id: string, input: Extraction) {
  const { operationId, headingId, expectedUpdatedAt, folderId, title } = input;
  const key = `extract:${userId}:${operationId}`;
  const signature = await sha256Hex(JSON.stringify([id, headingId, expectedUpdatedAt, folderId, title]));
  const readResult = async (destinationId: string) => {
    const [source, destination] = await Promise.all([
      getDocument(db, userId, id), getDocument(db, userId, destinationId),
    ]);
    return { source, destination };
  };

  async function replay() {
    const receipt = await db.prepare("SELECT value FROM meta WHERE key = ?").bind(key).first<{ value: string }>();
    if (!receipt) return null;
    const [savedSignature, savedId] = receipt.value.split(":");
    if (savedSignature !== signature) throw new HttpError(409, "This extraction already completed with different settings.", "conflict");
    return readResult(savedId);
  }

  const current = await requireDocument(db, userId, id);
  const previous = await replay();
  if (previous) return previous;
  assertExpectedUpdatedAt(expectedUpdatedAt, current.updated_at, false);
  if (folderId) await requireFolder(db, userId, folderId);

  const content: Block[] = JSON.parse(current.content_json);
  const range = sectionRange(content, headingId);
  if (!range) throw new HttpError(409, "The heading is unavailable. Reopen the page and try again.", "conflict");
  const destinationId = crypto.randomUUID();
  const replacement: Block = {
    id: headingId, type: "paragraph", props: {}, children: [],
    content: [{ type: "pageLink", props: { documentId: destinationId, title, labelMode: "auto" } }],
  };
  // The range points into this fresh private parse, including for nested headings.
  const section = (range.siblings as Block[]).splice(range.start, range.end - range.start, replacement);
  const source = projectPage(content);
  const destination = projectPage(section);
  const files = new Set<string>();
  for (const match of destination.content.matchAll(/"(?:url|href)":"\/files\/([a-f0-9-]{36})/gi)) files.add(match[1]);
  const fileIds = JSON.stringify([...files]);
  const stamp = nextRevision(expectedUpdatedAt);
  const receipt = `${signature}:${destinationId}`;
  // Each attempt has its own random destination. Only the batch that acquires
  // this exact receipt may mutate documents, even if two clients race a retry.
  const acquired = "EXISTS (SELECT 1 FROM meta WHERE key = ? AND value = ?)";
  const addLinks = (from: string, links: string) => db.prepare(
    `INSERT INTO document_links (from_id, to_id)
     SELECT ?, d.id FROM documents d JOIN json_each(?) j ON d.id = j.value
     WHERE d.user_id = ? AND d.id != ? AND ${acquired}`,
  ).bind(from, links, userId, from, key, receipt);

  const [claim] = await db.batch([
    db.prepare(
      `INSERT OR IGNORE INTO meta (key, value)
       SELECT ?, ? FROM documents
       WHERE id = ? AND user_id = ? AND updated_at = ? AND content_json = ?
         AND (? IS NULL OR EXISTS (SELECT 1 FROM folders WHERE id = ? AND user_id = ?))
         AND (SELECT count(*) FROM assets WHERE user_id = ? AND id IN (SELECT value FROM json_each(?))) = ?`,
    ).bind(key, receipt, id, userId, expectedUpdatedAt, current.content_json, folderId, folderId, userId, userId, fileIds, files.size),
    db.prepare(
      `INSERT INTO documents (id, user_id, folder_id, title, content_json, markdown, plain_text, created_at, updated_at)
       SELECT ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE ${acquired}`,
    ).bind(destinationId, userId, folderId, title, destination.content, destination.markdown, destination.plainText, stamp, stamp, key, receipt),
    db.prepare(
      `UPDATE documents SET content_json = ?, markdown = ?, plain_text = ?, updated_at = ?
       WHERE id = ? AND user_id = ? AND ${acquired}`,
    ).bind(source.content, source.markdown, source.plainText, stamp, id, userId, key, receipt),
    db.prepare(`DELETE FROM document_links WHERE from_id = ? AND ${acquired}`).bind(id, key, receipt),
    addLinks(id, source.links),
    addLinks(destinationId, destination.links),
  ]);
  if (claim.meta.changes === 0) {
    const result = await replay();
    if (result) return result;
    throw new HttpError(409, "The page, folder or an attachment changed. Reopen the page before extracting.", "conflict");
  }
  return readResult(destinationId);
}

export async function deleteDocument(env: AppEnv, userId: string, id: string): Promise<void> {
  await requireDocument(env.DB, userId, id);
  await env.DB.prepare(`DELETE FROM documents WHERE id = ? AND user_id = ?`).bind(id, userId).run();
  await deleteAssetsForDocument(env, userId, id);
}

export async function workspaceSnapshot(db: D1Database, userId: string) {
  const [folders, { documents, nextCursor }, meta] = await Promise.all([
    listFolders(db, userId),
    documentPage(db, userId),
    db.prepare(`SELECT key, value FROM meta WHERE key IN ('welcome_id', ?)`)
      .bind(sidebarOrderKey(userId)).all<{ key: string; value: string }>(),
  ]);
  const metadata = new Map(meta.results.map(row => [row.key, row.value]));
  const sidebarOrder = metadata.get(sidebarOrderKey(userId));
  let folderCursors: Record<string, string> | undefined;
  if (nextCursor) {
    const last = documents[documents.length - 1];
    const remaining = await db.prepare(
      "SELECT DISTINCT folder_id FROM documents WHERE user_id = ? AND (updated_at, id) < (?, ?)",
    ).bind(userId, last.updatedAt, last.id).all<{ folder_id: string | null }>();
    folderCursors = Object.fromEntries(remaining.results.map(({ folder_id }) => [
      folder_id ?? "root", pageCursor(pageScope(userId, folder_id, ""), last),
    ]));
  }
  return {
    folders: folders.map(serializeFolder),
    documents,
    nextCursor,
    folderCursors,
    welcomeId: metadata.get("welcome_id") || documents[0]?.id || null,
    sidebarOrder: sidebarOrder ? JSON.parse(sidebarOrder) : undefined,
  };
}

export function serializeFolder(folder: FolderRow) {
  return {
    id: folder.id,
    parentId: folder.parent_id,
    name: folder.name,
    icon: folder.icon,
    sortOrder: folder.sort_order,
    createdAt: folder.created_at,
    updatedAt: folder.updated_at,
  };
}

function serializeDocument(row: DocumentRow) {
  return {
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
  };
}

function toSummary(row: {
  id: string;
  folder_id: string | null;
  title: string;
  icon: string | null;
  created_at: string;
  updated_at: string;
}): DocumentSummary {
  return {
    id: row.id,
    folderId: row.folder_id,
    title: row.title,
    icon: row.icon,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function normalizeBlocks(content: Block[] | undefined, markdown?: string): Block[] {
  // An explicit empty array is allowed. Missing content is not treated as empty.
  if (content !== undefined) return content;
  if (markdown && markdown.trim()) return markdownToBlocks(markdown);
  return markdownToBlocks("");
}

function escapeLike(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/%/g, "\\%").replace(/_/g, "\\_");
}

function toFtsQuery(value: string): string | null {
  const tokens = value
    .split(/\s+/)
    .map((token) => token.replace(/["'*]/g, "").trim())
    .filter(Boolean)
    .slice(0, 8);
  if (!tokens.length) return null;
  // Quoted prefix queries keep exact-word hits and also match typeahead stems
  // such as "Welc" → "Welcome".
  return tokens.map((token) => `"${token}"*`).join(" ");
}

function assertBlocks(value: unknown): Block[] {
  if (!Array.isArray(value)) {
    throw new HttpError(400, "content must be an array of blocks", "invalid_content");
  }
  value.forEach((block, index) => assertBlock(block, String(index)));
  const encoded = JSON.stringify(value);
  if (encoded.length > MAX_CONTENT_JSON_LENGTH) {
    throw new HttpError(400, "content is too large", "content_too_large");
  }
  return sanitizeBlocks(value);
}

function assertBlock(value: unknown, path: string): void {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new HttpError(400, `content block ${path} must be an object`, "invalid_content");
  }
  const block = value as { type?: unknown; children?: unknown };
  if (typeof block.type !== "string" || !block.type.trim()) {
    throw new HttpError(400, `content block ${path} must have a string type`, "invalid_content");
  }
  if (block.children !== undefined) {
    if (!Array.isArray(block.children)) {
      throw new HttpError(400, `content block ${path} children must be an array`, "invalid_content");
    }
    block.children.forEach((child, index) => assertBlock(child, `${path}.${index}`));
  }
}

function normalizeTitle(value: unknown, fallback: string): string {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== "string") throw new HttpError(400, "title must be a string", "invalid_title");
  if (value.length > MAX_TITLE_LENGTH) {
    throw new HttpError(400, `title must be at most ${MAX_TITLE_LENGTH} characters`, "title_too_long");
  }
  return value.trim() || fallback;
}

function normalizeIcon(value: unknown): string | null {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string") throw new HttpError(400, "icon must be a string or null", "invalid_icon");
  if (value.length > MAX_ICON_LENGTH) {
    throw new HttpError(400, `icon must be at most ${MAX_ICON_LENGTH} characters`, "icon_too_long");
  }
  return value;
}

function normalizeCoverUrl(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string" || !COVER_URL_PATTERN.test(value)) {
    throw new HttpError(400, "coverUrl must be null or a same-origin /files/<uuid> path", "invalid_cover");
  }
  return value;
}

function normalizeFolderId(value: unknown): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || value === "") return null;
  if (typeof value !== "string") {
    throw new HttpError(400, "folderId must be a string or null", "invalid_folder");
  }
  return value;
}

function assertMarkdown(value: unknown): string {
  if (typeof value !== "string") throw new HttpError(400, "markdown must be a string", "invalid_markdown");
  return capMarkdown(value);
}

function assertPlainText(value: unknown): string {
  if (typeof value !== "string") throw new HttpError(400, "plainText must be a string", "invalid_plain_text");
  return capPlainText(value);
}

function capMarkdown(value: string): string {
  if (value.length > MAX_MARKDOWN_LENGTH) {
    throw new HttpError(400, `markdown must be at most ${MAX_MARKDOWN_LENGTH} characters`, "markdown_too_long");
  }
  return value;
}

function capPlainText(value: string): string {
  if (value.length > MAX_PLAIN_TEXT_LENGTH) {
    throw new HttpError(400, `plainText must be at most ${MAX_PLAIN_TEXT_LENGTH} characters`, "plain_text_too_long");
  }
  return value;
}

function capContentJson(value: string): string {
  if (value.length > MAX_CONTENT_JSON_LENGTH) {
    throw new HttpError(400, "content is too large", "content_too_large");
  }
  return value;
}

function assertExpectedUpdatedAt(expected: unknown, current: string, force: boolean): void {
  if (force) return;
  if (expected === undefined) {
    throw new HttpError(409, "expectedUpdatedAt is required unless force is true", "conflict");
  }
  if (typeof expected !== "string") {
    throw new HttpError(400, "expectedUpdatedAt must be a string", "invalid_expected_updated_at");
  }
  if (expected !== current) {
    throw new HttpError(409, "Document was updated elsewhere", "conflict");
  }
}

function normalizeFolderIcon(icon: string | null | undefined): string | null {
  if (icon == null || icon === "") return null;
  if (!isFolderIconId(icon)) throw new HttpError(400, "Unknown folder icon", "invalid_icon");
  return icon;
}

async function requireFolder(db: D1Database, userId: string, id: string): Promise<FolderRow> {
  const folder = await db
    .prepare(`SELECT * FROM folders WHERE id = ? AND user_id = ?`)
    .bind(id, userId)
    .first<FolderRow>();
  if (!folder) throw new HttpError(404, "Folder not found", "not_found");
  return folder;
}

async function requireDocument(db: D1Database, userId: string, id: string): Promise<DocumentRow> {
  const document = await db
    .prepare(`SELECT * FROM documents WHERE id = ? AND user_id = ?`)
    .bind(id, userId)
    .first<DocumentRow>();
  if (!document) throw new HttpError(404, "Document not found", "not_found");
  return document;
}

async function repairRichMarkdown(db: D1Database, row: DocumentRow): Promise<DocumentRow> {
  const blocks = parseContentJson(row.content_json);
  if (!markdownNeedsRichRepair(blocks, row.markdown)) return row;
  const markdown = capMarkdown(blocksToMarkdown(blocks));
  const plainText = capPlainText(blocksToPlainText(blocks) || markdown);
  await db
    .prepare(`UPDATE documents SET markdown = ?, plain_text = ? WHERE id = ? AND user_id = ?`)
    .bind(markdown, plainText, row.id, row.user_id)
    .run();
  return { ...row, markdown, plain_text: plainText };
}

async function isDescendant(db: D1Database, userId: string, maybeChild: string, ancestor: string): Promise<boolean> {
  let current: string | null = maybeChild;
  const seen = new Set<string>();
  while (current) {
    if (current === ancestor) return true;
    if (seen.has(current)) return false;
    seen.add(current);
    const folderId: string = current;
    const row = await db
      .prepare(`SELECT parent_id FROM folders WHERE id = ? AND user_id = ?`)
      .bind(folderId, userId)
      .first<{ parent_id: string | null }>();
    current = row?.parent_id || null;
  }
  return false;
}

async function syncLinks(
  db: D1Database, userId: string, fromId: string, blocks: Block[], markdown: string, revision: string,
) {
  const targets = JSON.stringify(extractDocumentLinks(blocks, markdown));
  const current = "EXISTS (SELECT 1 FROM documents WHERE id = ? AND user_id = ? AND updated_at = ?)";
  await db.batch([
    db.prepare(`DELETE FROM document_links WHERE from_id = ? AND ${current}`)
      .bind(fromId, fromId, userId, revision),
    db.prepare(
      `INSERT INTO document_links (from_id, to_id)
       SELECT ?, d.id FROM documents d JOIN json_each(?) j ON d.id = j.value
       WHERE d.user_id = ? AND d.id != ? AND ${current}`,
    ).bind(fromId, targets, userId, fromId, fromId, userId, revision),
  ]);
}
