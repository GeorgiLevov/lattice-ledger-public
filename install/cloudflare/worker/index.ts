import { authenticate } from "./auth";
import { handleApi, handleFile } from "./api";
import { applySecurityHeaders, corsHeaders, httpsRedirect, json } from "./http";
import { serveStatic } from "./static";
import { createLatticeLedgerMcpHandler } from "./mcp";
import { appendLocalLog } from "./locallog";
import { handleOAuth, oauthPaths } from "./oauth";
import { ensureSchema } from "./schema";
import type { AppEnv } from "./types";
import { restoreWelcomeGuideSafe } from "./welcome";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

async function schemaOrError(env: AppEnv, request: Request): Promise<Response | null> {
  try {
    await ensureSchema(env.DB);
    await restoreWelcomeGuideSafe(env.DB);
    return null;
  } catch (error) {
    await appendLocalLog(env.DB, "schema", "ensureSchema failed", {
      error: error instanceof Error ? error.message : String(error),
      stack: error instanceof Error ? error.stack : undefined,
    });
    return json({ error: "Unexpected server error", code: "internal" }, 500, undefined, request);
  }
}

function isWorkerFilePath(pathname: string): boolean {
  return pathname === "/files" || pathname.startsWith("/files/");
}

export default {
  async fetch(request: Request, env: AppEnv, ctx: ExecutionContext): Promise<Response> {
    const redirect = httpsRedirect(request);
    if (redirect) return redirect;

    const url = new URL(request.url);

    if (url.pathname === "/api" || url.pathname === "/files") {
      return json({ error: "Not found" }, 404, undefined, request);
    }

    if (url.pathname === "/api/health") {
      // Health reports schema failures itself. Do not convert them into a generic 500.
      return applySecurityHeaders(await handleApi(request, env), request);
    }

    if (oauthPaths.has(url.pathname)) {
      return handleOAuth(request, env, ctx);
    }

    if (url.pathname.startsWith("/api/")) {
      const schemaError = await schemaOrError(env, request);
      if (schemaError) return schemaError;
      return applySecurityHeaders(await handleApi(request, env), request);
    }

    // Keep file reads on the Worker so R2 objects stay behind auth.
    if (isWorkerFilePath(url.pathname)) {
      const id = url.pathname.slice("/files/".length);
      if (!id || !UUID_RE.test(id)) {
        return json({ error: "Not found" }, 404, undefined, request);
      }
      const schemaError = await schemaOrError(env, request);
      if (schemaError) return schemaError;
      return applySecurityHeaders(await handleFile(request, env, id), request);
    }

    if (url.pathname === "/mcp" || url.pathname.startsWith("/mcp/")) {
      const schemaError = await schemaOrError(env, request);
      if (schemaError) return schemaError;
      if (request.method === "OPTIONS") {
        return applySecurityHeaders(
          new Response(null, { status: 204, headers: corsHeaders(request) }),
          request,
        );
      }
      const apiKey = request.headers.has("x-api-key") || /^Bearer\s+iw_/i.test(request.headers.get("authorization") ?? "");
      if (!apiKey && env.OAUTH_KV) {
        return handleOAuth(request, env, ctx);
      }
      const user = await authenticate(env.DB, request);
      if (!user || user.via !== "api_key") {
        return json(
          {
            error: "API key required",
            hint: "Send Authorization: Bearer <api-key> or X-API-Key.",
          },
          401,
          { "www-authenticate": 'Bearer realm="lattice-ledger", charset="UTF-8"' },
          request,
        );
      }
      const handler = createLatticeLedgerMcpHandler(env, user.id);
      return applySecurityHeaders(await handler(request, env, ctx), request);
    }

    return applySecurityHeaders(await serveStatic(request, env), request);
  },
} satisfies ExportedHandler<AppEnv>;
