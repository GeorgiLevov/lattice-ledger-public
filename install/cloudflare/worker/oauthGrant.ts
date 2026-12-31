import type { OAuthProviderId } from "./oauthClients";

export function providerRevKey(userId: string, provider: OAuthProviderId) {
  return "oauth-rev:" + userId + ":" + provider;
}

export function passwordRevKey(userId: string) {
  return "oauth-pass:" + userId;
}

export async function providerRevision(db: D1Database, userId: string, provider: OAuthProviderId) {
  const row = await db.prepare("SELECT value FROM meta WHERE key = ?")
    .bind(providerRevKey(userId, provider)).first<{ value: string }>();
  return row?.value ?? "0";
}

export async function bumpProviderRevision(db: D1Database, userId: string, provider: OAuthProviderId) {
  const value = crypto.randomUUID();
  await db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)").bind(providerRevKey(userId, provider), value).run();
  return value;
}

export async function markPasswordOauthReset(db: D1Database, userId: string, revision: string) {
  await db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)").bind(passwordRevKey(userId), revision).run();
}

export async function passwordOauthReset(db: D1Database, userId: string) {
  const row = await db.prepare("SELECT value FROM meta WHERE key = ?")
    .bind(passwordRevKey(userId)).first<{ value: string }>();
  return row?.value ?? null;
}
