import { useCallback, useEffect, useRef, useState } from "react";
import { Download, Printer, X } from "react-feather";
import { trapTabKey, useDialogFocus } from "./dialog";
import { exportSnapshot, markdown, safeFilename, type ExportPage } from "./exportPage";
import type PrintPage from "./PrintPage";
import "./export.css";

type Step =
  | { mode: "choose"; error?: string }
  | { mode: "loading" }
  | { mode: "preparing"; View: typeof PrintPage; attempt: number }
  | { mode: "missing"; View: typeof PrintPage; attempt: number; count: number }
  | { mode: "printing"; View: typeof PrintPage; attempt: number };

const apple = /Mac|iPhone|iPad/.test(navigator.platform);

export function isPrintShortcut(event: KeyboardEvent) {
  // Ctrl+P moves the caret on Apple keyboards, where Cmd+P prints.
  const mod = apple ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
  if (!mod || event.altKey || event.shiftKey || event.isComposing) return false;
  const key = event.key.toLowerCase();
  return key === "p" || (event.code === "KeyP" && !/^[a-z]$/.test(key));
}

export function ExportDialog({ page, autoPrint = false, onClose }: {
  page: ExportPage; autoPrint?: boolean; onClose: () => void;
}) {
  useDialogFocus(onClose);
  const [snapshot] = useState(() => exportSnapshot(page, window.location.origin));
  const [step, setStep] = useState<Step>({ mode: autoPrint ? "loading" : "choose" });
  const closeButton = useRef<HTMLButtonElement>(null);
  const close = useRef(onClose);
  close.current = onClose;

  function download() {
    try {
      const file = new Blob([markdown(snapshot)], { type: "text/markdown;charset=utf-8" });
      const anchor = document.createElement("a");
      anchor.download = safeFilename(snapshot.title) + ".md";
      anchor.href = URL.createObjectURL(file);
      try {
        document.body.append(anchor);
        anchor.click();
      } finally {
        anchor.remove();
        window.setTimeout(() => URL.revokeObjectURL(anchor.href), 30_000);
      }
      onClose();
    } catch {
      setStep({ mode: "choose", error: "Could not start the download. Check your browser’s download settings." });
    }
  }

  const loading = step.mode === "loading";
  useEffect(() => {
    if (!loading) return;
    let cancelled = false;
    import("./PrintPage").then(
      ({ default: View }) => { if (!cancelled) setStep({ mode: "preparing", View, attempt: 0 }); },
      () => {
        if (!cancelled) setStep({ mode: "choose", error: "Could not load the print view. Check your connection and try again." });
      },
    );
    return () => { cancelled = true; };
  }, [loading]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!isPrintShortcut(event)) return;
      event.preventDefault();
      if (!event.repeat) setStep(current => current.mode === "choose" ? { mode: "loading" } : current);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  const onReady = useCallback((count: number) => {
    setStep(current => {
      if (current.mode !== "preparing") return current;
      return count ? { ...current, mode: "missing", count } : { ...current, mode: "printing" };
    });
  }, []);

  useEffect(() => {
    if (step.mode !== "choose") closeButton.current?.focus({ preventScroll: true });
    if (step.mode !== "printing") return;
    const previous = document.title;
    const finish = () => close.current();
    window.addEventListener("afterprint", finish, { once: true });
    try {
      document.title = safeFilename(snapshot.title);
      window.print();
    } catch {
      setStep({ mode: "choose", error: "Printing is unavailable here. Try another browser or download Markdown." });
    }
    return () => {
      window.removeEventListener("afterprint", finish);
      document.title = previous;
    };
  }, [step, snapshot]);

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal export-dialog" role="dialog" aria-modal="true" aria-labelledby="export-heading"
        onClick={event => event.stopPropagation()} onKeyDown={event => trapTabKey(event, event.currentTarget)}>
        <header>
          <h2 id="export-heading">Export</h2>
          <button type="button" ref={closeButton} className="ghost close-btn" aria-label="Close" onClick={onClose}><X size={20} /></button>
        </header>
        <p className="export-title">{snapshot.title}</p>
        {snapshot.warnings.map(message => <p className="hint" key={message}>{message}</p>)}
        {step.mode === "choose" ? <>
          <div>
            <button type="button" className="export-action" onClick={download}><Download size={17} />Download Markdown</button>
            <p className="hint">Includes current edits. Links to private files require sign-in.</p>
          </div>
          <div>
            <button type="button" className="export-action ghost" onClick={() => setStep({ mode: "loading" })}><Printer size={17} />Print / Save as PDF</button>
            <p className="hint">Choose Save as PDF in the print dialog if available. External images appear as links.</p>
          </div>
          {step.error && <p className="error" role="alert">{step.error}</p>}
        </> : step.mode === "missing" ? <>
          <p role="alert">{step.count === 1 ? "One image could not load." : step.count + " images could not load."} You can retry or print with links to the missing images.</p>
          <button type="button" onClick={() => setStep({ ...step, mode: "preparing", attempt: step.attempt + 1 })}>Retry images</button>
          <button type="button" className="ghost" onClick={() => setStep({ ...step, mode: "printing" })}>Print with links</button>
        </> : <p role="status">{step.mode === "printing" ? "Waiting for the print dialog. Close Export to return to your page." : "Preparing print view…"}</p>}
        {"View" in step && <step.View key={step.attempt} snapshot={snapshot} onReady={onReady} />}
      </div>
    </div>
  );
}
