import { useMemo, useRef, useState } from "react";
import { api, ApiError } from "./api";
import { trapTabKey, useDialogFocus } from "./dialog";
import { pushHistory, HistoryStorageError } from "./history";
import { folderOptions } from "./navigation";
import { sectionRange, type SectionBlock } from "./sections";
import type { DocumentRecord, Folder } from "./types";
import "./extract.css";

type Props = {
  source: DocumentRecord;
  headingId: string;
  folders: Folder[];
  onClose: () => void;
  onComplete: (source: DocumentRecord, destination: DocumentRecord) => void;
};

type PreviewBlock = SectionBlock & { content?: unknown; children?: PreviewBlock[] };

function text(node: unknown): string {
  if (typeof node === "string") return node;
  if (Array.isArray(node)) return node.map(text).join("");
  if (!node || typeof node !== "object") return "";
  const item = node as Record<string, unknown>;
  if (Array.isArray(item.rows)) return item.rows.map(text).join("\n");
  if (Array.isArray(item.cells)) return item.cells.map(text).join(" | ");
  if (item.type === "pageLink") return text((item.props as { title?: string })?.title);
  return text(item.text ?? item.content);
}

function preview(blocks: readonly PreviewBlock[], depth = 0): string {
  return blocks.map(block => {
    const props = block.props as { caption?: string; name?: string } | undefined;
    const line = text(block.content) || props?.caption || props?.name || `[${block.type}]`;
    const nested = block.children?.length ? "\n" + preview(block.children, depth + 1) : "";
    return "  ".repeat(depth) + line + nested;
  }).join("\n");
}

export function ExtractDialog({ source, headingId, folders, onClose, onComplete }: Props) {
  const section = useMemo(() => {
    const range = sectionRange(source.content as PreviewBlock[], headingId);
    return range?.siblings.slice(range.start, range.end) ?? [];
  }, [source.content, headingId]);
  const [title, setTitle] = useState(() => text(section[0]?.content).trim().slice(0, 500));
  const [folderId, setFolderId] = useState(source.folderId ?? "");
  const [operationId] = useState(() => crypto.randomUUID());
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(false);
  const sending = useRef(false);
  const close = () => { if (!sending.current) onClose(); };
  useDialogFocus(close);

  async function extract() {
    if (sending.current || !section.length || !title.trim()) return;
    sending.current = true;
    setPending(true);
    setError("");
    try {
      pushHistory(source.id, source);
      const result = await api.extractSection(source.id, {
        operationId, headingId, expectedUpdatedAt: source.updatedAt, title: title.trim(), folderId: folderId || null,
      });
      onComplete(result.source, result.destination);
    } catch (reason) {
      if (reason instanceof HistoryStorageError) {
        setError("Cannot save a recovery copy. Check browser storage and try again.");
      } else if (reason instanceof ApiError && reason.status < 500) {
        setError(reason.message);
      } else {
        setRetry(true);
        setError("Could not confirm extraction. Retry with the same details to check the result safely.");
      }
    } finally {
      sending.current = false;
      setPending(false);
    }
  }

  return (
    <div className="modal-backdrop" onClick={close}>
      <form
        role="dialog" aria-modal="true" aria-labelledby="extract-title" className="modal extract-modal"
        onKeyDown={event => trapTabKey(event, event.currentTarget)}
        onClick={event => event.stopPropagation()}
        onSubmit={event => { event.preventDefault(); void extract(); }}
      >
        <h2 id="extract-title">Extract section</h2>
        {section.length ? <>
          <label>New page title
            <input required autoFocus maxLength={500} value={title} disabled={pending || retry}
              onChange={event => setTitle(event.target.value)} />
          </label>
          <label>Destination folder
            <select disabled={pending || retry} value={folderId} onChange={event => setFolderId(event.target.value)}>
              <option value="">No folder</option>
              {folderOptions(folders).map(folder => <option key={folder.id} value={folder.id}>{folder.name}</option>)}
            </select>
          </label>
          <div className="extract-preview" role="region" aria-label="Section to move" tabIndex={0}>{preview(section)}</div>
          <p className="hint">
            This section will move to a new page. Existing links to this heading will point to
            the replacement link <strong>{title.trim() || "Untitled"}</strong> on this page.
            Restore the original from local history to keep both copies.
          </p>
        </> : <p role="alert">This heading has no saved section. Close this dialog and reopen the page.</p>}
        {error && <p role="alert" className="error">{error}</p>}
        <div className="confirm-actions">
          <button type="button" className="ghost" disabled={pending} onClick={close}>{retry ? "Close" : "Cancel"}</button>
          {section.length > 0 && <button type="submit" disabled={pending || !title.trim()}>
            {pending ? "Extracting…" : retry ? "Retry" : "Extract"}
          </button>}
        </div>
      </form>
    </div>
  );
}
