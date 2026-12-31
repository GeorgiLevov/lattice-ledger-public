export type SaveBadgeState = "saved" | "saving" | "unsaved" | "error";

export type SaveInput = {
  pending: boolean;
  inFlight: boolean;
  failed: boolean;
};

export type SaveView = {
  state: SaveBadgeState;
  label: string;
};

export const SAVE_LABEL_MS = 350;

export function presentSave(input: SaveInput, inFlightMs: number): SaveView {
  if (input.failed) return { state: "error", label: "Save failed" };
  if (input.inFlight && inFlightMs >= SAVE_LABEL_MS) return { state: "saving", label: "Saving…" };
  if (input.inFlight || input.pending) return { state: "unsaved", label: "Unsaved" };
  return { state: "saved", label: "Saved" };
}

export function createSaveLabelTimer(
  onSaving: () => void,
  schedule: typeof setTimeout = setTimeout,
  cancel: typeof clearTimeout = clearTimeout,
) {
  let id: ReturnType<typeof setTimeout> | undefined;

  const stop = () => {
    if (id !== undefined) cancel(id);
    id = undefined;
  };

  const start = () => {
    stop();
    id = schedule(() => {
      id = undefined;
      onSaving();
    }, SAVE_LABEL_MS);
  };

  return { start, stop };
}
