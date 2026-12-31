import type { SavePayload } from "./autosave";

export type Draft = {
  key: string;
  user: string;
  base: string;
  payload: SavePayload;
  changed: number;
};

// Each editing instance owns its record. Duplicating a browser tab must never
// give it permission to replace the original tab's unacknowledged edits.
const instance = crypto.randomUUID();
let database: Promise<IDBDatabase> | undefined;
function connect() {
  return database ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("ledger-drafts", 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore("drafts", { keyPath: "key" })
        .createIndex("page", ["user", "payload.id"]);
    };
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(Error("Draft storage is blocked"));
    request.onsuccess = () => resolve(request.result);
  });
}

async function transact<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>) {
  const db = await connect();
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction("drafts", mode);
    const request = run(tx.objectStore("drafts"));
    tx.oncomplete = () => resolve(request.result);
    tx.onabort = () => reject(tx.error);
  });
}

export function draftFor(user: string, base: string, payload: SavePayload): Draft {
  return { user, base, key: JSON.stringify([user, payload.id, instance]), payload: { ...payload }, changed: Date.now() };
}

export async function findDrafts(user: string, id: string): Promise<Draft[]> {
  const items: Draft[] = await transact("readonly", store => store.index("page").getAll([user, id]));
  return items.sort((a,b) => b.changed - a.changed);
}

export async function listDrafts(user: string): Promise<Draft[]> {
  const items: Draft[] = await transact("readonly", store => store.getAll());
  return items.filter((item) => item.user === user).sort((a, b) => b.changed - a.changed);
}

export const DRAFT_NOTICE_STALE_MS = 4000;

export function otherPageDrafts(
  drafts: Draft[],
  options: {
    currentId: string | null;
    now: number;
    staleMs?: number;
    dismissed: ReadonlySet<string>;
    busyIds?: ReadonlySet<string>;
  },
): Draft[] {
  const staleMs = options.staleMs ?? DRAFT_NOTICE_STALE_MS;
  const newest = new Map<string, Draft>();
  for (const draft of drafts) {
    const id = draft.payload?.id;
    if (!id || id === options.currentId) continue;
    if (options.dismissed.has(id) || options.busyIds?.has(id)) continue;
    if (options.now - draft.changed < staleMs) continue;
    const previous = newest.get(id);
    if (!previous || draft.changed > previous.changed) newest.set(id, draft);
  }
  return [...newest.values()].sort((a, b) => b.changed - a.changed);
}

export const storeDraft = (draft: Draft) => transact("readwrite", store => store.put(draft));
export const removeDraft = (draft: Draft) => transact("readwrite", store => {
  // An older tab may have continued writing since this recovery prompt opened.
  const request = store.get(draft.key);
  request.onsuccess = () => {
    if (request.result?.changed === draft.changed) store.delete(draft.key);
  };
  return request;
});
