import { useState } from "react";
import { createPortal } from "react-dom";
import { trapTabKey, useDialogFocus } from "./dialog";
import { folderOptions } from "./navigation";
import { orderedKeys, type SidebarItem, type SidebarMove } from "./sidebarOrder";
import type { DocumentSummary, Folder } from "./types";
import "./arrangePages.css";

type Props = {
  pages: DocumentSummary[];
  folders: Folder[];
  documents: DocumentSummary[];
  groups: Record<string, string[]>;
  onClose: () => void;
  onMove: (move: SidebarMove) => void;
  hasMore: (folderId: string | null) => boolean;
  loadMore: (folderId: string | null) => void;
};

export function ArrangePages({ pages, folders, documents, groups, onClose, onMove, hasMore, loadMore }: Props) {
  useDialogFocus(onClose);
  const first = pages[0];
  const [destination, setDestination] = useState(first?.folderId ?? "");
  const [position, setPosition] = useState("end");
  const [itemKey, setItemKey] = useState("");
  if (!first) return null;

  const to = destination || null;
  const selected = new Set(pages.map(page => page.id));
  const items = new Map<string, { anchor: SidebarItem; label: string }>();
  for (const { id, parentId, name } of folders) {
    if (parentId === to) items.set("folder:" + id, { anchor: { kind: "folder", id }, label: "Folder · " + name });
  }
  for (const { id, folderId, title } of documents) {
    if (folderId === to && !selected.has(id)) {
      items.set("page:" + id, { anchor: { kind: "page", id }, label: "Page · " + (title || "Untitled") });
    }
  }
  const keys = orderedKeys([...items.keys()], groups[to ?? "root"]);
  const relative = position === "before" || position === "after";
  const selectedKey = itemKey && items.has(itemKey) ? itemKey : keys[0] || "";
  const anchor = relative ? items.get(selectedKey)?.anchor : null;
  const more = hasMore(to);
  const valid = (!relative || !!anchor) && (!to || folders.some(folder => folder.id === to));

  return createPortal(
    <div className="modal-backdrop arrange-backdrop" onClick={onClose}>
      <form className="modal arrange-pages" role="dialog" aria-modal="true" aria-labelledby="arrange-title"
        onClick={event => event.stopPropagation()}
        onKeyDown={event => {
          if (event.key === "Tab") event.stopPropagation();
          trapTabKey(event, event.currentTarget);
        }}
        onSubmit={event => {
          event.preventDefault();
          if (valid) onMove({
            item: { kind: "page", id: first.id }, from: first.folderId, to,
            anchor: anchor ?? null, edge: position === "beginning" || position === "before" ? "before" : "after",
          });
        }}>
        <header>
          <h2 id="arrange-title">{pages.length === 1 ? "Move page" : `Move ${pages.length} pages`}</h2>
          <p>{pages.map(page => page.title || "Untitled").join(" · ")}</p>
        </header>
        <label>Destination
          <select value={destination} onChange={event => {
            setDestination(event.target.value);
            setPosition("end");
            setItemKey("");
          }}>
            <option value="">Top level</option>
            {folderOptions(folders).map(folder => <option key={folder.id} value={folder.id}>{folder.name}</option>)}
          </select>
        </label>
        <label>Position
          <select value={position} onChange={event => {
            const next = event.target.value;
            setPosition(next);
            if ((next === "before" || next === "after") && !itemKey) setItemKey(keys[0] || "");
          }}>
            <option value="beginning">At the beginning</option>
            <option value="end">At the end</option>
            <option value="before" disabled={!keys.length && !more}>Before</option>
            <option value="after" disabled={!keys.length && !more}>After</option>
          </select>
        </label>
        {relative && <>
          <label>Item
            <select value={selectedKey} disabled={!keys.length} onChange={event => setItemKey(event.target.value)}>
              {!anchor && <option value="">Choose an item</option>}
              {keys.map(key => <option key={key} value={key}>{items.get(key)!.label}</option>)}
            </select>
          </label>
          {more && <button type="button" className="ghost" onClick={() => loadMore(to)}>Load more pages</button>}
        </>}
        <footer>
          <button className="ghost" type="button" onClick={onClose}>Cancel</button>
          <button type="submit" disabled={!valid}>Move</button>
        </footer>
      </form>
    </div>, document.body,
  );
}
