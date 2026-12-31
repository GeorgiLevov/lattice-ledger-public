export class HttpError extends Error {
  status: number;
  code: string;

  constructor(status: number, message: string, code = "error") {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/** Maximum JSON request body size accepted by `readJson`. */
export const MAX_JSON_BODY_BYTES = 1_000_000;

const LOCAL_HTTP_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

export function json(
  data: unknown,
  status = 200,
  headers?: HeadersInit,
  request?: Request,
): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: mergeHeaders(
      {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
      },
      securityHeaders(request),
      corsHeaders(request),
      headers,
    ),
  });
}

export function empty(status = 204, headers?: HeadersInit, request?: Request): Response {
  return new Response(null, {
    status,
    headers: mergeHeaders(securityHeaders(request), corsHeaders(request), headers),
  });
}

/**
 * CORS headers for this app. Never uses `*`.
 * Reflects `Origin` only when it matches the request URL origin; otherwise ACAO is omitted.
 * Pass `request` from callers so the Origin check can run.
 */
export function corsHeaders(request?: Request): Record<string, string> {
  const headers: Record<string, string> = {
    "access-control-allow-headers": "Authorization, Content-Type, X-API-Key",
    "access-control-allow-methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
    vary: "Origin",
  };

  const allowedOrigin = matchingRequestOrigin(request);
  if (allowedOrigin) {
    headers["access-control-allow-origin"] = allowedOrigin;
  }

  return headers;
}

/**
 * Browser security headers for HTML, API, and asset responses.
 * `index.ts` should apply these to every response, including `env.ASSETS.fetch()`.
 * HSTS is added only when the request is HTTPS.
 */
export function securityHeaders(request?: Request): Record<string, string> {
  const headers: Record<string, string> = {
    "content-security-policy": [
      "default-src 'self'",
      "script-src 'self'",
      "style-src 'self' 'unsafe-inline'",
      "font-src 'self' data:",
      "img-src 'self' data: blob: https:",
      "connect-src 'self'",
      "worker-src 'self' blob:",
      "object-src 'none'",
      "base-uri 'self'",
      "form-action 'self'",
      "frame-ancestors 'none'",
    ].join("; "),
    "referrer-policy": "strict-origin-when-cross-origin",
    "x-content-type-options": "nosniff",
    "x-frame-options": "DENY",
    "permissions-policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
  };

  if (request && isHttpsRequest(request)) {
    headers["strict-transport-security"] = "max-age=31536000; includeSubDomains";
  }

  return headers;
}

/** Copy a response and attach security headers without dropping existing ones. */
export function applySecurityHeaders(response: Response, request: Request): Response {
  const headers = new Headers(response.headers);
  for (const [name, value] of Object.entries(securityHeaders(request))) {
    headers.set(name, value);
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

/**
 * Redirect HTTP to HTTPS, except local development hosts.
 * `index.ts` should call this at the start of `fetch` and return the response when non-null:
 *
 * ```
 * const redirect = httpsRedirect(request);
 * if (redirect) return redirect;
 * ```
 */
export function httpsRedirect(request: Request): Response | null {
  const url = new URL(request.url);
  if (url.protocol !== "http:") return null;
  if (isLocalHttpHost(url.hostname)) return null;
  url.protocol = "https:";
  return applySecurityHeaders(Response.redirect(url.toString(), 308), request);
}

export function errorResponse(error: unknown, request?: Request, path?: string): Response {
  if (error instanceof HttpError) {
    const headers =
      error.status === 401
        ? { "www-authenticate": 'Bearer realm="lattice-ledger", charset="UTF-8"' }
        : undefined;
    return json({ error: error.message, code: error.code }, error.status, headers, request);
  }

  const message = error instanceof Error ? error.message : "Unexpected error";
  const stack = error instanceof Error ? error.stack : undefined;
  const resolvedPath = path ?? (request ? new URL(request.url).pathname : undefined);
  console.error({
    message: "unhandled error",
    error: message,
    ...(stack ? { stack } : {}),
    ...(resolvedPath ? { path: resolvedPath } : {}),
  });
  return json({ error: "Unexpected server error", code: "internal" }, 500, undefined, request);
}

export async function readJson<T>(request: Request, maxBytes = MAX_JSON_BODY_BYTES): Promise<T> {
  const declaredLength = parseContentLength(request.headers.get("content-length"));
  if (declaredLength !== null && declaredLength > maxBytes) {
    throw new HttpError(413, "Request body is too large", "payload_too_large");
  }

  let parsed: unknown;
  try {
    const text = await readBodyTextCapped(request, maxBytes);
    parsed = JSON.parse(text) as unknown;
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(400, "Request body must be JSON", "invalid_json");
  }

  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new HttpError(400, "Request body must be a JSON object", "invalid_json");
  }

  return parsed as T;
}

export async function readBytes(request: Request, maxBytes: number): Promise<Uint8Array> {
  const declaredLength = parseContentLength(request.headers.get("content-length"));
  if (declaredLength !== null && declaredLength > maxBytes) {
    throw new HttpError(413, "Request body is too large", "payload_too_large");
  }
  if (!request.body) return new Uint8Array();

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new HttpError(413, "Request body is too large", "payload_too_large");
      }
      chunks.push(value);
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // The lock may already be released after cancel().
    }
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

export function nowIso(): string {
  return new Date().toISOString();
}

export function nextRevision(previous: string) {
  const time = Date.parse(previous);
  return new Date(Math.max(Date.now(), Number.isFinite(time) ? time + 1 : 0)).toISOString();
}

/**
 * Session cookies should be `Secure` everywhere except local HTTP development.
 * HTTPS and `*.workers.dev` always require `Secure`.
 */
export function cookieSecure(request: Request): boolean {
  const url = new URL(request.url);
  if (url.protocol === "https:") return true;
  if (isWorkersDevHost(url.hostname)) return true;
  return !isLocalHttpHost(url.hostname);
}

function matchingRequestOrigin(request?: Request): string | null {
  if (!request) return null;
  const originHeader = request.headers.get("Origin");
  if (!originHeader) return null;
  try {
    const requestOrigin = new URL(request.url).origin;
    const incomingOrigin = new URL(originHeader).origin;
    return incomingOrigin === requestOrigin ? incomingOrigin : null;
  } catch {
    return null;
  }
}

function isHttpsRequest(request: Request): boolean {
  return new URL(request.url).protocol === "https:";
}

function isWorkersDevHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return host === "workers.dev" || host.endsWith(".workers.dev");
}

function isLocalHttpHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return LOCAL_HTTP_HOSTS.has(host) || host.endsWith(".localhost");
}

function parseContentLength(value: string | null): number | null {
  if (value === null || value.trim() === "") return null;
  const length = Number(value);
  if (!Number.isFinite(length) || length < 0) return null;
  return length;
}

async function readBodyTextCapped(request: Request, maxBytes: number): Promise<string> {
  if (!request.body) return "";

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new HttpError(413, "Request body is too large", "payload_too_large");
      }
      chunks.push(value);
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // The lock may already be released after cancel().
    }
  }

  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

function mergeHeaders(...parts: Array<HeadersInit | Record<string, string> | undefined>): Headers {
  const headers = new Headers();
  for (const part of parts) {
    if (!part) continue;
    new Headers(part).forEach((value, name) => {
      headers.set(name, value);
    });
  }
  return headers;
}
