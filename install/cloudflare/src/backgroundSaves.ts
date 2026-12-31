import { ApiError } from "./api";
import { commitOpenLinkForms } from "./linkForms";
import type { ClassifyResult } from "./saveQueue";

export function classifySaveError(error: unknown): ClassifyResult {
  if (error instanceof ApiError) {
    if (error.status === 401) return { kind: "auth", message: error.message || "Sign in to save your draft." };
    if (error.status === 409) {
      return { kind: "conflict", message: "This page changed elsewhere. Review your draft before continuing." };
    }
    if (error.status === 413 || error.status === 400) {
      return { kind: "tooLarge", message: error.message || "This page is too large to save." };
    }
    if (error.status === 404) return { kind: "missing", message: error.message || "This page is no longer available." };
    if (error.status >= 500) return { kind: "server", message: error.message || "Could not save this page" };
  }
  return { kind: "ambiguous", message: error instanceof Error ? error.message : "Save did not complete" };
}

export function failurePause(kind: string): "conflict" | "auth" | "offline" {
  if (kind === "auth") return "auth";
  if (kind === "conflict" || kind === "missing") return "conflict";
  return "offline";
}

export function saveNoticeMessage(item: {
  title: string;
  state?: string;
  storageError?: boolean;
  failure?: { kind: string };
}): string {
  const title = item.title.trim() || "Untitled";
  if (item.storageError) return `Could not keep a local copy of ${title}.`;
  if (item.title.length > 500) return `Shorten the title of ${title} to save it.`;
  if (item.state && item.state !== "failed") return `Saving ${title} in the background.`;
  switch (item.failure?.kind) {
    case "auth":
      return `Sign in to save ${title}.`;
    case "conflict":
      return `${title} changed elsewhere.`;
    case "tooLarge":
      return `${title} is too large to save.`;
    case "missing":
      return `${title} is no longer available.`;
    case "network":
    case "ambiguous":
      return `Could not save ${title}. Check your connection.`;
    default:
      return `Could not save ${title}.`;
  }
}

export function draftNoticeMessage(title: string): string {
  return `Unsaved edits on ${title.trim() || "Untitled"} are still on this device.`;
}

export function settleOutgoingEditor() {
  commitOpenLinkForms();
}

export function setEditorFrozen(frozen: boolean) {
  const root = window.document;
  const shell = root.querySelector<HTMLElement>(".editor-shell");
  const title = root.querySelector<HTMLInputElement>(".title-input");
  const editor = root.querySelector<HTMLElement>(".bn-editor");
  if (shell) {
    if (frozen) shell.setAttribute("inert", "");
    else shell.removeAttribute("inert");
  }
  if (editor) editor.contentEditable = frozen ? "false" : "true";
  if (title) title.readOnly = frozen;
}

export function waitForPendingSaves(queue: {
  pending(): readonly unknown[];
  subscribe(listener: () => void): () => void;
}): Promise<void> {
  if (!queue.pending().length) return Promise.resolve();
  return new Promise((resolve) => {
    const stop = queue.subscribe(() => {
      if (queue.pending().length) return;
      stop();
      resolve();
    });
  });
}

export function switchKeysGoNowhere(event: Event) {
  const target = event.target;
  if (target instanceof Element && target.closest(".sidebar, .background-save-notice, .switch-failure, .modal, [role=dialog]")) {
    return;
  }
  event.preventDefault();
  event.stopPropagation();
}
