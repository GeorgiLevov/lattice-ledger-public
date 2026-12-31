import { api } from "./api";
import { startupCandidate } from "./resume";
import type { DocumentRecord, Workspace } from "./types";

export type SidebarLoad =
  | { kind: "loading" }
  | { kind: "ready" }
  | { kind: "failed"; message: string };

export type EditorModule = typeof import("./EditorView");

let editorModule: Promise<EditorModule> | null = null;

export function loadEditor(): Promise<EditorModule> {
  if (!editorModule) {
    editorModule = import("./EditorView").catch((error: unknown) => {
      editorModule = null;
      throw error;
    });
  }
  return editorModule;
}

export function pathDocumentId(pathname: string): string | null {
  const raw = pathname.match(/^\/d\/([^/]+)/)?.[1];
  if (!raw) return null;
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

export function earlyCandidateId(pathname: string, userId: string): string | null {
  const pathId = pathDocumentId(pathname);
  if (pathId) return pathId;
  if (pathname !== "/" && pathname !== "") return null;
  return userId ? startupCandidate(userId)?.documentId ?? null : null;
}

const documentReads = new Map<string, Promise<{ document: DocumentRecord }>>();

export function documentReadKey(epoch: number, userId: string, id: string): string {
  return epoch + ":" + userId + ":" + id;
}

export function readDocument(key: string, id: string, signal?: AbortSignal): Promise<{ document: DocumentRecord }> {
  if (signal) return api.getDocument(id, signal);
  const existing = documentReads.get(key);
  if (existing) return existing;
  const pending = api.getDocument(id).finally(() => {
    if (documentReads.get(key) === pending) documentReads.delete(key);
  });
  documentReads.set(key, pending);
  return pending;
}

export function mergeWorkspace(
  next: Workspace,
  live: {
    open: Pick<DocumentRecord, "id" | "title" | "icon" | "coverUrl" | "folderId" | "updatedAt"> | null;
    revisions: Record<string, string>;
    revisionIsLive: (id: string) => boolean;
  },
): Workspace {
  return {
    ...next,
    documents: next.documents.map((item) => {
      if (!live.revisionIsLive(item.id)) return item;
      const open = live.open?.id === item.id ? live.open : null;
      if (open) {
        return {
          ...item,
          title: open.title,
          icon: open.icon,
          coverUrl: open.coverUrl,
          folderId: open.folderId,
          updatedAt: open.updatedAt,
        };
      }
      const revision = live.revisions[item.id];
      return revision && revision !== item.updatedAt ? { ...item, updatedAt: revision } : item;
    }),
  };
}
