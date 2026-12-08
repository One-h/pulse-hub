import { useEffect, useMemo, useState } from 'react';
import {
  computeGraphStepMotionMeta,
  type GraphStepMotionMeta,
} from '../canvas-runtime/artifactGraph';
import type { GraphProjection } from '../generated/protocol';

export interface GraphMotionTrackerState {
  branchId: string | null;
  stepSeq: number;
  currentProjection: GraphProjection | null;
  previousProjection: GraphProjection | null;
  motionEpoch: number;
}

export interface GraphLiveMotionState {
  motionMeta: GraphStepMotionMeta;
  previousProjection: GraphProjection | null;
  motionEpoch: number;
  prefersReducedMotion: boolean;
  motionDisabled: boolean;
  motionActive: boolean;
}

export function queryPrefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function createInitialGraphMotionTracker(
  projection: GraphProjection | null,
): GraphMotionTrackerState {
  return {
    branchId: projection?.branchId ?? null,
    stepSeq: projection?.stepSeq ?? 0,
    currentProjection: projection,
    previousProjection: null,
    motionEpoch: 0,
  };
}

/**
 * Pure state-transition reducer for Living Graph step motion tracking.
 *
 * - Keeps `motionEpoch === 0` on initial static mount or branch switch (immediate 0 FPS idle).
 * - Advances `motionEpoch` whenever `stepSeq` changes on the same branch while motion is enabled,
 *   capturing `previousProjection` so both single-step replay and multi-op live batches animate cleanly.
 * - Resets `motionEpoch` to `0` whenever `motionDisabled` (`windowHidden || prefersReducedMotion`),
 *   so hidden/reduced-motion updates never queue stale animations for later playback.
 */
export function advanceGraphMotionTracker(
  prev: GraphMotionTrackerState,
  projection: GraphProjection | null,
  motionDisabled: boolean,
): GraphMotionTrackerState {
  if (!projection) {
    if (
      prev.branchId === null &&
      prev.stepSeq === 0 &&
      prev.currentProjection === null &&
      prev.previousProjection === null &&
      prev.motionEpoch === 0
    ) {
      return prev;
    }
    return createInitialGraphMotionTracker(null);
  }

  const nextBranchId = projection.branchId;
  const nextStepSeq = projection.stepSeq;

  if (motionDisabled) {
    if (
      prev.branchId === nextBranchId &&
      prev.stepSeq === nextStepSeq &&
      prev.currentProjection === projection &&
      prev.previousProjection === null &&
      prev.motionEpoch === 0
    ) {
      return prev;
    }
    return {
      branchId: nextBranchId,
      stepSeq: nextStepSeq,
      currentProjection: projection,
      previousProjection: null,
      motionEpoch: 0,
    };
  }

  // First snapshot hydration
  if (prev.currentProjection === null) {
    return {
      branchId: nextBranchId,
      stepSeq: nextStepSeq,
      currentProjection: projection,
      previousProjection: null,
      motionEpoch: nextStepSeq === 1 ? 1 : 0,
    };
  }

  // Branch changed -> reset motion cleanly without fake cross-branch diffs
  if (prev.branchId !== nextBranchId) {
    return {
      branchId: nextBranchId,
      stepSeq: nextStepSeq,
      currentProjection: projection,
      previousProjection: null,
      motionEpoch: 0,
    };
  }

  // Step changed on same branch (live incremental patch OR replay play/step/scrub)
  if (prev.stepSeq !== nextStepSeq) {
    return {
      branchId: nextBranchId,
      stepSeq: nextStepSeq,
      currentProjection: projection,
      previousProjection: prev.currentProjection,
      motionEpoch: prev.motionEpoch + 1,
    };
  }

  // Same branch & same step (e.g., hover/select/pan/direction toggle): preserve motion epoch
  if (prev.currentProjection === projection) {
    return prev;
  }

  return {
    ...prev,
    currentProjection: projection,
  };
}

/**
 * Subscribe to `prefers-reduced-motion: reduce`, enforce `windowHidden` power gating,
 * and track step-to-step Living Graph motion state with zero `requestAnimationFrame` loops.
 */
export function useGraphLiveMotion(
  projection: GraphProjection | null,
  windowHidden: boolean,
): GraphLiveMotionState {
  const [prefersReducedMotion, setPrefersReducedMotion] = useState<boolean>(() =>
    queryPrefersReducedMotion(),
  );

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return;
    }
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const sync = () => setPrefersReducedMotion(mq.matches);
    sync();
    if (typeof mq.addEventListener === 'function') {
      mq.addEventListener('change', sync);
      return () => mq.removeEventListener('change', sync);
    }
    if (typeof mq.addListener === 'function') {
      mq.addListener(sync);
      return () => mq.removeListener(sync);
    }
    return undefined;
  }, []);

  const motionDisabled = windowHidden || prefersReducedMotion;

  const [tracker, setTracker] = useState<GraphMotionTrackerState>(() =>
    createInitialGraphMotionTracker(projection),
  );

  const effectiveTracker = advanceGraphMotionTracker(tracker, projection, motionDisabled);
  if (effectiveTracker !== tracker) {
    setTracker(effectiveTracker);
  }

  const motionMeta = useMemo(
    () => computeGraphStepMotionMeta(projection, effectiveTracker.previousProjection),
    [projection, effectiveTracker.previousProjection],
  );

  const motionActive = !motionDisabled && effectiveTracker.motionEpoch > 0;

  return {
    motionMeta,
    previousProjection: effectiveTracker.previousProjection,
    motionEpoch: effectiveTracker.motionEpoch,
    prefersReducedMotion,
    motionDisabled,
    motionActive,
  };
}
