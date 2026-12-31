export type LoadPhase = "idle" | "quiet" | "skeleton" | "slow";

export const SKELETON_MS = 120;
export const SLOW_MS = 900;

export function phaseAt(elapsedMs: number, active: boolean): LoadPhase {
  if (!active) return "idle";
  if (elapsedMs < SKELETON_MS) return "quiet";
  if (elapsedMs < SLOW_MS) return "skeleton";
  return "slow";
}

export function createPhaseTimer(
  onPhase: (phase: LoadPhase) => void,
  schedule: typeof setTimeout = setTimeout,
  cancel: typeof clearTimeout = clearTimeout,
) {
  let skeletonId: ReturnType<typeof setTimeout> | undefined;
  let slowId: ReturnType<typeof setTimeout> | undefined;

  const stop = () => {
    if (skeletonId !== undefined) cancel(skeletonId);
    if (slowId !== undefined) cancel(slowId);
    skeletonId = undefined;
    slowId = undefined;
  };

  const start = () => {
    stop();
    onPhase("quiet");
    skeletonId = schedule(() => {
      skeletonId = undefined;
      onPhase("skeleton");
    }, SKELETON_MS);
    slowId = schedule(() => {
      slowId = undefined;
      onPhase("slow");
    }, SLOW_MS);
  };

  return { start, stop };
}
