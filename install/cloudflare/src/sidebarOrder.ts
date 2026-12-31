export type SidebarItem = { kind: "folder" | "page"; id: string };
export type SidebarMove = {
  item: SidebarItem;
  from: string | null;
  to: string | null;
  anchor: SidebarItem | null;
  edge: "before" | "after";
};

export type SidebarOrder = { revision: string; groups: Record<string, string[]> };
export type MovingPage = { id: string; from: string | null; expectedUpdatedAt?: string };
export type SidebarResult = {
  order: SidebarOrder;
  changes: (SidebarItem & { parentId: string | null; updatedAt: string })[];
};

export function sidebarKey(item: SidebarItem) {
  return item.kind + ":" + item.id;
}

export function orderedKeys(keys: string[], preferred?: string[]): string[] {
  if (!preferred?.length) return keys;
  const remaining = new Set(keys);
  const ranked = preferred.filter(key => remaining.delete(key));
  return ranked.concat([...remaining]);
}

export function applySidebarMove(groups: SidebarOrder["groups"], move: SidebarMove): SidebarOrder["groups"] {
  return insertItems(groups, move, [sidebarKey(move.item)], new Set([move.from ?? "root"]));
}

export function applyPageMove(groups: SidebarOrder["groups"], move: SidebarMove, pages: MovingPage[]) {
  return insertItems(groups, move, pages.map(page => "page:" + page.id), new Set(pages.map(page => page.from ?? "root")));
}

function insertItems(groups: SidebarOrder["groups"], move: SidebarMove, keys: string[], affected: Set<string>) {
  const destination = move.to ?? "root";
  const moving = new Set(keys);
  affected.add(destination);
  const updated = { ...groups };
  for (const parent of affected) updated[parent] = (groups[parent] ?? []).filter(key => !moving.has(key));
  const next = updated[destination];
  const after = move.edge === "after";
  let index = after ? next.length : 0;
  if (move.anchor) {
    const at = next.indexOf(sidebarKey(move.anchor));
    if (at === -1) return groups;
    index = after ? at + 1 : at;
  }
  next.splice(index, 0, ...keys);
  return updated;
}
