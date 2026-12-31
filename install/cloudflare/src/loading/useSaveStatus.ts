import { useEffect, useState } from "react";
import { createSaveLabelTimer, presentSave, SAVE_LABEL_MS, type SaveInput, type SaveView } from "./save";

export function useSaveStatus(input: SaveInput): SaveView {
  const [showSaving, setShowSaving] = useState(false);

  useEffect(() => {
    if (!input.inFlight) {
      setShowSaving(false);
      return;
    }
    setShowSaving(false);
    const timer = createSaveLabelTimer(() => setShowSaving(true));
    timer.start();
    return () => timer.stop();
  }, [input.inFlight]);

  return presentSave(input, input.inFlight && showSaving ? SAVE_LABEL_MS : 0);
}
