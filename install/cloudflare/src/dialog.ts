import { useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";

const FOCUSABLE =
  'summary, a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function activeDialog() {
  const dialogs = document.querySelectorAll<HTMLElement>('[role="dialog"][aria-modal="true"]');
  return dialogs.item(dialogs.length - 1);
}

/** Mount in the dialog itself, capturing the opener before React applies autoFocus. */
export function useDialogFocus(close: () => void) {
  const [launcher] = useState(() => document.activeElement);
  const owner = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const dialog = activeDialog();
    owner.current = dialog;
    if (!dialog) return;
    if (!dialog.contains(document.activeElement)) dialog.querySelector<HTMLElement>(FOCUSABLE)?.focus();
    return () => {
      queueMicrotask(() => {
        if (dialog.isConnected || (document.activeElement && document.activeElement !== document.body)) return;
        if (launcher instanceof HTMLElement && launcher.isConnected && launcher !== document.body) {
          launcher.focus({ preventScroll: true });
        }
        if (document.activeElement === document.body) {
          const fallback = activeDialog()?.querySelector<HTMLElement>(FOCUSABLE)
            ?? document.querySelector<HTMLElement>(".sidebar-toggle");
          fallback?.focus();
        }
      });
    };
  }, [launcher]);

  useLayoutEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.defaultPrevented || !owner.current || activeDialog() !== owner.current) return;
      event.preventDefault();
      event.stopPropagation();
      close();
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [close]);
}

export function menuKeyDown(event: ReactKeyboardEvent<HTMLElement>, onClose: () => void) {
  if (event.key === "Escape" || event.key === "Tab") {
    event.preventDefault();
    event.stopPropagation();
    onClose();
    return;
  }
  if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
  const items = [...event.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"], [role="option"]')]
    .filter(item => !item.matches(":disabled, [aria-disabled=true]"));
  if (!items.length) return;
  event.preventDefault();
  event.stopPropagation();
  const index = items.findIndex(item => item === document.activeElement);
  const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 :
    (index + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
  items[next].focus();
  items[next].scrollIntoView({ block: "nearest" });
}

export function trapTabKey(event: { key: string; shiftKey: boolean; preventDefault: () => void }, root: HTMLElement | null) {
  if (event.key !== "Tab" || !root) return;
  const nodes = [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
    (node) => !node.hasAttribute("disabled") && node.tabIndex !== -1 && node.offsetParent !== null,
  );
  if (!nodes.length) {
    event.preventDefault();
    return;
  }
  const first = nodes[0];
  const last = nodes[nodes.length - 1];
  const active = window.document.activeElement;
  if (event.shiftKey && active === first) {
    event.preventDefault();
    last.focus();
    return;
  }
  if (!event.shiftKey && active === last) {
    event.preventDefault();
    first.focus();
  }
}
