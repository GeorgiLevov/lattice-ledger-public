import { AuthorizationError, type AuthRequest, type OAuthHelpers } from "@cloudflare/workers-oauth-provider";
import { authenticateSession, login, MAX_PASSWORD, sessionCookie } from "./auth";
import { HttpError, securityHeaders } from "./http";
import {
  accessForGrant, CHATGPT_CALLBACK, CLAUDE_CALLBACK, providerForRedirect, type OAuthProviderId,
} from "./oauthClients";
import { providerRevision } from "./oauthGrant";
import type { AppEnv } from "./types";

export const CALLBACK = CHATGPT_CALLBACK;

function escapeHtml(text: string) {
  return text.replace(/[&<>"']/g, char => `&#${char.charCodeAt(0)};`);
}

function providerName(provider: OAuthProviderId) {
  return provider === "claude" ? "Claude" : "ChatGPT";
}

function page(request: Request, provider: OAuthProviderId, body: string, status: number, headers = new Headers()) {
  for (const [name, value] of Object.entries(securityHeaders(request))) headers.set(name, value);
  headers.set("Content-Type", "text/html; charset=utf-8");
  headers.set("Cache-Control", "no-store");
  headers.set("Referrer-Policy", "same-origin");
  const callbacks = provider === "claude"
    ? `${CLAUDE_CALLBACK} http://localhost:* http://127.0.0.1:*`
    : CHATGPT_CALLBACK;
  headers.set("Content-Security-Policy",
    `default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self' ${callbacks}`);
  const name = providerName(provider);
  return new Response(`<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Connect ${name} · Lattice Ledger</title>
<style>
*{box-sizing:border-box}body{margin:0;padding:20px 12px;display:grid;place-items:center;min-height:100svh;background:#f4f5fa;color:#1c1e2b;font:16px/1.5 system-ui}
main{width:min(100%,28rem);min-width:0;padding:clamp(20px,6vw,34px);background:white;border-radius:18px;box-shadow:0 10px 42px #1c1e2b12;overflow-wrap:anywhere}
header{display:flex;align-items:center;gap:10px;font-weight:650}h1{font-size:1.5rem;line-height:1.22;margin:24px 0 12px}
p{color:#494d61;font-size:.925rem}ul{padding-left:22px}li+li{margin-top:6px}
form{border-top:1px solid #e2e4ec;padding-top:20px}label{font-weight:600;font-size:.925rem}
input,button{border:1px solid #b8bed0;border-radius:9px;padding:10px 14px;font:inherit}
input[type=password]{width:100%;margin:6px 0 18px}footer{display:flex;gap:12px;flex-wrap:wrap}button{flex:1;background:white;color:inherit;cursor:pointer;font-weight:600}
button[value=approve]{background:#2856d8;color:white;border-color:#2856d8}button:hover{filter:brightness(.93)}[role=alert]{color:#ad2335}
.choice{display:flex;gap:8px;align-items:flex-start;margin:8px 0;font-weight:500}
</style></head>
<body><main><header><img src="/logo-light.svg" width="32" height="32" alt="">Lattice Ledger</header>
${body}</main></body></html>`, { status, headers });
}

async function consentPage(
  request: Request, oauth: OAuthHelpers, auth: AuthRequest, signedIn: boolean, error?: HttpError,
  choices: { write?: boolean; delete?: boolean } = {},
) {
  const provider = providerForRedirect(auth.redirectUri) ?? "chatgpt";
  const details = await oauth.describeConsent(auth);
  const { headers, handle } = await oauth.beginConsent(auth);
  const name = providerName(provider);
  const host = provider === "claude" ? new URL(auth.redirectUri).hostname : "chatgpt.com";
  const loopback = provider === "claude" && (host === "localhost" || host === "127.0.0.1");
  const permissions = provider === "claude"
    ? `<p>Claude can read this notebook. Choose any extra access.</p>
<label class="choice"><input type="checkbox" name="write" value="1"${choices.write ? " checked" : ""}> Allow creating and editing pages and folders</label>
<label class="choice"><input type="checkbox" name="delete" value="1"${choices.delete ? " checked" : ""}> Allow deleting pages and folders</label>`
    : `<p>ChatGPT will be able to</p>
<ul><li>Search and read all pages and check storage limits.</li>
<li>Create, edit, move and delete pages and folders.</li>
${auth.scope.includes("offline_access") ? "<li>Stay connected when you’re signed out.</li>" : ""}</ul>`;
  return page(request, provider, `<h1>Connect your notebook to ${name}?</h1>
<p>The app calls itself <strong><bdi>${escapeHtml(details.clientName)}</bdi></strong>. This name is unverified.
Continue only if you started this connection on <strong>${escapeHtml(host)}</strong>, where you’ll return.</p>
${loopback ? "<p>This connection returns to a local address on this computer. Continue only if you started it from Claude Code.</p>" : ""}
<p>You can disconnect ${name} in Lattice Ledger Settings.</p>
<form method="post" action="/authorize">
<input type="hidden" name="handle" value="${escapeHtml(handle)}">
${permissions}
${error ? `<p role="alert">${escapeHtml(error.message)}</p>` : ""}
${signedIn ? "" : `<label for="password">Lattice Ledger password</label>
<input id="password" name="password" type="password" autocomplete="current-password" maxlength="${MAX_PASSWORD}" required>`}
<footer><button name="decision" value="deny" formnovalidate>Deny</button>
<button name="decision" value="approve">Allow</button></footer>
</form>`, error?.status ?? 200, headers);
}

function grantedScope(auth: AuthRequest, form: FormData, provider: OAuthProviderId) {
  const scope = ["notebook"];
  if (provider === "claude") {
    if (form.get("write") === "1") scope.push("notebook:write");
    if (form.get("delete") === "1") scope.push("notebook:delete");
  } else {
    for (const extra of ["notebook:write", "notebook:delete"]) {
      if (auth.scope.includes(extra)) scope.push(extra);
    }
  }
  if (auth.scope.includes("offline_access")) scope.push("offline_access");
  return scope;
}

export async function authorize(request: Request, env: AppEnv, oauth: OAuthHelpers): Promise<Response> {
  const invalid = (status: number, provider: OAuthProviderId = "chatgpt") => page(request, provider,
    `<h1>Connection unavailable</h1><p>Return to ${providerName(provider)} and start a new connection in this browser.</p>`, status);
  try {
    if (request.method === "GET") {
      const auth = await oauth.parseAuthRequest(request);
      const provider = providerForRedirect(auth.redirectUri);
      if (!provider || auth.codeChallengeMethod !== "S256" ||
          !/^[A-Za-z0-9_-]{43}$/.test(auth.codeChallenge ?? "") ||
          !auth.scope.includes("notebook") ||
          auth.scope.some(s => !["notebook", "notebook:write", "notebook:delete", "offline_access"].includes(s))) {
        return invalid(400, provider ?? "chatgpt");
      }
      return await consentPage(request, oauth, auth, !!(await authenticateSession(env.DB, request)));
    }
    if (request.method !== "POST") return invalid(405);
    if (request.headers.get("Origin") !== new URL(request.url).origin) return invalid(403);
    if (request.headers.get("Content-Type")?.split(";")[0].trim() !== "application/x-www-form-urlencoded") {
      return invalid(415);
    }
    const form = await request.formData();
    const handle = form.get("handle");
    if (typeof handle !== "string" || handle.length > 256) return invalid(400);
    if (form.get("decision") === "deny") {
      const denied = await oauth.denyConsent(request, handle);
      return new Response(null, { status: 302, headers: denied.headers });
    }
    if (form.get("decision") !== "approve") return invalid(400);
    const approved = await oauth.approveConsent(request, handle);
    const provider = providerForRedirect(approved.request.redirectUri);
    if (!provider) return invalid(400);
    const headers = approved.headers;
    let identity = await authenticateSession(env.DB, request);
    if (!identity) {
      try {
        const signedIn = await login(env.DB, String(form.get("password") ?? ""));
        headers.append("Set-Cookie", sessionCookie(request, signedIn.sessionId));
        identity = { userId: signedIn.userId, revision: signedIn.revision };
      } catch (error) {
        if (!(error instanceof HttpError)) throw error;
        const retry = await consentPage(request, oauth, approved.request, false, error, {
          write: form.get("write") === "1", delete: form.get("delete") === "1",
        });
        retry.headers.append("Set-Cookie", headers.get("Set-Cookie")!);
        return retry;
      }
    }
    const scope = grantedScope(approved.request, form, provider);
    const { redirectTo } = await oauth.completeAuthorization({
      request: approved.request,
      userId: identity.userId,
      metadata: { name: providerName(provider), revision: identity.revision },
      scope,
      props: {
        ...identity, provider, access: accessForGrant(provider, scope),
        providerRev: await providerRevision(env.DB, identity.userId, provider),
      },
    });
    headers.set("Location", redirectTo);
    return new Response(null, { status: 303, headers });
  } catch (error) {
    return invalid(error instanceof AuthorizationError ? 400 : 500);
  }
}
