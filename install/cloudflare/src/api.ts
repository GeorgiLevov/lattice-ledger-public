import type { MovingPage, SidebarMove, SidebarResult } from "./sidebarOrder";
import type {
  ApiErrorBody,
  ApiKeyRecord,
  AuthStatus,
  DocumentRecord,
  DocumentSummary,
  Folder,
  StorageStatus,
  Workspace,
} from "./types";

export class ApiError extends Error {
  readonly status: number;
  readonly code: string | undefined;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    ...init,
    credentials: "include",
    headers: {
      ...(init?.body instanceof FormData ? {} : { "content-type": "application/json" }),
      ...init?.headers,
    },
  });
  if (!response.ok) {
    let message = `Request failed (${response.status})`;
    let code: string | undefined;
    try {
      const body = (await response.json()) as ApiErrorBody;
      if (body.error) message = body.error;
      if (body.code) code = body.code;
    } catch {
      // Keep the status text when the body is not JSON.
    }
    throw new ApiError(message, response.status, code);
  }
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

export const api = {
  status: () => request<AuthStatus>("/api/auth/status"),
  storage: () => request<StorageStatus>("/api/storage"),
  setup: (password: string, claimSecret?: string) =>
    request<{ ok: true }>("/api/auth/setup", {
      method: "POST",
      body: JSON.stringify(claimSecret ? { password, claimSecret } : { password }),
    }),
  login: (password: string) =>
    request<{ ok: true }>("/api/auth/login", { method: "POST", body: JSON.stringify({ password }) }),
  disconnectChatGPT: () => request<{ ok: true }>("/api/oauth/disconnect", {
    method: "POST", body: JSON.stringify({ provider: "chatgpt" }),
  }),
  disconnectClaude: () => request<{ ok: true }>("/api/oauth/disconnect", {
    method: "POST", body: JSON.stringify({ provider: "claude" }),
  }),
  oauthStatus: () => request<{ chatgpt: boolean; claude: boolean }>("/api/oauth/status"),
  logout: () => request<{ ok: true }>("/api/auth/logout", { method: "POST" }),
  changePassword: (currentPassword: string, newPassword: string) =>
    request<{ ok: true }>("/api/auth/password", {
      method: "POST",
      body: JSON.stringify({ currentPassword, newPassword }),
    }),
  moveSidebar: (move: SidebarMove & { revision: string | null; expectedUpdatedAt?: string; pages?: MovingPage[] }) =>
    request<SidebarResult>("/api/sidebar/move", {
      method: "POST", body: JSON.stringify(move),
    }),
  undoSidebar: (revision: string) => request<SidebarResult>("/api/sidebar/undo", {
    method: "POST", body: JSON.stringify({ revision }),
  }),
  workspace: (signal?: AbortSignal) => request<Workspace>("/api/workspace", { signal }),
  search: (q: string, cursor?: string, signal?: AbortSignal) => {
    const params = new URLSearchParams({ q });
    if (cursor) params.set("cursor", cursor);
    return request<{ results: DocumentSummary[]; nextCursor?: string }>(`/api/search?${params}`, { signal });
  },
  listDocuments: (folderId: string | null, cursor: string, signal?: AbortSignal) => {
    const params = new URLSearchParams({ folderId: folderId ?? "root", cursor });
    return request<{ documents: DocumentSummary[]; nextCursor?: string }>(`/api/documents?${params}`, { signal });
  },
  createFolder: (name: string, parentId?: string | null) =>
    request<{ folder: Folder }>("/api/folders", {
      method: "POST",
      body: JSON.stringify({ name, parentId }),
    }),
  updateFolder: (id: string, patch: { name?: string; parentId?: string | null; icon?: string | null }) =>
    request<{ folder: Folder }>(`/api/folders/${id}`, { method: "PATCH", body: JSON.stringify(patch) }),
  deleteFolder: (id: string) => request<{ ok: true }>(`/api/folders/${id}`, { method: "DELETE" }),
  createDocument: (input: { title?: string; folderId?: string | null; markdown?: string; icon?: string | null; content?: unknown[]; coverUrl?: string | null }) =>
    request<{ document: DocumentRecord }>("/api/documents", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  getDocument: (id: string, signal?: AbortSignal) => request<{ document: DocumentRecord }>(`/api/documents/${encodeURIComponent(id)}`, { signal }),
  extractSection: (id: string, input: {
    operationId: string;
    headingId: string;
    expectedUpdatedAt: string;
    folderId: string | null;
    title: string;
  }) => request<{ source: DocumentRecord; destination: DocumentRecord }>(
    `/api/documents/${encodeURIComponent(id)}/extract`,
    { method: "POST", body: JSON.stringify(input) },
  ),
  updateDocument: (
    id: string,
    patch: {
      title?: string;
      icon?: string | null;
      coverUrl?: string | null;
      folderId?: string | null;
      content?: unknown[];
      markdown?: string;
      plainText?: string;
      expectedUpdatedAt?: string;
      force?: boolean;
    },
  ) =>
    request<{ document: DocumentRecord }>(`/api/documents/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),
  deleteDocument: (id: string) => request<{ ok: true }>(`/api/documents/${encodeURIComponent(id)}`, { method: "DELETE" }),
  listKeys: () => request<{ keys: ApiKeyRecord[] }>("/api/keys"),
  createKey: (name: string) =>
    request<{ key: ApiKeyRecord & { key: string } }>("/api/keys", {
      method: "POST",
      body: JSON.stringify({ name }),
    }),
  deleteKey: (id: string) => request<{ ok: true }>(`/api/keys/${id}`, { method: "DELETE" }),
  upload: async (file: File, documentId?: string) => {
    const form = new FormData();
    form.set("file", file);
    if (documentId) form.set("documentId", documentId);
    return request<{ file: { id: string; url: string } }>("/api/files", { method: "POST", body: form });
  },
};
