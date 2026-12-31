import type { Anchor } from "./resume";

export type { Anchor };

type Hold = {
  scroller: HTMLElement;
  anchor: Anchor;
  lineTop: number;
  lineInset: number;
  node: Text | null;
  nodeOffset: number;
  ignoreScroll: boolean;
  layout: boolean;
  collapsed: boolean;
  editing: boolean;
  lastScrollTop: number;
};

const IMAGE_CACHE_MAX = 64;
const imageSizes = new Map<string, { w: number; h: number }>();

let hold: Hold | null = null;
let stopHold: (() => void) | null = null;
let recaptureFrame = 0;
let editFrame = 0;

function viewTop() {
  return window.visualViewport?.offsetTop ?? 0;
}

function blocks(scroller: HTMLElement) {
  return [...scroller.querySelectorAll<HTMLElement>(".bn-block[data-id]")];
}

function isHeading(block: HTMLElement) {
  return block.matches("[data-content-type='heading']") || Boolean(block.querySelector("[data-content-type='heading']"));
}

function headingIdFor(block: HTMLElement, all: HTMLElement[]): string | undefined {
  if (isHeading(block)) return block.dataset.id;
  const index = all.indexOf(block);
  for (let i = index - 1; i >= 0; i--) {
    const prior = all[i];
    if (isHeading(prior)) return prior.dataset.id;
  }
  return undefined;
}

function blockById(scroller: HTMLElement, id: string) {
  return scroller.querySelector<HTMLElement>(`.bn-block[data-id="${CSS.escape(id)}"]`)
    ?? scroller.querySelector<HTMLElement>(`[data-id="${CSS.escape(id)}"]`);
}

function visibleBlock(scroller: HTMLElement): HTMLElement | null {
  const bounds = scroller.getBoundingClientRect();
  return blocks(scroller).find((block) => {
    const rect = block.getBoundingClientRect();
    return rect.bottom > bounds.top + 1 && rect.top < bounds.bottom - 1;
  }) ?? null;
}

function blockFromNode(node: Node | null): HTMLElement | null {
  const el = node instanceof Element ? node : node?.parentElement;
  return el?.closest<HTMLElement>(".bn-block[data-id]") ?? el?.closest<HTMLElement>("[data-id]") ?? null;
}

function rangeAtPoint(x: number, y: number): Range | null {
  const doc = document as Document & {
    caretRangeFromPoint?: (x: number, y: number) => Range | null;
    caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
  };
  if (doc.caretRangeFromPoint) return doc.caretRangeFromPoint(x, y);
  const pos = doc.caretPositionFromPoint?.(x, y);
  if (!pos) return null;
  const range = document.createRange();
  range.setStart(pos.offsetNode, pos.offset);
  range.collapse(true);
  return range;
}

function textTop(node: Text, offset: number): number | null {
  if (!node.isConnected) return null;
  const range = document.createRange();
  const start = Math.max(0, Math.min(offset, node.length));
  const end = Math.min(node.length, start + 1);
  range.setStart(node, start);
  range.setEnd(node, Math.max(end, start));
  const rect = range.getBoundingClientRect();
  if (rect.height || rect.width) return rect.top;
  return null;
}

function offsetOnLine(node: Text, lineTop: number): number {
  let low = 0;
  let high = node.length;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    const top = textTop(node, mid);
    if (top == null || top < lineTop - 1) low = mid + 1;
    else high = mid;
  }
  return Math.max(0, Math.min(node.length, low));
}

function glyphInBlock(block: HTMLElement, eyeY: number): { node: Text; offset: number; top: number } | null {
  const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
  let best: { node: Text; offset: number; top: number; dist: number } | null = null;
  let node: Node | null;
  while ((node = walker.nextNode())) {
    const text = node as Text;
    if (!text.textContent?.trim()) continue;
    const range = document.createRange();
    range.selectNodeContents(text);
    for (const rect of range.getClientRects()) {
      if (rect.height === 0) continue;
      const dist = Math.abs(rect.top + rect.height / 2 - eyeY);
      if (!best || dist < best.dist) {
        best = { node: text, offset: offsetOnLine(text, rect.top), top: rect.top, dist };
      }
    }
  }
  return best;
}

function eyeBlock(scroller: HTMLElement): HTMLElement | null {
  const bounds = scroller.getBoundingClientRect();
  const x = bounds.left + bounds.width / 2;
  const y = bounds.top + bounds.height / 2;
  const hit = document.elementFromPoint(x, y);
  if (hit && scroller.contains(hit)) {
    const block = blockFromNode(hit);
    if (block) return block;
  }
  const range = rangeAtPoint(x, y);
  if (range && scroller.contains(range.startContainer)) {
    const block = blockFromNode(range.startContainer);
    if (block) return block;
  }
  return visibleBlock(scroller);
}

function snapshot(scroller: HTMLElement): { anchor: Anchor; lineTop: number; lineInset: number; node: Text | null; nodeOffset: number } | null {
  const all = blocks(scroller);
  const block = eyeBlock(scroller);
  const blockId = block?.dataset.id;
  if (!block || !blockId) return null;
  const headingId = headingIdFor(block, all);
  const blockTop = block.getBoundingClientRect().top;
  const offset = blockTop - viewTop();
  const eyeY = scroller.getBoundingClientRect().top + scroller.getBoundingClientRect().height / 2;
  const glyph = glyphInBlock(block, eyeY);
  const lineTop = glyph?.top ?? blockTop;
  return {
    anchor: headingId ? { blockId, headingId, offset } : { blockId, offset },
    lineTop,
    lineInset: lineTop - blockTop,
    node: glyph?.node ?? null,
    nodeOffset: glyph?.offset ?? 0,
  };
}

function nearTopOffset(scroller: HTMLElement) {
  return scroller.getBoundingClientRect().top + Math.max(64, scroller.clientHeight * 0.2) - viewTop();
}

function place(scroller: HTMLElement, block: HTMLElement, offset: number) {
  const target = offset + viewTop();
  const delta = block.getBoundingClientRect().top - target;
  if (Math.abs(delta) >= 0.5) {
    const max = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
    if (hold?.scroller === scroller) hold.ignoreScroll = true;
    scroller.scrollTop = Math.max(0, Math.min(max, scroller.scrollTop + delta));
    if (hold?.scroller === scroller) {
      hold.lastScrollTop = scroller.scrollTop;
      hold.ignoreScroll = false;
    }
  }
  const after = block.getBoundingClientRect().top - target;
  if (Math.abs(after) < 2) return true;
  const max = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
  return (scroller.scrollTop <= 0.5 && after > 0) || (scroller.scrollTop >= max - 0.5 && after < 0);
}

function recapture() {
  if (!hold) return;
  const next = snapshot(hold.scroller);
  if (!next) return;
  hold.anchor = next.anchor;
  hold.lineTop = next.lineTop;
  hold.lineInset = next.lineInset;
  hold.node = next.node;
  hold.nodeOffset = next.nodeOffset;
}

function scheduleRecapture() {
  if (recaptureFrame) return;
  recaptureFrame = requestAnimationFrame(() => {
    recaptureFrame = 0;
    recapture();
  });
}

function beginEdit() {
  if (!hold) return;
  hold.editing = true;
  scheduleRecapture();
  if (editFrame) cancelAnimationFrame(editFrame);
  editFrame = requestAnimationFrame(() => {
    editFrame = requestAnimationFrame(() => {
      editFrame = 0;
      if (hold) hold.editing = false;
    });
  });
}

function currentLineTop(): number | null {
  if (!hold) return null;
  if (hold.node) {
    const top = textTop(hold.node, hold.nodeOffset);
    if (top != null) return top;
  }
  const block = blockById(hold.scroller, hold.anchor.blockId);
  if (!block) return null;
  const blockTop = block.getBoundingClientRect().top;
  const glyph = glyphInBlock(block, blockTop + hold.lineInset);
  if (glyph) {
    hold.node = glyph.node;
    hold.nodeOffset = glyph.offset;
    hold.lineInset = glyph.top - blockTop;
    return glyph.top;
  }
  return blockTop + hold.lineInset;
}

function compensate() {
  if (!hold || hold.editing) return;
  const scroller = hold.scroller;
  if (scroller.clientHeight < 1 || scroller.clientWidth < 1) return;
  if (scroller.scrollTop <= 0.5) {
    recapture();
    return;
  }
  for (let i = 0; i < 3; i += 1) {
    const top = currentLineTop();
    if (top == null) return;
    const delta = top - hold.lineTop;
    if (Math.abs(delta) < 0.25) return;
    const max = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
    hold.ignoreScroll = true;
    scroller.scrollTop = Math.max(0, Math.min(max, scroller.scrollTop + delta));
    hold.lastScrollTop = scroller.scrollTop;
    hold.ignoreScroll = false;
  }
}

function markLayout() {
  if (!hold) return;
  hold.layout = true;
  if (hold.scroller.clientHeight < 1 || hold.scroller.clientWidth < 1) {
    hold.collapsed = true;
    return;
  }
  if (hold.collapsed) hold.collapsed = false;
  if (hold.editing) recapture();
  else compensate();
  requestAnimationFrame(() => {
    if (hold) hold.layout = false;
  });
}

export function captureAnchor(scroller: HTMLElement): Anchor | null {
  const block = visibleBlock(scroller);
  const blockId = block?.dataset.id;
  if (!block || !blockId) return null;
  const headingId = headingIdFor(block, blocks(scroller));
  const offset = block.getBoundingClientRect().top - viewTop();
  return headingId ? { blockId, headingId, offset } : { blockId, offset };
}

export function restoreAnchor(scroller: HTMLElement, anchor: Anchor): boolean {
  const exact = blockById(scroller, anchor.blockId);
  let placed = false;
  if (exact) placed = place(scroller, exact, anchor.offset);
  else if (anchor.headingId) {
    const heading = blockById(scroller, anchor.headingId);
    placed = heading ? place(scroller, heading, nearTopOffset(scroller)) : false;
  }
  if (hold?.scroller === scroller) recapture();
  return placed;
}

export function keepAnchor() {
  compensate();
}

export function resetAnchor() {
  recapture();
}

export function noteDocumentChange() {
  beginEdit();
}

function cacheable(url: string) {
  return Boolean(url) && !url.startsWith("data:") && !url.startsWith("blob:");
}

function rememberSize(url: string, w: number, h: number) {
  if (!cacheable(url) || !w || !h) return;
  if (imageSizes.has(url)) imageSizes.delete(url);
  imageSizes.set(url, { w, h });
  if (imageSizes.size > IMAGE_CACHE_MAX) {
    const oldest = imageSizes.keys().next().value;
    if (oldest) imageSizes.delete(oldest);
  }
}

function reserveImage(img: HTMLImageElement) {
  const url = img.getAttribute("src") ?? "";
  const known = cacheable(url) ? imageSizes.get(url) : undefined;
  if (known && !img.complete) img.style.aspectRatio = `${known.w} / ${known.h}`;
  const save = () => {
    if (img.naturalWidth && img.naturalHeight) rememberSize(url, img.naturalWidth, img.naturalHeight);
  };
  if (img.complete && img.naturalWidth) save();
  else img.addEventListener("load", () => {
    save();
    markLayout();
  }, { once: true });
}

function reserveAdded(node: Node) {
  if (!(node instanceof Element)) return;
  if (node instanceof HTMLImageElement) reserveImage(node);
  else node.querySelectorAll("img").forEach((img) => reserveImage(img));
}

export function holdAnchor(scroller: HTMLElement): () => void {
  stopHold?.();
  scroller.querySelectorAll("img").forEach((img) => reserveImage(img));
  const snap = snapshot(scroller);
  hold = {
    scroller,
    anchor: snap?.anchor ?? { blockId: "", offset: 0 },
    lineTop: snap?.lineTop ?? scroller.getBoundingClientRect().top,
    lineInset: snap?.lineInset ?? 0,
    node: snap?.node ?? null,
    nodeOffset: snap?.nodeOffset ?? 0,
    ignoreScroll: false,
    layout: false,
    collapsed: false,
    editing: false,
    lastScrollTop: scroller.scrollTop,
  };

  const content = scroller.querySelector(".bn-editor") ?? scroller.querySelector(".ProseMirror") ?? scroller;
  const resize = new ResizeObserver(() => markLayout());
  resize.observe(scroller);
  if (content !== scroller) resize.observe(content);

  const pane = scroller.closest(".main-pane");
  const mutations = new MutationObserver((records) => {
    let banner = false;
    for (const record of records) {
      for (const node of record.addedNodes) {
        reserveAdded(node);
        if (node instanceof Element && (node.classList.contains("page-banner") || node.classList.contains("editor-banner"))) {
          banner = true;
        }
      }
      for (const node of record.removedNodes) {
        if (node instanceof Element && (node.classList.contains("page-banner") || node.classList.contains("editor-banner"))) {
          banner = true;
        }
      }
    }
    if (banner) markLayout();
  });
  mutations.observe(scroller, { childList: true });
  mutations.observe(content, { childList: true, subtree: true });
  if (pane) mutations.observe(pane, { childList: true });

  const onScroll = () => {
    if (!hold || hold.ignoreScroll) return;
    if (hold.scroller.clientHeight < 1) return;
    if (hold.scroller.scrollTop === hold.lastScrollTop) return;
    hold.lastScrollTop = hold.scroller.scrollTop;
    if (hold.layout && !hold.editing) compensate();
    else {
      const top = currentLineTop();
      if (top != null) hold.lineTop = top;
      scheduleRecapture();
    }
  };

  const onEdit = () => {
    beginEdit();
  };

  const onFonts = () => {
    void scroller.offsetHeight;
    markLayout();
  };

  scroller.addEventListener("scroll", onScroll, { passive: true });
  scroller.addEventListener("keydown", onEdit);
  scroller.addEventListener("input", onEdit);
  document.fonts?.addEventListener("loadingdone", onFonts);
  void document.fonts?.ready.then(onFonts);
  window.addEventListener("resize", markLayout);
  window.visualViewport?.addEventListener("resize", markLayout);

  const dispose = () => {
    resize.disconnect();
    mutations.disconnect();
    scroller.removeEventListener("scroll", onScroll);
    scroller.removeEventListener("keydown", onEdit);
    scroller.removeEventListener("input", onEdit);
    document.fonts?.removeEventListener("loadingdone", onFonts);
    window.removeEventListener("resize", markLayout);
    window.visualViewport?.removeEventListener("resize", markLayout);
    if (recaptureFrame) cancelAnimationFrame(recaptureFrame);
    if (editFrame) cancelAnimationFrame(editFrame);
    recaptureFrame = 0;
    editFrame = 0;
    if (hold?.scroller === scroller) hold = null;
    if (stopHold === dispose) stopHold = null;
  };
  stopHold = dispose;
  return dispose;
}
