export type SavePayload = {
  id: string;
  content: unknown[];
  markdown: string;
  plainText: string;
  title?: string;
};

export function samePayload(left: SavePayload | null, right: SavePayload): boolean {
  return Boolean(
    left &&
      left.id === right.id &&
      left.title === right.title &&
      left.markdown === right.markdown &&
      left.plainText === right.plainText,
  );
}

export function sameSaveBody(left: SavePayload | null, right: SavePayload): boolean {
  if (!samePayload(left, right) || !left) return false;
  try {
    return JSON.stringify(left.content) === JSON.stringify(right.content);
  } catch {
    return false;
  }
}

export const SAVE_DEBOUNCE_MS = 1000;

export function saveContentHash(payload: SavePayload): string {
  try {
    return JSON.stringify({
      id: payload.id,
      title: payload.title ?? "",
      markdown: payload.markdown,
      plainText: payload.plainText,
      content: payload.content,
    });
  } catch {
    return "";
  }
}

export function sameSavedHash(lastHash: string | null, payload: SavePayload): boolean {
  const nextHash = saveContentHash(payload);
  return Boolean(lastHash) && Boolean(nextHash) && lastHash === nextHash;
}

export function shouldScheduleSave(
  lastSaved: SavePayload | null,
  next: SavePayload,
  pending: SavePayload | null,
): boolean {
  if (pending && pending.id === next.id) return true;
  if (!lastSaved || lastSaved.id !== next.id) return true;
  return saveContentHash(lastSaved) !== saveContentHash(next);
}

/** Drop a stale failed payload once a newer save for the same page succeeds. */
export function reconcileFailedSave(
  lastFailed: SavePayload | null,
  succeeded: SavePayload,
  pending: SavePayload | null,
): SavePayload | null {
  if (!lastFailed) return null;
  if (lastFailed.id !== succeeded.id) return lastFailed;
  if (samePayload(lastFailed, succeeded)) return null;
  if (pending && pending.id === succeeded.id && samePayload(pending, lastFailed)) return lastFailed;
  return null;
}

export function shouldKeepLocalTitle(options: {
  titleEditing: boolean;
  pendingTitle?: string;
  currentTitle: string;
  serverTitle: string;
}): boolean {
  if (options.titleEditing) return true;
  if (options.pendingTitle !== undefined && options.pendingTitle !== options.serverTitle) return true;
  return options.currentTitle !== options.serverTitle;
}

export function nextSavePayload(pending: SavePayload | null, lastFailed: SavePayload | null): SavePayload | null {
  return pending ?? lastFailed;
}
