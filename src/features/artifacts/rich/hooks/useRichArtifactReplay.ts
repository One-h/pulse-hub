import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  fetchRichArtifactHistoryMeta,
  fetchRichArtifactStepSnapshot,
} from '../model/richHistory';
import {
  createRichReplayControllerState,
  cycleRichReplaySpeed,
  getActiveRichReplayStep,
  getRichReplayIntervalMs,
  isRichReplayHistorical,
  jumpRichReplayToLatest,
  pauseRichReplay,
  reconcileRichReplayMeta,
  scrubRichReplayToIndex,
  stepRichReplayNext,
  stepRichReplayPrev,
  tickRichReplayPlayback,
  toggleRichReplayPlay,
  type RichReplayControllerState,
  type RichReplaySpeed,
} from '../model/richReplay';
import type { SchemaCard } from '@features/widgets';

type RichReplayMotionSignal = NonNullable<React.ComponentProps<typeof SchemaCard>['replayMotion']>;
import type { RichArtifactHistoryMeta, RichArtifactStepSnapshot, RichStepMeta } from '@contracts';
import { queryPrefersReducedMotion } from '../../graph/hooks/useGraphLiveMotion';

export interface UseRichArtifactReplayParams {
  artifactId: string;
  artifactVersion: number;
  widgetState: Record<string, unknown>;
  windowHidden: boolean;
  /** Optional external refresh signal (e.g. `stepSeq` or `updatedAt`). */
  refreshKey?: string | number | null;
}

export interface UseRichArtifactReplayResult {
  totalSteps: number;
  steps: RichStepMeta[];
  activeStep: RichStepMeta | null;
  /** 1-based display step index (`1..totalSteps`). */
  currentStepNumber: number;
  isHistorical: boolean;
  isPlaying: boolean;
  speed: RichReplaySpeed;
  motionDisabled: boolean;
  displayedState: Record<string, unknown>;
  replayMotion: RichReplayMotionSignal | null;
  togglePlay: () => void;
  pause: () => void;
  stepPrev: () => void;
  stepNext: () => void;
  scrubToStepNumber: (stepNumber: number) => void;
  jumpToLatest: () => void;
  cycleSpeed: () => void;
  loadAllStepSnapshots: () => Promise<RichArtifactStepSnapshot[]>;
}

export function useRichArtifactReplay({
  artifactId,
  artifactVersion,
  widgetState,
  windowHidden,
  refreshKey = null,
}: UseRichArtifactReplayParams): UseRichArtifactReplayResult {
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

  const [controller, setController] = useState<RichReplayControllerState>(() =>
    createRichReplayControllerState(artifactId, null),
  );
  const controllerRef = useRef(controller);
  controllerRef.current = controller;

  const snapshotCacheRef = useRef<Map<number, RichArtifactStepSnapshot>>(new Map());
  const [cacheVersion, setCacheVersion] = useState(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Reset cache & controller when artifactId changes
  useEffect(() => {
    snapshotCacheRef.current.clear();
    setController(createRichReplayControllerState(artifactId, null));
    setCacheVersion((v) => v + 1);
  }, [artifactId]);

  // Fetch lightweight step metadata whenever artifactId / version / widgetState updates
  useEffect(() => {
    let cancelled = false;
    void fetchRichArtifactHistoryMeta(artifactId).then((meta: RichArtifactHistoryMeta | null) => {
      if (cancelled || !mountedRef.current) return;
      const steps = meta?.steps ?? [];
      if (meta && steps.length > 0) {
        const latest = steps[steps.length - 1];
        // Cache latest step using live widgetState if we don't have it yet
        if (!snapshotCacheRef.current.has(latest.seq)) {
          snapshotCacheRef.current.set(latest.seq, {
            artifactId: meta.artifactId,
            widgetId: meta.widgetId,
            seq: latest.seq,
            ts: latest.ts,
            note: latest.note ?? null,
            addedBlockIds: latest.addedBlockIds,
            addedShapeIds: latest.addedShapeIds,
            state: widgetState,
          });
        }
      }
      setController((prev) => reconcileRichReplayMeta(prev, meta, motionDisabled));
    });
    return () => {
      cancelled = true;
    };
  }, [artifactId, artifactVersion, refreshKey, widgetState, motionDisabled]);

  // Enforce 0 FPS idle when window hides or reduced motion activates
  useEffect(() => {
    if (motionDisabled) {
      setController((prev) => pauseRichReplay(prev));
    }
  }, [motionDisabled]);

  const activeStep = getActiveRichReplayStep(controller);
  const activeSeq = activeStep?.seq ?? null;
  const isHistorical = isRichReplayHistorical(controller);

  // Ensure active historical step snapshot is fetched & cached
  useEffect(() => {
    if (activeSeq === null || !isHistorical) return;
    if (snapshotCacheRef.current.has(activeSeq)) return;

    let cancelled = false;
    void fetchRichArtifactStepSnapshot(artifactId, activeSeq).then((snap) => {
      if (cancelled || !mountedRef.current || !snap) return;
      snapshotCacheRef.current.set(activeSeq, snap);
      setCacheVersion((v) => v + 1);
    });
    return () => {
      cancelled = true;
    };
  }, [artifactId, activeSeq, isHistorical]);

  // Prefetch remaining steps once playback starts so step transitions are synchronous
  useEffect(() => {
    if (!controller.isPlaying || motionDisabled || controller.steps.length <= 1) {
      return;
    }
    let cancelled = false;
    const missing = controller.steps.filter((s) => !snapshotCacheRef.current.has(s.seq));
    if (missing.length > 0) {
      void Promise.all(
        missing.map(async (step) => {
          const snap = await fetchRichArtifactStepSnapshot(artifactId, step.seq);
          if (!cancelled && mountedRef.current && snap) {
            snapshotCacheRef.current.set(step.seq, snap);
          }
        }),
      ).then(() => {
        if (!cancelled && mountedRef.current) {
          setCacheVersion((v) => v + 1);
        }
      });
    }
    return () => {
      cancelled = true;
    };
  }, [artifactId, controller.isPlaying, controller.steps, motionDisabled]);

  // Deterministic step-interval timer ONLY while actively playing (zero rAF, 0 FPS when paused)
  useEffect(() => {
    if (!controller.isPlaying || motionDisabled || controller.totalSteps <= 1) {
      return;
    }
    const timer = window.setInterval(() => {
      setController((prev) => tickRichReplayPlayback(prev, motionDisabled));
    }, getRichReplayIntervalMs(controller.speed));
    return () => window.clearInterval(timer);
  }, [controller.isPlaying, controller.speed, controller.totalSteps, motionDisabled]);

  // Resolve displayed state synchronously when cached or pinned to latest
  const cachedSnap =
    activeSeq !== null && cacheVersion >= 0
      ? snapshotCacheRef.current.get(activeSeq) ?? null
      : null;

  const rawCachedState = cachedSnap?.state;
  const cachedStateObj =
    rawCachedState && typeof rawCachedState === 'object' && !Array.isArray(rawCachedState)
      ? (rawCachedState as Record<string, unknown>)
      : null;
  const displayedState =
    !isHistorical || controller.pinnedToLatest ? widgetState : cachedStateObj ?? widgetState;

  const snapshotMatchesActiveStep =
    !isHistorical || controller.pinnedToLatest || cachedSnap?.seq === activeSeq;

  const replayMotion = useMemo<RichReplayMotionSignal | null>(() => {
    if (controller.totalSteps < 2 || !snapshotMatchesActiveStep) {
      return null;
    }
    return {
      epoch: controller.motionEpoch,
      animateForward: !motionDisabled && controller.animateForward,
      stepSeq: activeSeq ?? undefined,
      addedBlockIds: new Set(controller.activeAddedBlockIds),
      addedShapeIds: new Set(controller.activeAddedShapeIds),
    };
  }, [
    controller.totalSteps,
    controller.motionEpoch,
    controller.animateForward,
    controller.activeAddedBlockIds,
    controller.activeAddedShapeIds,
    activeSeq,
    motionDisabled,
    snapshotMatchesActiveStep,
  ]);

  const togglePlay = useCallback(() => {
    setController((prev) => toggleRichReplayPlay(prev, motionDisabled));
  }, [motionDisabled]);

  const pause = useCallback(() => {
    setController((prev) => pauseRichReplay(prev));
  }, []);

  const stepPrev = useCallback(() => {
    setController((prev) => stepRichReplayPrev(prev, motionDisabled));
  }, [motionDisabled]);

  const stepNext = useCallback(() => {
    setController((prev) => stepRichReplayNext(prev, motionDisabled));
  }, [motionDisabled]);

  const scrubToStepNumber = useCallback(
    (stepNumber: number) => {
      setController((prev) => scrubRichReplayToIndex(prev, stepNumber - 1, motionDisabled));
    },
    [motionDisabled],
  );

  const jumpToLatest = useCallback(() => {
    setController((prev) => jumpRichReplayToLatest(prev, motionDisabled));
  }, [motionDisabled]);

  const cycleSpeed = useCallback(() => {
    setController((prev) => cycleRichReplaySpeed(prev));
  }, []);

  const loadAllStepSnapshots = useCallback(async (): Promise<RichArtifactStepSnapshot[]> => {
    const meta = await fetchRichArtifactHistoryMeta(artifactId);
    const steps = meta?.steps ?? controllerRef.current.steps;
    if (!steps || steps.length === 0) {
      return [];
    }
    const results = await Promise.all(
      steps.map(async (step) => {
        const cached = snapshotCacheRef.current.get(step.seq);
        if (cached) return cached;
        const fetched = await fetchRichArtifactStepSnapshot(artifactId, step.seq);
        if (fetched) {
          snapshotCacheRef.current.set(step.seq, fetched);
          return fetched;
        }
        return null;
      }),
    );
    return results.filter((item): item is RichArtifactStepSnapshot => item !== null);
  }, [artifactId]);

  const currentStepNumber =
    controller.totalSteps > 0 ? Math.max(1, controller.activeIndex + 1) : 0;

  return {
    totalSteps: controller.totalSteps,
    steps: controller.steps,
    activeStep,
    currentStepNumber,
    isHistorical,
    isPlaying: controller.isPlaying,
    speed: controller.speed,
    motionDisabled,
    displayedState,
    replayMotion,
    togglePlay,
    pause,
    stepPrev,
    stepNext,
    scrubToStepNumber,
    jumpToLatest,
    cycleSpeed,
    loadAllStepSnapshots,
  };
}
