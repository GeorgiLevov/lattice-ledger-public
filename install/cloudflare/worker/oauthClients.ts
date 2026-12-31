export type OAuthProviderId = "chatgpt" | "claude";
export type NotebookAccess = "full" | "read" | "write" | "delete";

export const CHATGPT_CALLBACK = "https://chatgpt.com/connector_platform_oauth_redirect";
export const CLAUDE_CALLBACK = "https://claude.ai/api/mcp/auth_callback";

export function providerForRedirect(uri: string): OAuthProviderId | null {
  if (uri === CHATGPT_CALLBACK) return "chatgpt";
  if (uri === CLAUDE_CALLBACK) return "claude";
  try {
    const url = new URL(uri);
    if (url.protocol === "http:" && (url.hostname === "localhost" || url.hostname === "127.0.0.1")
      && url.pathname === "/callback" && !url.search && !url.hash && !url.username && !url.password) {
      return "claude";
    }
  } catch {
    return null;
  }
  return null;
}

export function providerForRedirects(uris: unknown): OAuthProviderId | null {
  if (!Array.isArray(uris) || uris.length === 0) return null;
  const providers = new Set(uris.map(uri => typeof uri === "string" ? providerForRedirect(uri) : null));
  if (providers.size !== 1 || providers.has(null)) return null;
  return [...providers][0] ?? null;
}

export function accessForGrant(provider: OAuthProviderId | undefined, scope: string[]): NotebookAccess {
  if (provider !== "claude") return "full";
  const write = scope.includes("notebook:write");
  const remove = scope.includes("notebook:delete");
  const access = write && remove ? "full" : write ? "write" : remove ? "delete" : "read";
  return access;
}

export function toolsForAccess(access: NotebookAccess) {
  const read = ["get_workspace", "get_storage_status", "search_documents", "list_folders", "list_documents", "get_document"];
  const write = ["create_folder", "update_folder", "create_document", "update_document"];
  const remove = ["delete_folder", "delete_document"];
  const tools = access === "full" ? [...read, ...write, ...remove]
    : access === "write" ? [...read, ...write]
    : access === "delete" ? [...read, ...remove]
    : read;
  return new Set(tools);
}
