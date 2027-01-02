import { PAGE_ICONS } from "./pageIcons";
import { useSidebarSelection } from "./sidebarDrag";
import { ArrangePages } from "./ArrangePages";
import "./sidebarDrag.css";
import { applyPageMove, applySidebarMove, orderedKeys, type SidebarMove } from "./sidebarOrder";
import { NavigateDialog } from "./NavigateDialog";
import { ExtractDialog } from "./ExtractDialog";
import { sectionRange, type SectionBlock } from "./sections";
import { ExportDialog, isPrintShortcut } from "./ExportDialog";
import type { ExportPage } from "./exportPage";
import type { EditorInstance } from "./EditorView";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { clearCachedVisits, clearPlacePointers, clearPointers, readCachedVisit, readHistoryState, resumeLogoutKey, startupCandidate, withHistoryVisit } from "./resume";
import { useResume, type RestoreJob } from "./useResume";
import { useSentence } from "./sentence";
import { readPreferences, storePreferences } from "./preferences";
import { isFolderOpen, storeFolderOpen } from "./folderOpen";
import { SettingsDialog } from "./SettingsDialog";
import { notebookSaveState, settleNotebookSaves } from "./archive/backupGate";
import { createPortal } from "react-dom";
import { BookOpen, ChevronDown, ChevronRight, ChevronsLeft, ChevronsRight, Clock, Download, Edit2, FilePlus, Folder as FolderIcon, FolderPlus, Image, MoreHorizontal, Move, RotateCcw, RotateCw, Search, Settings, Sliders, Smile, Trash2, X } from "react-feather";
import { folderOptions, usePageSearch, useFolderPages } from "./navigation";
import { DRAFT_NOTICE_STALE_MS, draftFor, findDrafts, listDrafts, otherPageDrafts, removeDraft, storeDraft, type Draft } from "./drafts";
import { RecoveryDialog } from "./RecoveryDialog";
import { BackgroundSaveNotice, type RecoveryNoticeRow } from "./BackgroundSaveNotice";
import {
  classifySaveError,
  draftNoticeMessage,
  failurePause,
  saveNoticeMessage,
  setEditorFrozen,
  settleOutgoingEditor,
  switchKeysGoNowhere,
  waitForPendingSaves,
} from "./backgroundSaves";
import { createSaveQueue, type BackgroundSave, type InFlightSave, type SaveQueue } from "./saveQueue";
import "./recovery.css";
import "./switch.css";
import { api, ApiError } from "./api";
import {
  documentReadKey,
  earlyCandidateId,
  loadEditor,
  mergeWorkspace,
  pathDocumentId,
  readDocument,
  type EditorModule,
  type SidebarLoad,
} from "./boot";
import "./boot.css";
import { BootShell, EditorBones, LoadHint, SidebarBones } from "./loading/shell";
import { clearBlockMark, markBlock } from "./loading/markBlock";
import { useDelayedPhase } from "./loading/useDelayedPhase";
import { SaveStatus } from "./loading/SaveStatus";
import type { LoadPhase } from "./loading/phase";
import {
  nextSavePayload,
  reconcileFailedSave,
  sameSavedHash,
  SAVE_DEBOUNCE_MS,
  saveContentHash,
  shouldKeepLocalTitle,
  shouldScheduleSave,
  type SavePayload,
} from "./autosave";
import {
  armDraftTimer,
  bodyIsDerived,
  DRAFT_PERSIST_MS,
  readerMatchesDocument,
  titleForDraft,
  type MaterializeReader,
} from "./editorSnapshot";
import { activeDialog, menuKeyDown, trapTabKey, useDialogFocus } from "./dialog";
import { FOLDER_ICONS, FolderGlyph, FolderIconMark, type FolderIconId } from "./folderIcons";
import { clearHistory, pushHistory, readHistory, type PageSnapshot } from "./history";
import { applyTheme, readTheme, type ThemeMode } from "./theme";
import { captureAnchor, keepAnchor, resetAnchor, restoreAnchor, type Anchor } from "./viewport";
import "./viewport.css";
import type {
  AuthStatus,
  DocumentRecord,
  DocumentSummary,
  Folder,
  Workspace,
} from "./types";

type SaveState = "saved" | "saving" | "unsaved" | "error";
type FolderDialog =
  | { mode: "create"; parentId: string | null }
  | { mode: "rename"; folder: Folder }
  | { mode: "move"; folder: Folder }
  | null;
type BodyPayload = {
  content: unknown[];
  markdown: string;
  plainText: string;
};
function exportSource(page: DocumentRecord, editor: EditorInstance, workspace: Workspace | null): ExportPage {
  return {
    id: page.id, title: page.title, content: editor.document,
    coverUrl: page.coverUrl,
    links: [...(workspace?.documents ?? []), ...page.links],
  };
}

type ConfirmRequest = {
  title: string;
  message: string;
  confirmLabel: string;
  onConfirm: () => Promise<void> | void;
};

const DISMISS_DRAFTS_KEY = "lattice:draft-notice-dismissed";

function readDismissedDraftNotices(): Set<string> {
  try {
    const parsed = JSON.parse(sessionStorage.getItem(DISMISS_DRAFTS_KEY) || "[]") as unknown;
    return new Set(Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string") : []);
  } catch {
    return new Set();
  }
}

function writeDismissedDraftNotices(ids: Set<string>) {
  try {
    sessionStorage.setItem(DISMISS_DRAFTS_KEY, JSON.stringify([...ids]));
  } catch {
    return;
  }
}

export default function App() {
  const [booting, setBooting] = useState(true);
  const [setupRequired, setSetupRequired] = useState(false);
  const [claimRequired, setClaimRequired] = useState(false);
  const [setupClosed, setSetupClosed] = useState(false);
  const [authenticated, setAuthenticated] = useState(false);
  const [password, setPassword] = useState("");
  const [claimSecret, setClaimSecret] = useState("");
  const [authError, setAuthError] = useState("");
  const user = useRef("");
  const sessionEpoch = useRef(0);
  const draft = useRef<Draft | null>(null);
  const [recovered, setRecovered] = useState<Draft[]>([]);
  const [review, setReview] = useState<Draft | "session" | null>(null);
  const [storageError, setStorageError] = useState(false);
  const blocked = useRef<"conflict" | "auth" | "offline" | null>(null);
  const [failure, setFailure] = useState<typeof blocked.current>(null);
  const [workspaceFailure, setWorkspaceFailure] = useState(false);
  const [sidebarLoad, setSidebarLoad] = useState<SidebarLoad>({ kind: "loading" });
  const [editorModule, setEditorModule] = useState<EditorModule | null>(null);
  const [editorImportFailed, setEditorImportFailed] = useState(false);
  const [editorImportNonce, setEditorImportNonce] = useState(0);
  const [openError, setOpenError] = useState<{ id: string; missing: boolean } | null>(null);
  const [restore, setRestore] = useState<RestoreJob | null>(null);
  const [chosenMissing, setChosenMissing] = useState(false);
  const restoreToken = useRef(0);
  const skipTopScroll = useRef(false);
  const position = useRef<number>(window.history.state?.position ?? 0);
  const restoringPosition = useRef(false);
  const [historyFailure, setHistoryFailure] = useState(false);
  const [undoVersion, setUndoVersion] = useState<PageSnapshot | null>(null);
  const [workspace, setWorkspace] = useState<Workspace | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [document, setDocument] = useState<DocumentRecord | null>(null);
  const [saveState, setSaveState] = useState<SaveState>("saved");
  const [sidebarOpen, setSidebarOpen] = useState(() => window.innerWidth >= 900);
  const desktopSidebar = useRef(true);
  const drawerOpen = useRef(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [folderDialog, setFolderDialog] = useState<FolderDialog>(null);
  const [editor, setEditor] = useState<EditorInstance | null>(null);
  const [extraction, setExtraction] = useState<{ source: DocumentRecord; headingId: string } | null>(null);
  const [jump, setJump] = useState<{ id: string; hash: string } | null>(null);
  const [sectionMessage, setSectionMessage] = useState("");
  const [manualLink, setManualLink] = useState("");
  const [navigateOpen, setNavigateOpen] = useState(false);
  const [exporting, setExporting] = useState<{ page: ExportPage; autoPrint: boolean } | null>(null);
  const [prefs, setPrefs] = useState(readPreferences);
  const [steps, setSteps] = useState({ canUndo: false, canRedo: false });
  const [themeMode, setThemeMode] = useState<ThemeMode>(() => readTheme());
  const [resolvedTheme, setResolvedTheme] = useState<"light" | "dark">("light");
  const [pageError, setPageError] = useState("");
  const [historyOpen, setHistoryOpen] = useState(false);
  const [iconOpen, setIconOpen] = useState(false);
  const [folderIconTarget, setFolderIconTarget] = useState<Folder | null>(null);
  const [folderPicker, setFolderPicker] = useState<{ top: number; left: number; width: number } | null>(null);
  const folderPickerRef = useRef<HTMLButtonElement>(null);
  const [pageMenu, setPageMenu] = useState<{ top: number; right: number } | null>(null);
  const pageMenuRef = useRef<HTMLButtonElement>(null);
  const [mobileChrome, setMobileChrome] = useState(() => window.matchMedia("(max-width: 899px)").matches);
  const [confirmDialog, setConfirmDialog] = useState<ConfirmRequest | null>(null);
  const [keysEpoch, setKeysEpoch] = useState(0);
  const [restoreNonce, setRestoreNonce] = useState(0);
  const pendingAnchor = useRef<Anchor | null>(null);
  const [history, setHistory] = useState<PageSnapshot[]>([]);
  const [maxUploadBytes, setMaxUploadBytes] = useState<number | null>(null);
  const saveTimer = useRef<number>(0);
  const draftTimer = useRef<number>(0);
  const draftOutstanding = useRef(false);
  const pendingSave = useRef<SavePayload | null>(null);
  const lastFailedSave = useRef<SavePayload | null>(null);
  const lastSavedSave = useRef<SavePayload | null>(null);
  const lastSavedHash = useRef<string | null>(null);
  const latestBody = useRef<BodyPayload | null>(null);
  const bodyDirty = useRef(false);
  const materializeEditor = useRef<MaterializeReader | null>(null);
  const saveChain = useRef(Promise.resolve());
  const sentenceRef = useRef({ noteSaveAck: (_id: string, _revision: string) => {} });
  const resumeRef = useRef({ flush: () => {}, captureVisit: (_position: number) => {} });
  const flushPromise = useRef<Promise<boolean> | null>(null);
  const trailingSave = useRef(false);
  const openGeneration = useRef(0);
  const inFlightSaves = useRef(0);
  const freezeRef = useRef(false);
  const logoutLock = useRef(false);
  const persistEpoch = useRef(0);
  const handedOffId = useRef<string | null>(null);
  const foregroundFlight = useRef<InFlightSave | null>(null);
  const readAbort = useRef<AbortController | null>(null);
  const editorBusy = useRef(0);
  const editorIdleWait = useRef<(() => void)[]>([]);
  const saveQueue = useRef<SaveQueue | null>(null);
  const [pendingOpenId, setPendingOpenId] = useState<string | null>(null);
  const [switchFailure, setSwitchFailure] = useState<{ id: string; missing: boolean; fromId: string } | null>(null);
  const [backgroundSaves, setBackgroundSaves] = useState<BackgroundSave[]>([]);
  const [otherDrafts, setOtherDrafts] = useState<Draft[]>([]);
  const dismissedDraftNotices = useRef(readDismissedDraftNotices());
  const renameStart = useRef<string | null>(null);
  const titleEditing = useRef(false);
  const savedTitle = useRef("");
  const activeIdRef = useRef<string | null>(null);
  const documentRef = useRef<DocumentRecord | null>(null);
  const workspaceRef = useRef<Workspace | null>(null);
  const updatedAtById = useRef<Record<string, string>>({});
  const saveStateRef = useRef<SaveState>("saved");
  const maxUploadBytesRef = useRef<number | null>(null);
  const restoringId = useRef<string | null>(null);
  const [restoring, setRestoring] = useState(false);
  const revisionClock = useRef(0);
  const revisionStamp = useRef<Record<string, number>>({});
  const workspaceGeneration = useRef(0);
  const workspaceWait = useRef<Promise<Workspace | null>>(Promise.resolve(null));
  const pathNow = pathDocumentId(window.location.pathname);
  const emptyNotebook = Boolean(
    workspace && workspace.documents.length === 0 && !pathNow && !document && !openError,
  );
  const waitingOnFirstView =
    booting ||
    (authenticated &&
      !emptyNotebook &&
      !openError &&
      !workspaceFailure &&
      !editorImportFailed &&
      (!document || !editorModule || !workspace));
  const loadPhase = useDelayedPhase(waitingOnFirstView);
  const loadStep = !authenticated ? "boot" : !document ? (!workspace ? "workspace" : "page") : "editor";

  const updateSaveState = useCallback((next: SaveState) => {
    saveStateRef.current = next;
    setSaveState(next);
  }, []);

  const rememberUpdatedAt = useCallback((id: string, updatedAt: string) => {
    updatedAtById.current[id] = updatedAt;
    revisionStamp.current[id] = ++revisionClock.current;
  }, []);

  const expectedUpdatedAtFor = useCallback((id: string): string | undefined => {
    if (documentRef.current?.id === id) return documentRef.current.updatedAt;
    return (
      updatedAtById.current[id] ??
      workspaceRef.current?.documents.find((item) => item.id === id)?.updatedAt
    );
  }, []);

  const pauseSave = useCallback((reason: typeof blocked.current) => {
    blocked.current = reason;
    setFailure(reason);
  }, []);

  const cacheDraft = useCallback((payload: SavePayload) => {
    const current = documentRef.current;
    if (!current || current.id !== payload.id || !user.current) {
      setStorageError(true);
      return;
    }
    const next = draftFor(user.current, current.updatedAt, payload);
    draft.current = next;
    void storeDraft(next).then(() => setStorageError(false), () => setStorageError(true));
  }, []);

  const materializeNow = useCallback((force = false): BodyPayload | null => {
    if (!force && !bodyDirty.current) return latestBody.current;
    const reader = materializeEditor.current;
    const boundId = pendingSave.current?.id ?? lastFailedSave.current?.id ?? activeIdRef.current;
    if (!readerMatchesDocument(reader, boundId) && !readerMatchesDocument(reader, activeIdRef.current)) {
      return latestBody.current;
    }
    if (!reader) return latestBody.current;
    const body = reader.read();
    if (pendingSave.current && pendingSave.current.id === reader.id) {
      pendingSave.current = { ...pendingSave.current, ...body };
    }
    if (lastFailedSave.current && lastFailedSave.current.id === reader.id) {
      lastFailedSave.current = { ...lastFailedSave.current, ...body };
    }
    if (activeIdRef.current === reader.id) {
      latestBody.current = body;
      bodyDirty.current = false;
    }
    return body;
  }, []);

  const bindMaterialize = useCallback((reader: MaterializeReader | null) => {
    if (!reader) {
      materializeNow();
      materializeEditor.current = null;
      return;
    }
    materializeEditor.current = reader;
  }, [materializeNow]);

  const clearDraft = useCallback(async () => {
    const current = draft.current;
    draft.current = null;
    if (current) await removeDraft(current).catch(() => setStorageError(true));
  }, []);

  const persistDraftNow = useCallback(() => {
    window.clearTimeout(draftTimer.current);
    draftTimer.current = 0;
    draftOutstanding.current = false;
    const body = materializeNow();
    const current = documentRef.current;
    if (!current || !body || bodyDirty.current) return;
    const pending = pendingSave.current?.id === current.id ? pendingSave.current : null;
    const payload: SavePayload = {
      id: current.id,
      content: pending?.content ?? body.content,
      markdown: pending?.markdown ?? body.markdown,
      plainText: pending?.plainText ?? body.plainText,
      title: titleForDraft(current.title, pending?.title),
    };
    if (!bodyIsDerived(payload)) return;
    if (payload.title && payload.title.length > 500) {
      cacheDraft(payload);
      return;
    }
    if (
      sameSavedHash(lastSavedHash.current, payload) &&
      !flushPromise.current &&
      !blocked.current
    ) {
      if (pendingSave.current?.id === current.id) pendingSave.current = null;
      window.clearTimeout(saveTimer.current);
      saveTimer.current = 0;
      if (activeIdRef.current === current.id) updateSaveState("saved");
      void clearDraft();
      return;
    }
    if (!sameSavedHash(lastSavedHash.current, payload) || flushPromise.current || blocked.current) {
      cacheDraft(payload);
    } else void clearDraft();
  }, [cacheDraft, clearDraft, materializeNow, updateSaveState]);

  const persistDeferredDraft = useCallback(() => {
    if (draftOutstanding.current || draftTimer.current) persistDraftNow();
  }, [persistDraftNow]);

  const persistOpenPageDraft = useCallback(async () => {
    persistDeferredDraft();
    materializeNow(true);
    const current = documentRef.current;
    const owner = user.current;
    if (!current || !owner) return true;
    const payload = currentEditorPayload(current.id);
    if (!payload) {
      if (!draft.current) return true;
      try {
        await storeDraft(draft.current);
        return true;
      } catch {
        setStorageError(true);
        return false;
      }
    }
    const dirty =
      Boolean(draft.current) ||
      Boolean(pendingSave.current) ||
      Boolean(lastFailedSave.current) ||
      bodyDirty.current ||
      current.title !== savedTitle.current ||
      !sameSavedHash(lastSavedHash.current, payload);
    if (!dirty) return true;
    const next = draft.current
      ? { ...draft.current, payload: { ...draft.current.payload, ...payload, title: titleForDraft(current.title, payload.title) }, changed: Date.now() }
      : draftFor(owner, current.updatedAt, { ...payload, title: titleForDraft(current.title, payload.title) });
    draft.current = next;
    try {
      await storeDraft(next);
      return true;
    } catch {
      setStorageError(true);
      return false;
    }
  }, [materializeNow, persistDeferredDraft]);

  const scheduleDraft = useCallback(() => {
    draftOutstanding.current = true;
    draftTimer.current = armDraftTimer(draftTimer.current, () =>
      window.setTimeout(() => persistDraftNow(), DRAFT_PERSIST_MS),
    );
  }, [persistDraftNow]);

  const applyWorkspace = useCallback((next: Workspace, startedAt: number) => {
    const merged = mergeWorkspace(next, {
      open: documentRef.current,
      revisions: updatedAtById.current,
      revisionIsLive: (id) => (revisionStamp.current[id] ?? 0) > startedAt,
    });
    for (const item of merged.documents) updatedAtById.current[item.id] = item.updatedAt;
    workspaceRef.current = merged;
    setWorkspace(merged);
    setWorkspaceFailure(false);
    setSidebarLoad({ kind: "ready" });
    return merged;
  }, []);

  const refreshWorkspace = useCallback(async () => {
    const epoch = sessionEpoch.current;
    const generation = ++workspaceGeneration.current;
    const startedAt = revisionClock.current;
    setSidebarLoad({ kind: "loading" });
    const pending = api.workspace().then((next) => {
      if (epoch !== sessionEpoch.current || generation !== workspaceGeneration.current) {
        return epoch === sessionEpoch.current ? workspaceWait.current : null;
      }
      return applyWorkspace(next, startedAt);
    }).catch((error: unknown) => {
      if (epoch !== sessionEpoch.current || generation !== workspaceGeneration.current) {
        return epoch === sessionEpoch.current ? workspaceWait.current : null;
      }
      const message = error instanceof Error ? error.message : "Could not load pages";
      setSidebarLoad({ kind: "failed", message });
      if (!earlyCandidateId(window.location.pathname, user.current) && !documentRef.current) {
        setWorkspaceFailure(true);
      }
      throw error;
    });
    workspaceWait.current = pending.then((value) => value, () => null);
    const next = await pending;
    if (!next) throw new Error("Could not load your workspace");
    return next;
  }, [applyWorkspace]);

  function currentEditorPayload(id: string): SavePayload | null {
    if (bodyDirty.current) materializeNow();
    const body = latestBody.current;
    if (!body && pendingSave.current?.id !== id) return null;
    const source = pendingSave.current?.id === id ? pendingSave.current : body;
    if (!source) return null;
    return {
      id,
      content: source.content,
      markdown: source.markdown,
      plainText: source.plainText,
      title: pendingSave.current?.id === id ? pendingSave.current.title : documentRef.current?.title,
    };
  }

  const persist = useCallback(
    async (incoming: SavePayload): Promise<boolean> => {
      const epoch = persistEpoch.current;
      const run = async (): Promise<boolean> => {
        let payload = incoming;
        if (epoch !== persistEpoch.current || handedOffId.current === payload.id) return false;
        if (restoringId.current === payload.id) return false;
        materializeNow();
        if (pendingSave.current?.id === payload.id) payload = pendingSave.current;
        if (bodyDirty.current || !bodyIsDerived(payload)) return false;
        const currentPayload = currentEditorPayload(payload.id);
        if (
          sameSavedHash(lastSavedHash.current, payload) &&
          (!currentPayload || sameSavedHash(lastSavedHash.current, currentPayload))
        ) {
          if (pendingSave.current && sameSavedHash(lastSavedHash.current, pendingSave.current)) {
            pendingSave.current = null;
          }
          if (activeIdRef.current === payload.id && !pendingSave.current) updateSaveState("saved");
          return true;
        }
        inFlightSaves.current += 1;
        if (activeIdRef.current === payload.id) updateSaveState("saving");
        try {
          const expectedUpdatedAt = expectedUpdatedAtFor(payload.id);
          if (!expectedUpdatedAt) throw new Error("The original revision is unavailable. Review your draft.");
          const request = api.updateDocument(payload.id, {
            ...payload,
            expectedUpdatedAt,
          });
          foregroundFlight.current = {
            payload,
            base: expectedUpdatedAt,
            result: request.then(({ document: next }) => ({ revision: next.updatedAt })),
          };
          const { document: next } = await request;
          rememberUpdatedAt(payload.id, next.updatedAt);
          sentenceRef.current.noteSaveAck(payload.id, next.updatedAt);
          if (epoch !== persistEpoch.current || handedOffId.current === payload.id) return true;
          lastSavedSave.current = payload;
          lastSavedHash.current = saveContentHash(payload);
          const sentStillCurrent = pendingSave.current === payload;
          if (sentStillCurrent) pendingSave.current = null;
          else trailingSave.current = true;
          lastFailedSave.current = reconcileFailedSave(lastFailedSave.current, payload, pendingSave.current);
          if (documentRef.current?.id === payload.id) {
            documentRef.current = { ...documentRef.current, updatedAt: next.updatedAt };
            savedTitle.current = next.title;
            // A reload immediately after the Saved announcement must not revive this draft.
            if (!pendingSave.current && documentRef.current.title.length <= 500) {
              window.clearTimeout(draftTimer.current);
              draftTimer.current = 0;
              draftOutstanding.current = false;
              await clearDraft();
            } else if (draft.current) {
              cacheDraft({
                ...draft.current.payload,
                title: titleForDraft(documentRef.current.title, draft.current.payload.title),
              });
            }
          }
          if (activeIdRef.current === payload.id) {
            setDocument((current) => {
              if (!current || current.id !== payload.id) return current;
              const pendingTitle =
                pendingSave.current?.id === payload.id ? pendingSave.current.title : undefined;
              const keepTitle = shouldKeepLocalTitle({
                titleEditing: titleEditing.current,
                pendingTitle,
                currentTitle: current.title,
                serverTitle: next.title,
              });
              const merged = {
                ...current,
                ...next,
                title: keepTitle ? current.title : next.title,
              };
              documentRef.current = merged;
              return merged;
            });
            try {
              setHistory(
                pushHistory(payload.id, {
                  title: next.title,
                  content: next.content,
                  markdown: next.markdown,
                  plainText: next.plainText,
                  icon: next.icon,
                  coverUrl: next.coverUrl,
                }),
              );
            } catch {
              setHistoryFailure(true);
            }
            const newerPending = pendingSave.current?.id === payload.id;
            if (newerPending) updateSaveState("unsaved");
            else {
              savedTitle.current = next.title;
              updateSaveState("saved");
              setPageError("");
            }
          }
          // The response already contains the new revision. Keep loaded pages
          // and cursors instead of rereading the whole notebook on every save.
          setWorkspace(current => {
            if (!current) return current;
            const { id, folderId, title, icon, createdAt, updatedAt } = next;
            const summary = { id, folderId, title, icon, createdAt, updatedAt };
            return { ...current, documents: [summary, ...current.documents.filter(item => item.id !== id)] };
          });
          if (activeIdRef.current === payload.id && pendingSave.current?.id === payload.id) {
            updateSaveState("unsaved");
          }
          return true;
        } catch (error) {
          if (epoch !== persistEpoch.current || handedOffId.current === payload.id) return false;
          const status = error instanceof ApiError ? error.status : 0;
          const reason = status === 409 || status === 404 ? "conflict" : status === 401 ? "auth" : "offline";
          pendingSave.current ??= payload;
          lastFailedSave.current = pendingSave.current;
          if (activeIdRef.current === payload.id) {
            pauseSave(reason);
            updateSaveState("error");
            setPageError(reason === "conflict" ? "This page changed elsewhere. Review your draft before continuing."
              : reason === "auth" ? "Sign in to save your draft."
              : error instanceof Error ? error.message : "Could not save this page");
          }
          return false;
        } finally {
          if (foregroundFlight.current?.payload.id === payload.id) foregroundFlight.current = null;
          inFlightSaves.current = Math.max(0, inFlightSaves.current - 1);
        }
      };

      const next = saveChain.current.then(run, run);
      saveChain.current = next.then(
        () => undefined,
        () => undefined,
      );
      return next;
    },
    [cacheDraft, clearDraft, expectedUpdatedAtFor, materializeNow, pauseSave, rememberUpdatedAt, updateSaveState],
  );

  const flushSave = useCallback(async (): Promise<boolean> => {
    window.clearTimeout(saveTimer.current);
    persistDeferredDraft();
    if ((freezeRef.current && !logoutLock.current) || blocked.current || restoringId.current) return false;
    if (flushPromise.current) {
      trailingSave.current = true;
      return flushPromise.current;
    }
    const run = (async () => {
      let ok = true;
      do {
        trailingSave.current = false;
        await saveChain.current;
        const payload = nextSavePayload(pendingSave.current, lastFailedSave.current);
        if (!payload) {
          ok = saveStateRef.current !== "error";
          break;
        }
        if (
          sameSavedHash(lastSavedHash.current, payload) &&
          (!currentEditorPayload(payload.id) || sameSavedHash(lastSavedHash.current, currentEditorPayload(payload.id)!))
        ) {
          pendingSave.current = null;
          // A newer edit may have undone the failed change while offline.
          if (lastFailedSave.current?.id === payload.id) {
            lastFailedSave.current = null;
          }
          if (documentRef.current && documentRef.current.title.length <= 500) await clearDraft();
          if (activeIdRef.current === payload.id && !pendingSave.current) updateSaveState("saved");
          ok = true;
          continue;
        }
        ok = await persist(payload);
        if (!ok) break;
      } while (trailingSave.current || Boolean(pendingSave.current) || Boolean(lastFailedSave.current));
      return ok && !pendingSave.current && !lastFailedSave.current && (documentRef.current?.title.length ?? 0) <= 500;
    })();
    flushPromise.current = run;
    try {
      return await run;
    } finally {
      if (flushPromise.current === run) flushPromise.current = null;
    }
  }, [clearDraft, persist, persistDeferredDraft, updateSaveState]);

  if (!saveQueue.current) {
    saveQueue.current = createSaveQueue({
      save: async ({ documentId, payload, expectedUpdatedAt }) => {
        const { document: next } = await api.updateDocument(documentId, {
          ...payload,
          expectedUpdatedAt,
        });
        rememberUpdatedAt(documentId, next.updatedAt);
        sentenceRef.current.noteSaveAck(documentId, next.updatedAt);
        setWorkspace((current) => {
          if (!current) return current;
          const { id, folderId, title, icon, createdAt, updatedAt } = next;
          const summary = { id, folderId, title, icon, createdAt, updatedAt };
          return { ...current, documents: [summary, ...current.documents.filter((item) => item.id !== id)] };
        });
        return { revision: next.updatedAt };
      },
      read: async ({ documentId }) => {
        const { document: next } = await api.getDocument(documentId);
        return {
          revision: next.updatedAt,
          title: next.title,
          content: next.content,
          markdown: next.markdown,
          plainText: next.plainText,
        };
      },
      storeDraft: async (draft) => {
        await storeDraft(draft);
      },
      removeDraft: async (draft) => {
        await removeDraft(draft);
      },
      classify: classifySaveError,
    });
  }
  const queue = saveQueue.current;

  const wakeEditorIdleWaiters = useCallback(() => {
    const waiters = editorIdleWait.current;
    editorIdleWait.current = [];
    for (const waiter of waiters) waiter();
  }, []);

  const markEditorBusy = useCallback((busy: boolean) => {
    editorBusy.current = busy ? 1 : 0;
    if (!busy) wakeEditorIdleWaiters();
  }, [wakeEditorIdleWaiters]);

  const waitForEditorIdle = useCallback(async () => {
    while (editorBusy.current !== 0) {
      const generation = openGeneration.current;
      await new Promise<void>((resolve) => {
        editorIdleWait.current.push(resolve);
      });
      if (generation !== openGeneration.current) return;
    }
  }, []);

  const freezeOutgoing = useCallback(() => {
    resumeRef.current.flush();
    freezeRef.current = true;
    setEditorFrozen(true);
    window.clearTimeout(saveTimer.current);
    saveTimer.current = 0;
  }, []);

  const unfreezeOutgoing = useCallback(() => {
    freezeRef.current = false;
    setEditorFrozen(false);
  }, []);

  const resetForegroundSave = useCallback(() => {
    pendingSave.current = null;
    lastFailedSave.current = null;
    draft.current = null;
    blocked.current = null;
    setFailure(null);
    trailingSave.current = false;
    flushPromise.current = null;
    foregroundFlight.current = null;
    window.clearTimeout(saveTimer.current);
    saveTimer.current = 0;
  }, []);

  const pageNeedsHandoff = useCallback(() => {
    persistDeferredDraft();
    materializeNow(true);
    const current = documentRef.current;
    if (!current) return false;
    if (pendingSave.current || lastFailedSave.current || inFlightSaves.current || draft.current || blocked.current) {
      return true;
    }
    if (bodyDirty.current) return true;
    if (current.title !== savedTitle.current || current.title.length > 500) return true;
    if (saveStateRef.current === "unsaved" || saveStateRef.current === "saving" || saveStateRef.current === "error") {
      return true;
    }
    const payload = currentEditorPayload(current.id);
    return Boolean(payload && !sameSavedHash(lastSavedHash.current, payload));
  }, [materializeNow, persistDeferredDraft]);

  const captureHandoff = useCallback(() => {
    const current = documentRef.current;
    if (!current || !user.current) return null;
    settleOutgoingEditor();
    materializeNow(true);
    const body = latestBody.current ?? {
      content: current.content,
      markdown: current.markdown,
      plainText: current.plainText,
    };
    const liveTitle = current.title;
    const saveTitle = liveTitle.length > 500 ? savedTitle.current : liveTitle;
    const payload: SavePayload = {
      id: current.id,
      content: body.content,
      markdown: body.markdown,
      plainText: body.plainText,
      title: saveTitle,
    };
    const draftPayload: SavePayload = { ...payload, title: liveTitle };
    const nextDraft = draft.current
      ? { ...draft.current, payload: { ...draft.current.payload, ...draftPayload }, changed: Date.now() }
      : draftFor(user.current, current.updatedAt, draftPayload);
    const flight = foregroundFlight.current?.payload.id === current.id ? foregroundFlight.current : null;
    return {
      userId: user.current,
      epoch: sessionEpoch.current,
      documentId: current.id,
      title: liveTitle,
      base: current.updatedAt,
      payload,
      draft: nextDraft,
      inFlight: flight,
    };
  }, [materializeNow]);

  const loadDrafts = useCallback((id: string) => {
    setRecovered([]);
    const owner = user.current;
    const generation = openGeneration.current;
    void findDrafts(owner, id).then(items => {
      if (generation === openGeneration.current && owner === user.current) {
        setRecovered(items.filter(item => item.key !== draft.current?.key));
      }
    }, () => setStorageError(true));
  }, []);

  const commitOpenedDocument = useCallback((
    next: DocumentRecord,
    taken?: {
      payload: SavePayload;
      title: string;
      base: string;
      draft: Draft | null;
      inFlight: InFlightSave | null;
      state: "saving" | "saved" | "failed";
      failure?: { kind: string; message: string };
    } | null,
  ) => {
    const id = next.id;
    const body = taken
      ? { content: taken.payload.content, markdown: taken.payload.markdown, plainText: taken.payload.plainText }
      : { content: next.content, markdown: next.markdown, plainText: next.plainText };
    const title = taken?.title ?? next.title;
    const opened = { ...next, ...body, title, updatedAt: taken?.base ?? next.updatedAt };
    activeIdRef.current = id;
    documentRef.current = opened;
    rememberUpdatedAt(id, opened.updatedAt);
    latestBody.current = body;
    bodyDirty.current = false;
    lastSavedSave.current = taken
      ? { id, content: next.content, markdown: next.markdown, plainText: next.plainText, title: next.title }
      : { id, ...body, title: next.title };
    lastSavedHash.current = saveContentHash(lastSavedSave.current);
    savedTitle.current = next.title;
    titleEditing.current = false;
    handedOffId.current = null;
    persistEpoch.current += 1;
    resetForegroundSave();
    if (taken?.draft) draft.current = taken.draft;
    if (taken?.failure) {
      pauseSave(failurePause(taken.failure.kind));
      pendingSave.current = taken.payload;
      lastFailedSave.current = taken.payload;
      updateSaveState("error");
      setPageError(taken.failure.message);
    } else if (taken && taken.state !== "saved") {
      pendingSave.current = taken.payload;
      updateSaveState(taken.inFlight ? "saving" : "unsaved");
      setPageError("");
    } else {
      updateSaveState("saved");
      setPageError("");
    }
    setExporting(null);
    setActiveId(id);
    setDocument(opened);
    setUndoVersion(null);
    setOpenError(null);
    setHistoryFailure(false);
    setPendingOpenId(null);
    setSwitchFailure(null);
    try { setHistory(readHistory(id)); }
    catch { setHistory([]); setHistoryFailure(true); }
    loadDrafts(id);
    unfreezeOutgoing();
    if (taken?.failure && taken.draft) setReview(taken.draft);
    if (taken?.inFlight) {
      const flight = taken.inFlight;
      void flight.result.then((ack) => {
        if (activeIdRef.current !== id) return;
        rememberUpdatedAt(id, ack.revision);
        sentenceRef.current.noteSaveAck(id, ack.revision);
        if (documentRef.current?.id === id) {
          documentRef.current = { ...documentRef.current, updatedAt: ack.revision };
          setDocument(documentRef.current);
        }
        if (pendingSave.current && saveContentHash(flight.payload) === saveContentHash(pendingSave.current)) {
          pendingSave.current = null;
          lastSavedSave.current = flight.payload;
          lastSavedHash.current = saveContentHash(flight.payload);
          updateSaveState("saved");
        } else if (pendingSave.current) {
          void flushSave();
        }
      }, () => {
        if (activeIdRef.current !== id) return;
        pauseSave("offline");
        updateSaveState("error");
      });
    } else if (taken && taken.state !== "saved" && !taken.failure) {
      void flushSave();
    }
  }, [flushSave, loadDrafts, pauseSave, rememberUpdatedAt, resetForegroundSave, unfreezeOutgoing, updateSaveState]);

  const restoreCurrentPage = useCallback(() => {
    readAbort.current?.abort();
    setPendingOpenId(null);
    setSwitchFailure(null);
    const current = documentRef.current;
    const id = activeIdRef.current;
    if (current && id && user.current && queue.owns(user.current, id)) {
      const taken = queue.takeBack(user.current, id);
      if (taken) {
        commitOpenedDocument(current, taken);
        return;
      }
    }
    handedOffId.current = null;
    unfreezeOutgoing();
  }, [commitOpenedDocument, queue, unfreezeOutgoing]);

  const openDocument = useCallback(
    async (id: string, mode: "push" | "replace" | "pop" = "push",
      hash = mode === "push" ? "" : window.location.hash,
      opts?: { quietMissing?: boolean; restoreAnchor?: Anchor; fromStartup?: boolean },
    ): Promise<"opened" | "missing" | "error" | "cancelled"> => {
      const generation = ++openGeneration.current;
      wakeEditorIdleWaiters();
      const destination = window.history.state?.position ?? 0;
      const cancel = () => {
        if (mode === "pop" && generation === openGeneration.current && position.current !== destination) {
          restoringPosition.current = true;
          window.history.go(position.current - destination);
        }
        return "cancelled" as const;
      };
      if (window.document.querySelector(".extract-modal")) {
        if (freezeRef.current) restoreCurrentPage();
        return cancel();
      }
      const url = "/d/" + encodeURIComponent(id) + hash;
      const historyVisit = () => {
        const state = readHistoryState(window.history.state);
        const cached = readCachedVisit(state.position, id);
        if (cached) return cached;
        return state.visit?.documentId === id ? state.visit : undefined;
      };
      const writeHistory = (nextMode: typeof mode) => {
        const visit = historyVisit();
        const state = withHistoryVisit({ position: position.current }, visit ?? null);
        if (nextMode === "push" && window.location.pathname + window.location.hash !== url) {
          position.current += 1;
          window.history.pushState(withHistoryVisit({ position: position.current }, null), "", url);
        } else if (nextMode === "pop") {
          position.current = destination;
        } else {
          window.history.replaceState(state, "", url);
        }
      };
      const armRestore = () => {
        if (hash) {
          skipTopScroll.current = false;
          setRestore(null);
          return;
        }
        const visit = historyVisit();
        if ((mode === "pop" || mode === "replace") && visit?.documentId === id) {
          skipTopScroll.current = true;
          setRestore({ documentId: id, anchor: visit.anchor, token: ++restoreToken.current });
          return;
        }
        if (opts?.restoreAnchor) {
          skipTopScroll.current = true;
          setRestore({ documentId: id, anchor: opts.restoreAnchor, token: ++restoreToken.current });
          return;
        }
        if (opts?.fromStartup) {
          skipTopScroll.current = true;
          setRestore({ documentId: id, token: ++restoreToken.current });
          return;
        }
        skipTopScroll.current = false;
        setRestore(null);
      };
      const navigate = () => {
        setNavigateOpen(false);
        setJump({ id, hash });
        setManualLink("");
        setSectionMessage("");
        writeHistory(mode);
        if (window.innerWidth < 900) setSidebarOpen(false);
      };
      if (activeIdRef.current === id && mode !== "replace") {
        if (freezeRef.current) restoreCurrentPage();
        if (hash || window.location.hash || mode === "pop") {
          armRestore();
          navigate();
        }
        return "opened";
      }
      const fromId = activeIdRef.current;
      const fromDoc = documentRef.current;
      const inAppSwitch = Boolean(fromId && fromDoc && fromId !== id);
      readAbort.current?.abort();
      const controller = new AbortController();
      readAbort.current = controller;
      if (inAppSwitch) {
        freezeOutgoing();
        setPendingOpenId(id);
        setSwitchFailure(null);
      }
      const owned = queue.owns(user.current, id);
      const readPromise = owned
        ? null
        : readDocument(documentReadKey(sessionEpoch.current, user.current, id), id, controller.signal);
      try {
        if (inAppSwitch) {
          settleOutgoingEditor();
          let idleTimer = 0;
          const idle = await Promise.race([
            waitForEditorIdle().then(() => "idle" as const),
            new Promise<"timeout">((resolve) => {
              idleTimer = window.setTimeout(() => resolve("timeout"), 20_000);
            }),
          ]);
          window.clearTimeout(idleTimer);
          if (generation !== openGeneration.current) return "cancelled";
          if (idle === "timeout") {
            restoreCurrentPage();
            return cancel();
          }
          if (pageNeedsHandoff()) {
            const snapshot = captureHandoff();
            if (snapshot) {
              persistEpoch.current += 1;
              handedOffId.current = snapshot.documentId;
              const stored = await queue.handoff(snapshot);
              if (!stored.stored) setStorageError(true);
              resetForegroundSave();
              if (generation !== openGeneration.current) {
                if (activeIdRef.current === snapshot.documentId && !freezeRef.current) restoreCurrentPage();
                return "cancelled";
              }
            }
          }
        }
        const remote = owned
          ? (await api.getDocument(id, controller.signal)).document
          : (await (readPromise ?? readDocument(documentReadKey(sessionEpoch.current, user.current, id), id, controller.signal))).document;
        if (generation !== openGeneration.current) return "cancelled";
        const taken = owned ? queue.takeBack(user.current, id) : null;
        commitOpenedDocument(remote, taken);
        armRestore();
        navigate();
        return "opened";
      } catch (error) {
        if (generation !== openGeneration.current) return "cancelled";
        if (error instanceof DOMException && error.name === "AbortError") {
          restoreCurrentPage();
          return cancel();
        }
        const missing = error instanceof ApiError && [400, 403, 404].includes(error.status);
        if (opts?.quietMissing && missing) {
          if (inAppSwitch) restoreCurrentPage();
          return "missing";
        }
        if (inAppSwitch && fromId) {
          setSwitchFailure({ id, missing, fromId });
          setPendingOpenId(id);
          return "error";
        }
        setOpenError({ id, missing });
        setDocument(null);
        setActiveId(null);
        activeIdRef.current = null;
        documentRef.current = null;
        latestBody.current = null;
        bodyDirty.current = false;
        setPageError("");
        setUndoVersion(null);
        loadDrafts(id);
        navigate();
        return missing ? "missing" : "error";
      }
    },
    [captureHandoff, commitOpenedDocument, freezeOutgoing, loadDrafts, pageNeedsHandoff, queue, resetForegroundSave, restoreCurrentPage, waitForEditorIdle, wakeEditorIdleWaiters],
  );

  useLayoutEffect(() => {
    if (!editor || !pendingAnchor.current) return;
    const shell = window.document.querySelector<HTMLElement>(".editor-shell");
    const anchor = pendingAnchor.current;
    pendingAnchor.current = null;
    if (!shell) return;
    restoreAnchor(shell, anchor);
    resetAnchor();
    requestAnimationFrame(() => {
      const next = window.document.querySelector<HTMLElement>(".editor-shell");
      if (!next) return;
      restoreAnchor(next, anchor);
      keepAnchor();
    });
  }, [editor]);

  useLayoutEffect(() => {
    keepAnchor();
  }, [prefs.wide, sidebarOpen, restoreNonce, editor]);

  useEffect(() => {
    if (!editor || !jump || jump.id !== activeId) return;
    const frame = requestAnimationFrame(() => {
      const root = editor.prosemirrorView.dom;
      if (!root.isConnected) return;
      setJump(null);
      if (!jump.hash) {
        clearBlockMark();
        if (skipTopScroll.current || restore?.documentId === jump.id) return;
        root.closest(".editor-shell")?.scrollTo(0, 0);
        resetAnchor();
        return;
      }
      const id = new URLSearchParams(jump.hash.slice(1)).get("block");
      if (!id) return;
      const target = Array.from(root.querySelectorAll<HTMLElement>("[data-id]")).find(el => el.dataset.id === id);
      if (!target || !editor.getBlock(id)) {
        setSectionMessage("This section is no longer available.");
        return;
      }
      editor.setTextCursorPosition(id, "start");
      editor.focus();
      const shell = root.closest<HTMLElement>(".editor-shell");
      if (shell) {
        // Land near the top. The browser clamps this for sections at the end of the page.
        const offset = target.getBoundingClientRect().top - shell.getBoundingClientRect().top;
        shell.scrollTop += offset - Math.max(64, shell.clientHeight * 0.2);
      }
      resetAnchor();
      markBlock(target, 1700, "section-location");
    });
    return () => cancelAnimationFrame(frame);
  }, [activeId, editor, jump, restore]);

  async function sectionAction(headingId: string, action: "copy" | "extract") {
    const id = activeIdRef.current;
    setSectionMessage("");
    setManualLink("");
    if (!id || (documentRef.current?.title.length ?? 0) > 500 || !await flushSave()) {
      setSectionMessage("Save this page before using a section action.");
      return;
    }
    const current = documentRef.current;
    if (!current || current.id !== id || pendingSave.current || blocked.current) return;
    const source = { ...current, ...currentBody(current) };
    if (!sectionRange(source.content as SectionBlock[], headingId)) {
      setSectionMessage("This heading needs a saved change before it can be linked or moved.");
      return;
    }
    if (action === "extract") {
      if (!workspaceRef.current) {
        setSectionMessage("Folders are still loading. Try again in a moment.");
        return;
      }
      setExtraction({ source, headingId });
      return;
    }
    const href = window.location.origin + "/d/" + encodeURIComponent(id) + "#block=" + encodeURIComponent(headingId);
    try {
      await navigator.clipboard.writeText(href);
      setSectionMessage("Section link copied.");
    } catch {
      setManualLink(href);
      setSectionMessage("Select and copy the section link.");
    }
  }

  function acceptExtraction(source: DocumentRecord) {
    setExtraction(null);
    if (source.id !== activeIdRef.current) return;
    openGeneration.current += 1;
    documentRef.current = source;
    savedTitle.current = source.title;
    rememberUpdatedAt(source.id, source.updatedAt);
    latestBody.current = { content: source.content, markdown: source.markdown, plainText: source.plainText };
    bodyDirty.current = false;
    lastSavedSave.current = { id: source.id, title: source.title, ...latestBody.current };
    lastSavedHash.current = saveContentHash(lastSavedSave.current);
    setDocument(source);
    setRestoreNonce(n => n + 1);
    setUndoVersion(null);
    updateSaveState("saved");
    try { setHistory(readHistory(source.id)); }
    catch { setHistoryFailure(true); }
    setSectionMessage("Section moved. Restore the original from local history to keep both copies.");
    void refreshWorkspace().catch(() => setPageError("Section moved. Reload to refresh the sidebar."));
  }

  const openStartDocument = useCallback(
    async (next: Workspace, preferPath: boolean) => {
      const startId = existingStartId(next, preferPath);
      if (startId) {
        await openDocument(startId, "replace");
        return;
      }
      openGeneration.current += 1;
      activeIdRef.current = null;
      documentRef.current = null;
      latestBody.current = null;
      bodyDirty.current = false;
      lastSavedSave.current = null;
      lastSavedHash.current = null;
      setActiveId(null);
      setDocument(null);
      setHistory([]);
      setOpenError(null);
      setRecovered([]);
      setUndoVersion(null);
      window.history.replaceState(withHistoryVisit({ position: position.current }, null), "", "/");
    },
    [openDocument],
  );

  useEffect(() => {
    const sync = () => {
      const items = queue.list();
      setBackgroundSaves(items);
      for (const item of items) {
        if (item.revision) sentenceRef.current.noteSaveAck(item.documentId, item.revision);
      }
    };
    sync();
    return queue.subscribe(sync);
  }, [queue]);

  useEffect(() => {
    if (!freezeRef.current && !switchFailure) return;
    const onKey = (event: KeyboardEvent) => {
      if (!freezeRef.current) return;
      switchKeysGoNowhere(event);
    };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("paste", onKey as unknown as EventListener, true);
    window.addEventListener("drop", onKey as unknown as EventListener, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("paste", onKey as unknown as EventListener, true);
      window.removeEventListener("drop", onKey as unknown as EventListener, true);
    };
  }, [switchFailure, pendingOpenId]);

  useEffect(() => {
    activeIdRef.current = activeId;
  }, [activeId]);

  useEffect(() => {
    documentRef.current = document;
  }, [document]);

  useEffect(() => {
    workspaceRef.current = workspace;
  }, [workspace]);

  useEffect(() => {
    saveStateRef.current = saveState;
  }, [saveState]);

  useEffect(() => {
    maxUploadBytesRef.current = maxUploadBytes;
  }, [maxUploadBytes]);

  useEffect(() => {
    setResolvedTheme(applyTheme(themeMode));
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = () => {
      if (themeMode === "system") setResolvedTheme(applyTheme("system"));
    };
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, [themeMode]);

  useEffect(() => {
    const media = window.matchMedia("(max-width: 899px)");
    const onChange = () => {
      setMobileChrome(media.matches);
      setSidebarOpen(media.matches ? false : desktopSidebar.current);
    };
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, []);

  useEffect(() => {
    if (!mobileChrome) desktopSidebar.current = sidebarOpen;
    const isDrawer = mobileChrome && sidebarOpen;
    if (isDrawer && !drawerOpen.current) window.document.querySelector<HTMLElement>(".drawer-close")?.focus();
    if (!isDrawer && drawerOpen.current && !activeDialog()) {
      window.document.querySelector<HTMLElement>(".sidebar-toggle")?.focus();
    }
    drawerOpen.current = isDrawer;
  }, [mobileChrome, sidebarOpen]);

  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    const syncViewport = () => {
      const style = window.document.documentElement.style;
      style.setProperty("--visible-width", `${viewport.width}px`);
      style.setProperty("--visible-height", `${viewport.height}px`);
      style.setProperty("--visible-left", `${viewport.offsetLeft}px`);
      style.setProperty("--visible-top", `${viewport.offsetTop}px`);
    };
    syncViewport();
    viewport.addEventListener("resize", syncViewport);
    viewport.addEventListener("scroll", syncViewport);
    return () => {
      viewport.removeEventListener("resize", syncViewport);
      viewport.removeEventListener("scroll", syncViewport);
    };
  }, []);

  const applyAuthStatus = useCallback((status: AuthStatus) => {
    if (status.storage?.maxUploadBytes) setMaxUploadBytes(status.storage.maxUploadBytes);
    else if (status.maxUploadBytes) setMaxUploadBytes(status.maxUploadBytes);
    if (status.authenticated && !status.storage) {
      void api.storage().then((storage) => {
        if (user.current) setMaxUploadBytes(storage.maxUploadBytes);
      }).catch(() => {
        // Cover uploads still surface server errors if storage status is unavailable.
      });
    }
  }, []);

  const startAuthenticatedSession = useCallback(async (userId: string) => {
    const epoch = sessionEpoch.current;
    void loadEditor().catch(() => {});
    const pathId = pathDocumentId(window.location.pathname);
    const startup = pathId ? null : startupCandidate(userId);
    const candidate = pathId ?? startup?.documentId ?? null;
    const workspaceTask = refreshWorkspace();
    if (candidate) {
      setBooting(false);
      const result = await openDocument(candidate, "replace", window.location.hash, {
        quietMissing: Boolean(startup),
        restoreAnchor: startup?.source === "resume" ? startup.anchor : undefined,
        fromStartup: Boolean(startup),
      });
      if (startup && result === "missing") {
        try {
          const next = await workspaceTask;
          if (epoch !== sessionEpoch.current) return;
          await openStartDocument(next, false);
          if (startup.source === "chosen") setChosenMissing(true);
        } catch {
          if (epoch === sessionEpoch.current) setWorkspaceFailure(true);
        }
        return;
      }
      void workspaceTask.catch(() => {});
      return;
    }
    try {
      const next = await workspaceTask;
      if (epoch !== sessionEpoch.current) return;
      await openStartDocument(next, true);
    } catch {
      if (epoch === sessionEpoch.current) setWorkspaceFailure(true);
    } finally {
      if (epoch === sessionEpoch.current) setBooting(false);
    }
  }, [openDocument, openStartDocument, refreshWorkspace]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const status = await api.status();
        if (cancelled) return;
        user.current = status.userId ?? "";
        queue.setSession({ epoch: sessionEpoch.current, userId: user.current });
        setSetupRequired(status.setupRequired);
        setClaimRequired(status.claimRequired === true);
        setSetupClosed(status.setupClosed === true);
        setAuthenticated(status.authenticated);
        applyAuthStatus(status);
        if (status.authenticated && status.userId) await startAuthenticatedSession(status.userId);
      } catch (error) {
        if (!cancelled) {
          if (user.current) setWorkspaceFailure(true);
          else setAuthError(error instanceof Error ? error.message : "Could not reach Lattice Ledger");
        }
      } finally {
        if (!cancelled) setBooting(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [applyAuthStatus, startAuthenticatedSession]);

  useEffect(() => {
    if (!authenticated) {
      setEditorModule(null);
      setEditorImportFailed(false);
      return;
    }
    let cancelled = false;
    setEditorImportFailed(false);
    void loadEditor().then(
      (module) => {
        if (!cancelled) setEditorModule(module);
      },
      () => {
        if (!cancelled) setEditorImportFailed(true);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [authenticated, editorImportNonce]);

  const onRestored = useCallback(() => setRestore(null), []);
  const resume = useResume({
    userId: authenticated ? user.current : "",
    documentId: document?.id ?? null,
    revision: document?.updatedAt ?? "",
    editorReady: Boolean(editor),
    restore,
    onRestored,
  });
  const sentence = useSentence({
    userId: authenticated ? user.current : "",
    documentId: document?.id ?? null,
    revision: document?.updatedAt ?? "",
    editorReady: Boolean(editor),
    editor,
    openPage: (id) => openDocument(id, "push", "", { quietMissing: true }),
    stayOnPage: () => {
      position.current += 1;
      const visit = readHistoryState(window.history.state).visit;
      window.history.pushState(
        withHistoryVisit({ position: position.current }, visit ?? null),
        "",
        window.location.pathname + window.location.search + window.location.hash,
      );
    },
  });
  sentenceRef.current = sentence;
  resumeRef.current = resume;

  const leaveAuthenticatedUi = useCallback(() => {
    resume.stopWrites();
    sentence.stopWrites();
    clearCachedVisits();
    sessionEpoch.current += 1;
    queue.setSession({ epoch: sessionEpoch.current, userId: "" });
    workspaceGeneration.current += 1;
    openGeneration.current += 1;
    persistEpoch.current += 1;
    pendingSave.current = null;
    lastFailedSave.current = null;
    lastSavedSave.current = null;
    lastSavedHash.current = null;
    latestBody.current = null;
    bodyDirty.current = false;
    draft.current = null;
    activeIdRef.current = null;
    documentRef.current = null;
    workspaceRef.current = null;
    user.current = "";
    setRecovered([]);
    setOtherDrafts([]);
    setBackgroundSaves([]);
    setSwitchFailure(null);
    setWorkspaceFailure(false);
    setSidebarLoad({ kind: "loading" });
    setAuthenticated(false);
    setDocument(null);
    setActiveId(null);
    setWorkspace(null);
    setSettingsOpen(false);
    setSearchOpen(false);
    setHistoryOpen(false);
    setIconOpen(false);
    setFolderIconTarget(null);
    setFolderDialog(null);
    setHistory([]);
    setPageError("");
    setPassword("");
    setReview(null);
    updateSaveState("saved");
  }, [queue, resume, sentence, updateSaveState]);

  const followRemoteLogout = useCallback(async () => {
    const owner = user.current;
    if (!owner || logoutLock.current) return;
    let marked = false;
    try {
      marked = Boolean(localStorage.getItem(resumeLogoutKey(owner)));
    } catch {
      marked = false;
    }
    if (!marked) return;
    let status;
    try {
      status = await api.status();
    } catch {
      return;
    }
    if (status.authenticated) return;
    if (user.current !== owner || logoutLock.current) return;
    logoutLock.current = true;
    freezeOutgoing();
    try {
      let durable = await persistOpenPageDraft();
      for (const item of queue.list()) {
        if (item.state === "saved") continue;
        try {
          await storeDraft(draftFor(owner, item.base, item.payload));
        } catch {
          setStorageError(true);
          durable = false;
        }
      }
      if (!durable) {
        pauseSave("auth");
        updateSaveState("error");
        setPageError("Sign in to save your draft.");
        unfreezeOutgoing();
        return;
      }
      leaveAuthenticatedUi();
    } finally {
      logoutLock.current = false;
    }
  }, [freezeOutgoing, leaveAuthenticatedUi, pauseSave, persistOpenPageDraft, queue, unfreezeOutgoing, updateSaveState]);

  useEffect(() => {
    if (!authenticated || !user.current) return;
    const owner = user.current;
    const onStorage = (event: StorageEvent) => {
      if (event.key === resumeLogoutKey(owner) || event.key === null) void followRemoteLogout();
    };
    const onVisible = () => {
      if (window.document.visibilityState === "visible") void followRemoteLogout();
    };
    window.addEventListener("storage", onStorage);
    window.addEventListener("focus", onVisible);
    window.document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("focus", onVisible);
      window.document.removeEventListener("visibilitychange", onVisible);
    };
  }, [authenticated, followRemoteLogout]);

  useEffect(() => {
    if (!authenticated || !user.current) {
      setOtherDrafts([]);
      return;
    }
    const owner = user.current;
    let cancelled = false;
    let timer = 0;
    const tick = async () => {
      try {
        const drafts = await listDrafts(owner);
        if (cancelled || owner !== user.current) return;
        const busyIds = new Set(
          backgroundSaves
            .filter((item) => item.state === "failed" || item.storageError || item.title.length > 500)
            .map((item) => item.documentId),
        );
        const now = Date.now();
        setOtherDrafts(otherPageDrafts(drafts, {
          currentId: activeIdRef.current,
          now,
          dismissed: dismissedDraftNotices.current,
          busyIds,
        }));
        const waiting = drafts.filter((item) => now - item.changed < DRAFT_NOTICE_STALE_MS);
        if (waiting.length) {
          const wait = Math.max(50, Math.min(...waiting.map((item) => DRAFT_NOTICE_STALE_MS - (now - item.changed))) + 25);
          timer = window.setTimeout(() => void tick(), wait);
        }
      } catch {
        if (!cancelled) setStorageError(true);
      }
    };
    void tick();
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [activeId, authenticated, backgroundSaves]);

  useEffect(() => {
    if (!editor || !document || restore) return;
    const frame = requestAnimationFrame(() => resume.record());
    return () => cancelAnimationFrame(frame);
  }, [document, editor, restore, resume]);

  useEffect(() => {
    const onOpen = (event: Event) => {
      const id = (event as CustomEvent<string>).detail;
      if (id) {
        const at = id.indexOf("#");
        void openDocument(at < 0 ? id : id.slice(0, at), "push", at < 0 ? "" : id.slice(at));
      }
    };
    const pop = () => {
      if (restoringPosition.current) { restoringPosition.current = false; return; }
      resumeRef.current.captureVisit(position.current);
      const pathId = pathDocumentId(window.location.pathname);
      if (pathId) {
        void openDocument(pathId, "pop");
        return;
      }
      const current = workspaceRef.current;
      if (current) {
        const id = existingStartId(current, false);
        if (id) void openDocument(id, "pop");
        return;
      }
      const epoch = sessionEpoch.current;
      void workspaceWait.current.then((workspace) => {
        if (epoch !== sessionEpoch.current || pathDocumentId(window.location.pathname)) return;
        const id = workspace && existingStartId(workspace, false);
        if (id) void openDocument(id, "pop");
      });
    };
    window.addEventListener("popstate", pop);
    window.addEventListener("inkwell:open-document", onOpen);
    return () => {
      window.removeEventListener("popstate", pop);
      window.removeEventListener("inkwell:open-document", onOpen);
    };
  }, [openDocument]);

  useEffect(() => {
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      const dirtyTitle =
        titleEditing.current && (documentRef.current?.title ?? "") !== savedTitle.current;
      if (
        draft.current ||
        pendingSave.current ||
        lastFailedSave.current ||
        inFlightSaves.current > 0 ||
        saveStateRef.current === "error" ||
        saveStateRef.current === "unsaved" ||
        saveStateRef.current === "saving" ||
        dirtyTitle ||
        queue.pending().length > 0 ||
        queue.failed().length > 0
      ) {
        event.preventDefault();
        event.returnValue = "";
        void flushSave();
      }
    };
    const flushPending = () => {
      persistDeferredDraft();
      void flushSave();
    };
    const persistDraft = () => {
      persistDeferredDraft();
    };
    const onVisibility = () => {
      if (window.document.visibilityState === "hidden") flushPending();
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    window.addEventListener("pagehide", flushPending);
    window.addEventListener("blur", persistDraft);
    window.visualViewport?.addEventListener("resize", flushPending);
    window.document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("beforeunload", onBeforeUnload);
      window.removeEventListener("pagehide", flushPending);
      window.removeEventListener("blur", persistDraft);
      window.visualViewport?.removeEventListener("resize", flushPending);
      window.document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [flushSave, persistDeferredDraft, queue]);

  useEffect(() => {
    return () => {
      window.clearTimeout(saveTimer.current);
      window.clearTimeout(draftTimer.current);
      draftOutstanding.current = false;
    };
  }, []);

  const createPage = useCallback(
    async (folderId?: string | null) => {
      try {
        const { document: created } = await api.createDocument({
          title: "Untitled",
          folderId: folderId === undefined ? documentRef.current?.folderId ?? null : folderId,
          markdown: "",
        });
        await refreshWorkspace();
        await openDocument(created.id);
      } catch (error) {
        setPageError(error instanceof Error ? error.message : "Could not create that page");
      }
    },
    [openDocument, refreshWorkspace],
  );

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      if (event.key === "Escape" && !activeDialog() && window.innerWidth < 900) setSidebarOpen(false);
      if (!prefs.shortcuts || event.altKey || event.shiftKey || event.getModifierState("AltGraph")) return;
      const meta = event.metaKey || event.ctrlKey;
      if (activeDialog()) {
        if (meta && ["k", "n", "\\", "s"].includes(event.key.toLowerCase())) event.preventDefault();
        return;
      }
      if (!authenticated || !event.cancelable) return;
      if (!meta && event.key === "F2" && !event.repeat && event.target instanceof Element) {
        if (event.target.closest("input, textarea, select, [role=menu], .folder-row")) return;
        const row = event.target.closest<HTMLElement>(".doc-row");
        if (!row && !event.target.closest(".main-pane")) return;
        event.preventDefault();
        const id = row?.dataset.pageId;
        const selectTitle = () => {
          if (id && id !== activeIdRef.current) return;
          renameStart.current = documentRef.current?.title ?? null;
          window.document.querySelector<HTMLInputElement>(".title-input")?.select();
        };
        if (id && (activeIdRef.current !== id || window.innerWidth < 900)) {
          void openDocument(id).then(() => requestAnimationFrame(selectTitle));
        } else selectTitle();
      }
      if (meta && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setPageMenu(null);
        setFolderPicker(null);
        setSearchOpen(true);
      }
      if (meta && event.key.toLowerCase() === "n") {
        event.preventDefault();
        void createPage();
      }
      if (meta && event.key === "\\") {
        event.preventDefault();
        setSidebarOpen((open) => !open);
      }
      if (meta && event.key.toLowerCase() === "s") {
        event.preventDefault();
        void flushSave();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [authenticated, createPage, flushSave, openDocument, prefs.shortcuts]);

  // Printing stays available when app shortcuts are off, since it only changes what the browser prints.
  useEffect(() => {
    if (!authenticated || !editor || restoring) return;
    const onKey = (event: KeyboardEvent) => {
      const current = documentRef.current;
      if (!isPrintShortcut(event) || !event.cancelable || !current || activeDialog()) return;
      event.preventDefault();
      if (event.repeat) return;
      setPageMenu(null);
      setFolderPicker(null);
      setExporting({ page: exportSource(current, editor, workspaceRef.current), autoPrint: true });
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [authenticated, editor, restoring]);

  const scheduleSave = useCallback(
    (payload: { content: unknown[]; markdown?: string; plainText?: string; title?: string }) => {
      if (freezeRef.current) return;
      const id = activeIdRef.current;
      if (!id) return;
      const derived = bodyIsDerived(payload);
      if (derived) {
        latestBody.current = {
          content: payload.content,
          markdown: payload.markdown,
          plainText: payload.plainText,
        };
        bodyDirty.current = false;
      } else {
        latestBody.current = {
          content: payload.content,
          markdown: latestBody.current?.markdown ?? documentRef.current?.markdown ?? "",
          plainText: latestBody.current?.plainText ?? documentRef.current?.plainText ?? "",
        };
        bodyDirty.current = true;
      }
      resume.touch();
      let nextPayload: SavePayload = {
        id,
        content: payload.content,
        markdown: derived ? payload.markdown : "",
        plainText: derived ? payload.plainText : "",
        title: payload.title ?? documentRef.current?.title,
      };
      if (nextPayload.title && nextPayload.title.length > 500) {
        if (derived) cacheDraft(nextPayload);
        else persistDraftNow();
        nextPayload = { ...nextPayload, title: savedTitle.current };
      } else if (derived) {
        if (!sameSavedHash(lastSavedHash.current, nextPayload) || flushPromise.current || blocked.current) {
          cacheDraft(nextPayload);
        } else void clearDraft();
      } else if (blocked.current) {
        persistDraftNow();
      } else {
        scheduleDraft();
      }
      if (blocked.current) {
        pendingSave.current = nextPayload;
        return;
      }
      if (
        derived &&
        sameSavedHash(lastSavedHash.current, nextPayload) &&
        !flushPromise.current &&
        !pendingSave.current
      ) {
        updateSaveState("saved");
        return;
      }
      if (
        derived &&
        !shouldScheduleSave(lastSavedSave.current, nextPayload, pendingSave.current) &&
        !flushPromise.current
      ) {
        if (sameSavedHash(lastSavedHash.current, nextPayload)) {
          pendingSave.current = null;
          updateSaveState("saved");
        }
        return;
      }
      pendingSave.current = nextPayload;
      updateSaveState("unsaved");
      if (flushPromise.current) {
        trailingSave.current = true;
        return;
      }
      window.clearTimeout(saveTimer.current);
      saveTimer.current = window.setTimeout(() => {
        void flushSave();
      }, SAVE_DEBOUNCE_MS);
    },
    [cacheDraft, clearDraft, flushSave, persistDraftNow, resume, scheduleDraft, updateSaveState],
  );

  function currentBody(doc: DocumentRecord): BodyPayload {
    if (bodyDirty.current) materializeNow();
    if (pendingSave.current?.id === doc.id) {
      return {
        content: pendingSave.current.content,
        markdown: pendingSave.current.markdown,
        plainText: pendingSave.current.plainText,
      };
    }
    if (latestBody.current) return latestBody.current;
    return { content: doc.content, markdown: doc.markdown, plainText: doc.plainText };
  }

  async function submitAuth(event: React.FormEvent) {
    event.preventDefault();
    setAuthError("");
    try {
      if (setupRequired) await api.setup(password, claimRequired ? claimSecret : undefined);
      else await api.login(password);
      const status = await api.status();
      if (!status.authenticated || !status.userId) throw Error("Could not verify your session");
      sessionEpoch.current += 1;
      user.current = status.userId;
      resume.armWrites();
      sentence.armWrites();
      setChosenMissing(false);
      queue.setSession({ epoch: sessionEpoch.current, userId: user.current });
      setAuthenticated(true);
      setSetupRequired(false);
      setClaimRequired(false);
      setPassword("");
      setClaimSecret("");
      applyAuthStatus(status);
      await startAuthenticatedSession(status.userId);
    } catch (error) {
      if (user.current) setWorkspaceFailure(true);
      else setAuthError(error instanceof Error ? error.message : "Could not sign in");
    }
  }

  async function renameActive(title: string) {
    if (freezeRef.current) return;
    const current = documentRef.current;
    if (!current) return;
    if (title.length > 500) return;
    const nextTitle = title.trim() || "Untitled";
    const nextDoc = { ...current, title: nextTitle };
    documentRef.current = nextDoc;
    setDocument(nextDoc);
    scheduleSave({ ...currentBody(current), title: nextTitle });
    await flushSave();
  }

  function removeActive() {
    const current = documentRef.current;
    if (!current) return;
    setConfirmDialog({
      title: "Delete page",
      message: `Delete “${current.title}”?`,
      confirmLabel: "Delete",
      onConfirm: () => deleteActivePage(current.id),
    });
  }

  async function deleteActivePage(id: string) {
    const saved = await flushSave();
    if (!saved || documentRef.current?.id !== id) return;
    try {
      await api.deleteDocument(id);
      openGeneration.current += 1;
      pendingSave.current = pendingSave.current?.id === id ? null : pendingSave.current;
      lastFailedSave.current = lastFailedSave.current?.id === id ? null : lastFailedSave.current;
      clearHistory(id);
      const next = await refreshWorkspace();
      await openStartDocument(next, false);
    } catch (error) {
      setPageError(error instanceof Error ? error.message : "Could not delete that page");
      try {
        await refreshWorkspace();
      } catch {
        // Keep the delete error visible.
      }
    }
  }

  async function reorderSidebar(action: SidebarAction) {
    const epoch = sessionEpoch.current;
    const revision = workspaceRef.current?.sidebarOrder?.revision ?? null;
    const reparenting = new Set(action.documents
      .filter(page => !action.move || page.folderId !== action.move.to).map(page => page.id));
    const active = documentRef.current;
    if (active && reparenting.has(active.id) && !await flushSave()) {
      throw new Error("Save the page before moving it.");
    }
    if ([...reparenting].some(id => queue.owns(user.current, id))) {
      await waitForPendingSaves(queue);
      if (queue.failed().some(entry => reparenting.has(entry.documentId))) {
        throw new Error("Retry the failed save before moving these pages.");
      }
    }
    if (epoch !== sessionEpoch.current) return;
    const pages = action.documents.map(({ id, folderId, updatedAt }) => ({
      id, from: folderId,
      expectedUpdatedAt: reparenting.has(id) ? expectedUpdatedAtFor(id) ?? updatedAt : undefined,
    }));
    try {
      const result = action.move
        ? await api.moveSidebar({ ...action.move, revision, ...(pages.length > 1
          ? { pages } : { expectedUpdatedAt: pages[0]?.expectedUpdatedAt }) })
        : await api.undoSidebar(action.revision);
      if (epoch !== sessionEpoch.current) return;
      const changed = new Map(result.changes.map(change => [change.kind + ":" + change.id, change]));
      for (const { kind, id, parentId, updatedAt } of result.changes) {
        if (kind !== "page") continue;
        rememberUpdatedAt(id, updatedAt);
        if (documentRef.current?.id === id) {
          documentRef.current = { ...documentRef.current, folderId: parentId, updatedAt };
          setDocument(documentRef.current);
        }
      }
      setWorkspace(current => {
        if (!current) return current;
        const documents = new Map(current.documents.map(doc => [doc.id, doc]));
        for (const source of action.documents) {
          const change = changed.get("page:" + source.id);
          if (change) documents.set(source.id, {
            ...(documents.get(source.id) ?? source), folderId: change.parentId, updatedAt: change.updatedAt,
          });
        }
        const folders = current.folders.map(folder => {
          const change = changed.get("folder:" + folder.id);
          return change ? { ...folder, parentId: change.parentId, updatedAt: change.updatedAt } : folder;
        });
        return { ...current, sidebarOrder: result.order, documents: [...documents.values()], folders };
      });
      return result.order.revision;
    } catch (error) {
      if (epoch !== sessionEpoch.current) return;
      if (error instanceof ApiError && error.code === "no_change") return;
      if (error instanceof ApiError && error.status === 409) void refreshWorkspace().catch(() => {});
      throw error;
    }
  }

  async function moveActive(folderId: string | null) {
    const current = documentRef.current;
    if (!current) return;
    if ((current.folderId ?? null) === (folderId ?? null)) return;
    const saved = await flushSave();
    if (!saved) return;
    try {
      const latest = documentRef.current;
      if (latest?.id !== current.id) return;
      const { document: next } = await api.updateDocument(current.id, {
        folderId,
        expectedUpdatedAt: latest.updatedAt,
      });
      rememberUpdatedAt(current.id, next.updatedAt);
      if (documentRef.current?.id === next.id) {
        documentRef.current = { ...documentRef.current, folderId, updatedAt: next.updatedAt };
        setDocument(documentRef.current);
      }
      await refreshWorkspace();
    } catch (error) {
      setPageError(error instanceof Error ? error.message : "Could not move that page");
    }
  }

  async function uploadCover(file: File) {
    const current = documentRef.current;
    if (!current) return;
    setPageError("");
    if (!["image/png", "image/jpeg", "image/gif", "image/webp"].includes(file.type)) {
      setPageError("Choose a PNG, JPEG, GIF or WebP cover image.");
      return;
    }
    try {
      const limit = maxUploadBytesRef.current;
      if (limit && file.size > limit) {
        setPageError(`That file is too large. Maximum upload size is ${formatMaxUpload(limit)}.`);
        return;
      }
      if (!await flushSave() || documentRef.current?.id !== current.id) return;
      const uploaded = await api.upload(file, current.id);
      if (!await flushSave() || documentRef.current?.id !== current.id) return;
      setPageError("");
      const { document: next } = await api.updateDocument(current.id, {
        coverUrl: uploaded.file.url,
        expectedUpdatedAt: documentRef.current.updatedAt,
      });
      rememberUpdatedAt(current.id, next.updatedAt);
      setDocument((doc) => {
        const merged = mergeMetadataDocument(doc, current.id, next);
        if (merged) documentRef.current = merged;
        return merged;
      });
      await refreshWorkspace();
    } catch (error) {
      setPageError(uploadErrorMessage(error, maxUploadBytesRef.current));
    }
  }

  async function removeCover() {
    const current = documentRef.current;
    if (!current) return;
    try {
      if (!await flushSave() || documentRef.current?.id !== current.id) return;
      const { document: next } = await api.updateDocument(current.id, {
        coverUrl: null,
        expectedUpdatedAt: documentRef.current.updatedAt,
      });
      rememberUpdatedAt(current.id, next.updatedAt);
      setDocument((doc) => {
        const merged = mergeMetadataDocument(doc, current.id, next);
        if (merged) documentRef.current = merged;
        return merged;
      });
    } catch (error) {
      setPageError(error instanceof Error ? error.message : "Could not remove the cover");
    }
  }

  function releaseDraft(item: Draft) {
    if (draft.current === item) {
      pendingSave.current = null;
      lastFailedSave.current = null;
      draft.current = null;
      pauseSave(null);
      updateSaveState("saved");
      setPageError("");
    }
    setRecovered(items => items.filter(other => other.key !== item.key));
    void removeDraft(item).catch(() => setStorageError(true));
    setReview(null);
  }

  async function reconnect(owner: string, password: string) {
    await api.login(password);
    if (!owner || (await api.status()).userId !== owner || user.current !== owner) {
      throw Error("Sign in to the original workspace to continue.");
    }
    resume.armWrites();
    sentence.armWrites();
  }

  async function resumeDraft(item: Draft, password?: string) {
    if (password) await reconnect(item.user, password);
    const { payload, base } = item;
    if (password) pauseSave("conflict");
    const remote = (await api.getDocument(payload.id)).document;
    if (base !== remote.updatedAt) {
      if (item === draft.current) {
        pauseSave("conflict");
        setPageError("The saved version changed. Review your draft.");
      }
      throw Error("The saved page changed. Compare versions or save as a new page.");
    }
    if (draft.current && draft.current !== item) throw Error("Finish saving the current edits first.");
    const current = documentRef.current;
    if (!current || current.id !== payload.id || current.updatedAt !== base) {
      throw Error("The page has changed. Save as a new page to keep both.");
    }
    if (draft.current !== item) {
      const restored = { ...current, ...payload, title: payload.title ?? current.title };
      documentRef.current = restored;
      setDocument(restored);
      setRestoreNonce(value => value + 1);
    }
    pauseSave(null);
    lastFailedSave.current = null;
    scheduleSave(payload);
    setReview(null);
    if (await flushSave() && item.key !== draft.current?.key) releaseDraft(item);
    else if (item.key !== draft.current?.key && draft.current) {
      // An invalid title still needs editing. Retire the previous copy only
      // after the resumed draft has its own durable record.
      try { await storeDraft(draft.current); releaseDraft(item); }
      catch { setStorageError(true); }
    }
  }

  async function restoreVersion(snapshot: PageSnapshot, undo = false) {
    if (restoringId.current || !await flushSave() || restoringId.current) {
      setHistoryOpen(false);
      return;
    }
    const current = documentRef.current;
    if (!current) return;
    const shell = window.document.querySelector<HTMLElement>(".editor-shell");
    pendingAnchor.current = shell ? captureAnchor(shell) : null;
    restoringId.current = current.id;
    setRestoring(true);
    const previous = {
      ...currentBody(current), title: current.title, icon: current.icon, coverUrl: current.coverUrl,
      savedAt: new Date().toISOString(),
    };
    try {
      pushHistory(current.id, previous);
      const { document: next } = await api.updateDocument(current.id, {
        title: snapshot.title, content: snapshot.content, markdown: snapshot.markdown,
        plainText: snapshot.plainText, icon: snapshot.icon, coverUrl: snapshot.coverUrl,
        expectedUpdatedAt: current.updatedAt,
      });
      if (activeIdRef.current !== current.id) return;
      rememberUpdatedAt(next.id, next.updatedAt);
      documentRef.current = next;
      latestBody.current = { content: next.content, markdown: next.markdown, plainText: next.plainText };
      bodyDirty.current = false;
      lastSavedSave.current = { ...latestBody.current, title: next.title, id: next.id };
      lastSavedHash.current = saveContentHash(lastSavedSave.current);
      savedTitle.current = next.title;
      setDocument(next);
      setRestoreNonce(value => value + 1);
      setUndoVersion(undo ? null : previous);
      setHistoryOpen(false);
      setPageError("");
      try {
        setHistory(pushHistory(next.id, next));
      } catch { setHistoryFailure(true); }
      await refreshWorkspace();
    } catch (error) {
      setHistoryOpen(false);
      setPageError(error instanceof Error ? error.message : "Could not restore that version");
    } finally {
      restoringId.current = null;
      setRestoring(false);
    }
  }

  if (booting) {
    return <BootShell phase={loadPhase} step={loadStep} sidebarOpen={sidebarOpen} />;
  }

  if (!authenticated) {
    if (setupClosed) {
      return (
        <main className="auth-screen">
          <section className="auth-card">
            <div className="brand-lockup">
              <BrandLogo size={36} />
              <div>
                <h1>Lattice Ledger</h1>
                <p>A private notebook for pages, folders, and agents.</p>
              </div>
            </div>
            <p className="hint">Setup is closed. The owner must set a claim secret on the Worker before a password can be created.</p>
          </section>
        </main>
      );
    }
    return (
      <main className="auth-screen">
        <form className="auth-card" onSubmit={submitAuth}>
          <div className="brand-lockup">
            <BrandLogo size={36} />
            <div>
              <h1>Lattice Ledger</h1>
              <p>A private notebook for pages, folders, and agents.</p>
            </div>
          </div>
          {claimRequired ? (
            <label>
              Claim secret
              <input
                type="password"
                autoComplete="off"
                value={claimSecret}
                onChange={(event) => setClaimSecret(event.target.value)}
                minLength={16}
                required
              />
            </label>
          ) : null}
          <label>
            {setupRequired ? "Create a password" : "Password"}
            <input
              type="password"
              autoFocus={!claimRequired}
              autoComplete={setupRequired ? "new-password" : "current-password"}
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              minLength={8}
              required
            />
          </label>
          {setupRequired ? (
            <p className="hint">
              {claimRequired
                ? "Enter the claim secret from the Worker, then create a password with at least 8 characters."
                : "This password stays on your Worker. Use at least 8 characters."}
            </p>
          ) : null}
          {setupRequired ? (
            <p className="hint">
              Creating this workspace accepts the <a href="/legal/LICENSE" target="_blank" rel="noreferrer">Lattice Ledger license</a>.
              Third-party notices are in <a href="/legal/NOTICE" target="_blank" rel="noreferrer">Notices</a>.
            </p>
          ) : null}
          {authError ? <p className="error">{authError}</p> : null}
          <button type="submit">{setupRequired ? "Create workspace" : "Sign in"}</button>
        </form>
      </main>
    );
  }

  const pathId = pathDocumentId(window.location.pathname);
  if (!workspace && !pathId && !document && !openError) {
    if (!workspaceFailure) {
      return <BootShell phase={loadPhase} step={loadStep} sidebarOpen={sidebarOpen} />;
    }
    return <main className="auth-screen">
      <section className="auth-card">
        <h1 role="alert">Could not load your workspace</h1>
        <p>Check your connection and try again.</p>
        <button onClick={async () => {
          setWorkspaceFailure(false);
          try { await openStartDocument(await refreshWorkspace(), true); }
          catch { setWorkspaceFailure(true); }
        }}>Retry</button>
      </section>
    </main>;
  }

  if (authenticated && !document && !openError && !emptyNotebook && !workspaceFailure) {
    return <BootShell phase={loadPhase} step={loadStep} sidebarOpen={sidebarOpen} />;
  }

  const noticeRows: RecoveryNoticeRow[] = [];
  if (switchFailure) {
    noticeRows.push({
      key: "switch:" + switchFailure.id,
      className: "switch-failure",
      message: switchFailure.missing ? "Could not open that page." : "Could not open that page. Check your connection.",
      primaryLabel: "Retry",
      secondaryLabel: "Return",
      onPrimary: () => { void openDocument(switchFailure.id); },
      onSecondary: () => {
        const fromId = switchFailure.fromId;
        setSwitchFailure(null);
        setPendingOpenId(null);
        if (queue.owns(user.current, fromId)) void openDocument(fromId, "replace");
        else unfreezeOutgoing();
      },
    });
  }
  for (const item of backgroundSaves.filter((entry) => entry.state === "failed" || entry.storageError || entry.title.length > 500)) {
    noticeRows.push({
      key: "save:" + item.documentId,
      message: saveNoticeMessage(item),
      primaryLabel: item.state === "failed" ? "Retry" : "Open page",
      secondaryLabel: item.state === "failed" ? "Open page" : undefined,
      onPrimary: () => {
        if (item.state === "failed") void queue.retry(user.current, item.documentId);
        else void openDocument(item.documentId);
      },
      onSecondary: item.state === "failed" ? () => { void openDocument(item.documentId); } : undefined,
    });
  }
  for (const item of otherDrafts) {
    noticeRows.push({
      key: "draft:" + item.payload.id,
      message: draftNoticeMessage(item.payload.title || "Untitled"),
      primaryLabel: "Open page",
      secondaryLabel: "Dismiss",
      onPrimary: () => { void openDocument(item.payload.id); },
      onSecondary: () => {
        dismissedDraftNotices.current.add(item.payload.id);
        writeDismissedDraftNotices(dismissedDraftNotices.current);
        setOtherDrafts((current) => current.filter((draftItem) => draftItem.payload.id !== item.payload.id));
      },
    });
  }

  return (
    <div data-shortcuts={prefs.shortcuts ? "on" : "off"} data-width={prefs.wide ? "wide" : "standard"} className={`app-shell ${sidebarOpen ? "sidebar-open" : ""}`}>
      <Sidebar
        open={sidebarOpen}
        workspace={workspace}
        load={sidebarLoad}
        phase={loadPhase}
        onRetryWorkspace={() => { void refreshWorkspace().catch(() => {}); }}
        activeId={pendingOpenId ?? activeId}
        currentFolderId={pendingOpenId ? undefined : document?.folderId}
        onToggle={() => setSidebarOpen((open) => !open)}
        onOpen={(id) => void openDocument(id)}
        onCreatePage={(folderId) => void createPage(folderId)}
        onCreateFolder={(parentId) => setFolderDialog({ mode: "create", parentId: parentId ?? null })}
        onSearch={() => {
          setSearchOpen(true);
          if (window.innerWidth < 900) setSidebarOpen(false);
        }}
        onSettings={() => {
          setSettingsOpen(true);
          if (window.innerWidth < 900) setSidebarOpen(false);
        }}
        onRenameFolder={(folder) => setFolderDialog({ mode: "rename", folder })}
        onFolderIcon={(folder) => setFolderIconTarget(folder)}
        onMoveFolder={(folder) => setFolderDialog({ mode: "move", folder })}
        onDeleteFolder={(folder) => {
          setConfirmDialog({
            title: "Delete folder",
            message: `Delete folder “${folder.name}”? Pages inside move to the top level.`,
            confirmLabel: "Delete",
            onConfirm: async () => {
              try {
                if (!await flushSave()) return;
                await api.deleteFolder(folder.id);
                const next = await refreshWorkspace();
                const active = documentRef.current;
                if (active?.folderId && !next.folders.some(item => item.id === active.folderId)) {
                  documentRef.current = { ...active, folderId: null };
                  setDocument(documentRef.current);
                }
              } catch (error) {
                setPageError(error instanceof Error ? error.message : "Could not delete that folder");
              }
            },
          });
        }}
        onReorder={reorderSidebar}
      />
      <main className="main-pane" inert={restoring || Boolean(extraction) || Boolean(review) || (mobileChrome && sidebarOpen)}>
        <h1 className="visually-hidden">{document?.title || "Lattice Ledger"}</h1>
        <header className="topbar">
          <button className="icon-btn sidebar-toggle" type="button" onClick={() => setSidebarOpen((open) => !open)} aria-label="Toggle sidebar" aria-expanded={sidebarOpen}>
            {sidebarOpen ? <ChevronsLeft size={28} aria-hidden="true" /> : <ChevronsRight size={28} aria-hidden="true" />}
          </button>
          <div className="title-wrap">
            {document?.icon ? (
              <button
                type="button"
                className="icon-btn page-icon-btn"
                onClick={() => setIconOpen(true)}
                aria-label="Change page icon"
              >
                {document.icon}
              </button>
            ) : null}
            <input
              className="title-input"
              value={document?.title || ""}
              placeholder="Untitled"
              aria-label="Page title"
              disabled={!document}
              aria-invalid={(document?.title.length ?? 0) > 500}
              aria-describedby={(document?.title.length ?? 0) > 500 ? "title-limit" : undefined}
              onFocus={() => {
                titleEditing.current = true;
              }}
              onChange={(event) => {
                if (freezeRef.current) return;
                const current = documentRef.current;
                if (!current) return;
                const title = event.target.value;
                const nextDoc = { ...current, title };
                documentRef.current = nextDoc;
                setDocument(nextDoc);
                scheduleSave({ ...currentBody(current), title });
              }}
              onKeyDown={event => {
                if (event.nativeEvent.isComposing || renameStart.current === null) return;
                if (event.key === "Escape" || event.key === "Enter") {
                  event.preventDefault();
                  if (event.key === "Escape") event.currentTarget.value = renameStart.current;
                  event.currentTarget.blur();
                  editor?.focus();
                }
              }}
              onBlur={(event) => {
                titleEditing.current = false;
                renameStart.current = null;
                void renameActive(event.target.value);
              }}
            />
            {document && <SaveStatus
              pending={saveState === "unsaved" || saveState === "saving"}
              inFlight={saveState === "saving"}
              failed={saveState === "error"}
            />}
          </div>
          <button
            ref={folderPickerRef}
            type="button"
            className="folder-select"
            aria-label="Move page to folder"
            aria-haspopup="listbox"
            aria-expanded={Boolean(folderPicker)}
            disabled={!document || !workspace}
            onClick={() => {
              if (folderPicker) {
                setFolderPicker(null);
                return;
              }
              const rect = folderPickerRef.current?.getBoundingClientRect();
              if (!rect) return;
              setFolderPicker({ top: rect.bottom + 6, left: rect.right, width: Math.max(rect.width, 148) });
            }}
          >
            <span>{workspace?.folders.find((folder) => folder.id === document?.folderId)?.name || "No folder"}</span>
            <ChevronDown size={16} aria-hidden="true" />
          </button>
          {folderPicker
            ? createPortal(
                <FolderPickerMenu
                  top={folderPicker.top}
                  right={window.innerWidth - folderPicker.left}
                  minWidth={folderPicker.width}
                  folders={workspace?.folders || []}
                  value={document?.folderId || ""}
                  onClose={() => setFolderPicker(null)}
                  onPick={(folderId) => {
                    setFolderPicker(null);
                    void moveActive(folderId);
                  }}
                />,
                window.document.body,
              )
            : null}
        </header>
        <div className={document?.coverUrl ? "page-chrome has-cover" : "page-chrome"}>
        <div className="page-toolbar">
          <button
            type="button"
            className="ghost icon-btn"
            aria-label="Undo"
            disabled={!steps.canUndo || restoring || !!review || !document}
            onClick={() => window.dispatchEvent(new Event("inkwell:undo"))}
          >
            <RotateCcw size={16} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="ghost icon-btn"
            aria-label="Redo"
            disabled={!steps.canRedo || restoring || !!review || !document}
            onClick={() => window.dispatchEvent(new Event("inkwell:redo"))}
          >
            <RotateCw size={16} aria-hidden="true" />
          </button>
          {/*
          <button type="button" className="ai-placeholder" disabled aria-label="AI placeholder, coming soon">
            AI<span> · Soon</span>
          </button>
          */}
          <button type="button" className="ghost icon-btn navigate-btn" aria-label="Navigate"
            disabled={!editor || !document || restoring} aria-haspopup="dialog" aria-expanded={navigateOpen}
            onClick={() => setNavigateOpen(true)}>
            <BookOpen size={17} aria-hidden="true" />
            <span role="tooltip">Navigate</span>
          </button>
          <button
            ref={pageMenuRef}
            type="button"
            className="ghost icon-btn page-menu-btn"
            aria-label="Page actions"
            aria-haspopup="menu"
            aria-expanded={Boolean(pageMenu)}
            disabled={!document}
            onClick={() => {
              if (pageMenu) {
                setPageMenu(null);
                return;
              }
              const rect = pageMenuRef.current?.getBoundingClientRect();
              if (!rect) return;
              setPageMenu({ top: rect.bottom + 6, right: window.innerWidth - rect.right });
            }}
          >
            <Sliders size={16} aria-hidden="true" />
            <span role="tooltip">Page Options</span>
          </button>
          {pageMenu
            ? createPortal(
                <PageActionsMenu
                  top={pageMenu.top}
                  right={pageMenu.right}
                  hasCover={Boolean(document?.coverUrl)}
                  trigger={pageMenuRef.current}
                  folderName={
                    mobileChrome
                      ? workspace?.folders.find((folder) => folder.id === document?.folderId)?.name || "No folder"
                      : null
                  }
                  onClose={() => setPageMenu(null)}
                  onMoveFolder={
                    mobileChrome && workspace
                      ? () => {
                          setPageMenu(null);
                          const rect = pageMenuRef.current?.getBoundingClientRect();
                          if (!rect) return;
                          setFolderPicker({ top: rect.bottom + 6, left: rect.right, width: Math.max(rect.width, 148) });
                        }
                      : undefined
                  }
                  onExport={() => {
                    setPageMenu(null);
                    if (!document || !editor) return;
                    setExporting({ page: exportSource(document, editor, workspace), autoPrint: false });
                  }}
                  onHistory={() => {
                    setPageMenu(null);
                    setHistoryOpen(true);
                  }}
                  onPageIcon={() => {
                    setPageMenu(null);
                    setIconOpen(true);
                  }}
                  onCover={() => {
                    setPageMenu(null);
                    if (!documentRef.current) return;
                    const input = window.document.createElement("input");
                    input.type = "file";
                    input.accept = "image/png,image/jpeg,image/gif,image/webp";
                    input.onchange = () => {
                      const file = input.files?.[0];
                      if (file) void uploadCover(file);
                    };
                    input.click();
                  }}
                  onRemoveCover={() => {
                    setPageMenu(null);
                    void removeCover();
                  }}
                  onDelete={() => {
                    setPageMenu(null);
                    removeActive();
                  }}
                />,
                window.document.body,
              )
            : null}
        </div>
        {document?.coverUrl ? (
              <div className="page-cover">
                <img src={document.coverUrl} alt="" />
              </div>
        ) : null}
        </div>
        {chosenMissing && <div className="recovery-banner page-banner" role="status">
          The page you chose is no longer available.
          <button type="button" onClick={() => { setChosenMissing(false); setSettingsOpen(true); }}>Choose a page</button>
          <button type="button" onClick={() => setChosenMissing(false)}>Dismiss</button>
        </div>}
        {sectionMessage && <div className="recovery-banner page-banner" role="status">
          {sectionMessage}
          {manualLink && <input readOnly value={manualLink} aria-label="Section link" onFocus={event => event.target.select()} />}
          <button onClick={() => setSectionMessage("")}>Dismiss</button>
        </div>}
        {undoVersion && <div className="recovery-banner page-banner">
          Version restored <button onClick={() => void restoreVersion(undoVersion, true)}>Undo restore</button>
          <button onClick={() => setUndoVersion(null)}>Dismiss</button>
        </div>}
        {document && document.title.length > 500 &&
          <p className="error page-banner" id="title-limit" role="alert">Title exceeds 500 characters by {document.title.length - 500}. Shorten it to save the title. Your writing can still save.</p>}
        {pageError ? <p role="alert" className="error page-banner">{pageError}</p> : null}
        {storageError && <p className="error page-banner" role="alert">Local draft storage is unavailable. Copy unsaved changes before leaving.</p>}
        {(failure || recovered.length > 0) && <div className="recovery-banner page-banner">
          {failure === "offline" && <button onClick={() => { pauseSave(null); void flushSave(); }}>Retry</button>}
          {failure && <button onClick={() => setReview(draft.current ?? (failure === "auth" ? "session" : null))}>{failure === "auth" ? "Sign in" : "Review draft"}</button>}
          {!failure && recovered.map(item => <button key={item.key} onClick={() => setReview(item)}>
            Review draft{recovered.length > 1 ? " · " + new Date(item.changed).toLocaleString() : ""}
          </button>)}
        </div>}
        {document ? (
          editorImportFailed ? (
            <div className="editor-import-failure">
              <p role="alert">Could not open the editor. Your drafts stay on this device.</p>
              <div className="editor-import-actions">
                <button type="button" onClick={() => setEditorImportNonce((value) => value + 1)}>Retry</button>
                <button type="button" className="ghost" onClick={() => window.location.reload()}>Reload</button>
              </div>
            </div>
          ) : editorModule ? (
              <editorModule.EditorView
                key={`${document.id}:${restoreNonce}`}
                document={document}
                documents={workspace?.documents || []}
                theme={resolvedTheme}
                folderId={document.folderId}
                onCopySection={id => void sectionAction(id, "copy")}
                onExtractSection={id => void sectionAction(id, "extract")}
                onEditorReady={setEditor}
                onHistoryChange={setSteps}
                shortcutsEnabled={prefs.shortcuts}
                onChange={(payload) => {
                  if (freezeRef.current || document.id !== activeIdRef.current) return;
                  scheduleSave(payload);
                }}
                onMaterialize={bindMaterialize}
                onBusyChange={markEditorBusy}
                onFlush={() => flushSave()}
                onWorkspaceChange={async () => {
                  await refreshWorkspace();
                }}
              />
          ) : (
            <div className="editor-shell" aria-busy="true">
              <div className="boot-stage">
                <EditorBones bones={loadPhase === "skeleton" || loadPhase === "slow"} />
                <LoadHint phase={loadPhase} step="editor" />
              </div>
            </div>
          )
        ) : (
          <div className="empty-state">
            {openError ? <>
              <h2 role="alert">{openError.missing ? "Page not found" : "Could not open page"}</h2>
              <p>{openError.missing ? "This page may have been deleted. Open another page from the sidebar." : "Check your connection."}</p>
              <button onClick={() => void openDocument(openError.id, "replace")}>Retry</button>
            </> : !workspace || workspace.documents.length || pathId ? <>
              <div className="boot-stage">
                <EditorBones bones={loadPhase === "skeleton" || loadPhase === "slow"} />
                <LoadHint phase={loadPhase} step="page" />
              </div>
            </> : <>
              <h2>No page open</h2>
              <p>Create a page to start writing, or open one from the sidebar.</p>
            </>}
            <button type="button" onClick={() => void createPage()}>
              New page
            </button>
          </div>
        )}
      </main>
      {searchOpen ? (
        <SearchDialog
          nextCursor={workspace?.nextCursor}
          documents={workspace?.documents}
          onClose={() => setSearchOpen(false)}
          onOpen={(id) => {
            setSearchOpen(false);
            openGeneration.current += 1;
            void openDocument(id);
          }}
        />
      ) : null}
      {navigateOpen && document && editor && <NavigateDialog key={document.id}
        source={document} content={editor.document} known={workspace?.documents ?? []}
        userId={user.current}
        onClose={() => {
          setNavigateOpen(false);
          requestAnimationFrame(() => {
            if (editor.prosemirrorView.dom.isConnected) editor.focus();
          });
        }}
        onOpen={id => { setNavigateOpen(false); void openDocument(id); }}
        onJump={id => { setNavigateOpen(false); void openDocument(document.id, "push", "#block=" + encodeURIComponent(id)); }}
        onBackToSentence={() => {
          setNavigateOpen(false);
          void sentence.goBack();
        }}
      />}
      {extraction && <ExtractDialog {...extraction} folders={workspace?.folders ?? []}
        onClose={() => setExtraction(null)} onComplete={acceptExtraction} />}
      {exporting && exporting.page.id === document?.id && <ExportDialog {...exporting} onClose={() => {
        setExporting(null);
        requestAnimationFrame(() => {
          if (activeIdRef.current === exporting.page.id) editor?.focus();
        });
      }} />}
      {settingsOpen ? (
        <SettingsDialog
          themeMode={themeMode}
          preferences={prefs}
          userId={user.current}
          folders={workspace?.folders ?? []}
          documents={workspace?.documents ?? []}
          onPreferences={value => { setPrefs(value); storePreferences(value); }}
          keysEpoch={keysEpoch}
          saveState={notebookSaveState(saveState, backgroundSaves)}
          onSaveNow={() => settleNotebookSaves(flushSave, queue)}
          onNotebookRestored={() => {
            resume.stopWrites();
            sentence.stopWrites();
            clearPlacePointers(user.current);
          }}
          onTheme={setThemeMode}
          onClose={() => setSettingsOpen(false)}
          onRequestRevoke={(key) => {
            setConfirmDialog({
              title: "Revoke API key",
              message: `Revoke API key “${key.name}”?`,
              confirmLabel: "Revoke",
              onConfirm: async () => {
                try {
                  await api.deleteKey(key.id);
                  setKeysEpoch((value) => value + 1);
                } catch (error) {
                  setPageError(error instanceof Error ? error.message : "Could not revoke that API key");
                }
              },
            });
          }}
          onLogout={async () => {
            const saved = await flushSave();
            if (!saved) throw Error("Could not sign out because this page could not be saved.");
            logoutLock.current = true;
            freezeOutgoing();
            try {
              await waitForPendingSaves(queue);
              if (queue.failed().length) {
                throw Error("Could not sign out because a page could not be saved.");
              }
              const savedAgain = await flushSave();
              if (!savedAgain) throw Error("Could not sign out because this page could not be saved.");
              await api.logout();
              if (user.current) clearPointers(user.current);
              leaveAuthenticatedUi();
            } finally {
              logoutLock.current = false;
              if (user.current) unfreezeOutgoing();
            }
          }}
        />
      ) : null}
      {iconOpen && document ? (
        <EmojiPicker
          onClose={() => setIconOpen(false)}
          onPick={async (icon) => {
            const current = documentRef.current;
            if (!current) return;
            try {
              if (!await flushSave() || documentRef.current?.id !== current.id) {
                setIconOpen(false);
                return;
              }
              const { document: next } = await api.updateDocument(current.id, {
                icon,
                expectedUpdatedAt: documentRef.current.updatedAt,
              });
              rememberUpdatedAt(current.id, next.updatedAt);
              setDocument((doc) => {
                const merged = mergeMetadataDocument(doc, current.id, next);
                if (merged) documentRef.current = merged;
                return merged;
              });
              setIconOpen(false);
              await refreshWorkspace();
            } catch (error) {
              setPageError(error instanceof Error ? error.message : "Could not update the page icon");
            }
          }}
        />
      ) : null}
      {historyOpen && document && <HistoryDialog
        snapshots={history}
        unavailable={historyFailure}
        onClose={() => setHistoryOpen(false)}
        onRestore={snapshot => void restoreVersion(snapshot)}
      />}
      <div className="save-recovery-stack">
        <BackgroundSaveNotice rows={noticeRows} />
      </div>
      {review === "session" ? <RecoveryDialog draft={null} signIn
        close={() => setReview(null)}
        resume={async password => {
          if (!password) return;
          await reconnect(user.current, password);
          // Only a background page needed recovery. Keep its queue and revision intact.
          pauseSave(null);
          setPageError("");
          setReview(null);
          if (draft.current || pendingSave.current) await flushSave();
          else updateSaveState("saved");
        }}
      /> : review && <RecoveryDialog draft={review} signIn={failure === "auth"}
        close={() => setReview(null)}
        resume={password => resumeDraft(review, password)}
        discard={async () => {
          const live = draft.current === review;
          releaseDraft(review);
          if (live) {
            if (documentRef.current) documentRef.current = { ...documentRef.current, title: savedTitle.current };
            await openDocument(review.payload.id, "replace");
            setRestoreNonce(value => value + 1);
          }
        }}
        copyPage={async () => {
          const { title, content, markdown } = review.payload;
          if (draft.current && draft.current !== review) throw Error("Finish saving the current edits first.");
          if (title && title.length > 500) throw Error("Shorten the draft title before creating a copy. You can still copy the complete draft.");
          const { document: copy } = await api.createDocument({
            title: title || "Untitled", content, markdown, folderId: null,
          });
          releaseDraft(review);
          await openDocument(copy.id);
          await refreshWorkspace();
        }}
      />}
      {folderIconTarget ? (
        <FolderIconPicker
          folder={folderIconTarget}
          onClose={() => setFolderIconTarget(null)}
          onPick={async (icon) => {
            try {
              await api.updateFolder(folderIconTarget.id, { icon });
              setFolderIconTarget(null);
              await refreshWorkspace();
            } catch (error) {
              setPageError(error instanceof Error ? error.message : "Could not update the folder icon");
            }
          }}
        />
      ) : null}
      {folderDialog ? (
        <FolderDialogView
          dialog={folderDialog}
          folders={workspace?.folders || []}
          onClose={() => setFolderDialog(null)}
          onSubmit={async (value) => {
            if (folderDialog.mode === "create") {
              await api.createFolder(value, folderDialog.parentId);
            } else if (folderDialog.mode === "rename") {
              await api.updateFolder(folderDialog.folder.id, { name: value });
            } else {
              await api.updateFolder(folderDialog.folder.id, { parentId: value || null });
            }
            setFolderDialog(null);
            await refreshWorkspace();
          }}
        />
      ) : null}
      {confirmDialog ? (
        <ConfirmDialog
          title={confirmDialog.title}
          message={confirmDialog.message}
          confirmLabel={confirmDialog.confirmLabel}
          onCancel={() => setConfirmDialog(null)}
          onConfirm={async () => {
            const action = confirmDialog.onConfirm;
            setConfirmDialog(null);
            await action();
          }}
        />
      ) : null}
    </div>
  );
}

function BrandLogo(props: { size: number }) {
  return (
    <>
      <img className="brand-logo brand-logo-light" src="/logo-light.png" alt="" width={props.size} height={props.size} />
      <img className="brand-logo brand-logo-dark" src="/logo-dark.png" alt="" width={props.size} height={props.size} />
    </>
  );
}

type SidebarAction = { documents: DocumentSummary[] } & (
  | { move: SidebarMove }
  | { move: null; revision: string }
);

function Sidebar(props: {
  open: boolean;
  workspace: Workspace | null;
  load: SidebarLoad;
  phase: LoadPhase;
  onRetryWorkspace: () => void;
  activeId: string | null;
  currentFolderId?: string | null;
  onToggle: () => void;
  onOpen: (id: string) => void;
  onCreatePage: (folderId?: string | null) => void;
  onCreateFolder: (parentId?: string | null) => void;
  onSearch: () => void;
  onSettings: () => void;
  onRenameFolder: (folder: Folder) => void;
  onFolderIcon: (folder: Folder) => void;
  onMoveFolder: (folder: Folder) => void;
  onDeleteFolder: (folder: Folder) => void;
  onReorder: (action: SidebarAction) => Promise<string | undefined>;
}) {
  const [pending, setPending] = useState<SidebarAction | null>(null);
  const [undo, setUndo] = useState<SidebarAction | null>(null);
  const [notice, setNotice] = useState<{ text: string; canUndo?: boolean } | null>(null);
  const [arranging, setArranging] = useState<string[]>([]);
  const [selecting, setSelecting] = useState(false);
  const [reveal, setReveal] = useState<Set<string>>();
  const pages = useFolderPages(props.workspace);
  const tree = useMemo(() => sidebarTree(props.workspace, pages.documents, pending),
    [props.workspace, pages.documents, pending]);
  const selectedDocs = (ids: string[]) => ids.flatMap(id => {
    const page = tree.rows.get("page:" + id);
    return page && "folderId" in page ? [page] : [];
  });
  useEffect(() => {
    if (!notice || notice.canUndo) return;
    const timer = window.setTimeout(() => setNotice(null), 6500);
    return () => window.clearTimeout(timer);
  }, [notice]);
  useEffect(() => {
    if (!undo) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.altKey || event.shiftKey) return;
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "z") return;
      const target = event.target;
      if (target instanceof HTMLElement && target.closest(".bn-editor, input, textarea, [contenteditable=true]")) return;
      if (document.querySelector('[data-shortcuts="off"]')) return;
      event.preventDefault();
      undoMove();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [undo]);
  useEffect(() => {
    if (!props.open) {
      setArranging([]);
      setSelecting(false);
    }
  }, [props.open]);

  async function submit(action: SidebarAction) {
    if (pending) return;
    setNotice(null);
    setPending(action);
    try {
      const revision = await props.onReorder(action);
      if (!revision) return;
      selection.clear();
      setSelecting(false);
      const move = action.move;
      if (!move) {
        setUndo(null);
        setNotice({ text: "Move undone" });
        return;
      }
      setUndo({ move: null, revision, documents: action.documents });
      const count = action.documents.length;
      setNotice({ text: move.item.kind === "folder" ? "Folder moved" :
        count === 1 ? "Page moved" : count + " pages moved", canUndo: true });
      const parents = new Set<string>();
      for (let id = move.to; id && !parents.has(id);) {
        parents.add(id);
        id = props.workspace?.folders.find(f => f.id === id)?.parentId ?? null;
      }
      setReveal(parents);
    } catch (error) {
      setNotice({ text: error instanceof Error ? error.message : "Could not update sidebar", canUndo: !!undo });
    } finally {
      setPending(null);
    }
  }
  function movePages(move: SidebarMove, ids: string[]) {
    const documents = selectedDocs(ids);
    setArranging([]);
    if (documents.length !== ids.length || (move.item.kind === "page" && !documents.length)) {
      setNotice({ text: "The selection changed. Select the pages again." });
      return;
    }
    void submit({ move, documents });
  }
  function undoMove() {
    if (undo) void submit(undo);
  }
  const selection = useSidebarSelection({
    activeId: props.activeId, disabled: !!pending || !props.open, selecting,
    onMove: movePages, onUndo: undoMove, onArrange: setArranging,
    onNotice: text => setNotice({ text }),
  });
  const selectedIds = orderedPageIds(tree.groups, selection.selected);
  const arranged = selectedDocs(arranging);
  if (!props.open) return null;
  const empty = props.workspace && !props.workspace.folders.length && !props.workspace.documents.length;
  return (
    <>
      <div className="sidebar-backdrop" aria-hidden="true" onClick={props.onToggle} />
      <aside className="sidebar" aria-label="Workspace" onKeyDown={event => {
        if (window.innerWidth < 900) trapTabKey(event, event.currentTarget);
      }}>
        <div className="sidebar-brand">
          <BrandLogo size={28} />
          <strong>Lattice Ledger</strong>
          <button type="button" className="drawer-close icon-btn" aria-label="Close sidebar" onClick={props.onToggle}>
            <ChevronsLeft size={28} aria-hidden="true" />
          </button>
        </div>
        <div className="sidebar-actions">
          <button type="button" className="ghost icon-btn" aria-label="New folder" disabled={!props.workspace} onClick={() => props.onCreateFolder(null)}>
            <FolderPlus size={18} aria-hidden="true" />
            <span role="tooltip">New folder</span>
          </button>
          <button type="button" className="ghost icon-btn" aria-label="New page" onClick={() => props.onCreatePage(null)}>
            <FilePlus size={18} aria-hidden="true" />
            <span role="tooltip">New page</span>
          </button>
          <button type="button" className="ghost icon-btn" aria-label="Search pages" onClick={props.onSearch}>
            <Search size={18} aria-hidden="true" />
            <span role="tooltip">Search pages</span>
          </button>
          <button type="button" className="ghost icon-btn" aria-label="Settings" onClick={props.onSettings}>
            <Settings size={18} aria-hidden="true" />
            <span role="tooltip">Settings</span>
          </button>
        </div>
        {props.workspace && !empty && <div className="sidebar-select">
          <button type="button" className="ghost" aria-pressed={selecting}
            onClick={() => {
              if (selecting) selection.clear();
              setSelecting(value => !value);
            }}>{selecting ? "Done" : "Select"}</button>
          {selection.selected.size > 0 && <>
            <span role="status">{selection.selected.size} selected</span>
            <button type="button" onClick={() => setArranging(selectedIds)}>Move</button>
          </>}
        </div>}
        <nav
          aria-label="Pages and folders"
          ref={selection.ref}
          className="tree"
        >
          {!props.workspace ? (
            props.load.kind === "failed" ? (
              <div className="sidebar-status">
                <p role="alert">{props.load.message || "Could not load pages"}</p>
                <button type="button" onClick={props.onRetryWorkspace}>Retry</button>
              </div>
            ) : (
              <SidebarBones phase={props.phase} />
            )
          ) : empty ? <p className="hint empty-tree">No pages yet. Create one to start writing.</p> : (
            <TreeRows
              tree={tree}
              pages={pages}
              folder={null}
              activeId={props.activeId}
              selected={selection.selected}
              reveal={reveal}
              currentFolderId={pending?.move && pending.documents.some(doc => doc.id === props.activeId)
                ? pending.move.to : props.currentFolderId}
              onOpen={props.onOpen}
              onCreatePage={props.onCreatePage}
              onCreateFolder={props.onCreateFolder}
              onRenameFolder={props.onRenameFolder}
              onFolderIcon={props.onFolderIcon}
              onMoveFolder={props.onMoveFolder}
              onDeleteFolder={props.onDeleteFolder}
            />
          )}
        </nav>
        {notice && <div className="sidebar-notice" role="status">
          <span>{notice.text}</span>
          {notice.canUndo && undo && <button type="button" className="ghost" onClick={undoMove}>Undo</button>}
        </div>}
      </aside>
      {arranged.length > 0 && props.workspace && <ArrangePages
        pages={arranged} folders={props.workspace.folders} documents={pages.documents} groups={tree.groups}
        onClose={() => setArranging([])} onMove={move => movePages(move, arranging)}
        hasMore={id => !!pages.forFolder(id).nextCursor} loadMore={id => void pages.load(id)}
      />}
    </>
  );
}

function orderedPageIds(groups: Record<string, string[]>, selected: ReadonlySet<string>) {
  const ids: string[] = [];
  const walk = (parent: string) => {
    for (const key of groups[parent] ?? []) {
      if (key.startsWith("page:") && selected.has(key.slice(5))) ids.push(key.slice(5));
      else if (key.startsWith("folder:")) walk(key.slice(7));
    }
  };
  walk("root");
  return ids;
}

function sidebarTree(workspace: Workspace | null, documents: DocumentSummary[], pending: SidebarAction | null) {
  const rows = new Map<string, Folder | DocumentSummary>();
  const groups: Record<string, string[]> = Object.create(null);
  function add(parentId: string | null, key: string, value: Folder | DocumentSummary) {
    rows.set(key, value);
    (groups[parentId ?? "root"] ??= []).push(key);
  }
  for (const folder of workspace?.folders ?? []) add(folder.parentId, "folder:" + folder.id, folder);
  for (const doc of documents) add(doc.folderId, "page:" + doc.id, doc);
  for (const parent of Object.keys(groups)) {
    groups[parent] = orderedKeys(groups[parent], workspace?.sidebarOrder?.groups[parent]);
  }
  if (!pending?.move) return { rows, groups };
  const moved = pending.documents.length > 1
    ? applyPageMove(groups, pending.move, pending.documents.map(doc => ({ id: doc.id, from: doc.folderId })))
    : applySidebarMove(groups, pending.move);
  return { rows, groups: moved };
}

function PageActionsMenu(props: {
  top: number;
  right: number;
  hasCover: boolean;
  trigger: HTMLButtonElement | null;
  folderName: string | null;
  onClose: () => void;
  onMoveFolder?: () => void;
  onHistory: () => void;
  onExport: () => void;
  onPageIcon: () => void;
  onCover: () => void;
  onRemoveCover: () => void;
  onDelete: () => void;
}) {
  const menu = useRef<HTMLDivElement>(null);
  const restoreTrigger = () => props.trigger?.focus({ preventScroll: true });
  useEffect(() => {
    const root = menu.current;
    if (!root) return;
    root.querySelector("button")?.focus({ preventScroll: true });
    const observer = new ResizeObserver(() => {
      const focused = root.querySelector(":focus");
      focused?.scrollIntoView({ block: "nearest" });
    });
    observer.observe(root);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (target instanceof Element && target.closest(".page-menu, .page-menu-btn")) return;
      props.onClose();
    };
    window.addEventListener("pointerdown", onPointerDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
    };
  }, [props.onClose]);

  return (
    <div
      ref={menu}
      className="page-menu"
      role="menu"
      aria-label="Page actions"
      onClickCapture={restoreTrigger}
      onKeyDown={(event) => menuKeyDown(event, () => {
        restoreTrigger();
        props.onClose();
      })}
      style={{ "--anchor-top": `${props.top}px`, "--anchor-right": `${props.right}px` } as React.CSSProperties}
    >
      {props.onMoveFolder ? (
        <>
          <div className="page-menu-header">{props.folderName}</div>
          <button type="button" role="menuitem" onClick={props.onMoveFolder}>
            <FolderIcon size={16} aria-hidden="true" />
            Move
          </button>
        </>
      ) : null}
      <button type="button" role="menuitem" onClick={props.onExport}>
        <Download size={16} aria-hidden="true" />Export
      </button>
      <button type="button" role="menuitem" onClick={props.onHistory}>
        <Clock size={16} aria-hidden="true" />
        History
      </button>
      <button type="button" role="menuitem" onClick={props.onPageIcon}>
        <Smile size={16} aria-hidden="true" />
        Page Icon
      </button>
      <button type="button" role="menuitem" onClick={props.onCover}>
        <Image size={16} aria-hidden="true" />
        Cover
      </button>
      {props.hasCover ? (
        <button type="button" role="menuitem" onClick={props.onRemoveCover}>
          <X size={16} aria-hidden="true" />
          Remove cover
        </button>
      ) : null}
      <button type="button" role="menuitem" className="danger" onClick={props.onDelete}>
        <Trash2 size={16} aria-hidden="true" />
        Delete
      </button>
    </div>
  );
}

function FolderPickerMenu(props: {
  top: number;
  right: number;
  minWidth: number;
  folders: Folder[];
  value: string;
  onClose: () => void;
  onPick: (folderId: string | null) => void;
}) {
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    list.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (target instanceof Element && target.closest(".folder-picker, .folder-select")) return;
      props.onClose();
    };
    window.addEventListener("pointerdown", onPointerDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
    };
  }, [props.onClose]);

  const options = [{ id: "", name: "No folder" }, ...folderOptions(props.folders)];
  const returnFocus = () => {
    const trigger = document.querySelector<HTMLElement>(".folder-select:not([hidden])");
    const fallback = document.querySelector<HTMLElement>(".page-menu-btn");
    (trigger?.offsetWidth ? trigger : fallback)?.focus({ preventScroll: true });
  };

  return (
    <div
      ref={list}
      className="folder-picker"
      role="listbox"
      aria-label="Move page to folder"
      onKeyDown={(event) => menuKeyDown(event, () => { props.onClose(); returnFocus(); })}
      style={{
        "--anchor-top": `${props.top}px`,
        "--anchor-right": `${props.right}px`,
        minWidth: `min(${props.minWidth}px, calc(var(--visible-width) - 16px))`,
      } as React.CSSProperties}
    >
      {options.map((option) => (
        <button
          key={option.id || "none"}
          type="button"
          role="option"
          aria-selected={option.id === props.value}
          className={option.id === props.value ? "active" : undefined}
          onClick={() => { props.onPick(option.id || null); returnFocus(); }}
        >
          {option.name}
        </button>
      ))}
    </div>
  );
}

function MorePages({ pages, folder }: { pages: ReturnType<typeof useFolderPages>; folder: Folder | null }) {
  const id = folder?.id ?? null;
  const page = pages.forFolder(id);
  if (!page.nextCursor) return null;
  return (
    <>
      {page.error && <p role="alert" className="error">{page.error}</p>}
      <button type="button" className="ghost more-pages" disabled={page.loading}
        aria-label={`Load more pages in ${folder?.name ?? "top level"}`}
        onClick={() => void pages.load(id)}>
        {page.loading ? "Loading…" : page.error ? "Retry" : "Load more pages"}
      </button>
    </>
  );
}

type TreeProps = {
  selected: ReadonlySet<string>;
  reveal?: Set<string>;
  tree: ReturnType<typeof sidebarTree>;
  pages: ReturnType<typeof useFolderPages>;
  activeId: string | null;
  currentFolderId?: string | null;
  onOpen: (id: string) => void;
  onCreatePage: (folderId?: string | null) => void;
  onCreateFolder: (parentId?: string | null) => void;
  onRenameFolder: (folder: Folder) => void;
  onFolderIcon: (folder: Folder) => void;
  onMoveFolder: (folder: Folder) => void;
  onDeleteFolder: (folder: Folder) => void;
};

function TreeRows({ folder, ...props }: TreeProps & { folder: Folder | null }) {
  const keys = props.tree.groups[folder?.id ?? "root"] ?? [];
  return (
    <>
      {keys.map(key => {
        const item = props.tree.rows.get(key);
        if (!item) return null;
        return "parentId" in item
          ? <FolderNode key={key} {...props} folder={item} />
          : <DocButton key={key} doc={item} selected={props.selected.has(item.id)} active={item.id === props.activeId} onOpen={props.onOpen} />;
      })}
      <MorePages pages={props.pages} folder={folder} />
      {folder && !keys.length && !props.pages.forFolder(folder.id).nextCursor
        ? <p className="hint empty-tree">Empty folder</p> : null}
    </>
  );
}

function FolderNode(props: TreeProps & { folder: Folder }) {
  const [open, setOpen] = useState(() => isFolderOpen(props.folder.id));
  useLayoutEffect(() => {
    if (props.reveal?.has(props.folder.id)) {
      setOpen(true);
      storeFolderOpen(props.folder.id, true);
    }
  }, [props.reveal, props.folder.id]);
  const [menu, setMenu] = useState<{ top: number; left: number; mobile: boolean } | null>(null);
  const rowRef = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const pressTimer = useRef<number | null>(null);
  const longPressed = useRef(false);
  const pressPoint = useRef({ x: 0, y: 0 });
  const current = props.currentFolderId === undefined
    ? props.tree.groups[props.folder.id]?.includes("page:" + props.activeId)
    : props.currentFolderId === props.folder.id;

  const clearPress = () => {
    if (pressTimer.current !== null) window.clearTimeout(pressTimer.current);
    pressTimer.current = null;
  };

  const openMenu = () => {
    clearPress();
    const rect = rowRef.current?.getBoundingClientRect();
    if (!rect) return;
    const side = rowRef.current?.closest(".sidebar")?.getBoundingClientRect();
    setMenu({ top: Math.max(8, Math.min(rect.top, window.innerHeight - 276)),
      left: (side?.right ?? rect.right) + 8, mobile: window.innerWidth < 900 });
  };

  useEffect(() => clearPress, []);

  const dismiss = () => {
    clearPress();
    setMenu(null);
    trigger.current?.focus({ preventScroll: true });
  };

  useEffect(() => {
    if (!menu) return;
    menuRef.current?.querySelector("button")?.focus({ preventScroll: true });
    const tree = rowRef.current?.closest(".tree");
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (trigger.current?.contains(target) || menuRef.current?.contains(target)) return;
      if (menu.mobile) event.preventDefault();
      dismiss();
    };
    const close = () => setMenu(null);
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("resize", close);
    tree?.addEventListener("scroll", close);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("resize", close);
      tree?.removeEventListener("scroll", close);
    };
  }, [menu]);

  const runMenuAction = (action: () => void) => {
    dismiss();
    action();
  };

  const startTouchPress = (event: ReactPointerEvent<HTMLDivElement>) => {
    pressPoint.current = { x: event.clientX, y: event.clientY };
    if (event.pointerType === "mouse") return;
    longPressed.current = false;
    if (pressTimer.current !== null) window.clearTimeout(pressTimer.current);
    pressTimer.current = window.setTimeout(() => {
      longPressed.current = true;
      openMenu();
    }, 450);
  };

  return (
    <div
      className={current ? "folder-node current-folder" : "folder-node"}
      data-folder-id={props.folder.id}
    >
      <div
        ref={rowRef}
        className="folder-row"
        onKeyDown={(event) => {
          if (event.key === "F2" && !event.repeat && !event.ctrlKey && !event.metaKey && !event.altKey &&
              !event.shiftKey && event.currentTarget.closest(".app-shell")?.getAttribute("data-shortcuts") === "on") {
            event.preventDefault();
            props.onRenameFolder(props.folder);
          }
          if (event.key === "F10" && event.shiftKey) {
            event.preventDefault();
            clearPress();
            openMenu();
          }
        }}
        onPointerMove={event => {
          if (Math.hypot(event.clientX - pressPoint.current.x, event.clientY - pressPoint.current.y) > 8) clearPress();
        }}
        onPointerDown={startTouchPress}
        onPointerUp={clearPress}
        onPointerCancel={clearPress}
        onPointerLeave={clearPress}
      >
        <button
          type="button"
          className="folder-toggle"
          aria-expanded={open}
          onClick={() => {
            if (longPressed.current) {
              longPressed.current = false;
              return;
            }
            setOpen((value) => {
              const next = !value;
              storeFolderOpen(props.folder.id, next);
              return next;
            });
          }}
        >
          {open ? <ChevronDown size={20} aria-hidden="true" /> : <ChevronRight size={20} aria-hidden="true" />}
          <FolderGlyph icon={props.folder.icon} />
          <span>{props.folder.name}</span>
        </button>
        <button ref={trigger} type="button" className="icon-btn folder-actions"
          aria-label={`${props.folder.name} actions`} aria-haspopup="menu" aria-expanded={!!menu}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={() => {
            clearPress();
            if (menu) dismiss();
            else openMenu();
          }}>
          <MoreHorizontal size={18} aria-hidden="true" />
        </button>
      </div>
      {menu
        ? createPortal(
            <div className={menu.mobile ? "modal-backdrop folder-backdrop" : undefined}
              role={menu.mobile ? "dialog" : undefined} aria-modal={menu.mobile || undefined}
              aria-label={menu.mobile ? props.folder.name + " actions" : undefined}>
            <div
              ref={menuRef}
              className="folder-menu"
              role="menu"
              onKeyDown={event => {
                menuKeyDown(event, dismiss);
                if (event.defaultPrevented) event.stopPropagation();
              }}
              onBlur={(event) => {
                if (event.relatedTarget instanceof Node && !event.currentTarget.contains(event.relatedTarget)
                  && event.relatedTarget !== trigger.current) setMenu(null);
              }}
              aria-label={`${props.folder.name} actions`}
              style={{ "--anchor-top": `${menu.top}px`, "--anchor-left": `${menu.left}px` } as React.CSSProperties}
            >
              <button type="button" role="menuitem" onClick={() => runMenuAction(() => props.onCreatePage(props.folder.id))}>
                <FilePlus size={16} aria-hidden="true" />
                New page
              </button>
              <button type="button" role="menuitem" onClick={() => runMenuAction(() => props.onCreateFolder(props.folder.id))}>
                <FolderPlus size={16} aria-hidden="true" />
                New subfolder
              </button>
              <button type="button" role="menuitem" onClick={() => runMenuAction(() => props.onRenameFolder(props.folder))}>
                <Edit2 size={16} aria-hidden="true" />
                Rename
              </button>
              <button type="button" role="menuitem" onClick={() => runMenuAction(() => props.onFolderIcon(props.folder))}>
                <FolderGlyph icon={props.folder.icon} size={28} />
                Folder Icon
              </button>
              <button type="button" role="menuitem" onClick={() => runMenuAction(() => props.onMoveFolder(props.folder))}>
                <Move size={16} aria-hidden="true" />
                Move
              </button>
              <button type="button" role="menuitem" className="danger" onClick={() => runMenuAction(() => props.onDeleteFolder(props.folder))}>
                <Trash2 size={16} aria-hidden="true" />
                Delete
              </button>
            </div>
            </div>,
            window.document.body,
          )
        : null}
      {open ? (
        <div className="folder-children">
          <TreeRows {...props} />
        </div>
      ) : null}
    </div>
  );
}

function DocButton(props: {
  doc: DocumentSummary;
  selected: boolean;
  active: boolean;
  onOpen: (id: string) => void;
}) {
  return (
    <button
      type="button"
      className={`doc-row ${props.active ? "active" : ""}`}
      data-page-id={props.doc.id}
      aria-pressed={props.selected}
      aria-current={props.active ? "page" : undefined}
      onClick={() => props.onOpen(props.doc.id)}
    >
      {props.doc.icon ? <span className="doc-icon">{props.doc.icon}</span> : null}
      <span className="doc-title">{props.doc.title}</span>
    </button>
  );
}

function FolderIconPicker(props: {
  folder: Folder;
  onClose: () => void;
  onPick: (icon: string | null) => void;
}) {
  useDialogFocus(props.onClose);
  return (
    <div className="modal-backdrop" onClick={props.onClose}>
      <div
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="folder-icon-dialog-title"
        onClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => trapTabKey(event, event.currentTarget)}
      >
        <h2 id="folder-icon-dialog-title">Folder icon</h2>
        <div className="folder-icon-grid">
          {FOLDER_ICONS.map((icon, index) => (
            <button
              key={icon.id}
              type="button"
              className={props.folder.icon === icon.id ? "ghost active" : "ghost"}
              autoFocus={index === 0}
              aria-label={`Use icon ${icon.label}`}
              aria-pressed={props.folder.icon === icon.id}
              onClick={() => props.onPick(icon.id)}
            >
              <FolderIconMark id={icon.id as FolderIconId} />
              <span>{icon.label}</span>
            </button>
          ))}
        </div>
        <div className="icon-dialog-actions">
          <button type="button" className="icon-remove" onClick={() => props.onPick(null)}>
            Clear
          </button>
          <button type="button" className="icon-cancel" onClick={props.onClose}>
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}

function EmojiPicker(props: { onClose: () => void; onPick: (icon: string) => void }) {
  useDialogFocus(props.onClose);
  return (
    <div className="modal-backdrop" onClick={props.onClose}>
      <div
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="icon-dialog-title"
        onClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => trapTabKey(event, event.currentTarget)}
      >
        <h2 id="icon-dialog-title">Page icon</h2>
        <div className="emoji-grid">
          {PAGE_ICONS.map((icon, index) => (
            <button
              key={icon}
              type="button"
              className="ghost"
              autoFocus={index === 0}
              aria-label={`Use icon ${icon}`}
              onClick={() => props.onPick(icon)}
            >
              {icon}
            </button>
          ))}
        </div>
        <div className="icon-dialog-actions">
          <button type="button" className="icon-remove" onClick={() => props.onPick("")}>
            Remove icon
          </button>
          <button type="button" className="icon-cancel" onClick={props.onClose}>
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}

function HistoryDialog(props: {
  snapshots: PageSnapshot[];
  unavailable: boolean;
  onClose: () => void;
  onRestore: (snapshot: PageSnapshot) => void;
}) {
  useDialogFocus(props.onClose);
  return (
    <div className="modal-backdrop" onClick={props.onClose}>
      <div className="modal" role="dialog" aria-modal="true" aria-labelledby="history-dialog-title"
        onClick={event => event.stopPropagation()} onKeyDown={event => trapTabKey(event, event.currentTarget)}>
        <h2 id="history-dialog-title">Local history</h2>
        {props.unavailable ? <p role="alert">Local history is unavailable. Check your browser storage settings.</p>
          : <p className="hint">The last 25 saved versions of this page stay on this device.</p>}
        <div className="version-list">
          {props.snapshots.map((snapshot, index) => (
            <article key={snapshot.savedAt + index}>
              <strong>{snapshot.title}</strong>
              <p><time dateTime={snapshot.savedAt}>{new Date(snapshot.savedAt).toLocaleString()} · #{props.snapshots.length - index}</time></p>
              <p>{(snapshot.plainText || snapshot.markdown || "Empty page").slice(0, 160)}</p>
              <button onClick={() => props.onRestore(snapshot)}>Restore</button>
            </article>
          ))}
          {!props.snapshots.length && !props.unavailable && <p>No earlier versions yet.</p>}
        </div>
        <button type="button" className="ghost" autoFocus onClick={props.onClose}>Close</button>
      </div>
    </div>
  );
}

function SearchDialog(props: {
  documents?: DocumentSummary[];
  nextCursor?: string;
  onClose: () => void;
  onOpen: (id: string) => void;
}) {
  useDialogFocus(props.onClose);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const queued = useRef(false);
  const input = useRef<HTMLInputElement>(null);
  const { results, loading, error, more, loadMore, retry } = usePageSearch(query, props.documents, props.nextCursor);

  useEffect(() => {
    if (!queued.current || loading) return;
    queued.current = false;
    if (!error && results[0]) props.onOpen(results[0].id);
  }, [loading, error, results, props.onOpen]);

  useEffect(() => {
    if (results[active]) document.getElementById(`search-result-${active}`)?.scrollIntoView({ block: "nearest" });
  }, [active, results]);
  return (
    <div className="modal-backdrop" onClick={props.onClose}>
      <div
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-label="Search pages"
        onClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => trapTabKey(event, event.currentTarget)}
      >
        <input
          ref={input}
          autoFocus
          role="combobox"
          aria-label="Search pages"
          aria-expanded={!!results.length}
          aria-haspopup="grid"
          aria-controls="search-results"
          aria-autocomplete="list"
          aria-activedescendant={results[active] ? `search-result-${active}` : undefined}
          placeholder="Search pages"
          value={query}
          onChange={(event) => {
            queued.current = false;
            setActive(0);
            setQuery(event.target.value);
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              queued.current = false;
              const delta = event.key === "ArrowDown" ? 1 : -1;
              setActive((value) => Math.max(0, Math.min(value + delta, results.length - 1)));
            }
            if (event.key === "Enter") {
              event.preventDefault();
              if (results[active]) props.onOpen(results[active].id);
              else if (loading && !results.length) queued.current = true;
            }
          }}
        />
        {error ? (
          <div role="alert" className="error">
            {error} <button type="button" onClick={retry}>Retry</button>
          </div>
        ) : (
          <span role="status" className="hint">
            {loading ? "Searching…" : !results.length ? "No pages match that search." :
              `${results.length} ${results.length === 1 ? "result" : "results"}${more ? " shown, more available" : ""}`}
          </span>
        )}
        <div id="search-results" className="search-results" role="grid" aria-label="Matching pages" aria-busy={loading}>
          {results.map((doc, index) => (
            <div role="row" key={doc.id}>
              <div id={`search-result-${index}`} role="gridcell"
                className={index === active ? "active" : undefined} aria-selected={index === active}>
                <button type="button" tabIndex={-1} onClick={() => props.onOpen(doc.id)}>
                  {doc.icon ? `${doc.icon} ` : ""}{doc.title}
                </button>
              </div>
            </div>
          ))}
        </div>
        {more && !error && (
          <button type="button" className="ghost" disabled={loading} onClick={() => {
            setActive(results.length);
            loadMore();
            input.current?.focus();
          }}>Load more results</button>
        )}
      </div>
    </div>
  );
}

function FolderDialogView(props: {
  dialog: Exclude<FolderDialog, null>;
  folders: Folder[];
  onClose: () => void;
  onSubmit: (value: string) => Promise<void>;
}) {
  useDialogFocus(props.onClose);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const [value, setValue] = useState(
    props.dialog.mode === "rename" ? props.dialog.folder.name : props.dialog.mode === "move" ? props.dialog.folder.parentId || "" : "",
  );
  const title =
    props.dialog.mode === "create" ? "New folder" : props.dialog.mode === "rename" ? "Rename folder" : "Move folder";
  return (
    <div className="modal-backdrop" onClick={props.onClose}>
      <form
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="folder-dialog-title"
        onClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => trapTabKey(event, event.currentTarget)}
        onSubmit={async (event) => {
          event.preventDefault();
          if (pending) return;
          setError("");
          setPending(true);
          try {
            await props.onSubmit(value);
          } catch (cause) {
            setError(cause instanceof Error ? cause.message : "Could not update that folder");
          } finally {
            setPending(false);
          }
        }}
      >
        <h2 id="folder-dialog-title">{title}</h2>
        {props.dialog.mode === "move" ? (
          <label>
            Parent folder
            <select autoFocus value={value} onChange={(event) => setValue(event.target.value)}>
              <option value="">Top level</option>
              {folderOptions(props.folders, props.dialog.folder.id)
                .map((folder) => (
                  <option key={folder.id} value={folder.id}>
                    {folder.name}
                  </option>
                ))}
            </select>
          </label>
        ) : (
          <label>
            Folder name
            <input autoFocus value={value} onChange={(event) => setValue(event.target.value)} placeholder="Folder name" />
          </label>
        )}
        {error && <p className="error" role="alert">{error}</p>}
        <button type="submit" disabled={pending}>{props.dialog.mode === "move" ? "Move" : "Save"}</button>
        <button type="button" className="ghost" onClick={props.onClose}>
          Cancel
        </button>
      </form>
    </div>
  );
}

function ConfirmDialog(props: {
  title: string;
  message: string;
  confirmLabel: string;
  onCancel: () => void;
  onConfirm: () => Promise<void> | void;
}) {
  useDialogFocus(props.onCancel);
  return (
    <div className="modal-backdrop confirm-backdrop" onClick={props.onCancel}>
      <div
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="confirm-dialog-title"
        aria-describedby="confirm-dialog-message"
        onClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => trapTabKey(event, event.currentTarget)}
      >
        <h2 id="confirm-dialog-title">{props.title}</h2>
        <p id="confirm-dialog-message">{props.message}</p>
        <div className="confirm-actions">
          <button type="button" className="ghost" autoFocus onClick={props.onCancel}>
            Cancel
          </button>
          <button type="button" onClick={() => void props.onConfirm()}>
            {props.confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

function mergeMetadataDocument(
  doc: DocumentRecord | null,
  expectedId: string,
  next: DocumentRecord,
): DocumentRecord | null {
  if (!doc || doc.id !== expectedId) return doc;
  return {
    ...doc,
    ...next,
    title: doc.title,
    content: doc.content,
    markdown: doc.markdown,
    plainText: doc.plainText,
  };
}

function existingStartId(workspace: Workspace, preferPath: boolean): string | undefined {
  const ids = new Set(workspace.documents.map((doc) => doc.id));
  if (preferPath) {
    const pathId = window.location.pathname.match(/^\/d\/([^/]+)/)?.[1];
    if (pathId) {
      try { return decodeURIComponent(pathId); }
      catch { return pathId; }
    }
  }
  if (workspace.welcomeId && ids.has(workspace.welcomeId)) return workspace.welcomeId;
  return workspace.documents[0]?.id;
}

function formatMaxUpload(bytes: number): string {
  const binaryMb = bytes / (1024 * 1024);
  if (Math.abs(binaryMb - Math.round(binaryMb)) < 1e-9) return `${Math.round(binaryMb)} MB`;
  const decimalMb = bytes / 1_000_000;
  const roundedDecimal = Math.round(decimalMb * 10) / 10;
  if (Math.abs(decimalMb - roundedDecimal) < 1e-9) return `${roundedDecimal} MB`;
  return `${Math.round(bytes / 1024)} KB`;
}

function isFileTooLarge(error: unknown): boolean {
  if (error instanceof ApiError) return error.code === "file_too_large" || error.status === 413;
  return error instanceof Error && /file_too_large|too large|larger than/i.test(error.message);
}

function uploadErrorMessage(error: unknown, maxUploadBytes: number | null): string {
  if (error instanceof ApiError && error.code === "unsupported_type") return "Choose a valid PNG, JPEG, GIF or WebP cover image.";
  if (isFileTooLarge(error)) {
    if (maxUploadBytes) return `That file is too large. Maximum upload size is ${formatMaxUpload(maxUploadBytes)}.`;
    return error instanceof Error ? error.message : "That file is too large to upload";
  }
  return error instanceof Error ? error.message : "Could not upload that file";
}
