import { getBlockInfoNearPos, getNodeById } from "@blocknote/core";
import { closeHistory } from "@tiptap/pm/history";
import { Fragment, type Node } from "@tiptap/pm/model";
import { Selection, TextSelection } from "@tiptap/pm/state";
import type { EditorInstance } from "./EditorView";
import { markBlock } from "./loading/markBlock";
import { sectionRange } from "./sections";

export type BlockAction = "moveUp" | "moveDown" | "copyUp" | "copyDown" | "delete" | "insertAbove" | "insertBelow";

type Chord = Pick<KeyboardEvent, "shiftKey" | "altKey" | "ctrlKey" | "metaKey" | "key">;

export function blockShortcut({ key, shiftKey, ctrlKey, metaKey, altKey }: Chord): BlockAction | null {
  if (ctrlKey && metaKey) return null;
  const mod = ctrlKey || metaKey;
  if ((altKey && !mod) || (mod && shiftKey && !altKey)) {
    const copy = altKey && shiftKey;
    if (key === "ArrowUp") return copy ? "copyUp" : "moveUp";
    if (key === "ArrowDown") return copy ? "copyDown" : "moveDown";
  }
  if (mod && !altKey) {
    if (shiftKey && key.toLowerCase() === "k") return "delete";
    if (key === "Enter") return shiftKey ? "insertAbove" : "insertBelow";
  }
  return null;
}

function copyAnchor(href: string, ids: Map<string, string>) {
  try {
    const url = new URL(href, location.href);
    if (url.origin !== location.origin || url.pathname !== location.pathname || !url.hash.startsWith("#block=")) return href;
    const id = ids.get(decodeURIComponent(url.hash.slice(7)));
    if (id) return href.slice(0, href.indexOf("#")) + "#block=" + encodeURIComponent(id);
  } catch {
    return href;
  }
  return href;
}

// Keep the original ProseMirror nodes for a move. Only a duplicate gets new IDs.
function copyBlocks(blocks: Fragment): Fragment {
  const ids = new Map<string, string>();
  blocks.descendants(node => {
    if (node.type.isInGroup("bnBlock") && node.attrs.id) ids.set(node.attrs.id, crypto.randomUUID());
  });
  function copy(node: Node): Node {
    const marks = node.marks.map(mark => {
      const href = mark.attrs.href;
      if (typeof href !== "string") return mark;
      const updated = copyAnchor(href, ids);
      return updated === href ? mark : mark.type.create({ ...mark.attrs, href: updated });
    });
    if (node.isText) return node.mark(marks);
    const attrs = node.type.isInGroup("bnBlock") ? { ...node.attrs, id: ids.get(node.attrs.id) ?? crypto.randomUUID() } : node.attrs;
    return node.type.create(attrs, node.content.content.map(copy), marks);
  }
  return Fragment.fromArray(blocks.content.map(copy));
}

type BlockRange = { from: number; to: number; up?: number; down?: number };

function sectionPositions(editor: EditorInstance, id: string): BlockRange | null {
  const range = sectionRange(editor.document, id);
  if (!range) return null;
  const { siblings, start, end, previous, next } = range;
  const doc = editor.prosemirrorState.doc;
  const block = (index: number) => getNodeById(siblings[index].id, doc)!;
  const after = (index: number) => {
    const { posBeforeNode, node } = block(index);
    return posBeforeNode + node.nodeSize;
  };
  const adjacent = next === null ? null : sectionRange(siblings, siblings[next].id);
  return {
    from: block(start).posBeforeNode,
    to: after(end - 1),
    up: previous === null ? undefined : block(previous).posBeforeNode,
    down: adjacent ? after(adjacent.end - 1) : undefined,
  };
}

function selectedRange(editor: EditorInstance, id?: string): BlockRange | null {
  const state = editor.prosemirrorState;
  const { selection, doc } = state;
  const first = getBlockInfoNearPos(state, selection.from);
  const last = selection.empty ? first : getBlockInfoNearPos(state, selection.to);
  let from = first.block.beforePos;
  let to = last.block.afterPos;
  if (id) {
    const block = getNodeById(id, doc);
    if (!block) return null;
    if (block.posBeforeNode < from || block.posBeforeNode >= to || selection.empty) {
      from = block.posBeforeNode;
      to = from + block.node.nodeSize;
    }
  } else if (!(selection instanceof TextSelection) ||
    [first, last].some(info => info.blockNoteType === "table" || info.blockNoteType === "codeBlock")) {
    return null;
  }
  return { from, to };
}

export function runBlockCommand(editor: EditorInstance, action: BlockAction, id?: string, section = false) {
  if (!editor.isEditable) return false;
  const range = id && section ? sectionPositions(editor, id) : selectedRange(editor, id);
  if (!range) return false;
  const { from, to } = range;
  const { doc, selection, schema } = editor.prosemirrorState;
  const start = doc.resolve(from);
  const end = doc.resolve(to);
  if (!start.sameParent(end) || start.parent.type.name === "columnList") return false;
  const up = section ? range.up : start.nodeBefore ? from - start.nodeBefore.nodeSize : undefined;
  const down = section ? range.down : end.nodeAfter ? to + end.nodeAfter.nodeSize : undefined;
  if ((action === "moveUp" && up === undefined) || (action === "moveDown" && down === undefined)) return true;

  const blocks = doc.slice(from, to).content;
  if (!id && blocks.content.some(node => node.firstChild?.type.name === "table" || node.firstChild?.type.name === "codeBlock")) return false;
  const blank = () => schema.nodes.blockContainer.create({ id: crypto.randomUUID() }, schema.nodes.paragraph.create());
  editor.transact(tr => {
    closeHistory(tr);
    let destination = from;
    let keepTextSelection = true;
    switch (action) {
      case "moveUp":
        destination = up!;
        tr.replaceWith(destination, to, blocks.append(doc.slice(destination, from).content));
        break;
      case "moveDown":
        destination = down! - blocks.size;
        tr.replaceWith(from, down!, doc.slice(to, down!).content.append(blocks));
        break;
      case "copyUp":
      case "copyDown":
        destination = action === "copyDown" ? to : from;
        tr.insert(destination, copyBlocks(blocks));
        break;
      case "insertAbove":
      case "insertBelow":
        destination = action === "insertBelow" ? to : from;
        tr.insert(destination, blank());
        keepTextSelection = false;
        break;
      case "delete":
        if (start.parentOffset === 0 && end.parentOffset === start.parent.content.size) tr.replaceWith(from, to, blank());
        else tr.delete(from, to);
        keepTextSelection = false;
        break;
    }
    if (keepTextSelection && selection instanceof TextSelection && selection.from >= from && selection.to <= to) {
      const delta = destination - from;
      tr.setSelection(TextSelection.create(tr.doc, selection.anchor + delta, selection.head + delta));
    } else {
      tr.setSelection(Selection.near(tr.doc.resolve(destination)));
    }
    tr.scrollIntoView();
  });
  editor.focus();
  if (action === "moveUp" || action === "moveDown") {
    const blockId = editor.getTextCursorPosition().block.id;
    const marked = editor.prosemirrorView.dom.querySelector<HTMLElement>(`[data-id="${CSS.escape(blockId)}"]`);
    if (marked) markBlock(marked);
  }
  return true;
}
