import { hashesEqual, sha256Hex } from "./crypto";
import {
  getSetupRequired,
  MAX_PASSWORD,
  MIN_PASSWORD,
  recordAuthFailure,
  setupAccount,
} from "./auth";
import { HttpError, nowIso } from "./http";
import { appendLocalLog } from "./locallog";
import type { AppEnv } from "./types";

const CLAIM_TTL_MS = 24 * 60 * 60 * 1000;
const CLAIM_SECRET_MIN = 16;
const CLAIM_SECRET_MAX = 256;
const MCP_ORIGIN_KEY = "mcp_origin";
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

type ClaimRow = {
  secret_hash: string;
  expires_at: string;
  redeemed_at: string | null;
};

export type SetupStatus = {
  setupRequired: boolean;
  claimRequired: boolean;
  setupClosed: boolean;
};

export function setupRequiresClaim(env: AppEnv): boolean {
  if (secretConfigured(env)) return true;
  const mode = env.SETUP_MODE?.trim();
  return !!mode && mode !== "open";
}

export async function readSetupStatus(env: AppEnv): Promise<SetupStatus> {
  const open = await getSetupRequired(env.DB);
  if (!open) return { setupRequired: false, claimRequired: false, setupClosed: false };
  if (!setupRequiresClaim(env)) return { setupRequired: true, claimRequired: false, setupClosed: false };

  const secret = readConfiguredSecret(env);
  if (!secret) return { setupRequired: false, claimRequired: false, setupClosed: true };

  await ensureClaimTable(env.DB);
  const row = await syncClaimRow(env.DB, secret);
  if (row.redeemed_at) {
    if (await getSetupRequired(env.DB)) {
      return { setupRequired: true, claimRequired: true, setupClosed: false };
    }
    return { setupRequired: false, claimRequired: false, setupClosed: true };
  }
  if (Date.parse(row.expires_at) <= Date.now()) {
    return { setupRequired: false, claimRequired: false, setupClosed: true };
  }
  return { setupRequired: true, claimRequired: true, setupClosed: false };
}

export async function setupWorkspace(
  env: AppEnv,
  password: string,
  claimSecret: string | undefined,
  origin: string,
): Promise<{ userId: string; sessionId: string }> {
  if (!(await getSetupRequired(env.DB))) return setupAccount(env.DB, password);
  if (!setupRequiresClaim(env)) return setupAccount(env.DB, password);
  assertPasswordShape(password);
  await assertClaim(env, claimSecret);
  const created = await setupAccount(env.DB, password);
  await markClaimRedeemed(env.DB);
  await pinMcpOrigin(env, origin);
  return created;
}

export function resolveMcpResource(env: AppEnv, url: URL): string | null {
  if (!derivesMcpResource(env)) return env.MCP_RESOURCE?.trim() || null;
  const expected = url.origin + "/mcp";
  if (LOCAL_HOSTS.has(url.hostname)) return expected;
  if (url.protocol !== "https:") return null;
  return expected;
}

export async function oauthHostAllowed(env: AppEnv, url: URL): Promise<boolean> {
  if (!env.OAUTH_KV) return false;
  if (derivesMcpResource(env)) {
    if (!resolveMcpResource(env, url)) return false;
    try {
      const pinned = await readPinnedOrigin(env.DB);
      return pinned === url.origin;
    } catch {
      return false;
    }
  }
  return LOCAL_HOSTS.has(url.hostname) || env.MCP_RESOURCE === url.origin + "/mcp";
}

export function derivesMcpResource(env: AppEnv): boolean {
  return env.MCP_RESOURCE?.trim() === "auto";
}

async function assertClaim(env: AppEnv, submitted: string | undefined): Promise<void> {
  const configured = readConfiguredSecret(env);
  if (!configured) {
    await failClaim(env, "claim closed", "setup_closed");
    throw closed();
  }
  if (typeof submitted !== "string" || submitted.length < CLAIM_SECRET_MIN || submitted.length > CLAIM_SECRET_MAX) {
    await failClaim(env, "claim rejected", "invalid_claim");
    throw wrongSecret();
  }

  await ensureClaimTable(env.DB);
  const row = await syncClaimRow(env.DB, configured);
  const submittedHash = await sha256Hex(submitted);
  const matches = await hashesEqual(submittedHash, row.secret_hash);
  if (!matches) {
    await failClaim(env, "claim rejected", "invalid_claim");
    throw wrongSecret();
  }
  if (row.redeemed_at) {
    if (await getSetupRequired(env.DB)) return;
    await failClaim(env, "claim rejected", "setup_closed");
    throw closed();
  }
  if (Date.parse(row.expires_at) <= Date.now()) {
    await failClaim(env, "claim rejected", "setup_closed");
    throw closed();
  }
}

async function markClaimRedeemed(db: D1Database): Promise<void> {
  await ensureClaimTable(db);
  await db
    .prepare(`UPDATE setup_claim SET redeemed_at = ? WHERE id = 1 AND redeemed_at IS NULL`)
    .bind(nowIso())
    .run();
}

async function pinMcpOrigin(env: AppEnv, origin: string): Promise<void> {
  if (!derivesMcpResource(env) || !origin) return;
  try {
    await env.DB.prepare(`INSERT OR IGNORE INTO meta (key, value) VALUES (?, ?)`).bind(MCP_ORIGIN_KEY, origin).run();
  } catch {
    // Schema creation on the next request still records the origin on recovery.
  }
}

async function readPinnedOrigin(db: D1Database): Promise<string | null> {
  const row = await db.prepare(`SELECT value FROM meta WHERE key = ?`).bind(MCP_ORIGIN_KEY).first<{ value: string }>();
  return row?.value ?? null;
}

async function syncClaimRow(db: D1Database, secret: string): Promise<ClaimRow> {
  const hash = await sha256Hex(secret);
  const existing = await readClaimRow(db);
  if (!existing) {
    const expires = new Date(Date.now() + CLAIM_TTL_MS).toISOString();
    await db
      .prepare(`INSERT OR IGNORE INTO setup_claim (id, secret_hash, expires_at, redeemed_at) VALUES (1, ?, ?, NULL)`)
      .bind(hash, expires)
      .run();
    return (await readClaimRow(db)) ?? { secret_hash: hash, expires_at: expires, redeemed_at: null };
  }
  if (!existing.redeemed_at && !(await hashesEqual(existing.secret_hash, hash))) {
    const expires = new Date(Date.now() + CLAIM_TTL_MS).toISOString();
    await db
      .prepare(`UPDATE setup_claim SET secret_hash = ?, expires_at = ? WHERE id = 1 AND redeemed_at IS NULL`)
      .bind(hash, expires)
      .run();
    return { secret_hash: hash, expires_at: expires, redeemed_at: null };
  }
  return existing;
}

async function readClaimRow(db: D1Database): Promise<ClaimRow | null> {
  return db.prepare(`SELECT secret_hash, expires_at, redeemed_at FROM setup_claim WHERE id = 1`).first<ClaimRow>();
}

async function ensureClaimTable(db: D1Database): Promise<void> {
  await db
    .prepare(
      `CREATE TABLE IF NOT EXISTS setup_claim (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        secret_hash TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        redeemed_at TEXT
      )`,
    )
    .run();
}

function secretConfigured(env: AppEnv): boolean {
  return typeof env.SETUP_CLAIM_SECRET === "string" && env.SETUP_CLAIM_SECRET.trim().length > 0;
}

function readConfiguredSecret(env: AppEnv): string | null {
  const secret = env.SETUP_CLAIM_SECRET;
  if (typeof secret !== "string") return null;
  const trimmed = secret.trim();
  if (trimmed.length < CLAIM_SECRET_MIN || trimmed.length > CLAIM_SECRET_MAX) return null;
  return trimmed;
}

function assertPasswordShape(password: string): void {
  if (typeof password !== "string" || password.length < MIN_PASSWORD) {
    throw new HttpError(400, `Password must be at least ${MIN_PASSWORD} characters`, "weak_password");
  }
  if (password.length > MAX_PASSWORD) {
    throw new HttpError(400, `Password must be at most ${MAX_PASSWORD} characters`, "weak_password");
  }
}

async function failClaim(env: AppEnv, message: string, code: string): Promise<void> {
  await recordAuthFailure(env.DB);
  await appendLocalLog(env.DB, "auth", message, { code });
}

function closed(): HttpError {
  return new HttpError(403, "Setup is closed", "setup_closed");
}

function wrongSecret(): HttpError {
  return new HttpError(403, "That claim secret is not correct", "invalid_claim");
}
