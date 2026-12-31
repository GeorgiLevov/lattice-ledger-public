import { useEffect, useState } from "react";
import { createPhaseTimer, type LoadPhase } from "./phase";

export function useDelayedPhase(active: boolean): LoadPhase {
  const [phase, setPhase] = useState<LoadPhase>(active ? "quiet" : "idle");

  useEffect(() => {
    if (!active) {
      setPhase("idle");
      return;
    }
    const timer = createPhaseTimer(setPhase);
    timer.start();
    return () => timer.stop();
  }, [active]);

  if (!active) return "idle";
  return phase === "idle" ? "quiet" : phase;
}
