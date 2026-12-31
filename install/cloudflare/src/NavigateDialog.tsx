import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, FileText, Hash, X } from "react-feather";
import { api, ApiError } from "./api";
import { trapTabKey, useDialogFocus } from "./dialog";
import { distinctLinks, pageOutline } from "./pageOutline";
import { blockInView, forgetEditPointer, peekEditPointer, sentenceOffer } from "./sentence";
import type { DocumentLink, DocumentRecord } from "./types";
import "./navigate.css";

type Props = {
  source: DocumentRecord;
  content: unknown[];
  known: DocumentLink[];
  userId: string;
  onClose: () => void;
  onOpen: (id: string) => void;
  onJump: (id: string) => void;
  onBackToSentence: () => void;
};

type Preview = { link: DocumentLink } & (
  | { state: "loading" }
  | { state: "ready"; page: DocumentRecord }
  | { state: "error"; message: string; retry: boolean }
);

type SentenceAction = { title?: string };

export function NavigateDialog({
  source, content, known, userId, onClose, onOpen, onJump, onBackToSentence,
}: Props) {
  useDialogFocus(onClose);
  const [index] = useState(() => pageOutline(content, source.id, [...known, ...source.links], window.location.origin));
  const [preview, setPreview] = useState<Preview | null>(null);
  const [sentence, setSentence] = useState<SentenceAction | null>(null);
  const current = useRef<AbortController | null>(null);
  const last = useRef<HTMLButtonElement | null>(null);
  const back = useRef<HTMLButtonElement>(null);
  useEffect(() => () => current.current?.abort(), []);

  useLayoutEffect(() => {
    const pointer = peekEditPointer(userId);
    if (!pointer) {
      setSentence(null);
      return;
    }
    const knownPage = known.find((item) => item.id === pointer.documentId)
      ?? (pointer.documentId === source.id ? { id: source.id, title: source.title } : undefined);
    const offer = sentenceOffer(pointer, {
      documentId: source.id,
      revision: source.updatedAt,
      blockInView: pointer.documentId === source.id && blockInView(pointer.blockId),
      pageAvailable: true,
    });
    if (!offer.show) {
      setSentence(null);
      return;
    }
    setSentence({ title: knownPage?.title });
  }, [known, source.id, source.title, source.updatedAt, userId]);

  useEffect(() => {
    const pointer = peekEditPointer(userId);
    if (!pointer || pointer.documentId === source.id) return;
    if (known.some((item) => item.id === pointer.documentId)) return;
    const request = new AbortController();
    void api.getDocument(pointer.documentId, request.signal).then(
      ({ document }) => {
        if (request.signal.aborted) return;
        setSentence((currentSentence) => currentSentence ? { title: document.title } : currentSentence);
      },
      (error: unknown) => {
        if (request.signal.aborted) return;
        if (error instanceof ApiError && [403, 404].includes(error.status)) {
          forgetEditPointer(userId);
          setSentence(null);
        }
      },
    );
    return () => request.abort();
  }, [known, source.id, userId]);

  async function peek(link: DocumentLink) {
    current.current?.abort();
    const request = new AbortController();
    current.current = request;
    setPreview({ state: "loading", link });
    requestAnimationFrame(() => back.current?.focus({preventScroll:true}));
    try {
      const { document } = await api.getDocument(link.id, request.signal);
      if (!request.signal.aborted) setPreview({ state: "ready", page: document, link });
    } catch (error) {
      if (request.signal.aborted) return;
      const missing = error instanceof ApiError && [403,404].includes(error.status);
      setPreview({ state: "error", link, retry: !missing,
        message: missing ? "This page is unavailable." : "Could not load this preview. Check your connection." });
    }
  }

  function returnToList() {
    current.current?.abort();
    setPreview(null);
    requestAnimationFrame(() => last.current?.focus({ preventScroll: true }));
  }

  function group(title: string, entries: DocumentLink[]) {
    return <section>
      <h3>{title}</h3>
      {entries.length ? entries.map(item =>
        <button type="button" key={item.id} className="nav-entry" onClick={event => {
          last.current = event.currentTarget;
          void peek(item);
        }}>
          <FileText size={16} /><span>{item.title || "Untitled"}</span><small>Peek</small>
        </button>) : <p className="hint">None yet</p>}
    </section>;
  }

  return <div className="modal-backdrop" onClick={onClose}>
    <div className="modal navigate-dialog" role="dialog" aria-modal="true" aria-label="Navigate"
      onClick={event => event.stopPropagation()} onKeyDown={event => {
        if (preview && event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          returnToList();
        } else trapTabKey(event, event.currentTarget);
      }}>
      <header>
        {preview ? <button ref={back} type="button" className="ghost" onClick={returnToList}>
          <ArrowLeft size={18}/>Back to Navigate
        </button> : <h2>Navigate</h2>}
        <button className="ghost close-btn" type="button" aria-label="Close" onClick={onClose}><X size={20}/></button>
      </header>
      <div className="nav-body" hidden={!!preview}>
        {sentence && <section>
          <button type="button" className="nav-entry nav-sentence" onClick={onBackToSentence}>
            <span>Back to my sentence</span>
            {sentence.title && <small>{sentence.title}</small>}
          </button>
        </section>}
        <section>
          <h3>On this page</h3>
          {index.headings.length ? index.headings.map(h => <button type="button" key={h.id}
            className="nav-entry" style={{paddingInlineStart: 8 + 12 * Math.min(4, Math.max(0, h.level-1))}}
            onClick={() => onJump(h.id)}>
            <Hash size={16}/><span>{h.label}{h.path && <small>{h.path}</small>}</span>
          </button>) : <p className="hint">Headings will appear here.</p>}
        </section>
        {group("Links to", index.links)}
        {group("Linked from", distinctLinks(source.backlinks, source.id))}
      </div>
      {preview && <div className="nav-body">
        <h3>{preview.state === "ready" ? preview.page.title : preview.link.title}</h3>
        {preview.state === "loading" && <p role="status">Loading preview…</p>}
        {preview.state === "error" && <><p role="alert">{preview.message}</p>
          {preview.retry && <button type="button" onClick={() => void peek(preview.link)}>Retry</button>}</>}
        {preview.state === "ready" && <>
          <div className="nav-preview" tabIndex={0}>{preview.page.plainText || preview.page.markdown || "Empty page"}</div>
          <button className="nav-open" type="button" onClick={() => onOpen(preview.page.id)}>Open page <ArrowRight size={16}/></button>
        </>}
      </div>}
    </div>
  </div>;
}
