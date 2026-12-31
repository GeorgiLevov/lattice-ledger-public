import {
  applyPageMove, applySidebarMove, orderedKeys, sidebarKey, type MovingPage, type SidebarItem,
  type SidebarMove, type SidebarOrder, type SidebarResult,
} from "../src/sidebarOrder";
import { HttpError, nextRevision } from "./http";

export function sidebarOrderKey(userId: string) {
  return "sidebar-order:" + userId;
}

const undoKey = (userId: string) => "sidebar-undo:" + userId;
const conflict = () => new HttpError(409, "The sidebar changed. Refresh and try again.", "conflict");
type MoveRequest = SidebarMove & { revision: string | null; expectedUpdatedAt?: string; pages?: MovingPage[] };
type Receipt = SidebarOrder & { item: SidebarItem };
type Entry = [id: string, parent: string | null, updatedAt: string];
type Changes = SidebarResult["changes"];

// Include all folders for cycle detection and only pages in affected groups,
// including siblings past the workspace cursor. No document text is read.
const folderSnapshot = `SELECT json_group_array(json_array(id, parent_id, updated_at))
  FROM (SELECT id, parent_id, updated_at FROM folders WHERE user_id = ? ORDER BY sort_order, name, id)`;
const pageSnapshot = `SELECT json_group_array(json_array(id, folder_id, updated_at))
  FROM (SELECT id, folder_id, updated_at FROM documents WHERE user_id = ?
    AND coalesce(folder_id, 'root') IN (SELECT value FROM json_each(?)) ORDER BY updated_at DESC, id DESC)`;

async function readSidebar(db: D1Database, userId: string, affected: string[], revision: string | null) {
  const key = sidebarOrderKey(userId);
  const scope = JSON.stringify(affected);
  const snapshot = await db.prepare(
    `SELECT (${folderSnapshot}) AS folders, (${pageSnapshot}) AS pages,
      (SELECT value FROM meta WHERE key = ?) AS previous`,
  ).bind(userId, userId, scope, key).first<{ folders: string; pages: string; previous: string | null }>();
  if (!snapshot) throw conflict();
  const previous: SidebarOrder | null = snapshot.previous ? JSON.parse(snapshot.previous) : null;
  if ((previous?.revision ?? null) !== revision) throw conflict();

  const folders: Entry[] = JSON.parse(snapshot.folders);
  const pages: Entry[] = JSON.parse(snapshot.pages);
  const parents = new Map(folders.map(([id, parent]) => [id, parent]));
  const rows = new Map<string, Entry>();
  const groups: SidebarOrder["groups"] = Object.fromEntries(affected.map(id => [id, []]));
  for (const [kind, entries] of [["folder", folders], ["page", pages]] as const) {
    for (const row of entries) {
      const entry = kind + ":" + row[0];
      rows.set(entry, row);
      groups[row[1] ?? "root"]?.push(entry);
    }
  }
  for (const id of affected) groups[id] = orderedKeys(groups[id], previous?.groups[id]);
  return { db, userId, key, scope, snapshot, previous, parents, rows, groups };
}

function checkParent(parents: Map<string, string | null>, folder: string, to: string | null) {
  const seen = new Set([folder]);
  for (let id = to; id !== null; id = parents.get(id) ?? null) {
    if (!parents.has(id)) throw new HttpError(404, "Folder not found", "not_found");
    if (seen.has(id)) throw new HttpError(400, "A folder cannot contain itself", "invalid_parent");
    seen.add(id);
  }
}

type State = Awaited<ReturnType<typeof readSidebar>>;

async function commit(state: State, item: SidebarItem, affected: SidebarOrder["groups"], changes: Changes, undo: boolean) {
  const { db, userId, key, scope, snapshot, previous, parents } = state;
  const groups = Object.fromEntries(Object.entries(previous?.groups ?? {})
    .filter(([parent]) => parent === "root" || parents.has(parent)));
  const order = { revision: crypto.randomUUID(), groups: { ...groups, ...affected } };

  // Compare membership and revision in the transaction. Only the winning writer
  // may update the one-step receipt or reparent rows. SQL failures roll back all three.
  const won = "EXISTS (SELECT 1 FROM meta WHERE key = ? AND json_extract(value, '$.revision') = ?)";
  const statements = [db.prepare(
    `INSERT OR REPLACE INTO meta (key, value) SELECT ?, ?
     WHERE (${folderSnapshot}) = ? AND (${pageSnapshot}) = ?
       AND (SELECT json_extract(value, '$.revision') FROM meta WHERE key = ?) IS ?`,
  ).bind(key, JSON.stringify(order), userId, snapshot.folders, userId, scope, snapshot.pages, key, previous?.revision ?? null)];
  const receipt: Receipt = { revision: order.revision, item, groups: state.groups };
  statements.push(undo
    ? db.prepare(`DELETE FROM meta WHERE key = ? AND ${won}`).bind(undoKey(userId), key, order.revision)
    : db.prepare(`INSERT OR REPLACE INTO meta (key, value) SELECT ?, ? WHERE ${won}`)
      .bind(undoKey(userId), JSON.stringify(receipt), key, order.revision));
  if (changes.length) {
    const [table, parent] = item.kind === "folder" ? ["folders", "parent_id"] : ["documents", "folder_id"];
    statements.push(db.prepare(
      `UPDATE ${table} SET ${parent} = json_extract(change.value, '$.parentId'),
        updated_at = json_extract(change.value, '$.updatedAt')
       FROM json_each(?) AS change
       WHERE ${table}.id = json_extract(change.value, '$.id') AND user_id = ? AND ${won}`,
    ).bind(JSON.stringify(changes), userId, key, order.revision));
  }
  const [saved] = await db.batch(statements);
  if (!saved.meta.changes) throw conflict();
  return { order, changes, updatedAt: changes.find(change => change.id === item.id)?.updatedAt };
}

export async function moveSidebar(db: D1Database, userId: string, move: MoveRequest) {
  const { from, to, item, anchor, pages } = move;
  const sources = pages ?? [{ id: item.id, from, expectedUpdatedAt: move.expectedUpdatedAt }];
  const selected = new Set(sources.map(source => source.id));
  if (pages && (item.kind !== "page" || selected.size !== sources.length ||
      !pages.some(page => page.id === item.id && page.from === from))) {
    throw new HttpError(400, "Invalid page selection.", "invalid_selection");
  }
  const affected = [...new Set([to ?? "root", ...sources.map(page => page.from ?? "root")])];
  const state = await readSidebar(db, userId, affected, move.revision);
  const { rows, groups, parents } = state;
  if (to !== null && !parents.has(to)) throw new HttpError(404, "Folder not found", "not_found");
  const changes: Changes = [];
  for (const source of sources) {
    const row = rows.get(item.kind + ":" + source.id);
    if (!row || row[1] !== source.from) throw conflict();
    if (source.from === to) continue;
    if (item.kind === "folder") checkParent(parents, item.id, to);
    else if (source.expectedUpdatedAt !== row[2]) throw conflict();
    changes.push({ kind: item.kind, id: source.id, parentId: to, updatedAt: nextRevision(row[2]) });
  }
  if (anchor && ((anchor.kind === item.kind && selected.has(anchor.id)) ||
      !groups[to ?? "root"].includes(sidebarKey(anchor)))) throw conflict();
  const next = pages ? applyPageMove(groups, move, pages) : applySidebarMove(groups, move);
  if (!changes.length && groups[to ?? "root"].every((id, i) => next[to ?? "root"][i] === id)) {
    throw new HttpError(400, "The selection is already there.", "no_change");
  }
  return commit(state, item, next, changes, false);
}

export async function undoSidebar(db: D1Database, userId: string, revision: string) {
  const record = await db.prepare("SELECT value FROM meta WHERE key = ?").bind(undoKey(userId)).first<{ value: string }>();
  if (!record) throw conflict();
  const receipt: Receipt = JSON.parse(record.value);
  if (receipt.revision !== revision) throw conflict();
  const affected = Object.keys(receipt.groups);
  const state = await readSidebar(db, userId, affected, revision);
  const changes: Changes = [];
  for (const parent of affected) {
    const parentId = parent === "root" ? null : parent;
    if (parentId && !state.parents.has(parentId)) throw conflict();
    // Compare ranked membership, not timestamps. Edits since the drop must
    // survive Undo, while a manual move, deletion or new sibling invalidates it.
    const expected = state.previous?.groups[parent];
    const actual = state.groups[parent];
    if (!expected || expected.length !== actual.length || expected.some((key, i) => key !== actual[i])) throw conflict();
    for (const key of receipt.groups[parent]) {
      const row = state.rows.get(key);
      if (!row) throw conflict();
      if (row[1] === parentId) continue;
      const kind = receipt.item.kind;
      if (kind === "folder") checkParent(state.parents, row[0], parentId);
      changes.push({ kind, id: row[0], parentId, updatedAt: nextRevision(row[2]) });
    }
  }
  return commit(state, receipt.item, receipt.groups, changes, true);
}
