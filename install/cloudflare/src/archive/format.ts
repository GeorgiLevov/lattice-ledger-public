import { sha256Hex, textOf, utf8 } from "./bytes";
import { assertSafePath, readStoredZip, writeStoredZipParts, type ZipEntry } from "./zip";
import { isFolderIconId } from "../../worker/folderIcons";

export const ARCHIVE_FORMAT = "lattice-ledger-notebook";
export const ARCHIVE_VERSION = 1;
export const PAGE_CHUNK = 20;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const FILE_PATH_RE = /^\/files\/[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_TITLE = 500;
const MAX_ICON = 64;
const MAX_FOLDER = 200;
const MAX_MARKDOWN = 500_000;
const MAX_CONTENT = 1_000_000;
const MAX_PAGES = 10_000;
const MAX_FOLDERS = 5_000;
const MAX_FILES = 5_000;
const MAX_BLOCK_DEPTH = 100;
const MAX_BLOCKS_PER_PAGE = 20_000;
export const ARCHIVE_JSON_BODY_BYTES = 3_000_000;
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
const URL_FIELDS = new Set(["href", "url", "src", "coverUrl"]);
const SAFE_URL_SCHEMES = new Set(["http", "https", "mailto", "tel"]);

export type ArchiveFolder = {
  id: string;
  parentId: string | null;
  name: string;
  icon: string | null;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
};

export type ArchivePage = {
  id: string;
  folderId: string | null;
  title: string;
  icon: string | null;
  coverUrl: string | null;
  content: unknown[];
  markdown: string;
  plainText: string;
  createdAt: string;
  updatedAt: string;
};

export type ArchiveFile = {
  id: string;
  documentId: string | null;
  filename: string;
  contentType: string;
  size: number;
  sha256: string;
  createdAt: string;
};

export type ManifestEntry = { path: string; size: number; sha256: string };

export type ArchiveManifest = {
  format: typeof ARCHIVE_FORMAT;
  formatVersion: number;
  appRelease: string;
  exportedAt: string;
  sourceOrigin: string;
  welcomeId: string | null;
  sidebarGroups?: Record<string, string[]>;
  counts: { folders: number; pages: number; files: number; bytes: number };
  snapshot: {
    folders: { id: string; updatedAt: string }[];
    pages: { id: string; updatedAt: string }[];
    files: { id: string; size: number }[];
  };
  entries: ManifestEntry[];
};

export type ArchiveContents = {
  manifest: ArchiveManifest;
  folders: ArchiveFolder[];
  pages: ArchivePage[];
  files: { meta: ArchiveFile; data: Uint8Array }[];
};

export type DryRun = {
  ok: boolean;
  errors: string[];
  warnings: string[];
  counts: ArchiveManifest["counts"];
  storageBytes: number;
};

export function isUuid(value: string): boolean {
  return UUID_RE.test(value);
}

export function pagePath(id: string): string {
  return `pages/${id}.json`;
}

export function filePath(id: string): string {
  return `files/${id}`;
}

export function rewriteOrigin(value: string, origin: string): string {
  if (!origin) return value;
  return value.split(origin + "/d/").join("/d/").split(origin + "/files/").join("/files/");
}

export function rewriteUnknown(value: unknown, origin: string): unknown {
  if (Array.isArray(value)) return value.map((item) => rewriteUnknown(item, origin));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      out[key] = URL_FIELDS.has(key) && typeof item === "string" ? rewriteOrigin(item, origin) : rewriteUnknown(item, origin);
    }
    return out;
  }
  return value;
}

export function isSafeArchiveUrl(value: string): boolean {
  let trimmed = "";
  for (const char of value.trim()) {
    if (char.charCodeAt(0) >= 32 && char.charCodeAt(0) !== 127) trimmed += char;
  }
  if (!trimmed) return true;
  if (trimmed.startsWith("//")) return false;
  const scheme = /^([a-zA-Z][a-zA-Z\d+.-]*):/.exec(trimmed);
  if (!scheme) return true;
  return SAFE_URL_SCHEMES.has(scheme[1]!.toLowerCase());
}

export function neutralizeArchiveUrls(value: unknown): unknown {
  if (Array.isArray(value)) {
    const out: unknown[] = [];
    for (const item of value) {
      if (isRecord(item) && item.type === "link" && typeof item.href === "string" && !isSafeArchiveUrl(item.href)) {
        const inner = neutralizeArchiveUrls(item.content);
        if (Array.isArray(inner)) out.push(...inner);
        else if (inner != null && inner !== "") out.push(inner);
        continue;
      }
      out.push(neutralizeArchiveUrls(item));
    }
    return out;
  }
  if (isRecord(value)) {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      out[key] = URL_FIELDS.has(key) && typeof item === "string" && !isSafeArchiveUrl(item)
        ? ""
        : neutralizeArchiveUrls(item);
    }
    return out;
  }
  return value;
}

export function pageHasUnsafeUrl(page: ArchivePage): boolean {
  if (contentHasUnsafeUrl(page.content) || markdownHasUnsafeUrl(page.markdown)) return true;
  return Boolean(page.coverUrl && !isSafeArchiveUrl(page.coverUrl));
}

export async function buildArchive(input: {
  sidebarGroups?: ArchiveManifest["sidebarGroups"];
  appRelease: string;
  sourceOrigin: string;
  welcomeId?: string | null;
  folders: ArchiveFolder[];
  pages: ArchivePage[];
  files: { meta: Omit<ArchiveFile, "sha256">; data: Uint8Array }[];
}): Promise<Uint8Array> {
  return concatZip(await buildArchiveParts(input));
}

export async function buildArchiveParts(input: {
  sidebarGroups?: ArchiveManifest["sidebarGroups"];
  appRelease: string;
  sourceOrigin: string;
  welcomeId?: string | null;
  folders: ArchiveFolder[];
  pages: ArchivePage[];
  files: { meta: Omit<ArchiveFile, "sha256">; data: Uint8Array }[];
}): Promise<Uint8Array[]> {
  const origin = input.sourceOrigin;
  const folders = input.folders.map((folder) => ({ ...folder }));
  const pages = input.pages.map((page) => rewritePage(page, origin));
  const files = [];
  for (const file of input.files) {
    files.push({
      meta: { ...file.meta, sha256: await sha256Hex(file.data) },
      data: file.data,
    });
  }
  const zipEntries: ZipEntry[] = [
    { path: "folders.json", data: utf8(JSON.stringify(folders)) },
    { path: "files.json", data: utf8(JSON.stringify(files.map((file) => file.meta))) },
    ...pages.map((page) => ({ path: pagePath(page.id), data: utf8(JSON.stringify(page)) })),
    ...files.map((file) => ({ path: filePath(file.meta.id), data: file.data })),
  ];
  const entries: ManifestEntry[] = [];
  let bytes = 0;
  for (const entry of zipEntries) {
    entries.push({ path: entry.path, size: entry.data.byteLength, sha256: await sha256Hex(entry.data) });
    bytes += entry.data.byteLength;
  }
  const manifest: ArchiveManifest = {
    format: ARCHIVE_FORMAT,
    formatVersion: ARCHIVE_VERSION,
    appRelease: input.appRelease,
    exportedAt: new Date().toISOString(),
    sourceOrigin: origin,
    welcomeId: input.welcomeId ?? null,
    sidebarGroups: input.sidebarGroups,
    counts: { folders: folders.length, pages: pages.length, files: files.length, bytes },
    snapshot: {
      folders: folders.map((folder) => ({ id: folder.id, updatedAt: folder.updatedAt })),
      pages: pages.map((page) => ({ id: page.id, updatedAt: page.updatedAt })),
      files: files.map((file) => ({ id: file.meta.id, size: file.meta.size })),
    },
    entries,
  };
  return writeStoredZipParts([{ path: "manifest.json", data: utf8(JSON.stringify(manifest)) }, ...zipEntries]);
}

function concatZip(parts: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const part of parts) total += part.byteLength;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}

export async function readArchive(bytes: Uint8Array): Promise<ArchiveContents> {
  const zip = readStoredZip(bytes);
  const byPath = new Map(zip.map((entry) => [entry.path, entry.data]));
  const manifestBytes = byPath.get("manifest.json");
  if (!manifestBytes) throw new Error("Archive is missing manifest.json");
  const manifest = parseManifest(JSON.parse(textOf(manifestBytes)));
  if (manifest.formatVersion !== ARCHIVE_VERSION) {
    throw new Error("This archive version is not supported");
  }
  await assertEntries(manifest, byPath);
  const folders = parseFolders(JSON.parse(textOf(requireEntry(byPath, "folders.json"))));
  const pages: ArchivePage[] = [];
  for (const item of manifest.snapshot.pages) {
    const page = parsePage(JSON.parse(textOf(requireEntry(byPath, pagePath(item.id)))));
    if (page.id !== item.id) throw new Error("Page is not listed in the manifest");
    pages.push(page);
  }
  const files: ArchiveContents["files"] = [];
  for (const entry of manifest.entries) {
    if (!entry.path.startsWith("files/")) continue;
    const id = entry.path.slice("files/".length);
    const data = requireEntry(byPath, entry.path);
    files.push({
      meta: {
        id,
        documentId: null,
        filename: id,
        contentType: "application/octet-stream",
        size: data.byteLength,
        sha256: entry.sha256,
        createdAt: manifest.exportedAt,
      },
      data,
    });
  }
  const filesMeta = byPath.get("files.json");
  if (filesMeta) {
    const listed = parseFiles(JSON.parse(textOf(filesMeta)));
    const listedById = new Map(listed.map((file) => [file.id, file]));
    for (const file of files) {
      const meta = listedById.get(file.meta.id);
      if (!meta) throw new Error("Archive file metadata is incomplete");
      file.meta = { ...meta, size: file.data.byteLength, sha256: file.meta.sha256 };
    }
  }
  const contents = { manifest, folders, pages, files };
  const problems = inspectContents(contents);
  if (problems.errors.length) throw new Error(problems.errors[0]);
  return contents;
}

export async function dryRunArchive(bytes: Uint8Array): Promise<DryRun> {
  try {
    const contents = await readArchive(bytes);
    const problems = inspectContents(contents);
    return {
      ok: problems.errors.length === 0,
      errors: problems.errors,
      warnings: problems.warnings,
      counts: contents.manifest.counts,
      storageBytes: contents.manifest.counts.bytes,
    };
  } catch (error) {
    return {
      ok: false,
      errors: [error instanceof Error ? error.message : "Archive could not be read"],
      warnings: [],
      counts: { folders: 0, pages: 0, files: 0, bytes: 0 },
      storageBytes: 0,
    };
  }
}

export function inspectContents(contents: ArchiveContents): { errors: string[]; warnings: string[] } {
  const errors: string[] = [];
  const warnings: string[] = [];
  const folderIds = new Set<string>();
  const pageIds = new Set<string>();
  const fileIds = new Set<string>();
  if (contents.folders.length !== contents.manifest.counts.folders) errors.push("Folder count does not match the manifest");
  if (contents.pages.length !== contents.manifest.counts.pages) errors.push("Page count does not match the manifest");
  if (contents.files.length !== contents.manifest.counts.files) errors.push("File count does not match the manifest");
  for (const folder of contents.folders) {
    if (folderIds.has(folder.id)) errors.push("Archive has a duplicate folder id");
    folderIds.add(folder.id);
    if (folder.icon && !isFolderIconId(folder.icon)) errors.push("Unknown folder icon");
  }
  for (const folder of contents.folders) {
    if (folder.parentId && !folderIds.has(folder.parentId)) errors.push("A folder parent is missing");
  }
  if (hasFolderCycle(contents.folders)) errors.push("Archive folders contain a cycle");
  for (const page of contents.pages) {
    if (pageIds.has(page.id)) errors.push("Archive has a duplicate page id");
    pageIds.add(page.id);
    if (page.folderId && !folderIds.has(page.folderId)) errors.push("A page folder is missing");
    if (page.coverUrl && !FILE_PATH_RE.test(page.coverUrl)) errors.push("A page cover is not a notebook file");
  }
  for (const file of contents.files) {
    if (fileIds.has(file.meta.id)) errors.push("Archive has a duplicate file id");
    fileIds.add(file.meta.id);
    if (!allowedArchiveFile(file.data)) errors.push("Only PNG, JPEG, GIF, WebP, and PDF uploads are allowed");
    if (file.meta.documentId && !pageIds.has(file.meta.documentId)) {
      warnings.push("A file points at a missing page and will be restored without that page");
    }
  }
  for (const page of contents.pages) {
    if (page.coverUrl) {
      const id = page.coverUrl.slice("/files/".length);
      if (!fileIds.has(id)) warnings.push("A cover file is missing from the archive");
    }
    for (const target of pageLinks(page)) {
      if (!pageIds.has(target)) warnings.push("A page link points at a missing page");
    }
    if (pageHasUnsafeUrl(page)) {
      warnings.push("Some links or media use unsafe addresses and will be restored without those addresses");
    }
  }
  return { errors: unique(errors), warnings: unique(warnings) };
}

function allowedArchiveFile(bytes: Uint8Array) {
  if (bytes.byteLength >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
    && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) return true;
  if (bytes.byteLength >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return true;
  if (bytes.byteLength >= 6 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38
    && (bytes[4] === 0x37 || bytes[4] === 0x39) && bytes[5] === 0x61) return true;
  if (bytes.byteLength >= 12 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
    && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return true;
  return bytes.byteLength >= 4 && bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46;
}

function parseSidebarGroups(value: unknown) {
  if (value == null) return undefined;
  return Object.fromEntries(Object.entries(asObject(value, "sidebar groups")).map(([parent, entries]) => {
    if (parent !== "root") asUuid(parent, "sidebar parent");
    const keys = asArray(entries, "sidebar entries").map(entry => {
      const key = asString(entry, "sidebar key", 43);
      const [kind, id, extra] = key.split(":");
      if ((kind !== "folder" && kind !== "page") || extra !== undefined) throw new Error("Invalid sidebar entry");
      asUuid(id, "sidebar id");
      return key;
    });
    return [parent, keys];
  }));
}

export function parseManifest(value: unknown): ArchiveManifest {
  const row = asObject(value, "Manifest");
  if (row.format !== ARCHIVE_FORMAT) throw new Error("This file is not a Lattice Ledger notebook archive");
  if (typeof row.formatVersion !== "number" || !Number.isInteger(row.formatVersion)) {
    throw new Error("Archive version is invalid");
  }
  const counts = asObject(row.counts, "Manifest counts");
  const snapshot = asObject(row.snapshot, "Manifest snapshot");
  const entries = asArray(row.entries, "Manifest entries").map(parseEntry);
  return {
    format: ARCHIVE_FORMAT,
    formatVersion: row.formatVersion,
    appRelease: asString(row.appRelease, "appRelease", 40),
    exportedAt: asTimestamp(row.exportedAt, "exportedAt"),
    sourceOrigin: asString(row.sourceOrigin, "sourceOrigin", 200),
    welcomeId: row.welcomeId == null || row.welcomeId === "" ? null : asUuid(row.welcomeId, "welcomeId"),
    sidebarGroups: parseSidebarGroups(row.sidebarGroups),
    counts: {
      folders: asCount(counts.folders, "folders"),
      pages: asCount(counts.pages, "pages"),
      files: asCount(counts.files, "files"),
      bytes: asCount(counts.bytes, "bytes"),
    },
    snapshot: {
      folders: asArray(snapshot.folders, "snapshot folders").map((item) => {
        const folder = asObject(item, "snapshot folder");
        return { id: asUuid(folder.id, "folder id"), updatedAt: asTimestamp(folder.updatedAt, "updatedAt") };
      }),
      pages: asArray(snapshot.pages, "snapshot pages").map((item) => {
        const page = asObject(item, "snapshot page");
        return { id: asUuid(page.id, "page id"), updatedAt: asTimestamp(page.updatedAt, "updatedAt") };
      }),
      files: asArray(snapshot.files, "snapshot files").map((item) => {
        const file = asObject(item, "snapshot file");
        return { id: asUuid(file.id, "file id"), size: asCount(file.size, "file size") };
      }),
    },
    entries,
  };
}

export function parseFolders(value: unknown): ArchiveFolder[] {
  const rows = asArray(value, "folders");
  if (rows.length > MAX_FOLDERS) throw new Error("Archive has too many folders");
  return rows.map((item) => {
    const folder = asObject(item, "folder");
    return {
      id: asUuid(folder.id, "folder id"),
      parentId: folder.parentId == null ? null : asUuid(folder.parentId, "parent id"),
      name: asString(folder.name, "folder name", MAX_FOLDER),
      icon: folder.icon == null ? null : asString(folder.icon, "folder icon", MAX_ICON),
      sortOrder: asInt(folder.sortOrder, "sort order"),
      createdAt: asTimestamp(folder.createdAt, "createdAt"),
      updatedAt: asTimestamp(folder.updatedAt, "updatedAt"),
    };
  });
}

export function parsePage(value: unknown): ArchivePage {
  const page = asObject(value, "page");
  const content = asArray(page.content, "page content");
  const encoded = JSON.stringify(content);
  if (encoded.length > MAX_CONTENT) throw new Error("Page content is too large");
  assertContentBounds(content);
  return {
    id: asUuid(page.id, "page id"),
    folderId: page.folderId == null ? null : asUuid(page.folderId, "folder id"),
    title: asString(page.title, "title", MAX_TITLE),
    icon: page.icon == null ? null : asString(page.icon, "icon", MAX_ICON),
    coverUrl: page.coverUrl == null ? null : asCover(page.coverUrl),
    content,
    markdown: asString(page.markdown, "markdown", MAX_MARKDOWN),
    plainText: asString(page.plainText ?? "", "plainText", MAX_MARKDOWN),
    createdAt: asTimestamp(page.createdAt, "createdAt"),
    updatedAt: asTimestamp(page.updatedAt, "updatedAt"),
  };
}

export function parseFiles(value: unknown): ArchiveFile[] {
  const rows = asArray(value, "files");
  if (rows.length > MAX_FILES) throw new Error("Archive has too many files");
  return rows.map((item) => {
    const file = asObject(item, "file");
    return {
      id: asUuid(file.id, "file id"),
      documentId: file.documentId == null ? null : asUuid(file.documentId, "document id"),
      filename: asString(file.filename, "filename", 180),
      contentType: asString(file.contentType, "contentType", 80),
      size: asCount(file.size, "size"),
      sha256: asSha(file.sha256),
      createdAt: asTimestamp(file.createdAt, "createdAt"),
    };
  });
}

export function snapshotsEqual(
  left: ArchiveManifest["snapshot"],
  right: ArchiveManifest["snapshot"],
): boolean {
  return JSON.stringify(sortSnapshot(left)) === JSON.stringify(sortSnapshot(right));
}

function rewritePage(page: ArchivePage, origin: string): ArchivePage {
  return {
    ...page,
    coverUrl: page.coverUrl ? rewriteOrigin(page.coverUrl, origin) : null,
    content: rewriteUnknown(page.content, origin) as unknown[],
    markdown: rewriteOrigin(page.markdown, origin),
  };
}

async function assertEntries(manifest: ArchiveManifest, byPath: Map<string, Uint8Array>): Promise<void> {
  if (manifest.counts.pages > MAX_PAGES) throw new Error("Archive has too many pages");
  const expected = new Set(["folders.json", "files.json"]);
  for (const page of manifest.snapshot.pages) expected.add(pagePath(page.id));
  for (const file of manifest.snapshot.files) expected.add(filePath(file.id));
  for (const entry of manifest.entries) {
    assertSafePath(entry.path);
    if (entry.path === "manifest.json") throw new Error("Manifest must not checksum itself");
    const data = byPath.get(entry.path);
    if (!data) throw new Error("Archive is missing " + entry.path);
    if (data.byteLength !== entry.size) throw new Error("Archive entry size does not match the manifest");
    if ((await sha256Hex(data)) !== entry.sha256) throw new Error("Archive entry failed its checksum");
    expected.delete(entry.path);
  }
  if (expected.size) throw new Error("Manifest is missing an entry");
  for (const path of byPath.keys()) {
    if (path === "manifest.json") continue;
    if (!manifest.entries.some((entry) => entry.path === path)) throw new Error("Archive has an unexpected entry");
  }
}

function parseEntry(value: unknown): ManifestEntry {
  const entry = asObject(value, "manifest entry");
  return {
    path: asString(entry.path, "path", 180),
    size: asCount(entry.size, "size"),
    sha256: asSha(entry.sha256),
  };
}

function requireEntry(byPath: Map<string, Uint8Array>, path: string): Uint8Array {
  const data = byPath.get(path);
  if (!data) throw new Error("Archive is missing " + path);
  return data;
}

function hasFolderCycle(folders: ArchiveFolder[]): boolean {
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

function pageLinks(page: ArchivePage): string[] {
  const ids = new Set<string>();
  const visit = (value: unknown) => {
    if (!value) return;
    if (typeof value === "string") {
      for (const match of value.matchAll(/\/d\/([0-9a-f-]{36})/gi)) ids.add(match[1]!);
      return;
    }
    if (Array.isArray(value)) {
      value.forEach(visit);
      return;
    }
    if (typeof value === "object") {
      const record = value as Record<string, unknown>;
      if (record.type === "pageLink" && record.props && typeof record.props === "object") {
        const documentId = (record.props as Record<string, unknown>).documentId;
        if (typeof documentId === "string") ids.add(documentId);
      }
      if (typeof record.href === "string") visit(record.href);
      if (record.content) visit(record.content);
      if (record.children) visit(record.children);
    }
  };
  visit(page.content);
  visit(page.markdown);
  return [...ids];
}

function sortSnapshot(snapshot: ArchiveManifest["snapshot"]) {
  const byId = <T extends { id: string }>(items: T[]) => [...items].sort((a, b) => a.id.localeCompare(b.id));
  return {
    folders: byId(snapshot.folders),
    pages: byId(snapshot.pages),
    files: byId(snapshot.files),
  };
}

function asObject(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(label + " must be an object");
  return value as Record<string, unknown>;
}

function asArray(value: unknown, label: string): unknown[] {
  if (!Array.isArray(value)) throw new Error(label + " must be an array");
  return value;
}

function asString(value: unknown, label: string, max: number): string {
  if (typeof value !== "string") throw new Error(label + " must be a string");
  if (value.length > max) throw new Error(label + " is too long");
  return value;
}

function asTimestamp(value: unknown, label: string): string {
  const text = asString(value, label, 40);
  if (!ISO_TIME.test(text) || Number.isNaN(Date.parse(text))) throw new Error(label + " is invalid");
  return text;
}

function asUuid(value: unknown, label: string): string {
  const text = asString(value, label, 80);
  if (!isUuid(text)) throw new Error(label + " is invalid");
  return text;
}

function asCount(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) throw new Error(label + " is invalid");
  return value;
}

function asInt(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isInteger(value)) throw new Error(label + " is invalid");
  return value;
}

function asSha(value: unknown): string {
  const text = asString(value, "sha256", 64);
  if (!/^[0-9a-f]{64}$/.test(text)) throw new Error("sha256 is invalid");
  return text;
}

function asCover(value: unknown): string {
  const text = asString(value, "coverUrl", 80);
  if (!FILE_PATH_RE.test(text)) throw new Error("coverUrl is invalid");
  return text;
}

function unique(items: string[]): string[] {
  return [...new Set(items)];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function assertContentBounds(value: unknown): void {
  let blocks = 0;
  const stack: { value: unknown; depth: number }[] = [{ value, depth: 0 }];
  while (stack.length) {
    const current = stack.pop()!;
    if (current.depth > MAX_BLOCK_DEPTH) throw new Error("Page content is nested too deeply");
    if (Array.isArray(current.value)) {
      for (const item of current.value) stack.push({ value: item, depth: current.depth + 1 });
      continue;
    }
    if (!isRecord(current.value)) continue;
    if (typeof current.value.type === "string") {
      blocks += 1;
      if (blocks > MAX_BLOCKS_PER_PAGE) throw new Error("Page has too many blocks");
    }
    for (const item of Object.values(current.value)) {
      if (item && typeof item === "object") stack.push({ value: item, depth: current.depth + 1 });
    }
  }
}

function contentHasUnsafeUrl(value: unknown): boolean {
  const stack = [value];
  while (stack.length) {
    const current = stack.pop();
    if (Array.isArray(current)) {
      for (const item of current) stack.push(item);
      continue;
    }
    if (!isRecord(current)) continue;
    for (const [key, item] of Object.entries(current)) {
      if (URL_FIELDS.has(key) && typeof item === "string" && !isSafeArchiveUrl(item)) return true;
      if (item && typeof item === "object") stack.push(item);
    }
  }
  return false;
}

function markdownHasUnsafeUrl(markdown: string): boolean {
  for (const match of markdown.matchAll(/\]\(([^)]+)\)/g)) {
    if (!isSafeArchiveUrl(match[1] ?? "")) return true;
  }
  return false;
}
