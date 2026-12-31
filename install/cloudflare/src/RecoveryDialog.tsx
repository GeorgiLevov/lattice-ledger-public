import { useState } from "react";
import { api } from "./api";
import type { Draft } from "./drafts";
import { trapTabKey, useDialogFocus } from "./dialog";
import type { DocumentRecord } from "./types";

type RecoveryProps = {
  resume: (password?: string) => Promise<void>;
  close: () => void;
} & ({ draft: null; signIn: true } | {
  draft: Draft;
  signIn: boolean;
  copyPage: () => Promise<void>;
  discard: () => Promise<void>;
});

export function RecoveryDialog(props: RecoveryProps) {
  const [server, setServer] = useState<DocumentRecord>();
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [confirm, setConfirm] = useState(false);
  const payload = props.draft?.payload;
  const base = props.draft?.base;
  const text = payload ? (payload.title || "Untitled") + "\n\n" + (payload.markdown || payload.plainText) : "";
  const close = () => { if (!busy) props.close(); };
  useDialogFocus(close);
  async function perform(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setMessage("");
    try { await action(); }
    catch (error) { setMessage(error instanceof Error ? error.message : "Could not recover this draft"); }
    finally { setBusy(false); }
  }
  return <div className="modal-backdrop">
    <div className="modal recovery" role="dialog" aria-modal="true" aria-labelledby="draft-heading"
      onKeyDown={event => trapTabKey(event, event.currentTarget)}>
      <h2 id="draft-heading">{props.signIn ? "Sign in to continue" : "Review draft"}</h2>
      {props.signIn && <form onSubmit={event => {
        event.preventDefault();
        void perform(() => props.resume(password));
      }}>
        <label>Password<input autoFocus type="password" required autoComplete="current-password"
          value={password} onChange={event => setPassword(event.target.value)} /></label>
        <button disabled={busy}>Sign in</button>
      </form>}
      {payload && <><h3>Your draft</h3><pre>{text}</pre></>}
      {server && <>
        <h3>Last saved version</h3><pre>{server.title}{"\n\n"}{server.markdown || server.plainText}</pre>
        {server.updatedAt !== base && <p>The saved version changed. Save the draft separately to keep both.</p>}
      </>}
      <div className="draft-actions">
        {payload && <button disabled={busy} onClick={() => void perform(async () => {
          await navigator.clipboard.writeText(text);
          setMessage("Copied draft");
        })}>Copy draft</button>}
        {payload && !props.signIn && <>
          <button disabled={busy} onClick={() => void perform(async () => {
            setServer((await api.getDocument(payload.id)).document);
          })}>Compare</button>
          <button disabled={busy} onClick={() => void perform(props.copyPage)}>Save as new page</button>
          {(!server || server.updatedAt === base) &&
            <button disabled={busy} onClick={() => void perform(() => props.resume())}>Resume draft</button>}
          <button disabled={busy} className="danger" onClick={() => {
            if (confirm) void perform(props.discard);
            else setConfirm(true);
          }}>{confirm ? "Confirm discard" : "Discard draft"}</button>
        </>}
        <button disabled={busy} className="ghost" onClick={close}>Close</button>
      </div>
      {message && <p role="status">{message}</p>}
    </div>
  </div>;
}
