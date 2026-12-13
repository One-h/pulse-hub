import type { RichArtifactHistoryMeta, RichStepMeta } from '@contracts';

export type RichReplaySpeed = 1 | 1.5 | 2;

export const RICH_REPLAY_INTERVAL_MS: Record<RichReplaySpeed, number> = {
  1: 1100,
  1.5: 730,
  2: 550,
};

export interface RichReplayControllerState {
  artifactId: string;
  totalSteps: number;
  steps: RichStepMeta[];
  /** 0-based index into `steps` (`-1` when `steps` is empty). */
  activeIndex: number;
  /** True when pinned to the latest live step (`activeIndex === steps.length - 1`). */
  pinnedToLatest: boolean;
  isPlaying: boolean;
  speed: RichReplaySpeed;
  /** Monotonic counter incremented ONLY on forward step transitions with motion enabled. */
  motionEpoch: number;
  animateForward: boolean;
  activeAddedBlockIds: string[];
  activeAddedShapeIds: string[];
}

export function getRichReplayIntervalMs(speed: RichReplaySpeed): number {
  return RICH_REPLAY_INTERVAL_MS[speed];
}

export function nextRichReplaySpeed(current: RichReplaySpeed): RichReplaySpeed {
  if (current === 1) return 1.5;
  if (current === 1.5) return 2;
  return 1;
}

export function createRichReplayControllerState(
  artifactId: string,
  meta?: RichArtifactHistoryMeta | null,
): RichReplayControllerState {
  const steps = meta?.steps ? meta.steps.slice() : [];
  const totalSteps = steps.length;
  return {
    artifactId,
    totalSteps,
    steps,
    activeIndex: totalSteps > 0 ? totalSteps - 1 : -1,
    pinnedToLatest: true,
    isPlaying: false,
    speed: 1,
    motionEpoch: 0,
    animateForward: false,
    activeAddedBlockIds: [],
    activeAddedShapeIds: [],
  };
}

export function getActiveRichReplayStep(
  state: RichReplayControllerState,
): RichStepMeta | null {
  if (state.activeIndex < 0 || state.activeIndex >= state.steps.length) {
    return null;
  }
  return state.steps[state.activeIndex] ?? null;
}

export function isRichReplayHistorical(state: RichReplayControllerState): boolean {
  return state.totalSteps > 1 && !state.pinnedToLatest && state.activeIndex < state.totalSteps - 1;
}

function transitionToIndex(
  prev: RichReplayControllerState,
  targetIndex: number,
  options: {
    motionDisabled: boolean;
    keepPlaying?: boolean;
    forceForwardAnimation?: boolean;
  },
): RichReplayControllerState {
  if (prev.steps.length === 0) {
    return {
      ...prev,
      activeIndex: -1,
      pinnedToLatest: true,
      isPlaying: false,
      animateForward: false,
      activeAddedBlockIds: [],
      activeAddedShapeIds: [],
    };
  }

  const maxIdx = prev.steps.length - 1;
  const clampedIdx = Math.max(0, Math.min(maxIdx, targetIndex));
  const step = prev.steps[clampedIdx];
  const isForward =
    !options.motionDisabled &&
    (options.forceForwardAnimation === true || clampedIdx > prev.activeIndex);
  const pinnedToLatest = clampedIdx >= maxIdx;

  return {
    ...prev,
    activeIndex: clampedIdx,
    pinnedToLatest,
    isPlaying: options.keepPlaying === true && !options.motionDisabled && !pinnedToLatest,
    motionEpoch: isForward ? prev.motionEpoch + 1 : prev.motionEpoch,
    animateForward: isForward,
    activeAddedBlockIds: isForward ? (step.addedBlockIds ?? []).slice() : [],
    activeAddedShapeIds: isForward ? (step.addedShapeIds ?? []).slice() : [],
  };
}

/**
 * Reconcile newly fetched `RichArtifactHistoryMeta` with current controller state:
 * - Preserves historical scrubbing position if user is inspecting an earlier step.
 * - Seamlessly advances to the new latest step (with single-shot forward motion if `latestSeq` grew)
 *   when `pinnedToLatest` is true.
 * - Immediately enforces 0 FPS idle when `motionDisabled` is true.
 */
export function reconcileRichReplayMeta(
  prev: RichReplayControllerState,
  nextMeta: RichArtifactHistoryMeta | null,
  motionDisabled: boolean,
): RichReplayControllerState {
  const nextSteps = nextMeta?.steps ? nextMeta.steps.slice() : [];
  const nextTotal = nextSteps.length;

  if (nextMeta && nextMeta.artifactId !== prev.artifactId) {
    return createRichReplayControllerState(nextMeta.artifactId, nextMeta);
  }

  if (nextTotal === 0) {
    if (prev.totalSteps === 0 && !prev.isPlaying && !prev.animateForward) {
      return prev;
    }
    return {
      ...prev,
      totalSteps: 0,
      steps: [],
      activeIndex: -1,
      pinnedToLatest: true,
      isPlaying: false,
      animateForward: false,
      activeAddedBlockIds: [],
      activeAddedShapeIds: [],
    };
  }

  const prevLatestSeq = prev.steps[prev.steps.length - 1]?.seq ?? 0;
  const nextLatestSeq = nextSteps[nextTotal - 1]?.seq ?? 0;
  const hasNewStep = prev.totalSteps > 0 && nextLatestSeq > prevLatestSeq;

  if (prev.pinnedToLatest || prev.activeIndex < 0) {
    const latestStep = nextSteps[nextTotal - 1];
    const shouldAnimate = hasNewStep && !motionDisabled;
    return {
      ...prev,
      totalSteps: nextTotal,
      steps: nextSteps,
      activeIndex: nextTotal - 1,
      pinnedToLatest: true,
      isPlaying: false,
      motionEpoch: shouldAnimate ? prev.motionEpoch + 1 : prev.motionEpoch,
      animateForward: shouldAnimate,
      activeAddedBlockIds: shouldAnimate ? (latestStep.addedBlockIds ?? []).slice() : [],
      activeAddedShapeIds: shouldAnimate ? (latestStep.addedShapeIds ?? []).slice() : [],
    };
  }

  // Keep user anchored on the same step `seq` if still present after pruning
  const prevTargetSeq = prev.steps[prev.activeIndex]?.seq ?? nextLatestSeq;
  let nextIndex = nextSteps.findIndex((s) => s.seq >= prevTargetSeq);
  if (nextIndex < 0) {
    nextIndex = nextTotal - 1;
  }
  const pinnedToLatest = nextIndex >= nextTotal - 1;

  return {
    ...prev,
    totalSteps: nextTotal,
    steps: nextSteps,
    activeIndex: nextIndex,
    pinnedToLatest,
    isPlaying: motionDisabled || pinnedToLatest ? false : prev.isPlaying,
    animateForward: motionDisabled ? false : prev.animateForward,
  };
}

export function toggleRichReplayPlay(
  prev: RichReplayControllerState,
  motionDisabled: boolean,
): RichReplayControllerState {
  if (motionDisabled || prev.totalSteps <= 1) {
    return prev.isPlaying ? { ...prev, isPlaying: false, animateForward: false } : prev;
  }
  if (prev.isPlaying) {
    return {
      ...prev,
      isPlaying: false,
      animateForward: false,
      activeAddedBlockIds: [],
      activeAddedShapeIds: [],
    };
  }

  // If already at the final step, rewind to Step 1 and start playing forward
  if (prev.pinnedToLatest || prev.activeIndex >= prev.totalSteps - 1) {
    return {
      ...transitionToIndex(prev, 0, {
        motionDisabled,
        keepPlaying: true,
        forceForwardAnimation: true,
      }),
      isPlaying: true,
    };
  }

  // Advance immediately one step or start interval from current step
  return {
    ...prev,
    isPlaying: true,
  };
}

export function pauseRichReplay(prev: RichReplayControllerState): RichReplayControllerState {
  if (!prev.isPlaying && !prev.animateForward) return prev;
  return {
    ...prev,
    isPlaying: false,
    animateForward: false,
    activeAddedBlockIds: [],
    activeAddedShapeIds: [],
  };
}

export function stepRichReplayPrev(
  prev: RichReplayControllerState,
  motionDisabled: boolean,
): RichReplayControllerState {
  if (prev.totalSteps <= 1) return prev;
  const cur = prev.activeIndex < 0 ? prev.totalSteps - 1 : prev.activeIndex;
  return transitionToIndex(prev, cur - 1, {
    motionDisabled,
    keepPlaying: false,
  });
}

export function stepRichReplayNext(
  prev: RichReplayControllerState,
  motionDisabled: boolean,
): RichReplayControllerState {
  if (prev.totalSteps <= 1) return prev;
  const cur = prev.activeIndex < 0 ? prev.totalSteps - 1 : prev.activeIndex;
  return transitionToIndex(prev, cur + 1, {
    motionDisabled,
    keepPlaying: false,
  });
}

export function scrubRichReplayToIndex(
  prev: RichReplayControllerState,
  targetIndex: number,
  motionDisabled: boolean,
): RichReplayControllerState {
  if (prev.totalSteps === 0) return prev;
  return transitionToIndex(prev, targetIndex, {
    motionDisabled,
    keepPlaying: false,
  });
}

export function scrubRichReplayToSeq(
  prev: RichReplayControllerState,
  targetSeq: number,
  motionDisabled: boolean,
): RichReplayControllerState {
  if (prev.totalSteps === 0) return prev;
  const idx = prev.steps.findIndex((s) => s.seq >= targetSeq);
  const resolvedIdx = idx >= 0 ? idx : prev.totalSteps - 1;
  return scrubRichReplayToIndex(prev, resolvedIdx, motionDisabled);
}

export function jumpRichReplayToLatest(
  prev: RichReplayControllerState,
  motionDisabled: boolean,
): RichReplayControllerState {
  if (prev.totalSteps === 0) return prev;
  return transitionToIndex(prev, prev.totalSteps - 1, {
    motionDisabled,
    keepPlaying: false,
  });
}

export function cycleRichReplaySpeed(
  prev: RichReplayControllerState,
): RichReplayControllerState {
  return {
    ...prev,
    speed: nextRichReplaySpeed(prev.speed),
  };
}

/**
 * Advance playback by 1 step. Automatically stops (`isPlaying = false`) and pins to latest
 * when reaching the final step so idle state returns to strict 0 FPS.
 */
export function tickRichReplayPlayback(
  prev: RichReplayControllerState,
  motionDisabled: boolean,
): RichReplayControllerState {
  if (!prev.isPlaying || motionDisabled || prev.totalSteps <= 1) {
    return prev.isPlaying ? { ...prev, isPlaying: false, animateForward: false } : prev;
  }
  const nextIdx = prev.activeIndex + 1;
  if (nextIdx >= prev.totalSteps - 1) {
    return transitionToIndex(prev, prev.totalSteps - 1, {
      motionDisabled,
      keepPlaying: false,
    });
  }
  return transitionToIndex(prev, nextIdx, {
    motionDisabled,
    keepPlaying: true,
  });
}
