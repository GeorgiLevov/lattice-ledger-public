import { Component, lazy, Suspense, useEffect, useState, type ReactNode } from "react";
import { AlertCircle, AlignCenter, Archive, ChevronRight, Clock, Copy, CornerUpLeft, FileText, Home, Lock, LogOut, Maximize2, MessageSquare, Monitor, Moon, Sun, Terminal, X } from "react-feather";
import type { BackupStatus } from "./archive/NotebookBackup";
import { api } from "./api";
import { trapTabKey, useDialogFocus } from "./dialog";
import { folderOptions, usePageSearch } from "./navigation";
import type { Preferences } from "./preferences";
import {
  getStartupPreference,
  setStartupPreference,
  type StartupPreference,
} from "./resume";
import type { ThemeMode } from "./theme";
import type { ApiKeyRecord, DocumentSummary, Folder } from "./types";

type Props = {
  themeMode: ThemeMode;
  keysEpoch: number;
  userId: string;
  folders: Folder[];
  documents: DocumentSummary[];
  preferences: Preferences;
  onPreferences: (value: Preferences) => void;
  onTheme: (mode: ThemeMode) => void;
  onClose: () => void;
  onLogout: () => Promise<void>;
  onRequestRevoke: (key: ApiKeyRecord) => void;
  saveState: string;
  onSaveNow: () => Promise<boolean>;
  onNotebookRestored: () => void;
};

const NotebookBackup = lazy(() => import("./archive/NotebookBackup").then((module) => ({ default: module.NotebookBackup })));

class BackupSectionGuard extends Component<{ children: ReactNode; onStatus: (status: BackupStatus) => void }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch() {
    this.props.onStatus("error");
  }
  render() {
    if (this.state.failed) {
      return <p className="error" role="alert">Could not load notebook backup. Reload the page to try again.</p>;
    }
    return this.props.children;
  }
}

function BackupSettings({ userId, saveState, onSaveNow, onNotebookRestored }: Props) {
  const [panel, setPanel] = useState<"initial" | "open" | "closed">("initial");
  const [status, setStatus] = useState<BackupStatus>("idle");
  const failed = status === "error";
  const StatusIcon = failed ? AlertCircle : Clock;
  const message = failed ? "Backup failed" : "Backup in progress";
  return (
    <details onToggle={event => setPanel(event.currentTarget.open ? "open" : "closed")}>
      <summary>
        <Archive size={18} aria-hidden="true" />Notebook backup
        {panel === "closed" && status !== "idle" && (
          <span role="status" title={message} className={failed ? "error" : undefined}>
            <StatusIcon size={15} aria-hidden="true" />
            <span className="visually-hidden">{message}</span>
          </span>
        )}
        <ChevronRight size={16} aria-hidden="true" />
      </summary>
      {panel !== "initial" && (
        <BackupSectionGuard onStatus={setStatus}>
          <Suspense fallback={<p role="status">Loading backup tools…</p>}>
            <NotebookBackup userId={userId} saveState={saveState} onSaveNow={onSaveNow}
              onNotebookRestored={onNotebookRestored} onStatus={setStatus} />
          </Suspense>
        </BackupSectionGuard>
      )}
    </details>
  );
}

const themes = [
  ["light", "Light", Sun], ["dark", "Dark", Moon], ["system", "System", Monitor],
] as const;

export function SettingsDialog(props: Props) {
  useDialogFocus(props.onClose);
  const { preferences, onPreferences } = props;
  const [showKeys, setShowKeys] = useState(false);
  const [signOutError, setSignOutError] = useState("");
  return (
    <div className="modal-backdrop" onClick={props.onClose}>
      <div className="modal settings-modal" role="dialog" aria-modal="true" aria-labelledby="settings-dialog-title"
        onClick={event => event.stopPropagation()} onKeyDown={event => trapTabKey(event, event.currentTarget)}>
        <header>
          <div className="settings-title">
            <h2 id="settings-dialog-title">Settings</h2>
            <span className="settings-version">{__APP_VERSION__}</span>
          </div>
          <button type="button" className="ghost close-btn" autoFocus onClick={props.onClose} aria-label="Close">
            <X size={21} aria-hidden="true" />
          </button>
        </header>
        <div className="settings-body">
          <section>
            <h3>General</h3>
            <div className="setting-row">
              Theme
              <div className="theme-toggle" role="group" aria-label="Appearance">
                {themes.map(([mode, label, Icon]) => (
                  <button type="button" key={mode} aria-pressed={props.themeMode === mode}
                    onClick={() => props.onTheme(mode)}><Icon size={15} />{label}</button>
                ))}
              </div>
            </div>
            <div className="setting-row">
              Editor width
              <div className="theme-toggle" role="group" aria-label="Editor width">
                <button type="button" aria-pressed={!preferences.wide} onClick={() => onPreferences({ ...preferences, wide: false })}>
                  <AlignCenter size={15} />Standard
                </button>
                <button type="button" aria-pressed={preferences.wide} onClick={() => onPreferences({ ...preferences, wide: true })}>
                  <Maximize2 size={15} />Wide
                </button>
              </div>
            </div>
            <p className="hint">Wide gives all pages up to a third more room in this browser.</p>
            <label className="setting-row shortcut-setting">
              Keyboard shortcuts
              <input type="checkbox" role="switch" checked={preferences.shortcuts}
                onChange={event => onPreferences({ ...preferences, shortcuts: event.target.checked })} />
            </label>
            <p className="hint">Turn off app shortcuts to use browser defaults. Basic text editing stays available.</p>
            <StartupSettings userId={props.userId} folders={props.folders} documents={props.documents} />
          </section>
          <section>
            <h3>Connections</h3>
            <details>
              <summary><MessageSquare size={18} />ChatGPT<ChevronRight size={16} /></summary>
              <ChatGPTSettings />
            </details>
            <details>
              <summary><MessageSquare size={18} />Claude<ChevronRight size={16} /></summary>
              <ClaudeSettings />
            </details>
            <details onToggle={event => setShowKeys(event.currentTarget.open)}>
              <summary><Terminal size={18} />API keys &amp; MCP<ChevronRight size={16} /></summary>
              {showKeys && <Keys epoch={props.keysEpoch} revoke={props.onRequestRevoke} />}
            </details>
          </section>
          <section>
            <BackupSettings {...props} />
          </section>
          <section>
            <h3>Account</h3>
            <details>
              <summary><Lock size={18} />Change password<ChevronRight size={16} /></summary>
              <Password />
            </details>
            <button type="button" className="settings-sign-out" onClick={() => {
              setSignOutError("");
              void props.onLogout().catch((error) => {
                setSignOutError(error instanceof Error ? error.message : "Could not sign out. Try again.");
              });
            }}><LogOut size={18} />Sign out</button>
            {signOutError && <p className="error" role="alert">{signOutError}</p>}
          </section>
          <section>
            <h3>About</h3>
            <p className="hint">Lattice Ledger {__APP_VERSION__}. Proprietary software with free redistribution.</p>
            <details>
              <summary><FileText size={18} />License and notices<ChevronRight size={16} /></summary>
              <div className="settings-about">
                <p>You may install and share the official package at no charge with the license and notices intact. Selling Lattice Ledger needs a written license. Your pages belong to you.</p>
                <p>
                  <a href="/legal/LICENSE" target="_blank" rel="noreferrer">License</a>
                  {" · "}
                  <a href="/legal/NOTICE" target="_blank" rel="noreferrer">Notices</a>
                  {" · "}
                  <a href="/legal/THIRD_PARTY.md" target="_blank" rel="noreferrer">Third-party inventory</a>
                  {" · "}
                  <a href="/legal/SOURCE.md" target="_blank" rel="noreferrer">Covered source</a>
                </p>
              </div>
            </details>
          </section>
        </div>
      </div>
    </div>
  );
}

const startupModes = [
  ["continue", "Resume", "Continue where I left off", CornerUpLeft],
  ["welcome", "Welcome", "Welcome", Home],
  ["page", "Page", "Choose a page", FileText],
] as const;

function StartupSettings({ userId, folders, documents }: {
  userId: string;
  folders: Folder[];
  documents: DocumentSummary[];
}) {
  const [preference, setPreference] = useState<StartupPreference>(() => getStartupPreference(userId));
  const [picking, setPicking] = useState(false);
  const selected = picking ? "page" : preference.mode;
  const [query, setQuery] = useState("");
  const [chosenTitle, setChosenTitle] = useState("");
  const search = usePageSearch(query, documents);
  const paths = new Map(folderOptions(folders).map((folder) => [folder.id, folder.name]));
  const titles = new Map<string, number>();
  for (const item of search.results) titles.set(item.title, (titles.get(item.title) ?? 0) + 1);

  useEffect(() => {
    setPreference(getStartupPreference(userId));
  }, [userId]);

  useEffect(() => {
    if (preference.mode !== "page") {
      setChosenTitle("");
      return;
    }
    const known = documents.find((item) => item.id === preference.documentId);
    if (known) {
      setChosenTitle(known.title || "Untitled");
      return;
    }
    let cancelled = false;
    void api.getDocument(preference.documentId).then(
      ({ document }) => { if (!cancelled) setChosenTitle(document.title || "Untitled"); },
      () => { if (!cancelled) setChosenTitle("Unavailable page"); },
    );
    return () => { cancelled = true; };
  }, [documents, preference]);

  function save(next: StartupPreference) {
    setStartupPreference(userId, next);
    setPreference(getStartupPreference(userId));
    setPicking(false);
    setQuery("");
  }

  return (
    <div className="startup-settings">
      <div className="setting-row">
        On startup
        <div className="theme-toggle startup-modes" role="radiogroup" aria-label="On startup">
          {startupModes.map(([mode, label, description, Icon], index) => (
            <button
              type="button"
              key={mode}
              role="radio"
              title={description}
              aria-label={mode === "continue" ? "Resume – " + description : description}
              aria-checked={selected === mode}
              tabIndex={selected === mode ? 0 : -1}
              onKeyDown={event => {
                const count = startupModes.length;
                const next = { ArrowLeft: index - 1, ArrowUp: index - 1, ArrowRight: index + 1,
                  ArrowDown: index + 1, Home: 0, End: count - 1 }[event.key];
                if (next === undefined || event.altKey || event.metaKey || event.ctrlKey) return;
                event.preventDefault();
                const target = event.currentTarget.parentElement!.querySelectorAll("button")[(next + count) % count];
                target.focus();
                target.click();
              }}
              onClick={() => mode === "page" ? setPicking(true) : save({ mode })}
            ><Icon size={15} aria-hidden="true" />{label}</button>
          ))}
        </div>
      </div>
      {preference.mode === "page" && !picking ? (
        <p className="hint">
          Opens {chosenTitle || "the chosen page"}.
          {" "}
          <button type="button" className="ghost" onClick={() => setPicking(true)}>Change</button>
          {" "}
          <button type="button" className="ghost" onClick={() => save({ mode: "continue" })}>Clear</button>
        </p>
      ) : null}
      {picking ? (
        <div className="startup-chooser">
          <input
            aria-label="Search pages to open on startup"
            placeholder="Search pages"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          {preference.mode === "page" ? (
            <p className="hint">
              Current page: {chosenTitle || "the chosen page"}.
              {" "}
              <button type="button" className="ghost" onClick={() => save({ mode: "continue" })}>Clear</button>
            </p>
          ) : null}
          {search.error ? <p className="error" role="alert">{search.error}</p> : null}
          <div className="search-results" role="listbox" aria-label="Startup pages">
            {search.results.map((item) => {
              const duplicate = (titles.get(item.title) ?? 0) > 1;
              const folder = item.folderId ? paths.get(item.folderId) : "No folder";
              return (
                <button
                  type="button"
                  key={item.id}
                  role="option"
                  onClick={() => save({ mode: "page", documentId: item.id })}
                >
                  {item.title || "Untitled"}
                  {duplicate && folder ? <small>{folder}</small> : null}
                </button>
              );
            })}
          </div>
          {search.more ? <button type="button" className="ghost" onClick={search.loadMore}>Load more results</button> : null}
        </div>
      ) : null}
    </div>
  );
}

function Password() {
  const [message, setMessage] = useState("");
  const [saving, setSaving] = useState(false);
  return (
    <form className="settings-password" onSubmit={async event => {
      event.preventDefault();
      if (saving) return;
      setSaving(true);
      const form = event.currentTarget;
      const data = new FormData(form);
      try {
        await api.changePassword(String(data.get("current")), String(data.get("next")));
        form.reset();
        setMessage("Password updated");
      } catch (error) {
        setMessage(error instanceof Error ? error.message : "Could not update password");
      } finally { setSaving(false); }
    }}>
      <label>Current password<input required type="password" name="current" autoComplete="current-password" /></label>
      <label>New password<input required type="password" name="next" autoComplete="new-password" /></label>
      <button type="submit" disabled={saving}>Update password</button>
      {message && <p role="status">{message}</p>}
    </form>
  );
}

function Keys({ epoch, revoke }: { epoch: number; revoke: Props["onRequestRevoke"] }) {
  const [keys, setKeys] = useState<ApiKeyRecord[]>([]);
  const [load, setLoad] = useState<"loading" | "failed" | "done">("loading");
  const [attempt, setAttempt] = useState(0);
  const [fresh, setFresh] = useState<{ id: string; key: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [manualCopy, setManualCopy] = useState("");
  const origin = window.location.origin;
  useEffect(() => {
    let cancelled = false;
    setLoad("loading");
    void api.listKeys().then(({ keys }) => {
      if (cancelled) return;
      setKeys(keys);
      setFresh(value => keys.some(k => k.id === value?.id) ? value : null);
      setLoad("done");
    }, () => { if (!cancelled) setLoad("failed"); });
    return () => { cancelled = true; };
  }, [attempt, epoch]);

  async function copy(text: string, label: string) {
    setManualCopy("");
    try {
      await navigator.clipboard.writeText(text);
      setMessage("Copied " + label);
    } catch {
      setMessage("Clipboard unavailable. Select and copy the text below.");
      setManualCopy(text);
    }
  }

  async function create() {
    if (busy) return;
    setBusy(true);
    setManualCopy("");
    setMessage("");
    try {
      const { key } = await api.createKey("Agent key");
      setFresh(key);
      setAttempt(n => n + 1);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not create an API key");
    } finally { setBusy(false); }
  }

  return (
    <div className="settings-agent">
      {(["MCP", "REST"] as const).map(label => {
        const address = origin + (label === "MCP" ? "/mcp" : "/api");
        return <div key={label} className="endpoint">
          {label}<code>{address}</code>
          <button type="button" className="ghost" aria-label={"Copy " + label + " address"}
            onClick={() => void copy(address, label + " address")}><Copy size={17} /></button>
        </div>;
      })}
      <p>An API key gives access to your entire notebook. Send it as <code>Authorization: Bearer &lt;key&gt;</code> or <code>X-API-Key</code>.</p>
      <button type="button" disabled={busy} onClick={() => void create()}>Create API key</button>
      {fresh && <div className="copy-stack">
        <p className="fresh-key">Copy this key before closing this section. <code>{fresh.key}</code></p>
        <button type="button" onClick={() => void copy(fresh.key, "API key")}>Copy API key</button>
        <button type="button" className="ghost" onClick={() => void copy(JSON.stringify({
          mcpServers: { "lattice-ledger": { url: origin + "/mcp", headers: { Authorization: "Bearer " + fresh.key } } },
        }, null, 2), "MCP config")}>Copy MCP config</button>
        <button type="button" className="ghost" onClick={() => void copy(
          'curl -H "Authorization: Bearer ' + fresh.key + '" ' + origin + '/api/documents', "REST example")}>Copy REST example</button>
      </div>}
      {message && <p role="status">{message}</p>}
      {manualCopy && <textarea readOnly aria-label="Copy manually" onFocus={e => e.target.select()} value={manualCopy} />}
      {load === "failed" && <div role="alert">Could not load API keys. <button onClick={() => setAttempt(n => n + 1)}>Retry</button></div>}
      {load === "loading" && <p role="status">Loading keys…</p>}
      {load === "done" && (!keys.length ? <p>No API keys yet.</p> :
        <ul className="key-list">{keys.map(key => (
          <li key={key.id}><span>{key.name} · {key.prefix}…
            <small>{key.lastUsedAt ? "Last used " + new Date(key.lastUsedAt).toLocaleDateString() : "Never used"}</small>
          </span>
          <button type="button" className="ghost" onClick={() => { setManualCopy(""); revoke(key); }}>Revoke</button></li>
        ))}</ul>)}
    </div>
  );
}

function AgentSettings(props: {
  name: "ChatGPT" | "Claude";
  copy: string;
  address?: string;
  disconnect: () => Promise<{ ok: true }>;
}) {
  const [step, setStep] = useState<"ready" | "confirm" | "pending" | "done" | "error">("ready");
  const [connected, setConnected] = useState<boolean | null>(null);
  const [copied, setCopied] = useState("");
  useEffect(() => {
    void api.oauthStatus().then(status => setConnected(props.name === "Claude" ? status.claude : status.chatgpt))
      .catch(() => setConnected(null));
  }, [props.name, step]);

  async function disconnect() {
    setStep("pending");
    try {
      await props.disconnect();
      setStep("done");
    } catch {
      setStep("error");
    }
  }

  return (
    <div className="settings-agent">
      <p>{props.copy}</p>
      {props.address && <p>
        <code>{props.address}</code>
        <button type="button" className="ghost" aria-label={"Copy " + props.name + " MCP address"}
          onClick={() => void navigator.clipboard.writeText(props.address!).then(
            () => setCopied("Copied MCP address"),
            () => setCopied("Clipboard unavailable. Select and copy the address."),
          )}><Copy size={17} /></button>
        {copied && <span role="status">{copied}</span>}
      </p>}
      <p>{connected === null ? "Connection status is unavailable." : connected
        ? `${props.name} is connected.` : `${props.name} is not connected.`}</p>
      {step === "confirm" || step === "pending" ? (
        <>
          <p>Disconnect {props.name}? The other connection and API keys stay available.</p>
          <button type="button" disabled={step === "pending"} onClick={() => void disconnect()}>
            {step === "pending" ? "Disconnecting…" : `Disconnect ${props.name}`}
          </button>
          <button type="button" className="ghost" disabled={step === "pending"} onClick={() => setStep("ready")}>
            Cancel
          </button>
        </>
      ) : (
        <button type="button" onClick={() => setStep("confirm")}>Disconnect {props.name}</button>
      )}
      <div role="status">
        {step === "done" && `Access revoked. Reconnect in ${props.name} to grant access again.`}
        {step === "error" && `Could not disconnect ${props.name}. Check your sign-in and try again.`}
      </div>
    </div>
  );
}

function ChatGPTSettings() {
  return <AgentSettings name="ChatGPT"
    copy="Connect from ChatGPT using OAuth. Sign in here to approve access to your pages and folders."
    disconnect={api.disconnectChatGPT} />;
}

function ClaudeSettings() {
  const mcp = typeof window === "undefined" ? "/mcp" : window.location.origin + "/mcp";
  return <AgentSettings name="Claude" address={mcp}
    copy="Add this notebook’s MCP address as a custom connector in Claude. Choose automatic registration, then sign in here to review access."
    disconnect={api.disconnectClaude} />;
}
