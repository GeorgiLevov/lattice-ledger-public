import { waitForPendingSaves } from "../backgroundSaves";
import type { BackgroundSave, SaveQueue } from "../saveQueue";

type SaveState = "saved" | "saving" | "unsaved" | "error";

export function notebookSaveState(foreground: SaveState, background: readonly Pick<BackgroundSave, "state">[]): SaveState {
  if (background.some((item) => item.state === "failed")) return "error";
  if (foreground === "saved" && background.some((item) => item.state === "saving")) return "saving";
  return foreground;
}

export async function settleNotebookSaves(
  flushForeground: () => Promise<boolean>,
  queue: Pick<SaveQueue, "pending" | "failed" | "subscribe">,
): Promise<boolean> {
  if (!(await flushForeground())) return false;
  await waitForPendingSaves(queue);
  if (queue.failed().length) return false;
  return flushForeground();
}
