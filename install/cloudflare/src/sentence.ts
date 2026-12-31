import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import {
  clearEditPointer,
  readEditPointer,
  resumeLogoutKey,
  writeEditPointer,
  type EditPointer,
  type ResumeStorage,
} from "./resume";

export type SentenceHere = {
  documentId: string;
  revision: string;
  blockInView: boolean;
  pageAvailable: boolean;
};

export type SentenceOffer = { show: boolean; caretSafe: boolean };

export type SentenceTarget =
  | { kind: "block"; blockId: string; headingId?: string }
  | { kind: "heading"; headingId: string }
  | { kind: "page" };

export type SentenceEditor = {
  focus: () => void;
  setTextCursorPosition: (block: string, placement?: "start" | "end") => void;
  prosemirrorView: {
    dom: HTMLElement;
    posAtDOM: (node: Node, offset: number) => number;
  };
  _tiptapEditor: {
    commands: {
      focus: () => boolean;
      setTextSelection: (position: number) => boolean;
    };
  };
};

type Pending = {
  userId: string;
  documentId: string;
  revision: string;
  blockId: string;
  headingId?: string;
  caret: number;
  at: number;
};

const PERSIST_MS = 280;
const EDIT_EVENTS = ["beforeinput", "input", "paste", "cut", "drop", "compositionend"] as const;

let live: Pending | null = null;
let writesOk = true;
let persistTimer = 0;

export function caretSafe(stored: string, current: string) {
  return stored.length > 0 && stored === current;
}

export function sentenceOffer(pointer: EditPointer | null, here: SentenceHere): SentenceOffer {
  if (!pointer || !here.pageAvailable) return { show: false, caretSafe: false };
  const safe = caretSafe(pointer.revision, here.revision);
  if (here.documentId !== pointer.documentId) return { show: true, caretSafe: safe };
  return { show: !here.blockInView, caretSafe: safe };
}

export function resolveSentenceTarget(
  pointer: EditPointer,
  blockIds: readonly string[],
  headingIds: readonly string[],
): SentenceTarget {
  if (blockIds.includes(pointer.blockId)) {
    return pointer.headingId && headingIds.includes(pointer.headingId)
      ? { kind: "block", blockId: pointer.blockId, headingId: pointer.headingId }
      : { kind: "block", blockId: pointer.blockId };
  }
  if (pointer.headingId && headingIds.includes(pointer.headingId)) {
    return { kind: "heading", headingId: pointer.headingId };
  }
  return { kind: "page" };
}

function asPointer(pending: Pending): EditPointer {
  return pending.headingId
    ? { v: 1, userId: pending.userId, documentId: pending.documentId, revision: pending.revision, blockId: pending.blockId, headingId: pending.headingId, caret: pending.caret, at: pending.at }
    : { v: 1, userId: pending.userId, documentId: pending.documentId, revision: pending.revision, blockId: pending.blockId, caret: pending.caret, at: pending.at };
}

export function peekEditPointer(userId: string, storage?: ResumeStorage): EditPointer | null {
  if (!userId) return null;
  const stored = readEditPointer(userId, storage);
  if (live && live.userId === userId && (!stored || live.at >= stored.at)) return asPointer(live);
  return stored;
}

export function persistEditPointer(storage?: ResumeStorage) {
  if (!writesOk || !live) return;
  writeEditPointer(live.userId, live, storage);
}

export function stampEditRevision(
  userId: string,
  documentId: string,
  revision: string,
  storage?: ResumeStorage,
) {
  if (!userId || !documentId || !revision) return;
  if (live && live.userId === userId && live.documentId === documentId) {
    live = { ...live, revision };
  }
  const current = peekEditPointer(userId, storage);
  if (!current || current.documentId !== documentId || current.revision === revision) {
    if (live && live.userId === userId) persistEditPointer(storage);
    return;
  }
  writeEditPointer(userId, { ...current, revision }, storage);
}

export function forgetEditPointer(userId: string, storage?: ResumeStorage) {
  if (live?.userId === userId) live = null;
  clearEditPointer(userId, storage);
}

function scroller() {
  return window.document.querySelector<HTMLElement>(".editor-shell");
}

function blocks(root: ParentNode) {
  return [...root.querySelectorAll<HTMLElement>("[data-id]")];
}

function headingIdFor(block: HTMLElement, all: HTMLElement[]) {
  if (block.querySelector("[data-content-type='heading']")) return block.dataset.id;
  const index = all.indexOf(block);
  for (let i = index - 1; i >= 0; i--) {
    if (all[i].querySelector("[data-content-type='heading']")) return all[i].dataset.id;
  }
  return undefined;
}

function headingIds(root: ParentNode) {
  return blocks(root)
    .filter((block) => block.querySelector("[data-content-type='heading']"))
    .map((block) => block.dataset.id)
    .filter((id): id is string => Boolean(id));
}

export function blockInView(blockId: string) {
  const pane = scroller();
  const block = pane?.querySelector<HTMLElement>(`[data-id="${CSS.escape(blockId)}"]`);
  if (!pane || !block) return false;
  const bounds = pane.getBoundingClientRect();
  const rect = block.getBoundingClientRect();
  return rect.bottom > bounds.top + 1 && rect.top < bounds.bottom - 1;
}

function textOffset(block: HTMLElement, node: Node, offset: number) {
  const walker = window.document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
  let total = 0;
  let current: Node | null;
  while ((current = walker.nextNode())) {
    if (current === node) return total + offset;
    total += current.textContent?.length ?? 0;
  }
  if (node === block) {
    const range = window.document.createRange();
    range.selectNodeContents(block);
    try { range.setEnd(node, offset); }
    catch { return total; }
    return range.toString().length;
  }
  return total;
}

function captureCaret(block: HTMLElement) {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0 || !selection.anchorNode) {
    return block.textContent?.length ?? 0;
  }
  if (!block.contains(selection.anchorNode)) return block.textContent?.length ?? 0;
  return textOffset(block, selection.anchorNode, selection.anchorOffset);
}

function locateOffset(block: HTMLElement, offset: number): { node: Node; offset: number } | null {
  const walker = window.document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
  let remaining = Math.max(0, offset);
  let current: Node | null;
  let last: Node | null = null;
  while ((current = walker.nextNode())) {
    last = current;
    const length = current.textContent?.length ?? 0;
    if (remaining <= length) return { node: current, offset: remaining };
    remaining -= length;
  }
  if (last) return { node: last, offset: last.textContent?.length ?? 0 };
  return { node: block, offset: 0 };
}

function placeCaret(block: HTMLElement, offset: number, editor: SentenceEditor | null) {
  const point = locateOffset(block, offset);
  if (editor && point) {
    try {
      const pos = editor.prosemirrorView.posAtDOM(point.node, point.offset);
      editor._tiptapEditor.commands.setTextSelection(pos);
      editor._tiptapEditor.commands.focus();
      return;
    } catch {
      editor.focus();
    }
  }
  if (!point) return;
  const range = window.document.createRange();
  range.setStart(point.node, point.offset);
  range.collapse(true);
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
}

function scrollUpperThird(block: HTMLElement) {
  const pane = scroller();
  if (!pane) return;
  const delta = block.getBoundingClientRect().top - pane.getBoundingClientRect().top;
  pane.scrollTop += delta - pane.clientHeight / 3;
}

function rememberFromEditor(userId: string, documentId: string, revision: string) {
  if (!writesOk || !userId || !documentId || !revision) return;
  const pane = scroller();
  const root = pane?.querySelector<HTMLElement>(".ProseMirror");
  if (!pane || !root) return;
  const selection = window.getSelection();
  const node = selection?.anchorNode;
  const element = node instanceof Element ? node : node?.parentElement;
  if (!element || !root.contains(element)) return;
  const block = element.closest<HTMLElement>("[data-id]");
  const blockId = block?.dataset.id;
  if (!block || !blockId) return;
  const headingId = headingIdFor(block, blocks(pane));
  live = {
    userId,
    documentId,
    revision,
    blockId,
    headingId,
    caret: captureCaret(block),
    at: Date.now(),
  };
  window.clearTimeout(persistTimer);
  persistTimer = window.setTimeout(() => persistEditPointer(), PERSIST_MS);
}

export function restoreSentence(
  pointer: EditPointer,
  revision: string,
  editor: SentenceEditor | null,
) {
  const pane = scroller();
  if (!pane) return;
  const target = resolveSentenceTarget(
    pointer,
    blocks(pane).map((block) => block.dataset.id).filter((id): id is string => Boolean(id)),
    headingIds(pane),
  );
  if (target.kind === "page") {
    pane.scrollTo(0, 0);
    return;
  }
  const id = target.kind === "block" ? target.blockId : target.headingId;
  const block = pane.querySelector<HTMLElement>(`[data-id="${CSS.escape(id)}"]`);
  if (!block) {
    pane.scrollTo(0, 0);
    return;
  }
  scrollUpperThird(block);
  if (!editor) return;
  if (!editor.prosemirrorView.dom.isConnected) return;
  editor.focus();
  if (target.kind === "heading" || !caretSafe(pointer.revision, revision)) {
    try { editor.setTextCursorPosition(id, target.kind === "heading" ? "start" : "end"); }
    catch { placeCaret(block, block.textContent?.length ?? 0, editor); }
    editor.focus();
    return;
  }
  placeCaret(block, pointer.caret, editor);
}

type HookArgs = {
  userId: string;
  documentId: string | null;
  revision: string;
  editorReady: boolean;
  editor: SentenceEditor | null;
  openPage: (id: string) => Promise<"opened" | "missing" | "error" | "cancelled">;
  stayOnPage: () => void;
};

export function useSentence({
  userId, documentId, revision, editorReady, editor, openPage, stayOnPage,
}: HookArgs) {
  const latest = useRef({ userId, documentId, revision, editor });
  latest.current = { userId, documentId, revision, editor };
  const pending = useRef<EditPointer | null>(null);
  const restoring = useRef(false);

  const armWrites = useCallback(() => { writesOk = true; }, []);
  const stopWrites = useCallback(() => {
    writesOk = false;
    live = null;
    window.clearTimeout(persistTimer);
  }, []);

  const flush = useCallback(() => {
    window.clearTimeout(persistTimer);
    persistEditPointer();
  }, []);

  const noteSaveAck = useCallback((id: string, nextRevision: string) => {
    const current = latest.current;
    if (!current.userId) return;
    stampEditRevision(current.userId, id, nextRevision);
  }, []);

  const runRestore = useCallback((pointer: EditPointer) => {
    restoring.current = true;
    let waits = 0;
    let tries = 0;
    const tick = () => {
      const pane = scroller();
      const editorNow = latest.current.editor;
      const ready = Boolean(pane?.querySelector("[data-id]") && editorNow?.prosemirrorView.dom.isConnected);
      if (!pane || !ready) {
        if (waits++ < 40) requestAnimationFrame(tick);
        else restoring.current = false;
        return;
      }
      restoreSentence(pointer, latest.current.revision, editorNow);
      const selection = window.getSelection();
      const node = selection?.anchorNode;
      const element = node instanceof Element ? node : node?.parentElement;
      const placed = Boolean(
        element?.closest(`[data-id="${CSS.escape(pointer.blockId)}"]`)
        || (pointer.headingId && element?.closest(`[data-id="${CSS.escape(pointer.headingId)}"]`)),
      );
      if (!placed && tries++ < 8) requestAnimationFrame(tick);
      else restoring.current = false;
    };
    requestAnimationFrame(() => requestAnimationFrame(tick));
  }, []);

  const goBack = useCallback(async () => {
    flush();
    const current = latest.current;
    const pointer = peekEditPointer(current.userId);
    if (!pointer) return;
    if (pointer.documentId === current.documentId) {
      stayOnPage();
      runRestore(pointer);
      return;
    }
    pending.current = pointer;
    const result = await openPage(pointer.documentId);
    if (result === "missing") {
      pending.current = null;
      forgetEditPointer(current.userId);
      return;
    }
    if (result !== "opened") pending.current = null;
  }, [flush, openPage, runRestore, stayOnPage]);

  useEffect(() => {
    if (!userId) {
      writesOk = false;
      live = null;
      return;
    }
    writesOk = true;
    const onStorage = (event: StorageEvent) => {
      if (event.key === resumeLogoutKey(userId)) stopWrites();
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [stopWrites, userId]);

  useEffect(() => {
    if (!editorReady || !documentId || !userId) return;
    const pane = scroller();
    const root = pane?.querySelector<HTMLElement>(".ProseMirror");
    if (!root) return;
    const onEdit = (event: Event) => {
      if (restoring.current) return;
      const target = event.target;
      if (!(target instanceof Node) || !root.contains(target)) return;
      const snap = latest.current;
      requestAnimationFrame(() => {
        if (!snap.documentId) return;
        rememberFromEditor(snap.userId, snap.documentId, snap.revision);
      });
    };
    for (const type of EDIT_EVENTS) root.addEventListener(type, onEdit);
    return () => {
      for (const type of EDIT_EVENTS) root.removeEventListener(type, onEdit);
    };
  }, [documentId, editorReady, userId]);

  useLayoutEffect(() => {
    const pointer = pending.current;
    if (!pointer || !editorReady || pointer.documentId !== documentId) return;
    pending.current = null;
    runRestore(pointer);
  }, [documentId, editorReady, runRestore]);

  useEffect(() => {
    const onHide = () => flush();
    const onVisibility = () => {
      if (window.document.visibilityState === "hidden") flush();
    };
    window.addEventListener("pagehide", onHide);
    window.document.addEventListener("visibilitychange", onVisibility);
    return () => {
      flush();
      window.removeEventListener("pagehide", onHide);
      window.document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [flush]);

  return { goBack, noteSaveAck, armWrites, stopWrites };
}
