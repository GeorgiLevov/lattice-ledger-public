import { HttpError } from "./http";
import type { AppEnv } from "./types";

const MAX_R2_BYTES = 8 * 1024 * 1024;
const MAX_D1_BYTES = 1_500_000;
const SNIFF_BYTES = 16;

const INLINE_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "application/pdf",
]);

export type StorageBackend = "r2" | "d1";

export type AssetFile = {
  body: BodyInit;
  contentType: string;
  filename: string;
};

// Isolate-level backend cache only. Never store request or user identity here.
let cachedBackend: StorageBackend | null = null;

export async function detectStorage(env: AppEnv): Promise<StorageBackend> {
  if (!env.FILES) return "d1";
  if (cachedBackend === "r2") return "r2";
  try {
    await env.FILES.head("__inkwell_probe__");
    cachedBackend = "r2";
    return "r2";
  } catch (error) {
    cachedBackend = null;
    console.error(
      JSON.stringify({
        message: "R2 probe failed; will re-probe on the next storage check",
        error: error instanceof Error ? error.message : String(error),
      }),
    );
    return "d1";
  }
}

export async function maxUploadBytes(env: AppEnv): Promise<number> {
  return (await detectStorage(env)) === "r2" ? MAX_R2_BYTES : MAX_D1_BYTES;
}

export async function storageStatus(env: AppEnv) {
  const backend = await detectStorage(env);
  return {
    backend,
    r2Bound: Boolean(env.FILES),
    maxUploadBytes: backend === "r2" ? MAX_R2_BYTES : MAX_D1_BYTES,
    note:
      backend === "r2"
        ? "New uploads are stored in R2."
        : "R2 is unavailable, so new uploads are stored in D1 with a 1.5 MB limit.",
  };
}

export function assetFileHeaders(contentType: string, filename: string): Record<string, string> {
  const inline = INLINE_TYPES.has(contentType);
  return {
    "content-type": inline ? contentType : "application/octet-stream",
    "content-disposition": contentDisposition(inline ? "inline" : "attachment", filename),
    "cache-control": "private, max-age=3600",
    "x-content-type-options": "nosniff",
    "content-security-policy": "sandbox",
  };
}

export function assetFileResponse(asset: AssetFile): Response {
  return new Response(asset.body, {
    headers: assetFileHeaders(asset.contentType, asset.filename),
  });
}

export async function storeAsset(
  env: AppEnv,
  userId: string,
  file: File,
  documentId: string | null,
): Promise<{ id: string; url: string; contentType: string; size: number; filename: string; storage: StorageBackend }> {
  if (file.size <= 0) throw new HttpError(400, "File is empty", "empty_file");

  const linkedDocumentId = normalizeDocumentId(documentId);
  if (linkedDocumentId) await requireOwnedDocument(env, userId, linkedDocumentId);

  const backend = await detectStorage(env);
  const limit = backend === "r2" ? MAX_R2_BYTES : MAX_D1_BYTES;
  if (file.size > limit) {
    throw new HttpError(413, `File is larger than ${Math.round(limit / 1024)} KB`, "file_too_large");
  }

  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes.byteLength <= 0) throw new HttpError(400, "File is empty", "empty_file");
  if (bytes.byteLength > limit) {
    throw new HttpError(413, `File is larger than ${Math.round(limit / 1024)} KB`, "file_too_large");
  }

  const contentType = sniffAllowedType(bytes);
  if (!contentType) {
    throw new HttpError(400, "Only PNG, JPEG, GIF, WebP, and PDF uploads are allowed", "unsupported_type");
  }

  const id = crypto.randomUUID();
  const filename = sanitizeFilename(file.name || "upload");
  const size = bytes.byteLength;
  const createdAt = new Date().toISOString();

  if (backend === "r2" && env.FILES) {
    const key = objectKey(userId, id);
    try {
      await env.FILES.put(key, bytes, {
        httpMetadata: { contentType },
        customMetadata: { filename, userId },
      });
    } catch (error) {
      invalidateStorageCache();
      console.error(
        JSON.stringify({
          message: "R2 put failed; considering D1 fallback",
          error: error instanceof Error ? error.message : String(error),
        }),
      );
      if (size > MAX_D1_BYTES) {
        throw new HttpError(502, "R2 upload failed and the file is too large for D1 fallback", "r2_failed");
      }
      await insertD1Asset(env, id, userId, linkedDocumentId, filename, contentType, size, bytes, createdAt);
      await assertDocumentStillOwned(env, userId, linkedDocumentId, id);
      return { id, url: `/files/${id}`, contentType, size, filename, storage: "d1" };
    }

    cachedBackend = "r2";
    try {
      await env.DB.prepare(
        `INSERT INTO assets (id, user_id, document_id, filename, content_type, size, storage, data, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 'r2', NULL, ?)`,
      )
        .bind(id, userId, linkedDocumentId, filename, contentType, size, createdAt)
        .run();
      await assertDocumentStillOwned(env, userId, linkedDocumentId, id);
    } catch (error) {
      try {
        await env.FILES.delete(key);
      } catch (deleteError) {
        console.error(
          JSON.stringify({
            message: "Failed to delete R2 object after D1 insert error",
            error: deleteError instanceof Error ? deleteError.message : String(deleteError),
          }),
        );
      }
      throw error;
    }
    return { id, url: `/files/${id}`, contentType, size, filename, storage: "r2" };
  }

  await insertD1Asset(env, id, userId, linkedDocumentId, filename, contentType, size, bytes, createdAt);
  await assertDocumentStillOwned(env, userId, linkedDocumentId, id);
  return { id, url: `/files/${id}`, contentType, size, filename, storage: "d1" };
}

export async function readAsset(env: AppEnv, userId: string, id: string): Promise<AssetFile | null> {
  const row = await env.DB.prepare(
    `SELECT filename, content_type, storage, data FROM assets WHERE id = ? AND user_id = ?`,
  )
    .bind(id, userId)
    .first<{ filename: string; content_type: string; storage: string; data: ArrayBuffer | number[] | null }>();

  if (!row) return null;

  if (row.storage === "r2") {
    if (env.FILES) {
      try {
        const object = await env.FILES.get(objectKey(userId, id));
        if (object) {
          if (object.body) return finalizeAsset(object.body, row.filename);
          return finalizeAsset(new Uint8Array(await object.arrayBuffer()), row.filename);
        }
      } catch (error) {
        invalidateStorageCache();
        console.error(
          JSON.stringify({
            message: "R2 read failed; trying D1 fallback bytes",
            error: error instanceof Error ? error.message : String(error),
          }),
        );
      }
    }
    const fallback = blobToBytes(row.data);
    if (fallback) return finalizeAsset(fallback, row.filename);
    return null;
  }

  const bytes = blobToBytes(row.data);
  if (!bytes) return null;
  return finalizeAsset(bytes, row.filename);
}

export async function deleteAsset(env: AppEnv, userId: string, id: string): Promise<void> {
  const row = await env.DB.prepare(`SELECT storage FROM assets WHERE id = ? AND user_id = ?`)
    .bind(id, userId)
    .first<{ storage: string }>();
  if (!row) return;
  await env.DB.prepare(`DELETE FROM assets WHERE id = ? AND user_id = ?`).bind(id, userId).run();
  if (row.storage === "r2") {
    await deleteR2Object(env, userId, id);
  }
}

export async function deleteAssetsForDocument(env: AppEnv, userId: string, documentId: string): Promise<void> {
  // Extraction and duplication preserve asset URLs. Hand ownership to a
  // surviving reference before deleting files attached to a removed page.
  await env.DB.prepare(
    `UPDATE assets SET document_id = COALESCE((
       SELECT d.id FROM documents d WHERE d.user_id = assets.user_id AND d.id != assets.document_id
       AND (d.cover_url = '/files/' || assets.id OR instr(d.content_json, '/files/' || assets.id) > 0)
       LIMIT 1
     ), document_id)
     WHERE user_id = ? AND document_id = ?`,
  ).bind(userId, documentId).run();

  const result = await env.DB.prepare(`SELECT id, storage FROM assets WHERE user_id = ? AND document_id = ?`)
    .bind(userId, documentId)
    .all<{ id: string; storage: string }>();

  await env.DB.prepare(`DELETE FROM assets WHERE user_id = ? AND document_id = ?`).bind(userId, documentId).run();

  for (const row of result.results) {
    if (row.storage === "r2") {
      await deleteR2Object(env, userId, row.id);
    }
  }
}

function invalidateStorageCache(): void {
  cachedBackend = null;
}

async function insertD1Asset(
  env: AppEnv,
  id: string,
  userId: string,
  documentId: string | null,
  filename: string,
  contentType: string,
  size: number,
  bytes: Uint8Array,
  createdAt: string,
): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO assets (id, user_id, document_id, filename, content_type, size, storage, data, created_at)
     VALUES (?, ?, ?, ?, ?, ?, 'd1', ?, ?)`,
  )
    .bind(id, userId, documentId, filename, contentType, size, bytes, createdAt)
    .run();
}

async function deleteR2Object(env: AppEnv, userId: string, id: string): Promise<void> {
  if (!env.FILES) {
    throw new HttpError(502, "R2 is unavailable, so the stored file could not be deleted", "r2_unavailable");
  }
  try {
    await env.FILES.delete(objectKey(userId, id));
  } catch (error) {
    invalidateStorageCache();
    console.error(
      JSON.stringify({
        message: "R2 delete failed",
        error: error instanceof Error ? error.message : String(error),
      }),
    );
    throw error;
  }
}

function objectKey(userId: string, id: string): string {
  return `${userId}/${id}`;
}

export function sanitizeFilename(name: string): string {
  return name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, "").slice(0, 180) || "upload";
}

function contentDisposition(kind: "inline" | "attachment", filename: string): string {
  const safe = sanitizeFilename(filename).replace(/["\\\r\n]/g, "_");
  const encoded = encodeURIComponent(safe).replace(/['()]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
  return `${kind}; filename="${safe}"; filename*=UTF-8''${encoded}`;
}

function normalizeDocumentId(documentId: string | null): string | null {
  if (documentId == null) return null;
  const trimmed = documentId.trim();
  return trimmed ? trimmed : null;
}

async function requireOwnedDocument(env: AppEnv, userId: string, documentId: string): Promise<void> {
  const row = await env.DB.prepare(`SELECT id FROM documents WHERE id = ? AND user_id = ?`)
    .bind(documentId, userId)
    .first<{ id: string }>();
  if (!row) throw new HttpError(400, "documentId does not belong to this user", "invalid_document");
}

async function assertDocumentStillOwned(
  env: AppEnv,
  userId: string,
  documentId: string | null,
  assetId: string,
): Promise<void> {
  if (!documentId) return;
  const row = await env.DB.prepare(`SELECT id FROM documents WHERE id = ? AND user_id = ?`)
    .bind(documentId, userId)
    .first<{ id: string }>();
  if (row) return;
  await deleteAsset(env, userId, assetId);
  throw new HttpError(409, "The page was deleted before the upload finished", "document_gone");
}

export function sniffAllowedType(bytes: Uint8Array): string | null {
  if (bytes.byteLength >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return "image/png";
  }
  if (bytes.byteLength >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  if (
    bytes.byteLength >= 6 &&
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38 &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) &&
    bytes[5] === 0x61
  ) {
    return "image/gif";
  }
  if (
    bytes.byteLength >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return "image/webp";
  }
  if (bytes.byteLength >= 4 && bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46) {
    return "application/pdf";
  }
  return null;
}

async function finalizeAsset(body: BodyInit, filename: string): Promise<AssetFile> {
  const peeked = await peekBody(body);
  const sniffed = sniffAllowedType(peeked.prefix);
  return {
    body: peeked.body,
    contentType: sniffed ?? "application/octet-stream",
    filename,
  };
}

async function peekBody(body: BodyInit): Promise<{ prefix: Uint8Array; body: BodyInit }> {
  if (typeof body === "string") {
    const bytes = new TextEncoder().encode(body);
    return { prefix: bytes.subarray(0, SNIFF_BYTES), body: bytes };
  }
  if (body instanceof Uint8Array) {
    return { prefix: body.subarray(0, SNIFF_BYTES), body };
  }
  if (body instanceof ArrayBuffer) {
    const bytes = new Uint8Array(body);
    return { prefix: bytes.subarray(0, SNIFF_BYTES), body: bytes };
  }
  if (ArrayBuffer.isView(body)) {
    const bytes = new Uint8Array(body.buffer, body.byteOffset, body.byteLength);
    return { prefix: bytes.subarray(0, SNIFF_BYTES), body: bytes };
  }
  if (typeof Blob !== "undefined" && body instanceof Blob) {
    const bytes = new Uint8Array(await body.arrayBuffer());
    return { prefix: bytes.subarray(0, SNIFF_BYTES), body: bytes };
  }
  if (body instanceof ReadableStream) {
    return peekStream(body);
  }
  return { prefix: new Uint8Array(), body };
}

async function peekStream(stream: ReadableStream<Uint8Array>): Promise<{ prefix: Uint8Array; body: ReadableStream<Uint8Array> }> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  while (length < SNIFF_BYTES) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value || value.byteLength === 0) continue;
    chunks.push(value);
    length += value.byteLength;
  }
  const prefix = concatBytes(chunks).subarray(0, SNIFF_BYTES);
  const replay = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
    },
    async pull(controller) {
      const { done, value } = await reader.read();
      if (done) {
        controller.close();
        return;
      }
      if (value) controller.enqueue(value);
    },
    cancel(reason) {
      return reader.cancel(reason);
    },
  });
  return { prefix, body: replay };
}

function concatBytes(chunks: Uint8Array[]): Uint8Array {
  const total = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

function blobToBytes(data: ArrayBuffer | number[] | null): Uint8Array | null {
  if (!data) return null;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  if (Array.isArray(data)) return new Uint8Array(data);
  return null;
}
