const key = "lattice:collapsed-folders";

function readCollapsed(): Set<string> {
  try {
    const value = JSON.parse(localStorage.getItem(key) || "[]");
    return new Set(Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : []);
  } catch {
    return new Set();
  }
}

export function isFolderOpen(id: string): boolean {
  return !readCollapsed().has(id);
}

export function storeFolderOpen(id: string, open: boolean) {
  try {
    const collapsed = readCollapsed();
    if (open) collapsed.delete(id);
    else collapsed.add(id);
    localStorage.setItem(key, JSON.stringify([...collapsed]));
  } catch {
    /* The current window can still use the in-memory folder state. */
  }
}
