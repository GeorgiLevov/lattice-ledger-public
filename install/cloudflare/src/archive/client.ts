import { sha256Hex, utf8 } from "./bytes";
import {
  ARCHIVE_JSON_BODY_BYTES,
  buildArchiveParts,
  dryRunArchive,
  PAGE_CHUNK,
  readArchive,
  snapshotsEqual,
  type ArchiveFile,
  type ArchiveFolder,
  type ArchivePage,
  type DryRun,
} from "./format";

export type ExportProgress = { done: number; total: number; label: string };

type ManifestPayload = {
  sidebarOrder?: import("../sidebarOrder").SidebarOrder;
  formatVersion: number;
  welcomeId: string | null;
  counts: { folders: number; pages: number; files: number };
  snapshot: {
    folders: { id: string; updatedAt: string }[];
    pages: { id: string; updatedAt: string }[];
    files: { id: string; size: number }[];
  };
};

export async function exportNotebook(
  appRelease: string,
  onProgress: (progress: ExportProgress) => void,
  signal: AbortSignal,
): Promise<Blob> {
  const start = await getJson<ManifestPayload>("/api/archive/manifest", signal);
  const folders = (await getJson<{ folders: ArchiveFolder[] }>("/api/archive/folders", signal)).folders;
  assertFolderRevisions(folders, start.snapshot.folders);
  const pages: ArchivePage[] = [];
  let cursor: string | undefined;
  do {
    throwIfAborted(signal);
    const query = cursor ? `?cursor=${encodeURIComponent(cursor)}` : "";
    const chunk = await getJson<{ pages: ArchivePage[]; nextCursor?: string }>("/api/archive/pages" + query, signal);
    assertPageRevisions(chunk.pages, start.snapshot.pages);
    pages.push(...chunk.pages);
    cursor = chunk.nextCursor;
    onProgress({ done: pages.length, total: start.counts.pages, label: "Reading pages" });
  } while (cursor);

  const listed = (await getJson<{ files: ArchiveFile[] }>("/api/archive/files", signal)).files;
  const files: { meta: ArchiveFile; data: Uint8Array }[] = [];
  for (const meta of listed) {
    throwIfAborted(signal);
    const data = await getBytes(`/api/archive/files/${meta.id}`, signal);
    files.push({ meta: { ...meta, size: data.byteLength, sha256: await sha256Hex(data) }, data });
    onProgress({ done: files.length, total: listed.length, label: "Reading files" });
  }

  const end = await getJson<ManifestPayload>("/api/archive/manifest", signal);
  if (!snapshotsEqual(start.snapshot, end.snapshot) || start.sidebarOrder?.revision !== end.sidebarOrder?.revision) {
    throw new Error("The notebook changed during export. Try again.");
  }

  onProgress({ done: 1, total: 1, label: "Writing archive" });
  const parts = await buildArchiveParts({
    appRelease,
    sourceOrigin: window.location.origin,
    welcomeId: start.welcomeId,
    sidebarGroups: start.sidebarOrder?.groups,
    folders,
    pages,
    files,
  });
  return new Blob(parts as BlobPart[], { type: "application/zip" });
}

export async function inspectNotebookArchive(file: Blob): Promise<DryRun> {
  return dryRunArchive(new Uint8Array(await file.arrayBuffer()));
}

export async function restoreStatus(signal?: AbortSignal): Promise<{ restorable: boolean; reason: string | null }> {
  return getJson("/api/archive/restore", signal ?? new AbortController().signal);
}

export async function restoreNotebook(
  file: Blob,
  onProgress: (progress: ExportProgress) => void,
  signal: AbortSignal,
): Promise<void> {
  const contents = await readArchive(new Uint8Array(await file.arrayBuffer()));
  throwIfAborted(signal);
  const begin = await sendJson<{ jobId: string }>("/api/archive/restore/begin", {
    method: "POST",
    body: JSON.stringify({ manifest: contents.manifest, files: contents.files.map((item) => item.meta) }),
    signal,
  });
  const job = begin.jobId;
  let committed = false;
  try {
    for (const folders of packByBytes(contents.folders, (chunk) => ({ folders: chunk }))) {
      throwIfAborted(signal);
      await sendJson(`/api/archive/restore/${job}/folders`, {
        method: "POST",
        body: JSON.stringify({ folders }),
        signal,
      });
    }
    onProgress({ done: 0, total: contents.pages.length, label: "Uploading pages" });
    let uploaded = 0;
    for (const pages of packByBytes(contents.pages, (chunk) => ({ pages: chunk }), PAGE_CHUNK)) {
      throwIfAborted(signal);
      await sendJson(`/api/archive/restore/${job}/pages`, {
        method: "POST",
        body: JSON.stringify({ pages }),
        signal,
      });
      uploaded += pages.length;
      onProgress({ done: uploaded, total: contents.pages.length, label: "Uploading pages" });
    }
    for (let i = 0; i < contents.files.length; i++) {
      throwIfAborted(signal);
      const item = contents.files[i]!;
      const response = await fetch(`/api/archive/restore/${job}/files/${item.meta.id}`, {
        method: "PUT",
        credentials: "include",
        headers: { "content-type": "application/octet-stream" },
        body: item.data.slice(),
        signal,
      });
      if (!response.ok) throw await readError(response);
      onProgress({ done: i + 1, total: contents.files.length, label: "Uploading files" });
    }
    throwIfAborted(signal);
    await sendJson(`/api/archive/restore/${job}/finalize`, { method: "POST", body: "{}", signal });
    committed = true;
    const sample = contents.pages[0];
    if (sample) {
      try {
        const restored = await getJson<{ document: { id: string; title: string } }>(
          "/api/documents/" + sample.id, new AbortController().signal,
        );
        if (restored.document.id !== sample.id) {
          throw new Error("Restore finished, but the notebook could not be read back");
        }
      } catch {
        // The notebook is already replaced. Reload rather than report a failed restore.
      }
    }
  } catch (error) {
    if (committed) return;
    await fetch(`/api/archive/restore/${job}/abort`, {
      method: "POST",
      credentials: "include",
      headers: { "content-type": "application/json" },
      body: "{}",
    }).catch(() => undefined);
    throw error;
  }
}

export async function countLocalDrafts(userId: string): Promise<number> {
  if (!userId || typeof indexedDB === "undefined") return 0;
  try {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("ledger-drafts", 1);
      request.onerror = () => reject(request.error);
      request.onsuccess = () => resolve(request.result);
    });
    const rows = await new Promise<{ user: string }[]>((resolve, reject) => {
      const tx = db.transaction("drafts", "readonly");
      const request = tx.objectStore("drafts").getAll();
      request.onsuccess = () => resolve(request.result as { user: string }[]);
      request.onerror = () => reject(request.error);
    });
    db.close();
    return rows.filter((row) => row.user === userId).length;
  } catch {
    return 0;
  }
}

function packByBytes<T>(items: T[], wrap: (chunk: T[]) => unknown, maxItems = items.length || 1): T[][] {
  const chunks: T[][] = [];
  let current: T[] = [];
  for (const item of items) {
    const next = [...current, item];
    const tooBig = utf8(JSON.stringify(wrap(next))).byteLength > ARCHIVE_JSON_BODY_BYTES;
    if (current.length && (tooBig || next.length > maxItems)) {
      chunks.push(current);
      current = [item];
    } else {
      current = next;
    }
  }
  if (current.length) chunks.push(current);
  return chunks;
}

function assertPageRevisions(pages: ArchivePage[], snapshot: { id: string; updatedAt: string }[]): void {
  const expected = new Map(snapshot.map((entry) => [entry.id, entry.updatedAt]));
  for (const page of pages) {
    if (expected.get(page.id) !== page.updatedAt) {
      throw new Error("The notebook changed during export. Try again.");
    }
  }
}

function assertFolderRevisions(folders: ArchiveFolder[], snapshot: { id: string; updatedAt: string }[]): void {
  const expected = new Map(snapshot.map((entry) => [entry.id, entry.updatedAt]));
  for (const folder of folders) {
    if (expected.get(folder.id) !== folder.updatedAt) {
      throw new Error("The notebook changed during export. Try again.");
    }
  }
}

async function getJson<T>(path: string, signal: AbortSignal): Promise<T> {
  const response = await fetch(path, { credentials: "include", signal });
  if (!response.ok) throw await readError(response);
  return (await response.json()) as T;
}

async function getBytes(path: string, signal: AbortSignal): Promise<Uint8Array> {
  const response = await fetch(path, { credentials: "include", signal });
  if (!response.ok) throw await readError(response);
  return new Uint8Array(await response.arrayBuffer());
}

async function sendJson<T>(path: string, init: RequestInit): Promise<T> {
  const response = await fetch(path, {
    credentials: "include",
    headers: { "content-type": "application/json" },
    ...init,
  });
  if (!response.ok) throw await readError(response);
  return (await response.json()) as T;
}

async function readError(response: Response): Promise<Error> {
  try {
    const body = (await response.json()) as { error?: string };
    return new Error(body.error || `Request failed (${response.status})`);
  } catch {
    return new Error(`Request failed (${response.status})`);
  }
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw new DOMException("Cancelled", "AbortError");
}
