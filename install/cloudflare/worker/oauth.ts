import {
  insufficientScope,
  OAuthError,
  OAuthProvider,
  type OAuthHelpers,
  type OAuthResourceContext,
} from "@cloudflare/workers-oauth-provider";
import { authenticateSession } from "./auth";
import { oauthHostAllowed } from "./claim";
import { authorize } from "./consent";
import { applySecurityHeaders, json, readJson } from "./http";
import { createLatticeLedgerMcpHandler } from "./mcp";
import {
  accessForGrant, providerForRedirect, providerForRedirects, type NotebookAccess, type OAuthProviderId,
} from "./oauthClients";
import { bumpProviderRevision, passwordOauthReset, providerRevision } from "./oauthGrant";
import type { AppEnv } from "./types";

const RESOURCE_METADATA = "/.well-known/oauth-protected-resource";

export const oauthPaths = new Set([
  "/authorize",
  "/register",
  "/oauth/token",
  "/api/oauth/disconnect",
  "/api/oauth/status",
  "/.well-known/oauth-authorization-server",
  RESOURCE_METADATA,
  RESOURCE_METADATA + "/mcp",
]);

export type GrantProps = {
  userId: string;
  revision: string;
  provider?: OAuthProviderId;
  access?: NotebookAccess;
  providerRev?: string;
};
type ProviderEnv = AppEnv & { OAUTH_PROVIDER?: OAuthHelpers };
type ListedGrant = {
  id: string;
  metadata?: { name?: string; revision?: string };
  props?: GrantProps;
  scope?: string[];
  redirectUri?: string;
};

async function currentGrant(db: D1Database, userId: string | undefined, props: GrantProps) {
  if (!userId || userId !== props?.userId || !props.revision) return false;
  const user = await db.prepare("SELECT id FROM users WHERE id = ? AND updated_at = ?")
    .bind(userId, props.revision).first();
  if (!user) return false;
  const provider = props.provider ?? "chatgpt";
  return (props.providerRev ?? "0") === await providerRevision(db, userId, provider);
}

function grantProvider(grant: ListedGrant): OAuthProviderId {
  if (grant.props?.provider === "claude" || grant.metadata?.name === "Claude") return "claude";
  if (grant.redirectUri && providerForRedirect(grant.redirectUri) === "claude") return "claude";
  return "chatgpt";
}

async function readProvider(request: Request): Promise<OAuthProviderId> {
  const type = request.headers.get("content-type") ?? "";
  if (!type.includes("application/json")) return "chatgpt";
  const body = await readJson(request) as { provider?: string };
  if (body?.provider === "claude" || body?.provider === "chatgpt") return body.provider;
  return "chatgpt";
}

async function disconnect(request: Request, env: AppEnv, oauth: OAuthHelpers) {
  if (request.method !== "POST") return json({ error: "POST required" }, 405, { Allow: "POST" });
  if (request.headers.get("origin") !== new URL(request.url).origin) return json({ error: "Wrong origin" }, 403);
  if (request.headers.has("authorization") || request.headers.has("x-api-key")) {
    return json({ error: "Use the signed-in browser session" }, 401);
  }
  const session = await authenticateSession(env.DB, request);
  if (!session) return json({ error: "Sign in required" }, 401);
  const provider = await readProvider(request);
  await bumpProviderRevision(env.DB, session.userId, provider);

  let cursor: string | undefined;
  do {
    const page = await oauth.listUserGrants(session.userId, { cursor });
    for (const grant of page.items as ListedGrant[]) {
      if (grantProvider(grant) === provider) await oauth.revokeGrant(grant.id, session.userId);
    }
    cursor = page.cursor;
  } while (cursor);
  return json({ ok: true });
}

async function status(request: Request, env: AppEnv, oauth: OAuthHelpers) {
  if (request.method !== "GET") return json({ error: "GET required" }, 405, { Allow: "GET" });
  const session = await authenticateSession(env.DB, request);
  if (!session) return json({ error: "Sign in required" }, 401);
  const connected = { chatgpt: false, claude: false };
  const reset = await passwordOauthReset(env.DB, session.userId);
  let cursor: string | undefined;
  do {
    const page = await oauth.listUserGrants(session.userId, { cursor });
    for (const grant of page.items as ListedGrant[]) {
      if (reset && grant.metadata?.revision !== session.revision) continue;
      connected[grantProvider(grant)] = true;
    }
    cursor = page.cursor;
  } while (cursor);
  return json(connected);
}

function createProvider(origin: string) {
  return new OAuthProvider<ProviderEnv>({
    apiRoute: "/mcp",
    resourceMetadata: { resource: origin + "/mcp", authorization_servers: [origin] },
    authorizeEndpoint: "/authorize",
    tokenEndpoint: "/oauth/token",
    clientRegistrationEndpoint: "/register",
    scopesSupported: ["notebook", "notebook:write", "notebook:delete", "offline_access"],
    requiredScopes: ["notebook"],
    accessTokenTTL: 3600,
    refreshTokenTTL: 30 * 24 * 3600,
    clientRegistrationCallback({ clientMetadata }) {
      if (!providerForRedirects(clientMetadata.redirect_uris)) {
        return { code: "invalid_redirect_uri", description: "Only approved ChatGPT or Claude callbacks are allowed." };
      }
      return undefined;
    },
    async tokenExchangeCallback({ env, userId, props }) {
      if (!(await currentGrant(env.DB, userId, props))) {
        throw new OAuthError("invalid_grant", { description: "Reconnect to Lattice Ledger." });
      }
    },
    defaultHandler: {
      async fetch(request, env) {
        const url = new URL(request.url);
        const oauth = env.OAUTH_PROVIDER;
        if (!oauth) return json({ error: "OAuth unavailable" }, 503);
        if (url.pathname === "/api/oauth/disconnect") return disconnect(request, env, oauth);
        if (url.pathname === "/api/oauth/status") return status(request, env, oauth);
        if (url.pathname !== "/authorize") return json({ error: "Not found" }, 404);
        return authorize(request, env, oauth);
      },
    },
    apiHandler: {
      async fetch(request, env, ctx) {
        const { auth, props } = ctx as OAuthResourceContext<GrantProps>;
        if (!auth.scope.includes("notebook")) return insufficientScope(auth, ["notebook"]);
        if (!(await currentGrant(env.DB, auth.userId, props))) {
          return json({ error: "invalid_token" }, 401, {
            "WWW-Authenticate": `Bearer error="invalid_token", resource_metadata="${origin}${RESOURCE_METADATA}/mcp"`,
          });
        }
        const access = props.access ?? accessForGrant(props.provider, auth.scope);
        return createLatticeLedgerMcpHandler(env, props.userId, access)(request, env, ctx);
      },
    },
  });
}

export async function handleOAuth(request: Request, env: AppEnv, ctx: ExecutionContext) {
  const url = new URL(request.url);
  if (!(await oauthHostAllowed(env, url))) {
    return json({ error: "OAuth unavailable on this host" }, 404);
  }
  if (url.pathname === RESOURCE_METADATA) {
    url.pathname += "/mcp";
    request = new Request(url, request);
  }
  try {
    const response = await createProvider(url.origin).fetch(request, { ...env }, ctx);
    // The consent page supplies its own form-action and referrer policies.
    return url.pathname === "/authorize" ? response : applySecurityHeaders(response, request);
  } catch {
    return json({ error: "OAuth temporarily unavailable" }, 503);
  }
}
