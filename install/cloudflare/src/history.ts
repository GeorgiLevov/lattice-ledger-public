export type PageSnapshot = {
  savedAt: string;
  title: string;
  content: unknown[];
  markdown: string;
  plainText: string;
  icon?: string | null;
  coverUrl?: string | null;
};

export class HistoryStorageError extends Error {
  constructor(message = "Could not persist local history") {
    super(message);
    this.name = "HistoryStorageError";
  }
}

const LIMIT = 25;
const KEY_PREFIX = "inkwell:history:";
const MAX_RECOVERY_STEPS = 512;

function key(documentId: string) {
  return `${KEY_PREFIX}${documentId}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isOptionalNullableString(value: unknown): value is string | null | undefined {
  return value === undefined || value === null || typeof value === "string";
}

function isSnapshot(value: unknown): value is PageSnapshot {
  if (!isRecord(value)) return false;
  if (typeof value.savedAt !== "string" || value.savedAt.length === 0) return false;
  if (typeof value.title !== "string") return false;
  if (!Array.isArray(value.content)) return false;
  if (typeof value.markdown !== "string") return false;
  if (typeof value.plainText !== "string") return false;
  if (!isOptionalNullableString(value.icon)) return false;
  if (!isOptionalNullableString(value.coverUrl)) return false;
  return true;
}

function parseSnapshots(raw: string | null): PageSnapshot[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isSnapshot).slice(0, LIMIT);
  } catch {
    return [];
  }
}

function contentKey(content: unknown[]): string | null {
  try {
    return JSON.stringify(content);
  } catch {
    return null;
  }
}

function sameSnapshot(
  left: Omit<PageSnapshot, "savedAt">,
  right: Omit<PageSnapshot, "savedAt">,
) {
  if (left.title !== right.title || left.markdown !== right.markdown ||
      left.icon !== right.icon || left.coverUrl !== right.coverUrl) return false;
  const leftContent = contentKey(left.content);
  const rightContent = contentKey(right.content);
  return leftContent !== null && leftContent === rightContent;
}

function isQuotaError(error: unknown) {
  if (!isRecord(error)) return false;
  const name = typeof error.name === "string" ? error.name : "";
  const code = typeof error.code === "number" ? error.code : NaN;
  return (
    name === "QuotaExceededError" ||
    name === "NS_ERROR_DOM_QUOTA_REACHED" ||
    code === 22 ||
    code === 1014
  );
}

function listHistoryKeys(): string[] {
  const keys: string[] = [];
  try {
    for (let i = 0; i < localStorage.length; i += 1) {
      const storageKey = localStorage.key(i);
      if (storageKey?.startsWith(KEY_PREFIX)) keys.push(storageKey);
    }
  } catch {
    return [];
  }
  return keys;
}

function readKey(storageKey: string): PageSnapshot[] {
  try {
    return parseSnapshots(localStorage.getItem(storageKey));
  } catch {
    return [];
  }
}

function trySetItem(storageKey: string, snapshots: PageSnapshot[]) {
  localStorage.setItem(storageKey, JSON.stringify(snapshots));
}

function tryRemoveItem(storageKey: string) {
  try {
    if (localStorage.getItem(storageKey) === null) return false;
    localStorage.removeItem(storageKey);
    return true;
  } catch {
    return false;
  }
}

function dropCorruptHistoryKeys(protectKey: string): boolean {
  for (const storageKey of listHistoryKeys()) {
    if (storageKey === protectKey) continue;
    try {
      const raw = localStorage.getItem(storageKey);
      if (raw && parseSnapshots(raw).length === 0 && raw !== "[]") {
        if (tryRemoveItem(storageKey)) return true;
      }
    } catch {
      if (tryRemoveItem(storageKey)) return true;
    }
  }
  return false;
}

function evictOldestAcrossKeys(protectKey: string, includeProtected: boolean): boolean {
  if (dropCorruptHistoryKeys(protectKey)) return true;

  let oldestKey: string | null = null;
  let oldestIndex = -1;
  let oldestAt = Number.POSITIVE_INFINITY;

  for (const storageKey of listHistoryKeys()) {
    if (!includeProtected && storageKey === protectKey) continue;
    const snapshots = readKey(storageKey);
    const start = includeProtected && storageKey === protectKey ? 1 : 0;
    for (let i = start; i < snapshots.length; i += 1) {
      const savedAt = Date.parse(snapshots[i].savedAt);
      const stamp = Number.isNaN(savedAt) ? 0 : savedAt;
      if (stamp < oldestAt) {
        oldestAt = stamp;
        oldestKey = storageKey;
        oldestIndex = i;
      }
    }
  }

  if (!oldestKey || oldestIndex < 0) {
    for (const storageKey of listHistoryKeys()) {
      if (storageKey !== protectKey && tryRemoveItem(storageKey)) return true;
    }
    return false;
  }

  const snapshots = readKey(oldestKey);
  const next = snapshots.filter((_, index) => index !== oldestIndex);
  if (next.length === 0) return tryRemoveItem(oldestKey);
  try {
    trySetItem(oldestKey, next);
    return true;
  } catch {
    return tryRemoveItem(oldestKey);
  }
}

function persistHistory(documentId: string, snapshots: PageSnapshot[]): PageSnapshot[] {
  const storageKey = key(documentId);
  let next = snapshots.slice(0, LIMIT);

  for (let step = 0; step < MAX_RECOVERY_STEPS; step += 1) {
    try {
      trySetItem(storageKey, next);
      return next;
    } catch (error) {
      if (!isQuotaError(error)) throw new HistoryStorageError();

      if (evictOldestAcrossKeys(storageKey, false)) continue;

      if (next.length > 1) {
        next = next.slice(0, -1);
        continue;
      }

      if (evictOldestAcrossKeys(storageKey, true)) continue;

      // The previous copy remains intact if even the newest snapshot cannot fit.
      throw new HistoryStorageError();
    }
  }
  throw new HistoryStorageError();
}

export function readHistory(documentId: string): PageSnapshot[] {
  try {
    const raw = localStorage.getItem(key(documentId));
    const entries = parseSnapshots(raw);
    if (raw && raw !== "[]" && entries.length === 0) throw new HistoryStorageError();
    return entries;
  } catch {
    throw new HistoryStorageError("Local history is unavailable");
  }
}

export function pushHistory(documentId: string, snapshot: Omit<PageSnapshot, "savedAt">) {
  const current = readHistory(documentId);
  const last = current[0];
  if (last && sameSnapshot(last, snapshot)) return current;

  const nextSnapshot: PageSnapshot = {
    savedAt: new Date().toISOString(),
    title: snapshot.title,
    content: snapshot.content,
    markdown: snapshot.markdown,
    plainText: snapshot.plainText,
  };
  if (snapshot.icon !== undefined) nextSnapshot.icon = snapshot.icon;
  if (snapshot.coverUrl !== undefined) nextSnapshot.coverUrl = snapshot.coverUrl;

  return persistHistory(documentId, [nextSnapshot, ...current]);
}

export function clearHistory(documentId: string) {
  tryRemoveItem(key(documentId));
}
