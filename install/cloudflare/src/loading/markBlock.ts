export const BLOCK_MARK_MS = 350;
const MARK_CLASS = "block-mark";

type MarkSession = {
  el: HTMLElement;
  stop: () => void;
};

let current: MarkSession | null = null;

function isTypingKey(event: KeyboardEvent): boolean {
  if (event.ctrlKey || event.metaKey || event.altKey) return false;
  return event.key.length === 1 || event.key === "Backspace" || event.key === "Delete" || event.key === "Enter";
}

export function clearBlockMark(): void {
  current?.stop();
}

export function markBlock(el: HTMLElement, durationMs = BLOCK_MARK_MS, className = MARK_CLASS): () => void {
  current?.stop();

  const doc = el.ownerDocument;
  el.classList.add(className);

  let timer: ReturnType<typeof setTimeout> | undefined;
  const stop = () => {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
    el.classList.remove(className);
    doc.removeEventListener("keydown", onKey, true);
    doc.removeEventListener("beforeinput", onInput, true);
    if (current?.el === el) current = null;
  };

  const onInput = () => stop();
  const onKey = (event: KeyboardEvent) => {
    if (isTypingKey(event)) stop();
  };

  timer = setTimeout(stop, durationMs);
  doc.addEventListener("keydown", onKey, true);
  doc.addEventListener("beforeinput", onInput, true);
  current = { el, stop };
  return stop;
}
