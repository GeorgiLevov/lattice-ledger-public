import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import { pathDocumentId } from "./boot";
import { captureAnchor, restoreAnchor } from "./viewport";
import {
  readHistoryState,
  resumeLogoutKey,
  withHistoryVisit,
  writeCachedVisit,
  writeReadingPointer,
  type Anchor,
} from "./resume";

export type RestoreJob = { documentId: string; anchor?: Anchor; token: number };

type Args = {
  userId: string;
  documentId: string | null;
  revision: string;
  editorReady: boolean;
  restore: RestoreJob | null;
  onRestored: () => void;
};

const INTENT_MS = 500;

function scroller() {
  return window.document.querySelector<HTMLElement>(".editor-shell");
}

function pageVisible() {
  return window.document.visibilityState === "visible";
}

export function useResume({ userId, documentId, revision, editorReady, restore, onRestored }: Args) {
  const writesOk = useRef(true);
  const restoring = useRef(false);
  const restoredQuietly = useRef(false);
  const restoredId = useRef<string | null>(null);
  const userActed = useRef(false);
  const missedForeground = useRef(false);
  const interactedAt = useRef(0);
  const intentUntil = useRef(0);
  const pending = useRef(false);
  const snapshot = useRef<Anchor | undefined>(undefined);
  const settle = useRef(0);
  const touchTimer = useRef(0);
  const latest = useRef({ userId, documentId, revision });
  latest.current = { userId, documentId, revision };

  const persist = useCallback((allowHidden = false, recapture = true) => {
    const current = latest.current;
    if (!writesOk.current || !current.userId || !current.documentId || !current.revision) return;
    if (!allowHidden && !pageVisible()) return;
    const pane = scroller();
    const anchor = recapture
      ? (pane ? captureAnchor(pane) ?? undefined : undefined)
      : snapshot.current;
    if (recapture) snapshot.current = anchor;
    if (interactedAt.current > 0 && (allowHidden || pageVisible())) {
      writeReadingPointer(current.userId, {
        documentId: current.documentId,
        revision: current.revision,
        anchor,
        at: interactedAt.current,
      });
    }
    pending.current = false;
    if (pathDocumentId(window.location.pathname) !== current.documentId) return;
    const visit = anchor
      ? { documentId: current.documentId, revision: current.revision, anchor }
      : { documentId: current.documentId, revision: current.revision };
    const state = readHistoryState(window.history.state);
    writeCachedVisit(state.position, visit);
    window.history.replaceState(
      withHistoryVisit({ position: state.position }, visit),
      "",
      window.location.pathname + window.location.search + window.location.hash,
    );
  }, []);

  const captureVisit = useCallback((position: number) => {
    const current = latest.current;
    if (!writesOk.current || !current.userId || !current.documentId || !current.revision) return;
    const pane = scroller();
    const anchor = pane ? captureAnchor(pane) ?? snapshot.current : snapshot.current;
    if (anchor) snapshot.current = anchor;
    const visit = anchor
      ? { documentId: current.documentId, revision: current.revision, anchor }
      : { documentId: current.documentId, revision: current.revision };
    writeCachedVisit(position, visit);
  }, []);

  const noteInteraction = useCallback(() => {
    userActed.current = true;
    interactedAt.current = Date.now();
  }, []);

  const record = useCallback((allowHidden = false) => {
    if (
      restoredQuietly.current &&
      !userActed.current &&
      latest.current.documentId === restoredId.current
    ) {
      restoredQuietly.current = false;
      persist(true);
      return;
    }
    restoredQuietly.current = false;
    if (!allowHidden && !pageVisible()) {
      missedForeground.current = true;
      return;
    }
    missedForeground.current = false;
    noteInteraction();
    persist(allowHidden);
  }, [noteInteraction, persist]);

  const touch = useCallback(() => {
    restoredQuietly.current = false;
    userActed.current = true;
    if (!pageVisible()) {
      missedForeground.current = true;
      return;
    }
    missedForeground.current = false;
    noteInteraction();
    pending.current = true;
    window.clearTimeout(touchTimer.current);
    touchTimer.current = window.setTimeout(() => persist(), 160);
  }, [noteInteraction, persist]);

  const flush = useCallback(() => {
    window.clearTimeout(touchTimer.current);
    window.clearTimeout(settle.current);
    persist(true, pending.current || !snapshot.current);
  }, [persist]);

  const armWrites = useCallback(() => {
    writesOk.current = true;
  }, []);

  const stopWrites = useCallback(() => {
    writesOk.current = false;
  }, []);

  useEffect(() => {
    if (!userId) {
      writesOk.current = false;
      return;
    }
    writesOk.current = true;
    const onStorage = (event: StorageEvent) => {
      if (event.key === resumeLogoutKey(userId)) writesOk.current = false;
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [userId]);

  useLayoutEffect(() => {
    if (!restore || !editorReady || restore.documentId !== documentId) return;
    restoring.current = true;
    let cancelled = false;
    let frames = 0;
    let settleFrames = 0;
    const finish = (fromUser: boolean) => {
      if (cancelled) return;
      cancelled = true;
      restoring.current = false;
      if (fromUser) {
        userActed.current = true;
        noteInteraction();
        persist();
      } else {
        restoredQuietly.current = true;
        restoredId.current = restore.documentId;
        userActed.current = false;
        persist(true);
      }
      onRestored();
    };
    const onUser = () => finish(true);
    window.addEventListener("wheel", onUser, { passive: true });
    window.addEventListener("touchstart", onUser, { passive: true });
    window.addEventListener("pointerdown", onUser);
    window.addEventListener("keydown", onUser);
    const tick = () => {
      if (cancelled) return;
      const pane = scroller();
      const ready = Boolean(pane?.querySelector("[data-id]"));
      if (!pane || !ready) {
        if (frames++ < 40) requestAnimationFrame(tick);
        else finish(false);
        return;
      }
      if (restore.anchor) restoreAnchor(pane, restore.anchor);
      if (settleFrames++ < 10) requestAnimationFrame(tick);
      else finish(false);
    };
    tick();
    return () => {
      cancelled = true;
      restoring.current = false;
      window.removeEventListener("wheel", onUser);
      window.removeEventListener("touchstart", onUser);
      window.removeEventListener("pointerdown", onUser);
      window.removeEventListener("keydown", onUser);
    };
  }, [documentId, editorReady, noteInteraction, onRestored, persist, restore]);

  useEffect(() => {
    if (!editorReady || !documentId) return;
    const pane = scroller();
    if (!pane) return;
    const queue = () => {
      if (restoring.current) return;
      pending.current = true;
      noteInteraction();
      window.clearTimeout(settle.current);
      settle.current = window.setTimeout(() => persist(), 160);
    };
    const noteIntent = (event: Event) => {
      if (event.type === "focusin") {
        const target = event.target;
        if (!(target instanceof Node) || !pane.contains(target)) return;
      }
      intentUntil.current = Date.now() + INTENT_MS;
      if (event.type === "wheel" || event.type === "touchmove" || event.type === "keydown") queue();
    };
    const onScroll = () => {
      if (restoring.current) return;
      if (Date.now() > intentUntil.current) return;
      queue();
    };
    pane.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("wheel", noteIntent, { passive: true, capture: true });
    window.addEventListener("touchmove", noteIntent, { passive: true, capture: true });
    window.addEventListener("pointerdown", noteIntent, { capture: true });
    window.addEventListener("keydown", noteIntent, { capture: true });
    window.addEventListener("focusin", noteIntent);
    return () => {
      window.clearTimeout(settle.current);
      pane.removeEventListener("scroll", onScroll);
      window.removeEventListener("wheel", noteIntent, true);
      window.removeEventListener("touchmove", noteIntent, true);
      window.removeEventListener("pointerdown", noteIntent, true);
      window.removeEventListener("keydown", noteIntent, true);
      window.removeEventListener("focusin", noteIntent);
    };
  }, [documentId, editorReady, noteInteraction, persist]);

  useEffect(() => {
    const onVisibility = () => {
      if (window.document.visibilityState === "hidden") {
        flush();
        return;
      }
      if (missedForeground.current) record();
    };
    window.addEventListener("pagehide", flush);
    window.document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.clearTimeout(touchTimer.current);
      window.removeEventListener("pagehide", flush);
      window.document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [flush, record]);

  return { record, touch, flush, captureVisit, armWrites, stopWrites, restoring };
}
