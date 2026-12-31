import { useEffect, useRef, useState } from "react";
import { countLocalDrafts, exportNotebook, inspectNotebookArchive, restoreNotebook, restoreStatus } from "./client";
import type { DryRun } from "./format";
import "./archive.css";

export type BackupStatus = "idle" | "working" | "error";

type Props = {
  userId: string;
  saveState: string;
  onSaveNow: () => Promise<boolean>;
  onNotebookRestored: () => void;
  onStatus: (status: BackupStatus) => void;
};

type Step =
  | { mode: "idle" }
  | { mode: "working"; label: string; done: number; total: number }
  | { mode: "review"; file: File; dryRun: DryRun; restorable: boolean; reason: string | null }
  | { mode: "error"; message: string }
  | { mode: "done"; message: string };

export function NotebookBackup({ userId, saveState, onSaveNow, onNotebookRestored, onStatus }: Props) {
  const [step, setStep] = useState<Step>({ mode: "idle" });
  const [drafts, setDrafts] = useState(0);
  const abort = useRef<AbortController | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const pending = saveState === "unsaved" || saveState === "saving" || saveState === "error";

  useEffect(() => {
    onStatus(step.mode === "working" || step.mode === "error" ? step.mode : "idle");
  }, [onStatus, step.mode]);

  useEffect(() => {
    void countLocalDrafts(userId).then(setDrafts);
  }, [userId, pending]);

  function cancel() {
    abort.current?.abort();
  }

  async function exportNow() {
    const controller = new AbortController();
    abort.current = controller;
    try {
      if (pending) {
        setStep({ mode: "working", label: "Saving changes", done: 0, total: 1 });
        const cancelled = new Promise<boolean>((resolve) => {
          controller.signal.addEventListener("abort", () => resolve(false), { once: true });
        });
        const saved = await Promise.race([onSaveNow(), cancelled]);
        if (controller.signal.aborted) {
          setStep({ mode: "idle" });
          return;
        }
        if (!saved) {
          setStep({ mode: "error", message: "Export stopped because a page could not be saved. Close Settings and fix that save, then try again." });
          return;
        }
      }
      setStep({ mode: "working", label: "Starting export", done: 0, total: 1 });
      const blob = await exportNotebook(__APP_VERSION__, (progress) => {
        setStep({ mode: "working", ...progress });
      }, controller.signal);
      const stamp = new Date().toISOString().slice(0, 10);
      const anchor = document.createElement("a");
      anchor.download = `lattice-ledger-notebook-${stamp}.zip`;
      anchor.href = URL.createObjectURL(blob);
      anchor.click();
      URL.revokeObjectURL(anchor.href);
      setStep({ mode: "done", message: "Notebook archive downloaded." });
    } catch (error) {
      if (controller.signal.aborted) setStep({ mode: "idle" });
      else setStep({ mode: "error", message: error instanceof Error ? error.message : "Export failed" });
    } finally {
      abort.current = null;
    }
  }

  async function chooseFile(file: File) {
    setStep({ mode: "working", label: "Checking archive", done: 0, total: 1 });
    try {
      const dryRun = await inspectNotebookArchive(file);
      if (!dryRun.ok) {
        setStep({ mode: "error", message: dryRun.errors[0] || "This archive cannot be restored" });
        return;
      }
      const status = await restoreStatus();
      setStep({ mode: "review", file, dryRun, restorable: status.restorable, reason: status.reason });
    } catch (error) {
      setStep({ mode: "error", message: error instanceof Error ? error.message : "This archive cannot be restored" });
    }
  }

  async function restoreNow(file: File) {
    const controller = new AbortController();
    abort.current = controller;
    setStep({ mode: "working", label: "Starting restore", done: 0, total: 1 });
    try {
      await restoreNotebook(file, (progress) => {
        setStep({ mode: "working", ...progress });
      }, controller.signal);
      onNotebookRestored();
      setStep({ mode: "done", message: "Notebook restored. Reloading…" });
      window.location.assign("/");
    } catch (error) {
      if (controller.signal.aborted) setStep({ mode: "idle" });
      else setStep({ mode: "error", message: error instanceof Error ? error.message : "Restore failed" });
    } finally {
      abort.current = null;
    }
  }

  return (
    <div className="notebook-backup">
      <p>
        Export writes every saved page, folder, and attachment to a zip file.
        Restore reads that file into a fresh notebook. It does not include your password,
        API keys, ChatGPT or Claude access, unsaved drafts, local history, or display preferences.
      </p>
      {saveState === "error" && step.mode !== "error" && (
        <p role="status">A page could not be saved. Export is unavailable until that save succeeds.</p>
      )}
      {pending && saveState !== "error" && <p role="status">This notebook has unsaved changes. Export will save them first.</p>}
      {drafts > 0 && (
        <p role="status">
          This browser still has {drafts} local draft{drafts === 1 ? "" : "s"}. Those drafts are not included in the archive.
        </p>
      )}
      <div className="notebook-backup-actions">
        <button type="button" disabled={step.mode === "working"} onClick={() => void exportNow()}>
          Export notebook
        </button>
        <button type="button" className="ghost" disabled={step.mode === "working"} onClick={() => fileInput.current?.click()}>
          Restore notebook
        </button>
        <input
          ref={fileInput}
          type="file"
          accept=".zip,application/zip"
          hidden
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = "";
            if (file) void chooseFile(file);
          }}
        />
      </div>
      {step.mode === "working" && (
        <div className="notebook-backup-progress">
          <p role="status">{step.label}: {step.done} / {step.total}</p>
          <button type="button" className="ghost" onClick={cancel}>Cancel</button>
        </div>
      )}
      {step.mode === "review" && (
        <div className="notebook-backup-review">
          <p>
            Backup verified. This archive has {step.dryRun.counts.pages} pages, {step.dryRun.counts.folders} folders,
            and {step.dryRun.counts.files} files ({step.dryRun.storageBytes} bytes).
          </p>
          {step.dryRun.warnings.map((warning) => <p key={warning}>{warning}</p>)}
          <p>Restore replaces a fresh notebook. An existing notebook with your own pages is refused.</p>
          {!step.restorable && <p role="status">{step.reason}</p>}
          <button type="button" disabled={!step.restorable} onClick={() => void restoreNow(step.file)}>Restore into this notebook</button>
          <button type="button" className="ghost" onClick={() => setStep({ mode: "idle" })}>Cancel</button>
        </div>
      )}
      {step.mode === "error" && <p className="error" role="alert">{step.message}</p>}
      {step.mode === "done" && <p role="status">{step.message}</p>}
    </div>
  );
}
