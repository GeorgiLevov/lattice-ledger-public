export type Anchor = { blockId: string; headingId?: string; offset: number };
export type ReadingPointer = {
  v: 1; userId: string; documentId: string; revision: string; anchor?: Anchor; at: number; tab: string;
};
export type EditPointer = {
  v: 1; userId: string; documentId: string; revision: string; blockId: string; headingId?: string; caret: number; at: number;
};
export type StartupPreference =
  | { mode: "continue" }
  | { mode: "welcome" }
  | { mode: "page"; documentId: string };
export type ResumeStorage = Pick<Storage, "getItem" | "setItem" | "removeItem" | "key" | "length">;
export type StartupCandidate = { documentId: string; source: "resume" | "chosen"; anchor?: Anchor };
export type HistoryVisit = { documentId: string; revision: string; anchor?: Anchor };
export type ResumeHistoryState = { position: number; visit?: HistoryVisit };
export type AnchorResolution =
  | { kind: "block"; anchor: Anchor }
  | { kind: "heading"; headingId: string }
  | { kind: "page" };
export type SentenceHere = { documentId: string; revision: string; blockId?: string; caret?: number };
export type SentenceDecision = { meaningful: boolean; caretSafe: boolean };

const TAB_KEY = "lattice:resume:tab";
const CONTINUE: StartupPreference = { mode: "continue" };
let memoryTab: string | undefined;

function prefix(userId: string) {
  return `lattice:resume:${userId}:`;
}

export function resumeLogoutKey(userId: string) {
  return `${prefix(userId)}logout`;
}

function readingKey(userId: string, tab: string) {
  return `${prefix(userId)}reading:${tab}`;
}

function resolveStorage(storage?: ResumeStorage): ResumeStorage | null {
  if (storage) return storage;
  try { return globalThis.localStorage; }
  catch { return null; }
}

function readRaw(storage: ResumeStorage | null, key: string): string | null {
  if (!storage) return null;
  try { return storage.getItem(key); }
  catch { return null; }
}

function writeRaw(storage: ResumeStorage | null, key: string, value: string) {
  if (!storage) return;
  try { storage.setItem(key, value); }
  catch { return; }
}

function removeRaw(storage: ResumeStorage | null, key: string) {
  if (!storage) return;
  try { storage.removeItem(key); }
  catch { return; }
}

function listKeys(storage: ResumeStorage | null): string[] {
  if (!storage) return [];
  try {
    const keys: string[] = [];
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i);
      if (key) keys.push(key);
    }
    return keys;
  } catch {
    return [];
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function nonempty(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function finite(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function parseJson(raw: string | null): unknown {
  if (raw == null) return null;
  try { return JSON.parse(raw); }
  catch { return null; }
}

function parseAnchor(value: unknown): Anchor | undefined {
  if (value === undefined) return undefined;
  if (!isRecord(value) || !nonempty(value.blockId) || !finite(value.offset)) return undefined;
  if (value.headingId !== undefined && !nonempty(value.headingId)) return undefined;
  return value.headingId === undefined
    ? { blockId: value.blockId, offset: value.offset }
    : { blockId: value.blockId, headingId: value.headingId, offset: value.offset };
}

function parseReading(value: unknown, userId: string): ReadingPointer | null {
  if (!isRecord(value) || value.v !== 1 || value.userId !== userId) return null;
  if (!nonempty(value.documentId) || !nonempty(value.revision) || !finite(value.at) || !nonempty(value.tab)) return null;
  const anchor = parseAnchor(value.anchor);
  if (value.anchor !== undefined && !anchor) return null;
  return anchor
    ? { v: 1, userId, documentId: value.documentId, revision: value.revision, anchor, at: value.at, tab: value.tab }
    : { v: 1, userId, documentId: value.documentId, revision: value.revision, at: value.at, tab: value.tab };
}

function parseEdit(value: unknown, userId: string): EditPointer | null {
  if (!isRecord(value) || value.v !== 1 || value.userId !== userId) return null;
  if (!nonempty(value.documentId) || !nonempty(value.revision) || !nonempty(value.blockId)) return null;
  if (!finite(value.caret) || value.caret < 0 || !finite(value.at)) return null;
  if (value.headingId !== undefined && !nonempty(value.headingId)) return null;
  return value.headingId === undefined
    ? { v: 1, userId, documentId: value.documentId, revision: value.revision, blockId: value.blockId, caret: value.caret, at: value.at }
    : { v: 1, userId, documentId: value.documentId, revision: value.revision, blockId: value.blockId, headingId: value.headingId, caret: value.caret, at: value.at };
}

function parsePreference(value: unknown): StartupPreference {
  if (!isRecord(value)) return CONTINUE;
  if (value.mode === "continue" || value.mode === "welcome") return { mode: value.mode };
  if (value.mode === "page" && nonempty(value.documentId)) return { mode: "page", documentId: value.documentId };
  return CONTINUE;
}

function parseVisit(value: unknown): HistoryVisit | undefined {
  if (!isRecord(value) || !nonempty(value.documentId) || !nonempty(value.revision)) return undefined;
  const anchor = parseAnchor(value.anchor);
  if (value.anchor !== undefined && !anchor) return undefined;
  return anchor
    ? { documentId: value.documentId, revision: value.revision, anchor }
    : { documentId: value.documentId, revision: value.revision };
}

function newerReading(a: ReadingPointer, b: ReadingPointer) {
  if (a.at !== b.at) return a.at > b.at ? a : b;
  return a.tab >= b.tab ? a : b;
}

export function tabId(session?: Pick<Storage, "getItem" | "setItem">): string {
  let store = session;
  if (!store) {
    try { store = globalThis.sessionStorage; }
    catch { store = undefined; }
  }
  try {
    const existing = store?.getItem(TAB_KEY);
    if (existing) return existing;
    const id = crypto.randomUUID();
    store?.setItem(TAB_KEY, id);
    return store?.getItem(TAB_KEY) || (memoryTab ??= id);
  } catch {
    return memoryTab ??= crypto.randomUUID();
  }
}

export function getStartupPreference(userId: string, storage?: ResumeStorage): StartupPreference {
  if (!nonempty(userId)) return CONTINUE;
  return parsePreference(parseJson(readRaw(resolveStorage(storage), `${prefix(userId)}startup`)));
}

export function setStartupPreference(userId: string, preference: StartupPreference, storage?: ResumeStorage) {
  if (!nonempty(userId)) return;
  const parsed = parsePreference(preference);
  if (preference.mode === "page" && parsed.mode !== "page") return;
  writeRaw(resolveStorage(storage), `${prefix(userId)}startup`, JSON.stringify(parsed));
}

export function readReadingPointer(userId: string, storage?: ResumeStorage): ReadingPointer | null {
  if (!nonempty(userId)) return null;
  const store = resolveStorage(storage);
  const head = `${prefix(userId)}reading:`;
  let winner: ReadingPointer | null = null;
  for (const key of listKeys(store)) {
    if (!key.startsWith(head)) continue;
    const pointer = parseReading(parseJson(readRaw(store, key)), userId);
    if (!pointer) continue;
    winner = winner ? newerReading(winner, pointer) : pointer;
  }
  return winner;
}

export function writeReadingPointer(
  userId: string,
  input: { documentId: string; revision: string; anchor?: Anchor; at: number; tab?: string },
  storage?: ResumeStorage,
) {
  if (!nonempty(userId) || !nonempty(input.documentId) || !nonempty(input.revision) || !finite(input.at)) return;
  const tab = nonempty(input.tab) ? input.tab : tabId();
  const store = resolveStorage(storage);
  const key = readingKey(userId, tab);
  const current = parseReading(parseJson(readRaw(store, key)), userId);
  if (current && current.at > input.at) return;
  const anchor = parseAnchor(input.anchor);
  if (input.anchor !== undefined && !anchor) return;
  const pointer: ReadingPointer = anchor
    ? { v: 1, userId, documentId: input.documentId, revision: input.revision, anchor, at: input.at, tab }
    : { v: 1, userId, documentId: input.documentId, revision: input.revision, at: input.at, tab };
  writeRaw(store, key, JSON.stringify(pointer));
  pruneSupersededReading(store, userId, pointer.at, key);
}

function pruneSupersededReading(store: ResumeStorage | null, userId: string, at: number, keep: string) {
  const head = `${prefix(userId)}reading:`;
  for (const other of listKeys(store)) {
    if (!other.startsWith(head) || other === keep) continue;
    const parsed = parseReading(parseJson(readRaw(store, other)), userId);
    if (!parsed || parsed.at < at) removeRaw(store, other);
  }
}

export function readEditPointer(userId: string, storage?: ResumeStorage): EditPointer | null {
  if (!nonempty(userId)) return null;
  return parseEdit(parseJson(readRaw(resolveStorage(storage), `${prefix(userId)}edit`)), userId);
}

export function clearEditPointer(userId: string, storage?: ResumeStorage) {
  if (!nonempty(userId)) return;
  removeRaw(resolveStorage(storage), `${prefix(userId)}edit`);
}

export function writeEditPointer(
  userId: string,
  input: { documentId: string; revision: string; blockId: string; headingId?: string; caret: number; at: number },
  storage?: ResumeStorage,
) {
  if (!nonempty(userId)) return;
  const store = resolveStorage(storage);
  const current = readEditPointer(userId, store ?? undefined);
  if (current && current.at > input.at) return;
  const pointer = parseEdit({ v: 1, userId, ...input }, userId);
  if (!pointer) return;
  writeRaw(store, `${prefix(userId)}edit`, JSON.stringify(pointer));
}

export function startupCandidate(userId: string, storage?: ResumeStorage): StartupCandidate | null {
  const preference = getStartupPreference(userId, storage);
  if (preference.mode === "welcome") return null;
  if (preference.mode === "page") return { documentId: preference.documentId, source: "chosen" };
  const reading = readReadingPointer(userId, storage);
  if (!reading) return null;
  return reading.anchor
    ? { documentId: reading.documentId, source: "resume", anchor: reading.anchor }
    : { documentId: reading.documentId, source: "resume" };
}

const VISIT_HEAD = "lattice:resume:visit:";

function resolveSession(storage?: ResumeStorage): ResumeStorage | null {
  if (storage) return storage;
  try { return globalThis.sessionStorage; }
  catch { return null; }
}

function visitCacheKey(position: number, documentId: string) {
  return `${VISIT_HEAD}${position}:${documentId}`;
}

export function readCachedVisit(position: number, documentId: string, storage?: ResumeStorage): HistoryVisit | undefined {
  if (!finite(position) || !nonempty(documentId)) return undefined;
  return parseVisit(parseJson(readRaw(resolveSession(storage), visitCacheKey(position, documentId))));
}

export function writeCachedVisit(position: number, visit: HistoryVisit, storage?: ResumeStorage) {
  const parsed = parseVisit(visit);
  if (!parsed || !finite(position)) return;
  writeRaw(resolveSession(storage), visitCacheKey(position, parsed.documentId), JSON.stringify(parsed));
}

export function clearCachedVisits(storage?: ResumeStorage) {
  const store = resolveSession(storage);
  for (const key of listKeys(store)) {
    if (key.startsWith(VISIT_HEAD)) removeRaw(store, key);
  }
}

export function readHistoryState(state: unknown): ResumeHistoryState {
  if (!isRecord(state) || !finite(state.position)) return { position: 0 };
  const visit = parseVisit(state.visit);
  return visit ? { position: state.position, visit } : { position: state.position };
}

export function withHistoryVisit(state: unknown, visit?: HistoryVisit | null): ResumeHistoryState {
  const position = isRecord(state) && finite(state.position) ? state.position : 0;
  const parsed = visit ? parseVisit(visit) : undefined;
  return parsed ? { position, visit: parsed } : { position };
}

export function clearPlacePointers(userId: string, storage?: ResumeStorage) {
  if (!nonempty(userId)) return;
  const store = resolveStorage(storage);
  const head = prefix(userId);
  for (const key of listKeys(store)) {
    if (key.startsWith(`${head}reading:`) || key === `${head}edit`) removeRaw(store, key);
  }
}

export function clearPointers(userId: string, storage?: ResumeStorage) {
  if (!nonempty(userId)) return;
  clearPlacePointers(userId, storage);
  writeRaw(resolveStorage(storage), resumeLogoutKey(userId), String(Date.now()));
}

export function resolveAnchor(
  anchor: Anchor | undefined,
  blockIds: readonly string[],
  headingIds: readonly string[],
): AnchorResolution {
  if (!anchor) return { kind: "page" };
  if (blockIds.includes(anchor.blockId)) {
    const headingId = anchor.headingId && headingIds.includes(anchor.headingId) ? anchor.headingId : undefined;
    return headingId
      ? { kind: "block", anchor: { blockId: anchor.blockId, headingId, offset: anchor.offset } }
      : { kind: "block", anchor: { blockId: anchor.blockId, offset: anchor.offset } };
  }
  if (anchor.headingId && headingIds.includes(anchor.headingId)) return { kind: "heading", headingId: anchor.headingId };
  return { kind: "page" };
}

export function backToSentence(pointer: EditPointer | null, here: SentenceHere): SentenceDecision {
  if (!pointer) return { meaningful: false, caretSafe: false };
  const caretSafe = pointer.revision === here.revision;
  if (here.documentId !== pointer.documentId) return { meaningful: true, caretSafe };
  if (here.blockId === undefined) return { meaningful: true, caretSafe };
  if (here.blockId !== pointer.blockId) return { meaningful: true, caretSafe };
  if (!caretSafe) return { meaningful: false, caretSafe };
  if (here.caret === undefined) return { meaningful: false, caretSafe };
  return { meaningful: here.caret !== pointer.caret, caretSafe };
}
