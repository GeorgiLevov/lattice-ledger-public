import { z } from "zod";
import {
  assertAuthRateLimit,
  changePassword,
  clearSessionCookie,
  createApiKey,
  deleteApiKey,
  listApiKeys,
  login,
  logout,
  MAX_PASSWORD,
  MIN_PASSWORD,
  requireUser,
  sessionCookie,
} from "./auth";
import {
  assetFileResponse,
  deleteAsset,
  maxUploadBytes,
  readAsset,
  storageStatus,
  storeAsset,
} from "./assets";
import { empty, errorResponse, HttpError, json, readJson } from "./http";
import { seedWorkspace } from "./seed";
import { restoreWelcomeGuideSafe } from "./welcome";
import {
  createDocument,
  createFolder,
  deleteDocument,
  deleteFolder,
  extractSection,
  getDocument,
  documentPage,
  listFolders,
  serializeFolder,
  updateDocument,
  updateFolder,
  workspaceSnapshot,
} from "./store";
import { readSetupStatus, setupWorkspace } from "./claim";
import { appendLocalLog } from "./locallog";
import { handleArchive } from "./archive";
import { markPasswordOauthReset } from "./oauthGrant";
import { moveSidebar, undoSidebar } from "./sidebar";
import type { AppEnv, Block } from "./types";

const TITLE_MAX = 500;
const FOLDER_NAME_MAX = 200;
const ICON_MAX = 64;
const MARKDOWN_MAX = 500_000;
const PLAIN_TEXT_MAX = 500_000;
const QUERY_MAX = 200;
const ID_MAX = 80;
const KEY_NAME_MAX = 80;
const COVER_URL_MAX = 80;
const BLOCK_MAX = 5_000;
const MULTIPART_OVERHEAD_BYTES = 64 * 1024;

const idSchema = z.string().min(1).max(ID_MAX);
const optionalIdSchema = z.union([idSchema, z.literal(""), z.null()]).optional();
const sidebarItem = z.strictObject({ kind: z.enum(["folder", "page"]), id: z.uuid() });
const sidebarUndoSchema = z.strictObject({ revision: z.uuid() });
const sidebarMoveSchema = z.strictObject({
  item: sidebarItem,
  from: z.uuid().nullable(),
  to: z.uuid().nullable(),
  anchor: sidebarItem.nullable(),
  edge: z.enum(["before", "after"]),
  revision: z.uuid().nullable(),
  expectedUpdatedAt: z.string().min(1).max(40).optional(),
  pages: z.array(z.strictObject({
    id: z.uuid(),
    from: z.uuid().nullable(),
    expectedUpdatedAt: z.string().min(1).max(40).optional(),
  })).min(1).optional(),
});

const blockSchema: z.ZodType<Block> = z.lazy(() =>
  z
    .object({
      id: z.string().max(ID_MAX).optional(),
      type: z.string().min(1).max(80),
      props: z.record(z.string(), z.unknown()).optional(),
      content: z.unknown().optional(),
      children: z.array(blockSchema).max(BLOCK_MAX).optional(),
    })
    .passthrough(),
);

const passwordSetupSchema = z.object({
  password: z
    .string()
    .min(MIN_PASSWORD, `Password must be at least ${MIN_PASSWORD} characters`)
    .max(MAX_PASSWORD, `Password must be at most ${MAX_PASSWORD} characters`),
  claimSecret: z.string().max(256).optional(),
});

const passwordLoginSchema = z.object({
  password: z.string().min(1).max(MAX_PASSWORD, `Password must be at most ${MAX_PASSWORD} characters`),
});

const passwordChangeSchema = z.object({
  currentPassword: z.string().min(1).max(MAX_PASSWORD, `Password must be at most ${MAX_PASSWORD} characters`),
  newPassword: z
    .string()
    .min(MIN_PASSWORD, `Password must be at least ${MIN_PASSWORD} characters`)
    .max(MAX_PASSWORD, `Password must be at most ${MAX_PASSWORD} characters`),
});

const folderCreateSchema = z.object({
  name: z.string().max(FOLDER_NAME_MAX).optional(),
  parentId: optionalIdSchema,
  icon: z.union([z.string().max(ICON_MAX), z.null()]).optional(),
});

const folderUpdateSchema = z.object({
  name: z.string().max(FOLDER_NAME_MAX).optional(),
  parentId: optionalIdSchema,
  icon: z.union([z.string().max(ICON_MAX), z.null()]).optional(),
});

const documentWriteSchema = z.object({
  title: z.string().max(TITLE_MAX).optional(),
  icon: z.union([z.string().max(ICON_MAX), z.null()]).optional(),
  coverUrl: z.union([z.string().max(COVER_URL_MAX), z.null()]).optional(),
  folderId: optionalIdSchema,
  content: z.array(blockSchema).max(BLOCK_MAX).optional(),
  markdown: z.string().max(MARKDOWN_MAX).optional(),
  plainText: z.string().max(PLAIN_TEXT_MAX).optional(),
  expectedUpdatedAt: z.string().max(40).optional(),
  force: z.boolean().optional(),
});

const keyCreateSchema = z.object({
  name: z.string().max(KEY_NAME_MAX).optional(),
});

const extractSchema = z.strictObject({
  operationId: z.uuid(),
  headingId: idSchema,
  expectedUpdatedAt: z.string().min(1).max(40),
  folderId: idSchema.nullable(),
  title: z.string().trim().min(1).max(TITLE_MAX),
});

export async function handleApi(request: Request, env: AppEnv): Promise<Response> {
  try {
    if (request.method === "OPTIONS") return empty(204, undefined, request);
    const url = new URL(request.url);
    const path = url.pathname;

    if (path === "/api/health" && (request.method === "GET" || request.method === "HEAD")) {
      const health = await healthPayload(env, request);
      return json(health, health.ok ? 200 : 503, undefined, request);
    }

    await restoreWelcomeGuideSafe(env.DB);

    if (path === "/api/auth/status" && (request.method === "GET" || request.method === "HEAD")) {
      const [setup, userId, storage] = await Promise.all([
        readSetupStatus(env),
        requireUser(env.DB, request)
          .then((user) => user.id)
          .catch(() => undefined),
        storageStatusSafe(env),
      ]);
      const uploadLimit = storage?.maxUploadBytes;
      const body: {
        setupRequired: boolean;
        authenticated: boolean;
        userId?: string;
        maxUploadBytes: number | undefined;
        storage: typeof storage;
        claimRequired?: true;
        setupClosed?: true;
      } = {
        setupRequired: setup.setupRequired,
        authenticated: !!userId,
        userId,
        maxUploadBytes: uploadLimit,
        storage,
      };
      if (setup.claimRequired) body.claimRequired = true;
      if (setup.setupClosed) body.setupClosed = true;
      return json(body, 200, undefined, request);
    }

    if (path === "/api/auth/setup" && request.method === "POST") {
      await assertAuthRateLimit(env.DB);
      const body = parseBody(passwordSetupSchema, await readJson(request));
      const result = await setupWorkspace(env, body.password, body.claimSecret, new URL(request.url).origin);
      await seedWorkspace(env.DB, result.userId);
      return json({ ok: true }, 200, { "set-cookie": sessionCookie(request, result.sessionId) }, request);
    }

    if (path === "/api/auth/login" && request.method === "POST") {
      await assertAuthRateLimit(env.DB);
      const body = parseBody(passwordLoginSchema, await readJson(request));
      const result = await login(env.DB, body.password);
      return json({ ok: true }, 200, { "set-cookie": sessionCookie(request, result.sessionId) }, request);
    }

    if (path === "/api/auth/logout" && request.method === "POST") {
      await logout(env.DB, request);
      return json({ ok: true }, 200, { "set-cookie": clearSessionCookie(request) }, request);
    }

    const user = await requireUser(env.DB, request);

    if (path.startsWith("/api/archive")) {
      if (user.via !== "session") {
        throw new HttpError(403, "Notebook backup requires a signed-in session", "session_required");
      }
      return await handleArchive(request, env, user.id);
    }

    if (path === "/api/auth/password" && request.method === "POST") {
      if (user.via !== "session") {
        throw new HttpError(403, "Password changes require a signed-in session", "session_required");
      }
      await assertAuthRateLimit(env.DB);
      const body = parseBody(passwordChangeSchema, await readJson(request));
      const changed = await changePassword(env.DB, user.id, body.currentPassword, body.newPassword);
      const revision = await env.DB.prepare("SELECT updated_at FROM users WHERE id = ?")
        .bind(user.id).first<{ updated_at: string }>();
      if (revision) await markPasswordOauthReset(env.DB, user.id, revision.updated_at);
      const sessionId = sessionIdFromPasswordChange(changed);
      return json(
        { ok: true },
        200,
        sessionId ? { "set-cookie": sessionCookie(request, sessionId) } : undefined,
        request,
      );
    }

    if (path === "/api/workspace" && request.method === "GET") {
      await seedWorkspace(env.DB, user.id);
      return json(await workspaceSnapshot(env.DB, user.id), 200, undefined, request);
    }

    if (path === "/api/sidebar/move" && request.method === "POST") {
      const move = parseBody(sidebarMoveSchema, await readJson(request));
      return json(await moveSidebar(env.DB, user.id, move), 200, undefined, request);
    }

    if (path === "/api/sidebar/undo" && request.method === "POST") {
      const { revision } = parseBody(sidebarUndoSchema, await readJson(request));
      return json(await undoSidebar(env.DB, user.id, revision), 200, undefined, request);
    }

    if (path === "/api/storage" && request.method === "GET") {
      return json(await storageStatus(env), 200, undefined, request);
    }

    if (path === "/api/search" && request.method === "GET") {
      const query = url.searchParams.get("q") || "";
      if (query.length > QUERY_MAX) {
        throw new HttpError(400, `Search query must be at most ${QUERY_MAX} characters`, "query_too_long");
      }
      const { documents, nextCursor } = await documentPage(env.DB, user.id, {
        query,
        cursor: url.searchParams.get("cursor"),
      });
      return json({ results: documents, nextCursor }, 200, undefined, request);
    }

    if (path === "/api/folders" && request.method === "GET") {
      const folders = await listFolders(env.DB, user.id);
      return json({ folders: folders.map(serializeFolder) }, 200, undefined, request);
    }

    if (path === "/api/folders" && request.method === "POST") {
      const body = parseBody(folderCreateSchema, await readJson(request));
      return json(
        { folder: serializeFolder(await createFolder(env.DB, user.id, normalizeFolderInput(body))) },
        201,
        undefined,
        request,
      );
    }

    const folderMatch = path.match(/^\/api\/folders\/([^/]+)$/);
    if (folderMatch && request.method === "PATCH") {
      const body = parseBody(folderUpdateSchema, await readJson(request));
      return json(
        {
          folder: serializeFolder(
            await updateFolder(env.DB, user.id, pathId(folderMatch[1]), normalizeFolderInput(body)),
          ),
        },
        200,
        undefined,
        request,
      );
    }
    if (folderMatch && request.method === "DELETE") {
      await deleteFolder(env.DB, user.id, pathId(folderMatch[1]));
      return json({ ok: true }, 200, undefined, request);
    }

    if (path === "/api/documents" && request.method === "GET") {
      const folderId = url.searchParams.get("folderId");
      const page = await documentPage(env.DB, user.id, {
        folderId: folderId === "root" ? null : folderId ?? undefined,
        cursor: url.searchParams.get("cursor"),
      });
      return json(page, 200, undefined, request);
    }

    if (path === "/api/documents" && request.method === "POST") {
      const body = parseBody(documentWriteSchema, await readJson(request));
      return json({ document: await createDocument(env.DB, user.id, normalizeDocumentInput(body)) }, 201, undefined, request);
    }

    const extraction = path.match(/^\/api\/documents\/([^/]+)\/extract$/);
    if (extraction && request.method === "POST") {
      const input = parseBody(extractSchema, await readJson(request));
      return json(await extractSection(env.DB, user.id, pathId(extraction[1]), input), 200, undefined, request);
    }

    const documentMatch = path.match(/^\/api\/documents\/([^/]+)$/);
    if (documentMatch && request.method === "GET") {
      return json(
        { document: await getDocument(env.DB, user.id, pathId(documentMatch[1])) },
        200,
        undefined,
        request,
      );
    }
    if (documentMatch && (request.method === "PUT" || request.method === "PATCH")) {
      const body = parseBody(documentWriteSchema, await readJson(request));
      return json(
        {
          document: await updateDocument(
            env.DB,
            user.id,
            pathId(documentMatch[1]),
            normalizeDocumentInput(body),
          ),
        },
        200,
        undefined,
        request,
      );
    }
    if (documentMatch && request.method === "DELETE") {
      const documentId = pathId(documentMatch[1]);
      await getDocument(env.DB, user.id, documentId);
      await deleteDocument(env, user.id, documentId);
      return json({ ok: true }, 200, undefined, request);
    }

    if (path === "/api/keys" && request.method === "GET") {
      return json({ keys: await listApiKeys(env.DB, user.id) }, 200, undefined, request);
    }
    if (path === "/api/keys" && request.method === "POST") {
      const body = parseBody(keyCreateSchema, await readJson(request));
      return json({ key: await createApiKey(env.DB, user.id, body.name || "Agent key") }, 201, undefined, request);
    }
    const keyMatch = path.match(/^\/api\/keys\/([^/]+)$/);
    if (keyMatch && request.method === "DELETE") {
      await deleteApiKey(env.DB, user.id, pathId(keyMatch[1]));
      return json({ ok: true }, 200, undefined, request);
    }

    if (path === "/api/files" && request.method === "POST") {
      await rejectOversizedUpload(request, env);
      const form = await request.formData();
      const file = form.get("file");
      if (!(file instanceof File)) throw new HttpError(400, "Attach a file field named file", "missing_file");
      const limit = await currentUploadLimit(env);
      if (file.size > limit) {
        throw new HttpError(413, `File is larger than ${Math.round(limit / 1024)} KB`, "file_too_large");
      }
      const rawDocumentId = form.get("documentId");
      const documentId = typeof rawDocumentId === "string" && rawDocumentId.trim() ? rawDocumentId.trim() : null;
      if (documentId && documentId.length > ID_MAX) {
        throw new HttpError(400, "documentId is invalid", "invalid_document");
      }
      return json({ file: await storeAsset(env, user.id, file, documentId) }, 201, undefined, request);
    }

    const fileMatch = path.match(/^\/api\/files\/([^/]+)$/);
    if (fileMatch && request.method === "DELETE") {
      await deleteAsset(env, user.id, pathId(fileMatch[1]));
      return json({ ok: true }, 200, undefined, request);
    }

    throw new HttpError(404, "Not found", "not_found");
  } catch (error) {
    return errorResponse(error, request, new URL(request.url).pathname);
  }
}

export async function handleFile(request: Request, env: AppEnv, id: string): Promise<Response> {
  try {
    const user = await requireUser(env.DB, request);
    const asset = await readAsset(env, user.id, pathId(id));
    if (!asset) throw new HttpError(404, "File not found", "not_found");
    return assetFileResponse(asset);
  } catch (error) {
    return errorResponse(error, request, new URL(request.url).pathname);
  }
}

function parseBody<S extends z.ZodType>(schema: S, body: unknown): z.infer<S> {
  const result = schema.safeParse(body);
  if (!result.success) {
    throw new HttpError(400, result.error.issues[0]?.message || "Invalid request body", "invalid_body");
  }
  return result.data;
}

function pathId(raw: string): string {
  let id = raw;
  try {
    id = decodeURIComponent(raw);
  } catch {
    throw new HttpError(400, "Invalid id", "invalid_id");
  }
  if (!id || id.length > ID_MAX) throw new HttpError(400, "Invalid id", "invalid_id");
  return id;
}

function normalizeFolderInput(input: { name?: string; parentId?: string | null; icon?: string | null }): {
  name?: string;
  parentId?: string | null;
  icon?: string | null;
} {
  return {
    name: input.name,
    parentId: input.parentId === "" ? null : input.parentId,
    icon: input.icon,
  };
}

function normalizeDocumentInput(input: z.infer<typeof documentWriteSchema>) {
  return {
    title: input.title,
    icon: input.icon,
    coverUrl: input.coverUrl,
    folderId: input.folderId === "" ? null : input.folderId,
    content: input.content,
    markdown: input.markdown,
    plainText: input.plainText,
    expectedUpdatedAt: input.expectedUpdatedAt,
    force: input.force,
  };
}

function sessionIdFromPasswordChange(result: unknown): string | null {
  if (typeof result === "string" && result) return result;
  if (result && typeof result === "object" && "sessionId" in result) {
    const sessionId = (result as { sessionId?: unknown }).sessionId;
    if (typeof sessionId === "string" && sessionId) return sessionId;
  }
  return null;
}

function healthProbeFailure(env: AppEnv, request: Request): "schema" | "r2" | null {
  const secret = env.HEALTH_PROBE_SECRET?.trim();
  if (!secret) return null;
  if (request.headers.get("X-Inkwell-Health-Probe") !== secret) return null;
  const probe = new URL(request.url).searchParams.get("probe");
  if (probe === "schema" || probe === "r2") return probe;
  return null;
}

async function healthPayload(env: AppEnv, request: Request): Promise<{
  ok: boolean;
  name: string;
  storage?: unknown;
  schema?: string;
  error?: string;
}> {
  const probe = healthProbeFailure(env, request);
  if (probe === "schema") {
    return { ok: false, name: "lattice-ledger", schema: "error", error: "schema" };
  }
  if (probe === "r2") {
    return { ok: false, name: "lattice-ledger", error: "r2" };
  }

  try {
    await env.DB.prepare(`SELECT cover_url FROM documents LIMIT 1`).all();
    await env.DB.prepare(`SELECT id FROM users LIMIT 1`).all();
  } catch (error) {
    await appendLocalLog(env.DB, "schema", "health schema check failed", {
      error: error instanceof Error ? error.message : String(error),
    });
    return { ok: false, name: "lattice-ledger", schema: "error", error: "schema" };
  }

  try {
    const storage = await storageStatus(env);
    if (storage.r2Bound && storage.backend !== "r2") {
      return { ok: false, name: "lattice-ledger", storage, error: "r2" };
    }
    return { ok: true, name: "lattice-ledger", storage, schema: "ok" };
  } catch (error) {
    await appendLocalLog(env.DB, "schema", "health storage check failed", {
      error: error instanceof Error ? error.message : String(error),
    });
    return { ok: false, name: "lattice-ledger", error: "storage" };
  }
}

async function storageStatusSafe(env: AppEnv) {
  try {
    return await storageStatus(env);
  } catch {
    return undefined;
  }
}

async function currentUploadLimit(env: AppEnv): Promise<number> {
  return maxUploadBytes(env);
}

async function rejectOversizedUpload(request: Request, env: AppEnv): Promise<void> {
  const limit = await currentUploadLimit(env);
  const declared = declaredContentLength(request);
  if (declared !== null && declared > limit + MULTIPART_OVERHEAD_BYTES) {
    throw new HttpError(413, `File is larger than ${Math.round(limit / 1024)} KB`, "file_too_large");
  }
}

function declaredContentLength(request: Request): number | null {
  const raw = request.headers.get("content-length");
  if (raw === null || raw.trim() === "") return null;
  const length = Number(raw);
  if (!Number.isFinite(length) || length < 0) return null;
  return length;
}
