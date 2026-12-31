import type { AppEnv } from "./types";

const IMMUTABLE_CACHE = "public, max-age=31536000, immutable";

const MIME_BY_EXT: Record<string, string[]> = {
  ".js": ["text/javascript", "application/javascript"],
  ".css": ["text/css"],
  ".woff2": ["font/woff2"],
  ".svg": ["image/svg+xml"],
  ".json": ["application/json"],
  ".wasm": ["application/wasm"],
  ".map": ["application/json"],
};

export async function serveStatic(request: Request, env: AppEnv): Promise<Response> {
  const url = new URL(request.url);
  const response = await env.ASSETS.fetch(request);
  if (!url.pathname.startsWith("/assets/")) return response;

  const contentType = mediaType(response.headers.get("content-type"));
  if (response.status === 404 || contentType === "text/html") {
    return missingAsset();
  }
  if (response.status !== 200 && response.status !== 304) return response;
  if (!hashedAssetTypeOk(url.pathname, contentType, response.status)) return response;

  const headers = new Headers(response.headers);
  headers.set("cache-control", IMMUTABLE_CACHE);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function missingAsset(): Response {
  return new Response("Not found", {
    status: 404,
    headers: {
      "content-type": "text/plain; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

function hashedAssetTypeOk(pathname: string, contentType: string, status: number): boolean {
  const allowed = MIME_BY_EXT[extension(pathname)];
  if (!allowed) return false;
  if (!contentType) return status === 304;
  return allowed.includes(contentType);
}

function mediaType(value: string | null): string {
  return (value ?? "").split(";")[0].trim().toLowerCase();
}

function extension(pathname: string): string {
  const slash = pathname.lastIndexOf("/");
  const dot = pathname.lastIndexOf(".");
  if (dot <= slash) return "";
  return pathname.slice(dot).toLowerCase();
}
