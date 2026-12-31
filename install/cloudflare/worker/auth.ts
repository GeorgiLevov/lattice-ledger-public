import {
  hashesEqual,
  hashPassword,
  passwordNeedsRehash,
  randomToken,
  sha256Hex,
  verifyPassword,
} from "./crypto";
import { cookieSecure, HttpError, nowIso } from "./http";
import { appendLocalLog } from "./locallog";
import type { AuthUser } from "./types";

const SESSION_COOKIE = "inkwell_session";
const SESSION_DAYS = 30;
export const MIN_PASSWORD = 8;
export const MAX_PASSWORD = 256;
const AUTH_FAILURE_LIMIT = 8;
const AUTH_FAILURE_WINDOW_MS = 15 * 60 * 1000;
const AUTH_RATE_KEY_SOURCE = "login";

let loginAttemptsReady = false;
let authRateKey: string | null = null;

export async function getSetupRequired(db: D1Database): Promise<boolean> {
  const row = await db.prepare(`SELECT id FROM users LIMIT 1`).first<{ id: string }>();
  return !row;
}

export async function setupAccount(db: D1Database, password: string): Promise<{ userId: string; sessionId: string }> {
  await assertAuthRateLimit(db);
  if (!(await getSetupRequired(db))) {
    await recordAuthFailure(db);
    throw new HttpError(409, "This workspace is already set up", "already_setup");
  }
  assertPassword(password);
  const userId = crypto.randomUUID();
  const stamp = nowIso();
  try {
    const inserted = await db
      .prepare(
        `INSERT INTO users (id, password_hash, created_at, updated_at)
         SELECT ?, ?, ?, ?
         WHERE NOT EXISTS (SELECT 1 FROM users)`,
      )
      .bind(userId, await hashPassword(password), stamp, stamp)
      .run();
    if (!inserted.meta.changes) {
      await recordAuthFailure(db);
      throw new HttpError(409, "This workspace is already set up", "already_setup");
    }
  } catch (error) {
    if (error instanceof HttpError) throw error;
    await recordAuthFailure(db);
    throw new HttpError(409, "This workspace is already set up", "already_setup");
  }
  await resolveSetupRace(db, userId);
  const sessionId = await createSession(db, userId);
  await clearAuthFailures(db);
  return { userId, sessionId };
}

export async function resolveSetupRace(db: D1Database, userId: string): Promise<void> {
  const countRow = await db.prepare(`SELECT COUNT(*) AS n FROM users`).first<{ n: number }>();
  const count = Number(countRow?.n ?? 0);
  if (count <= 1) return;
  const oldest = await db
    .prepare(`SELECT id FROM users ORDER BY created_at ASC, id ASC LIMIT 1`)
    .first<{ id: string }>();
  if (oldest && oldest.id === userId) return;
  await db.batch([
    db.prepare(`DELETE FROM sessions WHERE user_id = ?`).bind(userId),
    db.prepare(`DELETE FROM api_keys WHERE user_id = ?`).bind(userId),
    db.prepare(`DELETE FROM users WHERE id = ?`).bind(userId),
  ]);
  await recordAuthFailure(db);
  throw new HttpError(409, "This workspace is already set up", "already_setup");
}

export async function login(db: D1Database, password: string) {
  await assertAuthRateLimit(db);
  assertPassword(password);
  const user = await db
    .prepare(`SELECT id, password_hash, updated_at FROM users ORDER BY created_at ASC, id ASC LIMIT 1`)
    .first<{
      id: string;
      password_hash: string;
      updated_at: string;
    }>();
  if (!user) throw new HttpError(409, "Create a password to finish setup", "setup_required");
  const ok = await verifyPassword(password, user.password_hash);
  if (!ok) {
    await recordAuthFailure(db);
    await appendLocalLog(db, "auth", "login failed", { code: "invalid_password" });
    throw new HttpError(401, "That password is not correct", "invalid_password");
  }
  let revision = user.updated_at;
  if (passwordNeedsRehash(user.password_hash)) {
    revision = nowIso();
    await db
      .prepare(`UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ? AND updated_at = ?`)
      .bind(await hashPassword(password), revision, user.id, user.updated_at)
      .run();
  }
  const sessionId = await createSession(db, user.id, revision);
  await clearAuthFailures(db);
  return { userId: user.id, sessionId, revision };
}

export async function logout(db: D1Database, request: Request): Promise<void> {
  const sessionId = readCookie(request, SESSION_COOKIE);
  if (!sessionId) return;
  const sessionHash = await sha256Hex(sessionId);
  await db.prepare(`DELETE FROM sessions WHERE id = ?`).bind(sessionHash).run();
  await db.prepare(`DELETE FROM sessions WHERE id = ?`).bind(sessionId).run();
}

export async function changePassword(
  db: D1Database,
  userId: string,
  current: string,
  next: string,
): Promise<{ sessionId: string }> {
  await assertAuthRateLimit(db);
  assertPasswordLength(current);
  const user = await db.prepare(`SELECT password_hash FROM users WHERE id = ?`).bind(userId).first<{
    password_hash: string;
  }>();
  if (!user) throw new HttpError(401, "Sign in required", "unauthorized");
  if (!(await verifyPassword(current, user.password_hash))) {
    await recordAuthFailure(db);
    await appendLocalLog(db, "auth", "password change failed", { code: "invalid_password" });
    throw new HttpError(401, "Current password is not correct", "invalid_password");
  }
  assertPassword(next);
  await db
    .prepare(`UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?`)
    .bind(await hashPassword(next), nowIso(), userId)
    .run();
  await db.prepare(`DELETE FROM sessions WHERE user_id = ?`).bind(userId).run();
  await db.prepare(`DELETE FROM api_keys WHERE user_id = ?`).bind(userId).run();
  const sessionId = await createSession(db, userId);
  await clearAuthFailures(db);
  return { sessionId };
}

export async function authenticate(db: D1Database, request: Request): Promise<AuthUser | null> {
  const header = request.headers.get("authorization");
  const apiKeyHeader = request.headers.get("x-api-key");
  const bearer = header?.toLowerCase().startsWith("bearer ") ? header.slice(7).trim() : "";
  const apiKey = apiKeyHeader?.trim() || (bearer.startsWith("iw_") ? bearer : "");
  if (apiKey) {
    const hash = await sha256Hex(apiKey);
    const row = await db
      .prepare(`SELECT id, user_id, key_hash FROM api_keys WHERE key_hash = ?`)
      .bind(hash)
      .first<{ id: string; user_id: string; key_hash: string }>();
    if (row && (await hashesEqual(row.key_hash, hash))) {
      await db.prepare(`UPDATE api_keys SET last_used_at = ? WHERE id = ?`).bind(nowIso(), row.id).run();
      return { id: row.user_id, via: "api_key" };
    }
    return null;
  }

  const session = await authenticateSession(db, request);
  return session ? { id: session.userId, via: "session" } : null;
}

export async function authenticateSession(db: D1Database, request: Request) {
  const sessionId = readCookie(request, SESSION_COOKIE);
  if (!sessionId) return null;
  const sessionHash = await sha256Hex(sessionId);
  const session = await db
    .prepare(`SELECT s.id, s.user_id, s.expires_at, u.updated_at
              FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = ?`)
    .bind(sessionHash)
    .first<{ id: string; user_id: string; expires_at: string; updated_at: string }>();
  if (!session || !(await hashesEqual(session.id, sessionHash))) {
    await appendLocalLog(db, "auth", "session rejected", { code: "unauthorized" });
    return null;
  }
  if (Date.parse(session.expires_at) < Date.now()) {
    await db.prepare(`DELETE FROM sessions WHERE id = ?`).bind(session.id).run();
    return null;
  }
  return { userId: session.user_id, revision: session.updated_at };
}

export async function requireUser(db: D1Database, request: Request): Promise<AuthUser> {
  const user = await authenticate(db, request);
  if (!user) throw new HttpError(401, "Sign in required", "unauthorized");
  return user;
}

export function sessionCookie(request: Request, sessionId: string): string {
  const parts = [
    `${SESSION_COOKIE}=${sessionId}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${SESSION_DAYS * 24 * 60 * 60}`,
  ];
  if (cookieSecure(request)) parts.push("Secure");
  return parts.join("; ");
}

export function clearSessionCookie(request: Request): string {
  const parts = [`${SESSION_COOKIE}=`, "Path=/", "HttpOnly", "SameSite=Lax", "Max-Age=0"];
  if (cookieSecure(request)) parts.push("Secure");
  return parts.join("; ");
}

export async function createApiKey(
  db: D1Database,
  userId: string,
  name: string,
): Promise<{ id: string; name: string; prefix: string; key: string; createdAt: string }> {
  const key = `iw_${randomToken(24)}`;
  const id = crypto.randomUUID();
  const createdAt = nowIso();
  const prefix = key.slice(0, 10);
  await db
    .prepare(
      `INSERT INTO api_keys (id, user_id, name, key_hash, prefix, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .bind(id, userId, name.trim() || "Agent key", await sha256Hex(key), prefix, createdAt)
    .run();
  return { id, name: name.trim() || "Agent key", prefix, key, createdAt };
}

export async function listApiKeys(db: D1Database, userId: string) {
  const result = await db
    .prepare(
      `SELECT id, name, prefix, created_at, last_used_at FROM api_keys WHERE user_id = ? ORDER BY created_at DESC`,
    )
    .bind(userId)
    .all<{ id: string; name: string; prefix: string; created_at: string; last_used_at: string | null }>();
  return result.results.map((row) => ({
    id: row.id,
    name: row.name,
    prefix: row.prefix,
    createdAt: row.created_at,
    lastUsedAt: row.last_used_at,
  }));
}

export async function deleteApiKey(db: D1Database, userId: string, id: string): Promise<void> {
  await db.prepare(`DELETE FROM api_keys WHERE id = ? AND user_id = ?`).bind(id, userId).run();
}

export async function assertAuthRateLimit(db: D1Database): Promise<void> {
  await ensureLoginAttempts(db);
  const key = await getAuthRateKey();
  const windowStart = new Date(Date.now() - AUTH_FAILURE_WINDOW_MS).toISOString();
  await db.prepare(`DELETE FROM login_attempts WHERE attempted_at < ?`).bind(windowStart).run();
  const row = await db
    .prepare(
      `SELECT COUNT(*) AS n FROM login_attempts WHERE key = ? AND success = 0 AND attempted_at >= ?`,
    )
    .bind(key, windowStart)
    .first<{ n: number }>();
  if (Number(row?.n ?? 0) >= AUTH_FAILURE_LIMIT) {
    throw new HttpError(429, "Too many attempts. Try again later.", "rate_limited");
  }
}

export async function recordAuthFailure(db: D1Database): Promise<void> {
  await ensureLoginAttempts(db);
  await db
    .prepare(`INSERT INTO login_attempts (id, key, attempted_at, success) VALUES (?, ?, ?, 0)`)
    .bind(crypto.randomUUID(), await getAuthRateKey(), nowIso())
    .run();
}

async function clearAuthFailures(db: D1Database): Promise<void> {
  await ensureLoginAttempts(db);
  await db.prepare(`DELETE FROM login_attempts WHERE key = ?`).bind(await getAuthRateKey()).run();
}

async function ensureLoginAttempts(db: D1Database): Promise<void> {
  if (loginAttemptsReady) return;
  await db
    .prepare(
      `CREATE TABLE IF NOT EXISTS login_attempts (
        id TEXT PRIMARY KEY,
        key TEXT NOT NULL,
        attempted_at TEXT NOT NULL,
        success INTEGER NOT NULL DEFAULT 0
      )`,
    )
    .run();
  await db
    .prepare(`CREATE INDEX IF NOT EXISTS idx_login_attempts_key_time ON login_attempts(key, attempted_at)`)
    .run();
  loginAttemptsReady = true;
}

async function getAuthRateKey(): Promise<string> {
  if (!authRateKey) authRateKey = await sha256Hex(AUTH_RATE_KEY_SOURCE);
  return authRateKey;
}

async function createSession(db: D1Database, userId: string, revision?: string): Promise<string> {
  const sessionId = randomToken(32);
  const sessionHash = await sha256Hex(sessionId);
  const created = new Date();
  const expires = new Date(created.getTime() + SESSION_DAYS * 24 * 60 * 60 * 1000);
  const inserted = await db
    .prepare(`INSERT INTO sessions (id, user_id, expires_at, created_at)
              SELECT ?, id, ?, ? FROM users WHERE id = ? AND (? IS NULL OR updated_at = ?)`)
    .bind(sessionHash, expires.toISOString(), created.toISOString(), userId, revision ?? null, revision ?? null)
    .run();
  if (!inserted.meta.changes) throw new HttpError(401, "Please sign in again", "login_changed");
  return sessionId;
}

function readCookie(request: Request, name: string): string | null {
  const header = request.headers.get("cookie");
  if (!header) return null;
  for (const part of header.split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return rest.join("=");
  }
  return null;
}

function assertPassword(password: string): void {
  if (typeof password !== "string" || password.length < MIN_PASSWORD) {
    throw new HttpError(400, `Password must be at least ${MIN_PASSWORD} characters`, "weak_password");
  }
  if (password.length > MAX_PASSWORD) {
    throw new HttpError(400, `Password must be at most ${MAX_PASSWORD} characters`, "weak_password");
  }
}

function assertPasswordLength(password: string): void {
  if (typeof password !== "string" || password.length > MAX_PASSWORD) {
    throw new HttpError(400, `Password must be at most ${MAX_PASSWORD} characters`, "weak_password");
  }
}
