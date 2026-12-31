import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type { SidebarItem, SidebarMove } from "./sidebarOrder";

type SelectionOptions = {
  activeId: string | null;
  disabled: boolean;
  selecting: boolean;
  onMove: (move: SidebarMove, ids: string[]) => void;
  onArrange: (ids: string[]) => void;
  onUndo: () => void;
  onNotice: (message: string) => void;
};

function groupRows(tree: HTMLElement, source: HTMLElement) {
  if (source.getAttribute("aria-pressed") !== "true") return [source];
  return [...tree.querySelectorAll<HTMLElement>('.doc-row[aria-pressed="true"]')];
}

type Destination = Pick<SidebarMove, "to" | "anchor" | "edge"> & {
  marker: HTMLElement;
  hint: "before" | "after" | "inside";
};

function itemOf(node: HTMLElement): SidebarItem {
  return node.dataset.folderId
    ? { kind: "folder", id: node.dataset.folderId }
    : { kind: "page", id: node.dataset.pageId! };
}

function parentId(node: Element) {
  return node.parentElement?.closest<HTMLElement>(".folder-node")?.dataset.folderId ?? null;
}

function destination(tree: HTMLElement, source: HTMLElement, root: HTMLElement,
  x: number, y: number): Destination | null {
  const append = (marker: HTMLElement, to: string | null): Destination =>
    ({ marker, to, anchor: null, edge: "after", hint: "inside" });

  const bounds = tree.getBoundingClientRect();
  if (x < bounds.left || x >= bounds.right || y >= bounds.bottom) return null;
  if (y < bounds.top) return y >= root.getBoundingClientRect().top ? append(root, null) : null;

  // Only inner labels animate. Hit testing always uses the stationary outer row.
  const hit = document.elementFromPoint(x, y);
  if (!hit || !tree.contains(hit) || source.contains(hit) || hit.closest(".sidebar-drag-source")) return null;
  const rowAt = (el: Element | null) => el?.closest<HTMLElement>(".folder-row, .doc-row");
  const row = rowAt(hit) ?? rowAt(document.elementFromPoint(x, y - 3)) ?? rowAt(document.elementFromPoint(x, y + 3));
  if (!row) {
    const folder = hit.closest<HTMLElement>(".folder-node");
    return folder ? append(folder.querySelector<HTMLElement>(".folder-row")!, folder.dataset.folderId!) : append(root, null);
  }
  if (!tree.contains(row) || source.contains(row) || row.closest(".sidebar-drag-source")) return null;
  const box = row.getBoundingClientRect();
  const fraction = (y - box.top) / box.height;
  const node = row.matches(".folder-row") ? row.parentElement! : row;
  const anchor = itemOf(node);
  if (anchor.kind === "folder" && fraction >= .25 && fraction <= .75) return append(row, anchor.id);
  const edge = fraction < .5 ? "before" : "after";
  return { marker: node, to: parentId(node), anchor, edge, hint: edge };
}

function overlay(className: string, label: string) {
  const el = document.createElement("div");
  el.className = className;
  el.textContent = label;
  el.setAttribute("aria-hidden", "true");
  document.body.append(el);
  return el;
}

function startDrag(tree: HTMLElement, button: HTMLElement, source: HTMLElement) {
  const item = itemOf(source);
  const from = parentId(source);
  const rows = groupRows(tree, source);
  const ids = item.kind === "page" ? rows.map(row => row.dataset.pageId!) : [];
  const actions = tree.parentElement!.querySelector(".sidebar-actions")!.getBoundingClientRect();
  const ghost = overlay("sidebar-drag-label", ids.length > 1 ? ids.length + " pages" : button.textContent ?? "");
  const root = overlay("sidebar-drag-root", "Move to top level");
  root.style.left = actions.left + 6 + "px";
  root.style.width = actions.width - 12 + "px";
  root.style.top = actions.top + "px";
  root.style.height = actions.height + "px";
  document.body.classList.add("sidebar-dragging");
  for (const row of rows) row.classList.add("sidebar-drag-source");
  let active: Destination | null = null;
  let frame = 0;

  function update(x: number, y: number) {
    const next = destination(tree, source, root, x, y);
    const box = tree.getBoundingClientRect();
    if (next?.marker !== active?.marker || next?.hint !== active?.hint) {
      if (active) delete active.marker.dataset.sidebarDrop;
      if (next) next.marker.dataset.sidebarDrop = next.hint;
    }
    active = next;
    ghost.style.transform = `translate3d(${x + 12}px, ${y + 12}px, 0)`;
    if (x < box.left || x > box.right || y < box.top || y > box.bottom) return;
    const step = Math.max(0, 36 - (box.bottom - y)) - Math.max(0, 36 - (y - box.top));
    if (!step) return;
    const prev = tree.scrollTop;
    tree.scrollTop += Math.sign(step) * Math.ceil(Math.abs(step) / 3);
    if (tree.scrollTop !== prev) frame = requestAnimationFrame(() => update(x, y));
  }

  return {
    ids,
    move(x: number, y: number) {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => update(x, y));
    },
    finish(event?: PointerEvent): SidebarMove | null {
      cancelAnimationFrame(frame);
      const drop = event && rows.every(row => tree.contains(row)) && destination(tree, source, root, event.clientX, event.clientY);
      if (active) delete active.marker.dataset.sidebarDrop;
      for (const row of rows) row.classList.remove("sidebar-drag-source");
      document.body.classList.remove("sidebar-dragging");
      ghost.remove();
      root.remove();
      if (!drop) return null;
      const { to, anchor, edge } = drop;
      return { item, from, to, anchor, edge };
    },
  };
}

// A pointer release still synthesizes a click after dragging or pressing Escape.
function swallowReleaseClick() {
  const cancel = new AbortController();
  const options = { capture: true, signal: cancel.signal };
  window.addEventListener("pointerdown", () => cancel.abort(), options);
  window.addEventListener("click", event => {
    if (!event.detail) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    cancel.abort();
  }, options);
}

function trackPress(tree: HTMLElement, down: PointerEvent, button: HTMLElement,
  onMove: SelectionOptions["onMove"], onLongPress: () => void) {
  const source = button.closest<HTMLElement>(".doc-row, .folder-node")!;
  const touch = down.pointerType === "touch";
  const handlers = new AbortController();
  const options = { signal: handlers.signal, capture: true };
  let drag: ReturnType<typeof startDrag> | undefined;
  const timer = touch && source.dataset.pageId ? window.setTimeout(() => {
    finish();
    if (!tree.contains(source)) return;
    swallowReleaseClick();
    onLongPress();
  }, 450) : undefined;

  function finish(up?: PointerEvent) {
    if (handlers.signal.aborted) return;
    window.clearTimeout(timer);
    handlers.abort();
    const move = drag?.finish(up);
    if (drag && button.hasPointerCapture(down.pointerId)) button.releasePointerCapture(down.pointerId);
    if (drag && move) onMove(move, drag.ids);
  }

  window.addEventListener("pointermove", event => {
    if (event.pointerId !== down.pointerId) return;
    if (!drag) {
      const dx = Math.abs(event.clientX - down.clientX);
      const dy = Math.abs(event.clientY - down.clientY);
      if (Math.hypot(dx, dy) < (touch ? 10 : 5)) return;
      window.clearTimeout(timer);
      // On touch, a horizontal start reserves vertical swipes for scrolling.
      if (touch && (dy > dx || event.timeStamp - down.timeStamp > 420)) return finish();
      if (!button.isConnected) return finish();
      button.setPointerCapture(down.pointerId);
      swallowReleaseClick();
      drag = startDrag(tree, button, source);
    }
    drag.move(event.clientX, event.clientY);
  }, options);
  window.addEventListener("pointerup", event => {
    if (event.pointerId === down.pointerId) finish(event);
  }, options);
  window.addEventListener("pointercancel", event => {
    if (event.pointerId === down.pointerId) finish();
  }, options);
  window.addEventListener("keydown", event => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (!drag) swallowReleaseClick();
    finish();
  }, options);
  window.addEventListener("blur", () => finish(), { signal: handlers.signal });
  window.addEventListener("resize", () => finish(), { signal: handlers.signal });
  return finish;
}

const emptySelection: ReadonlySet<string> = new Set();

function consume(event: Event) {
  event.preventDefault();
  event.stopPropagation();
}

export function useSidebarSelection(options: SelectionOptions) {
  const [selected, select] = useState(emptySelection);
  const anchor = useRef<string | null>(null);
  const latest = useRef({ ...options, selected });
  useLayoutEffect(() => { latest.current = { ...options, selected }; });
  const clear = useCallback(() => {
    anchor.current = null;
    select(emptySelection);
  }, []);
  useLayoutEffect(clear, [clear, options.activeId]);

  const ref = useCallback((tree: HTMLElement | null) => {
    if (!tree || options.disabled) return;
    const events = new AbortController();
    const { signal } = events;
    let cancel: (() => void) | undefined;
    let touch = false;
    let held = false;

    const page = (event: Event) => event.target instanceof Element
      ? event.target.closest<HTMLElement>(".doc-row") : null;
    const rows = () => [...tree.querySelectorAll<HTMLElement>(".doc-row, .more-pages")];

    function toggle(id: string) {
      const next = new Set(latest.current.selected);
      if (!next.delete(id)) next.add(id);
      anchor.current = [...next].at(-1) ?? null;
      select(next);
    }

    function range(target: HTMLElement, additive: boolean, start?: HTMLElement) {
      const list = rows();
      const from = anchor.current ?? start?.dataset.pageId ?? latest.current.activeId;
      const at = list.findIndex(row => row.dataset.pageId === from);
      const end = list.indexOf(target);
      const first = at < 0 ? end : at;
      const span = list.slice(Math.min(first, end), Math.max(first, end) + 1);
      if (span.some(row => !row.dataset.pageId)) {
        latest.current.onNotice("Load more pages before selecting across this range.");
        return;
      }
      anchor.current = list[first].dataset.pageId!;
      const next = new Set(additive ? latest.current.selected : []);
      for (const row of span) next.add(row.dataset.pageId!);
      select(next);
      target.focus();
    }

    function arrange(row: HTMLElement) {
      row.focus({ preventScroll: true });
      const ids = groupRows(tree!, row).map(item => item.dataset.pageId!);
      if (!latest.current.selected.has(row.dataset.pageId!)) {
        anchor.current = row.dataset.pageId!;
        select(new Set(ids));
      }
      latest.current.onArrange(ids);
    }

    tree.addEventListener("pointerdown", event => {
      held = false;
      if (event.button !== 0 || !event.isPrimary || !(event.target instanceof Element)) return;
      const button = event.target.closest<HTMLElement>(".doc-row, .folder-toggle");
      if (!button) return;
      cancel?.();
      touch = event.pointerType === "touch";
      cancel = trackPress(tree, event, button, (move, ids) => latest.current.onMove(move, ids), () => {
        held = true;
        arrange(button);
      });
    }, { signal });

    tree.addEventListener("click", event => {
      const row = page(event);
      if (!row) return;
      const additive = event.metaKey || event.ctrlKey;
      if (event.shiftKey) range(row, additive);
      else if (additive || latest.current.selecting || (touch && event.detail && latest.current.selected.size)) {
        row.focus({ preventScroll: true });
        toggle(row.dataset.pageId!);
      } else return clear();
      consume(event);
    }, { signal });

    tree.addEventListener("contextmenu", event => {
      const row = page(event);
      if (!row) return;
      consume(event);
      cancel?.();
      if (!held) {
        swallowReleaseClick();
        arrange(row);
      }
    }, { signal });

    tree.addEventListener("keydown", event => {
      if (event.isComposing || event.defaultPrevented || event.altKey) return;
      const row = page(event);
      const additive = event.metaKey || event.ctrlKey;
      if (event.key === "Escape" && latest.current.selected.size) clear();
      else if (additive && !event.shiftKey && event.key.toLowerCase() === "z") {
        if (tree.closest('[data-shortcuts="off"]')) return;
        if (!event.repeat) latest.current.onUndo();
      } else if (!row) return;
      else if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
        if (!event.repeat) arrange(row);
      } else if (event.key === " ") {
        if (!event.repeat) toggle(row.dataset.pageId!);
      } else if (event.shiftKey && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
        const list = rows();
        const next = list[list.indexOf(row) + (event.key === "ArrowUp" ? -1 : 1)];
        if (next) range(next, additive, row);
      } else return;
      consume(event);
    }, { signal });

    // Collapsed folders unmount their children without rerendering the sidebar.
    const prune = () => {
      const current = latest.current.selected;
      if (!current.size) return;
      const visible = new Set(rows().map(row => row.dataset.pageId));
      const next = [...current].filter(id => visible.has(id));
      if (next.length === current.size) return;
      if (!visible.has(anchor.current ?? "")) anchor.current = next.at(-1) ?? null;
      select(new Set(next));
    };
    const observer = new MutationObserver(prune);
    observer.observe(tree, { childList: true, subtree: true });
    prune();
    return () => {
      observer.disconnect();
      events.abort();
      cancel?.();
    };
  }, [options.disabled]);
  return { ref, selected, clear };
}
