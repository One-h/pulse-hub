import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ACP_FOCUS_MIN_LEFT_PX,
  ACP_FOCUS_MIN_RIGHT_PX,
  clampAcpFocusSplitRatio,
  collectLinkedArtifactsForFocus,
  computeAcpFocusSplitRatioFromPointer,
  detectNewLinkedArtifactIds,
  findLinkedArtifactByRef,
  loadAcpFocusSplitOpenPreference,
  loadAcpFocusSplitRatioPreference,
  reconcileSelectedArtifactId,
  resolveAcpFocusLayoutMode,
  saveAcpFocusSplitOpenPreference,
  saveAcpFocusSplitRatioPreference,
  type AcpFocusLayoutMode,
  type AcpFocusNarrowTab,
} from '../model/acpFocusLinkedArtifacts';
import type { WidgetBundleDto } from '../../../../canvas-runtime/canvasSync'; // TODO(#378)

const NEW_ARRIVAL_BADGE_TTL_MS = 6000;
const KEYBOARD_RATIO_STEP = 0.04;

export interface UseAcpFocusLinkedArtifactsParams {
  sessionId: string | null;
  bundles: readonly WidgetBundleDto[];
}

export interface UseAcpFocusLinkedArtifactsResult {
  linkedArtifacts: WidgetBundleDto[];
  hasLinkedArtifacts: boolean;
  layoutMode: AcpFocusLayoutMode;
  splitOpen: boolean;
  isSplitExpanded: boolean;
  narrowActiveTab: AcpFocusNarrowTab;
  selectedWidgetId: string | null;
  selectedBundle: WidgetBundleDto | null;
  newlyDeliveredIds: ReadonlySet<string>;
  splitRatio: number;
  isResizing: boolean;
  workspaceRef: React.RefObject<HTMLDivElement | null>;
  setNarrowActiveTab: (tab: AcpFocusNarrowTab) => void;
  toggleSplitOpen: () => void;
  collapseSplit: () => void;
  openArtifactInPreview: (widgetId: string) => void;
  tryOpenTimelineArtifactInPreview: (
    widgetId: string | null | undefined,
    artifactId?: string | null,
  ) => boolean;
  handleDividerPointerDown: (e: React.PointerEvent<HTMLDivElement>) => void;
  handleDividerKeyDown: (e: React.KeyboardEvent<HTMLDivElement>) => void;
}

function readViewportWidth(): number {
  if (typeof window === 'undefined') return 1440;
  return window.innerWidth || document.documentElement?.clientWidth || 1440;
}

export function useAcpFocusLinkedArtifacts({
  sessionId,
  bundles,
}: UseAcpFocusLinkedArtifactsParams): UseAcpFocusLinkedArtifactsResult {
  const [viewportWidth, setViewportWidth] = useState<number>(readViewportWidth);
  const [splitOpen, setSplitOpen] = useState<boolean>(() => loadAcpFocusSplitOpenPreference());
  const [narrowActiveTab, setNarrowActiveTab] = useState<AcpFocusNarrowTab>('chat');
  const [selectedWidgetId, setSelectedWidgetId] = useState<string | null>(null);
  const [splitRatio, setSplitRatio] = useState<number>(() => loadAcpFocusSplitRatioPreference());
  const [isResizing, setIsResizing] = useState(false);
  const [newlyDeliveredIds, setNewlyDeliveredIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );

  const workspaceRef = useRef<HTMLDivElement | null>(null);
  const splitRatioRef = useRef(splitRatio);
  splitRatioRef.current = splitRatio;

  const knownIdsRef = useRef<Set<string>>(new Set());
  const prevOrderedIdsRef = useRef<string[]>([]);
  const initializedSessionRef = useRef<string | null>(null);
  const prevCountRef = useRef<number>(0);
  const arrivalTimersRef = useRef<Map<string, number>>(new Map());

  const linkedArtifacts = useMemo(() => {
    if (!sessionId) return [];
    return collectLinkedArtifactsForFocus(bundles, sessionId);
  }, [bundles, sessionId]);

  const hasLinkedArtifacts = linkedArtifacts.length > 0;
  const layoutMode: AcpFocusLayoutMode = resolveAcpFocusLayoutMode(viewportWidth);

  // Track viewport width changes for responsive wide split vs. narrow tabs
  useEffect(() => {
    if (!sessionId || typeof window === 'undefined') return;
    const updateWidth = () => {
      const next = readViewportWidth();
      setViewportWidth((prev) => (prev === next ? prev : next));
    };
    updateWidth();
    window.addEventListener('resize', updateWidth);
    return () => window.removeEventListener('resize', updateWidth);
  }, [sessionId]);

  // Clear pending arrival cue timers on unmount
  useEffect(() => {
    const timers = arrivalTimersRef.current;
    return () => {
      for (const timerId of timers.values()) {
        window.clearTimeout(timerId);
      }
      timers.clear();
    };
  }, []);

  const clearArrivalCue = useCallback((widgetId: string) => {
    const existingTimer = arrivalTimersRef.current.get(widgetId);
    if (existingTimer !== undefined) {
      window.clearTimeout(existingTimer);
      arrivalTimersRef.current.delete(widgetId);
    }
    setNewlyDeliveredIds((prev) => {
      if (!prev.has(widgetId)) return prev;
      const next = new Set(prev);
      next.delete(widgetId);
      return next;
    });
  }, []);

  // Reset & reconcile when opening a session or when linked artifacts change
  useEffect(() => {
    if (!sessionId) {
      initializedSessionRef.current = null;
      knownIdsRef.current = new Set();
      prevOrderedIdsRef.current = [];
      prevCountRef.current = 0;
      setSelectedWidgetId(null);
      setNarrowActiveTab('chat');
      setNewlyDeliveredIds(new Set());
      return;
    }

    const nextOrderedIds = linkedArtifacts.map((b) => b.package.manifest.id);
    const currentIds = new Set(nextOrderedIds);

    if (initializedSessionRef.current !== sessionId) {
      initializedSessionRef.current = sessionId;
      knownIdsRef.current = currentIds;
      prevOrderedIdsRef.current = nextOrderedIds;
      prevCountRef.current = linkedArtifacts.length;
      setSplitOpen(loadAcpFocusSplitOpenPreference());
      setNarrowActiveTab('chat');
      setSelectedWidgetId(reconcileSelectedArtifactId(null, linkedArtifacts));
      setNewlyDeliveredIds(new Set());
      return;
    }

    // Detect newly delivered artifacts while modal is open (never steal active selection)
    const arrived = detectNewLinkedArtifactIds(knownIdsRef.current, linkedArtifacts);
    if (arrived.length > 0) {
      setNewlyDeliveredIds((prev) => {
        const next = new Set(prev);
        for (const id of arrived) next.add(id);
        return next;
      });
      if (typeof window !== 'undefined') {
        for (const id of arrived) {
          const oldTimer = arrivalTimersRef.current.get(id);
          if (oldTimer !== undefined) window.clearTimeout(oldTimer);
          const timerId = window.setTimeout(() => {
            arrivalTimersRef.current.delete(id);
            setNewlyDeliveredIds((prev) => {
              if (!prev.has(id)) return prev;
              const next = new Set(prev);
              next.delete(id);
              return next;
            });
          }, NEW_ARRIVAL_BADGE_TTL_MS);
          arrivalTimersRef.current.set(id, timerId);
        }
      }
    }

    // Remove stale arrival cues for archived/deleted artifacts
    setNewlyDeliveredIds((prev) => {
      let changed = false;
      const next = new Set<string>();
      for (const id of prev) {
        if (currentIds.has(id)) {
          next.add(id);
        } else {
          changed = true;
        }
      }
      return changed ? next : prev;
    });

    const prevOrderedIds = prevOrderedIdsRef.current;
    knownIdsRef.current = currentIds;
    prevOrderedIdsRef.current = nextOrderedIds;

    // Reconcile selection (keeps current if still valid, steps to adjacent item if deleted)
    setSelectedWidgetId((prev) =>
      reconcileSelectedArtifactId(prev, linkedArtifacts, prevOrderedIds),
    );

    // Gracefully collapse split if the last remaining linked artifact was archived/deleted
    if (prevCountRef.current > 0 && linkedArtifacts.length === 0) {
      setSplitOpen(false);
      setNarrowActiveTab('chat');
    }
    prevCountRef.current = linkedArtifacts.length;
  }, [linkedArtifacts, sessionId]);

  const effectiveSelectedId = useMemo(
    () =>
      reconcileSelectedArtifactId(
        selectedWidgetId,
        linkedArtifacts,
        prevOrderedIdsRef.current,
      ),
    [linkedArtifacts, selectedWidgetId],
  );

  const selectedBundle = useMemo(() => {
    if (!effectiveSelectedId) return null;
    return linkedArtifacts.find((b) => b.package.manifest.id === effectiveSelectedId) ?? null;
  }, [effectiveSelectedId, linkedArtifacts]);

  const isSplitExpanded = hasLinkedArtifacts && splitOpen && selectedBundle !== null;

  // Keep splitRatio clamped when workspace container resizes in wide split mode
  useEffect(() => {
    if (!isSplitExpanded || layoutMode !== 'split') return;
    const container = workspaceRef.current;
    if (!container) return;

    const clampToContainer = () => {
      const width = container.getBoundingClientRect().width;
      if (width <= 0) return;
      setSplitRatio((prev) => {
        const clamped = clampAcpFocusSplitRatio(prev, width, {
          minLeftPx: ACP_FOCUS_MIN_LEFT_PX,
          minRightPx: ACP_FOCUS_MIN_RIGHT_PX,
        });
        return Math.abs(clamped - prev) > 0.0005 ? clamped : prev;
      });
    };

    clampToContainer();
    if (typeof ResizeObserver === 'function') {
      const observer = new ResizeObserver(clampToContainer);
      observer.observe(container);
      return () => observer.disconnect();
    }
    window.addEventListener('resize', clampToContainer);
    return () => window.removeEventListener('resize', clampToContainer);
  }, [isSplitExpanded, layoutMode]);

  const toggleSplitOpen = useCallback(() => {
    if (!hasLinkedArtifacts) return;
    setSplitOpen((prev) => {
      const next = !prev;
      saveAcpFocusSplitOpenPreference(next);
      if (next) {
        setSelectedWidgetId((cur) => reconcileSelectedArtifactId(cur, linkedArtifacts));
        if (resolveAcpFocusLayoutMode(readViewportWidth()) === 'tabs') {
          setNarrowActiveTab('artifact');
        }
      } else {
        setNarrowActiveTab('chat');
      }
      return next;
    });
  }, [hasLinkedArtifacts, linkedArtifacts]);

  const collapseSplit = useCallback(() => {
    setSplitOpen(false);
    setNarrowActiveTab('chat');
    saveAcpFocusSplitOpenPreference(false);
  }, []);

  const openArtifactInPreview = useCallback(
    (widgetId: string) => {
      if (!linkedArtifacts.some((b) => b.package.manifest.id === widgetId)) return;
      setSelectedWidgetId(widgetId);
      setSplitOpen(true);
      saveAcpFocusSplitOpenPreference(true);
      clearArrivalCue(widgetId);
      if (resolveAcpFocusLayoutMode(readViewportWidth()) === 'tabs') {
        setNarrowActiveTab('artifact');
      }
    },
    [clearArrivalCue, linkedArtifacts],
  );

  const tryOpenTimelineArtifactInPreview = useCallback(
    (widgetId: string | null | undefined, artifactId?: string | null): boolean => {
      const matched = findLinkedArtifactByRef(linkedArtifacts, widgetId, artifactId);
      if (!matched) return false;
      openArtifactInPreview(matched.package.manifest.id);
      return true;
    },
    [linkedArtifacts, openArtifactInPreview],
  );

  const handleDividerPointerDown = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const container = workspaceRef.current;
    if (!container) return;

    e.preventDefault();
    const targetEl = e.currentTarget;
    const pointerId = e.pointerId;
    if (typeof targetEl.setPointerCapture === 'function') {
      try {
        targetEl.setPointerCapture(pointerId);
      } catch {
        // Synthetic pointer events in tests may not have an active pointerId
      }
    }

    setIsResizing(true);

    const updateFromClientX = (clientX: number) => {
      const rect = container.getBoundingClientRect();
      if (rect.width <= 0) return;
      const nextRatio = computeAcpFocusSplitRatioFromPointer(clientX, rect.left, rect.width, {
        minLeftPx: ACP_FOCUS_MIN_LEFT_PX,
        minRightPx: ACP_FOCUS_MIN_RIGHT_PX,
      });
      splitRatioRef.current = nextRatio;
      setSplitRatio(nextRatio);
    };

    const handlePointerMove = (moveEvent: PointerEvent) => {
      updateFromClientX(moveEvent.clientX);
    };

    const finishDrag = () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', finishDrag);
      window.removeEventListener('pointercancel', finishDrag);
      if (typeof targetEl.releasePointerCapture === 'function') {
        try {
          if (targetEl.hasPointerCapture?.(pointerId)) {
            targetEl.releasePointerCapture(pointerId);
          }
        } catch {
          // Ignore release errors
        }
      }
      setIsResizing(false);
      saveAcpFocusSplitRatioPreference(splitRatioRef.current);
    };

    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', finishDrag);
    window.addEventListener('pointercancel', finishDrag);
  }, []);

  const handleDividerKeyDown = useCallback((e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    const container = workspaceRef.current;
    const width = container?.getBoundingClientRect().width ?? 1200;
    e.preventDefault();
    const delta = e.key === 'ArrowLeft' ? -KEYBOARD_RATIO_STEP : KEYBOARD_RATIO_STEP;
    const nextRatio = clampAcpFocusSplitRatio(splitRatioRef.current + delta, width, {
      minLeftPx: ACP_FOCUS_MIN_LEFT_PX,
      minRightPx: ACP_FOCUS_MIN_RIGHT_PX,
    });
    splitRatioRef.current = nextRatio;
    setSplitRatio(nextRatio);
    saveAcpFocusSplitRatioPreference(nextRatio);
  }, []);

  return {
    linkedArtifacts,
    hasLinkedArtifacts,
    layoutMode,
    splitOpen,
    isSplitExpanded,
    narrowActiveTab,
    selectedWidgetId: effectiveSelectedId,
    selectedBundle,
    newlyDeliveredIds,
    splitRatio,
    isResizing,
    workspaceRef,
    setNarrowActiveTab,
    toggleSplitOpen,
    collapseSplit,
    openArtifactInPreview,
    tryOpenTimelineArtifactInPreview,
    handleDividerPointerDown,
    handleDividerKeyDown,
  };
}
