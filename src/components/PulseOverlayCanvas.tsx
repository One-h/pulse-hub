import React, { useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react';
import {
  deriveAcpLineageGraph,
  resolveHighlightedLineage,
} from '../canvas-runtime/acpLineage';
import {
  computeLineageRevealProgress,
  LINEAGE_FLOW_FRAME_INTERVAL_MS,
  LINEAGE_SPAWN_REVEAL_MS,
} from '../canvas-runtime/acpLineageGeometry';
import type { AcpSessionRuntimeState } from '../canvas-runtime/acpSessionTimeline';
import type { PinnedSafeInsets } from '../canvas-runtime/pinnedLayout';
import {
  collectVisibleAcpNodes,
  collectVisibleWidgetNodes,
  derivePulseEdges,
  deriveStaticHoverEdges,
  enqueueBoundedPulses,
  MAX_CONCURRENT_PULSES,
  PULSE_DURATION_MS,
  PulseBurstCoalescer,
  REDUCED_MOTION_PULSE_DURATION_MS,
  renderPulseTopologyCanvas,
  resolvePulseColor,
  type ActivePulseAnimation,
  type LayoutOverride,
  type StaticLineageEdge,
  type VisibleWidgetNode,
} from '../canvas-runtime/pulseTopology';
import { computeCanvasBackingSize, type ViewportState } from '../canvas-runtime/Viewport';
import type {
  AcpSessionCardRecord,
  BusEvent,
  CanvasLayoutItem,
  RenderedBox,
  WidgetBundleDto,
} from '../generated/protocol';
import type { ResizingPreviewState } from '../hooks/useCanvasGestures';
import type { DesignTokens } from '../theme/tokens';
import { useAcpRuntimeStore } from '../state/acpRuntimeStore';
import { usePulseFeedStore, type PulseFeedItem } from '../state/pulseFeedStore';

const LINEAGE_HIGHLIGHT_TRANSITION_MS = 140;
const PENDING_DISPATCH_TTL_MS = 3000;
const MAX_VIEWPORT_TRACK_MS = 600;

export type { PulseFeedItem };

export interface PulseSignal {
  id: number;
  widgetId: string;
  color: string;
  widgetIds?: string[];
}

export interface PulseOverlayCanvasHandle {
  setHoveredWidgetId: (widgetId: string | null) => void;
}

interface FrameScheduleNeed {
  highFreq: boolean;
  runningFlow: boolean;
}

interface PulseOverlayCanvasProps {
  rootRef: React.RefObject<HTMLDivElement | null>;
  cardFrameRefs?: React.RefObject<Map<string, HTMLDivElement>>;
  activeCanvasId: string;
  bundles: WidgetBundleDto[];
  visibleBundles: Array<WidgetBundleDto & { layout: CanvasLayoutItem }>;
  visibleAcpSessions?: AcpSessionCardRecord[];
  acpRuntimeById?: Record<string, AcpSessionRuntimeState>;
  lineageSpawnedAtByKey?: ReadonlyMap<string, number>;
  selectedCardIds?: ReadonlySet<string>;
  viewport: ViewportState;
  viewportAnimating?: boolean;
  viewportSize: { width: number; height: number };
  pinnedSafeInsets?: PinnedSafeInsets;
  tokens: DesignTokens;
  windowHidden: boolean;
  pulseTopologyEnabled: boolean;
  pulseSignal: PulseSignal | null;
  pulseEvents?: readonly PulseFeedItem[];
  dragPreview: { ids: Set<string>; dx: number; dy: number } | null;
  resizingPreview: ResizingPreviewState | null;
  onArrivingWidgetsChange: (next: ReadonlyMap<string, string>) => void;
}

function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState<boolean>(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return false;
    }
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  });

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return;
    }
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onChange = () => setReduced(mq.matches);
    setReduced(mq.matches);
    if (typeof mq.addEventListener === 'function') {
      mq.addEventListener('change', onChange);
      return () => mq.removeEventListener('change', onChange);
    }
    mq.addListener(onChange);
    return () => mq.removeListener(onChange);
  }, []);

  return reduced;
}

export const PulseOverlayCanvas = React.forwardRef<
  PulseOverlayCanvasHandle,
  PulseOverlayCanvasProps
>(
  (
    {
      rootRef,
      cardFrameRefs,
      activeCanvasId,
      bundles,
      visibleBundles,
      visibleAcpSessions = [],
      acpRuntimeById,
      lineageSpawnedAtByKey,
      selectedCardIds,
      viewport,
      viewportAnimating = false,
      viewportSize,
      pinnedSafeInsets,
      tokens,
      windowHidden,
      pulseTopologyEnabled,
      pulseSignal,
      pulseEvents,
      dragPreview,
      resizingPreview,
      onArrivingWidgetsChange,
    },
    ref,
  ) => {
    const bgCanvasRef = useRef<HTMLCanvasElement | null>(null);
    const prefersReducedMotion = usePrefersReducedMotion();
    const acpRuntimeStore = useAcpRuntimeStore();
    const pulseFeedStore = usePulseFeedStore();

    const viewportRef = useRef(viewport);
    viewportRef.current = viewport;
    const viewportAnimatingRef = useRef(viewportAnimating);
    viewportAnimatingRef.current = viewportAnimating;
    const viewportAnimStartedAtRef = useRef<number>(0);
    const viewportSizeRef = useRef(viewportSize);
    viewportSizeRef.current = viewportSize;
    const pinnedSafeInsetsRef = useRef(pinnedSafeInsets);
    pinnedSafeInsetsRef.current = pinnedSafeInsets;
    const activeCanvasIdRef = useRef(activeCanvasId);
    activeCanvasIdRef.current = activeCanvasId;
    const bundlesRef = useRef(bundles);
    bundlesRef.current = bundles;
    const visibleBundlesRef = useRef(visibleBundles);
    visibleBundlesRef.current = visibleBundles;
    const visibleAcpSessionsRef = useRef(visibleAcpSessions);
    visibleAcpSessionsRef.current = visibleAcpSessions;
    const acpRuntimeByIdRef = useRef<Record<string, AcpSessionRuntimeState> | undefined>(
      acpRuntimeById,
    );
    acpRuntimeByIdRef.current = acpRuntimeById;
    const lineageSpawnedAtByKeyRef = useRef<ReadonlyMap<string, number> | undefined>(
      lineageSpawnedAtByKey,
    );
    lineageSpawnedAtByKeyRef.current = lineageSpawnedAtByKey;
    const selectedCardIdsRef = useRef<ReadonlySet<string>>(selectedCardIds ?? new Set());
    selectedCardIdsRef.current = selectedCardIds ?? new Set();
    const tokensRef = useRef(tokens);
    tokensRef.current = tokens;
    const dragPreviewRef = useRef(dragPreview);
    dragPreviewRef.current = dragPreview;
    const resizingPreviewRef = useRef(resizingPreview);
    resizingPreviewRef.current = resizingPreview;
    const windowHiddenRef = useRef(windowHidden);
    windowHiddenRef.current = windowHidden;
    const pulseTopologyEnabledRef = useRef(pulseTopologyEnabled);
    pulseTopologyEnabledRef.current = pulseTopologyEnabled;
    const prefersReducedMotionRef = useRef(prefersReducedMotion);
    prefersReducedMotionRef.current = prefersReducedMotion;

    const arrivingWidgetsRef = useRef<ReadonlyMap<string, string>>(new Map());
    const hoveredWidgetIdRef = useRef<string | null>(null);
    const activePulsesRef = useRef<ActivePulseAnimation[]>([]);
    const pendingDispatchesRef = useRef<Array<{ event: BusEvent; expiresAtMs: number }>>([]);
    const edgeHighlightStateRef = useRef<
      Map<string, { current: number; from: number; target: number; startMs: number }>
    >(new Map());
    const hadLineageEdgesRef = useRef<boolean>(false);
    const pulseCoalescerRef = useRef<PulseBurstCoalescer>(new PulseBurstCoalescer());
    const pulseRafRef = useRef<number>(0);
    const flowThrottleTimerRef = useRef<number | null>(null);
    const reducedMotionClearTimerRef = useRef<number | null>(null);
    const reducedMotionTimersRef = useRef<Map<string, number>>(new Map());
    const reducedMotionArrivingRef = useRef<Map<string, string>>(new Map());
    const pulseAnimIdRef = useRef<number>(0);
    const lastProcessedPulseSeqRef = useRef<number>(0);
    const lastProcessedLegacyPulseIdRef = useRef<number | null>(null);

    const onArrivingWidgetsChangeRef = useRef(onArrivingWidgetsChange);
    onArrivingWidgetsChangeRef.current = onArrivingWidgetsChange;

    const syncArrivingWidgets = useCallback((next: Map<string, string>) => {
      const prev = arrivingWidgetsRef.current;
      if (prev.size === next.size) {
        let identical = true;
        for (const [key, val] of next) {
          if (prev.get(key) !== val) {
            identical = false;
            break;
          }
        }
        if (identical) return;
      }
      arrivingWidgetsRef.current = next;
      onArrivingWidgetsChangeRef.current(next);
    }, []);

    const getVisibleNodesWithOverrides = useCallback((): VisibleWidgetNode[] => {
      const overrides = new Map<string, LayoutOverride>();
      const dp = dragPreviewRef.current;
      if (dp) {
        for (const id of dp.ids) {
          overrides.set(id, { dx: dp.dx, dy: dp.dy });
        }
      }
      const rp = resizingPreviewRef.current;
      if (rp) {
        const prev = overrides.get(rp.id) ?? {};
        overrides.set(rp.id, { ...prev, x: rp.x, y: rp.y, w: rp.w, h: rp.h });
      }
      const pinnedCtx = {
        viewportSize: viewportSizeRef.current,
        insets: pinnedSafeInsetsRef.current,
      };
      return [
        ...collectVisibleWidgetNodes(
          visibleBundlesRef.current,
          activeCanvasIdRef.current,
          overrides.size > 0 ? overrides : undefined,
          pinnedCtx,
        ),
        ...collectVisibleAcpNodes(
          visibleAcpSessionsRef.current,
          activeCanvasIdRef.current,
          overrides.size > 0 ? overrides : undefined,
          pinnedCtx,
        ),
      ];
    }, []);

    const drawTopologyFrame = useCallback(
      (nowMs: number): FrameScheduleNeed => {
        const canvas = bgCanvasRef.current;
        if (!canvas) return { highFreq: false, runningFlow: false };
        const ctx = canvas.getContext('2d');
        if (!ctx) return { highFreq: false, runningFlow: false };

        const rect = canvas.getBoundingClientRect();
        const cssW = rect.width > 0 ? rect.width : window.innerWidth;
        const cssH = rect.height > 0 ? rect.height : window.innerHeight;
        const dpr = window.devicePixelRatio || 1;
        const backing = computeCanvasBackingSize(cssW, cssH, dpr);
        if (canvas.width !== backing.pixelWidth || canvas.height !== backing.pixelHeight) {
          canvas.width = backing.pixelWidth;
          canvas.height = backing.pixelHeight;
        }

        if (windowHiddenRef.current || !pulseTopologyEnabledRef.current) {
          ctx.setTransform(backing.dpr, 0, 0, backing.dpr, 0, 0);
          ctx.clearRect(0, 0, backing.cssWidth, backing.cssHeight);
          syncArrivingWidgets(new Map());
          return { highFreq: false, runningFlow: false };
        }

        const livePulses = activePulsesRef.current.filter(
          (p) => Math.max(0, nowMs - p.startedAtMs) < p.durationMs,
        );
        activePulsesRef.current = livePulses;

        const visibleNodes = getVisibleNodesWithOverrides();
        const hoveredId = hoveredWidgetIdRef.current;
        const hoverEdges =
          hoveredId && !dragPreviewRef.current && !resizingPreviewRef.current
            ? deriveStaticHoverEdges(hoveredId, visibleNodes)
            : [];

        const visibleSessions = visibleAcpSessionsRef.current;
        const sessionById = new Map<string, AcpSessionCardRecord>();
        for (const session of visibleSessions) {
          sessionById.set(session.sessionId, session);
        }
        const runtimeMap = acpRuntimeByIdRef.current ?? acpRuntimeStore?.getSnapshot();
        const spawnedMap = lineageSpawnedAtByKeyRef.current;

        const lineageGraph = deriveAcpLineageGraph(
          visibleSessions,
          activeCanvasIdRef.current,
          visibleBundlesRef.current,
        );
        const focusIds: string[] = [];
        if (hoveredId) {
          focusIds.push(hoveredId);
        }
        for (const selectedId of selectedCardIdsRef.current) {
          if (selectedId !== hoveredId) {
            focusIds.push(selectedId);
          }
        }
        const targetHighlightedEdgeKeys = resolveHighlightedLineage(
          lineageGraph,
          focusIds,
        ).highlightedEdgeKeys;

        const activeEdgeKeys = new Set<string>();
        let hasTransitioningHighlight = false;
        let hasActiveSpawnReveal = false;
        let hasRunningLineageEdge = false;
        const lineageEdges: StaticLineageEdge[] = lineageGraph.edges.map((edge) => {
          activeEdgeKeys.add(edge.key);
          const desired = targetHighlightedEdgeKeys.has(edge.key) ? 1 : 0;
          let entry = edgeHighlightStateRef.current.get(edge.key);
          if (!entry) {
            entry = {
              current: desired,
              from: desired,
              target: desired,
              startMs: nowMs,
            };
            edgeHighlightStateRef.current.set(edge.key, entry);
          } else if (entry.target !== desired) {
            entry.from = entry.current;
            entry.target = desired;
            entry.startMs = nowMs;
          }

          if (prefersReducedMotionRef.current) {
            entry.current = entry.target;
            entry.from = entry.target;
          } else if (Math.abs(entry.current - entry.target) > 0.005) {
            const elapsed = Math.max(0, nowMs - entry.startMs);
            const t = Math.min(1, elapsed / LINEAGE_HIGHLIGHT_TRANSITION_MS);
            const eased = 1 - Math.pow(1 - t, 3);
            entry.current = entry.from + (entry.target - entry.from) * eased;
            if (t >= 1 || Math.abs(entry.current - entry.target) <= 0.005) {
              entry.current = entry.target;
            } else {
              hasTransitioningHighlight = true;
            }
          } else {
            entry.current = entry.target;
          }

          const isArtifactEdge = edge.edgeKind === 'artifact';
          const childStatus = isArtifactEdge
            ? 'done'
            : (runtimeMap?.[edge.childSessionId]?.status ??
              sessionById.get(edge.childSessionId)?.status ??
              'idle');
          if (!isArtifactEdge && childStatus === 'running') {
            hasRunningLineageEdge = true;
          }

          const spawnedAtMs = spawnedMap?.get(edge.key);
          const revealProgress = computeLineageRevealProgress(
            spawnedAtMs,
            nowMs,
            prefersReducedMotionRef.current,
            LINEAGE_SPAWN_REVEAL_MS,
          );
          if (!prefersReducedMotionRef.current && revealProgress < 0.999) {
            hasActiveSpawnReveal = true;
          }

          return {
            key: edge.key,
            parentSessionId: edge.parentSessionId,
            childSessionId: edge.childSessionId,
            edgeKind: edge.edgeKind ?? 'session',
            highlighted: desired > 0.5,
            highlightIntensity: entry.current,
            childStatus,
            spawnedAtMs,
            revealProgress,
          };
        });

        for (const key of edgeHighlightStateRef.current.keys()) {
          if (!activeEdgeKeys.has(key)) {
            edgeHighlightStateRef.current.delete(key);
          }
        }
        hadLineageEdgesRef.current = lineageEdges.length > 0;

        const rootRect = rootRef.current?.getBoundingClientRect();
        const stageOrigin = {
          x: rootRect ? rootRect.left - rect.left : 0,
          y: rootRect ? rootRect.top - rect.top : 0,
        };

        let screenBoxOverrides: Map<string, RenderedBox> | undefined;
        const frameMap = cardFrameRefs?.current;
        if (
          frameMap &&
          frameMap.size > 0 &&
          (livePulses.length > 0 || hoverEdges.length > 0 || lineageEdges.length > 0)
        ) {
          const neededIds = new Set<string>();
          for (const pulse of livePulses) {
            neededIds.add(pulse.targetWidgetId);
            if (pulse.sourceWidgetId) neededIds.add(pulse.sourceWidgetId);
          }
          for (const edge of hoverEdges) {
            neededIds.add(edge.targetWidgetId);
            if (edge.sourceWidgetId) neededIds.add(edge.sourceWidgetId);
          }
          for (const edge of lineageEdges) {
            neededIds.add(edge.parentSessionId);
            neededIds.add(edge.childSessionId);
          }
          for (const id of neededIds) {
            const el = frameMap.get(id);
            if (!el || !el.isConnected) continue;
            const elRect = el.getBoundingClientRect();
            if (elRect.width > 0 && elRect.height > 0) {
              screenBoxOverrides ??= new Map<string, RenderedBox>();
              screenBoxOverrides.set(id, {
                x: elRect.left - rect.left,
                y: elRect.top - rect.top,
                width: elRect.width,
                height: elRect.height,
              });
            }
          }
        }

        const brandEl = document.querySelector('.hud-brand-mark');
        const dockEl = document.querySelector('.hud-dock');
        const brandRect = brandEl?.getBoundingClientRect();
        const dockRect = dockEl?.getBoundingClientRect();
        const hubOrigin = {
          x:
            brandRect && brandRect.width > 0
              ? brandRect.left + brandRect.width / 2 - rect.left
              : dockRect && dockRect.width > 0
                ? dockRect.left + dockRect.width / 2 - rect.left
                : backing.cssWidth / 2,
          y:
            dockRect && dockRect.height > 0
              ? dockRect.bottom - rect.top - 2
              : 44,
        };

        renderPulseTopologyCanvas({
          ctx,
          width: backing.cssWidth,
          height: backing.cssHeight,
          dpr: backing.dpr,
          activePulses: livePulses,
          hoverEdges,
          lineageEdges,
          visibleNodes,
          viewport: viewportRef.current,
          stageOrigin,
          hubOrigin,
          tokens: tokensRef.current,
          nowMs,
          reducedMotion: prefersReducedMotionRef.current,
          screenBoxOverrides,
        });

        if (!prefersReducedMotionRef.current && arrivingWidgetsRef.current.size > 0) {
          syncArrivingWidgets(new Map());
        }

        const trackingViewport =
          lineageEdges.length > 0 &&
          viewportAnimatingRef.current &&
          nowMs - viewportAnimStartedAtRef.current < MAX_VIEWPORT_TRACK_MS;
        return {
          highFreq:
            livePulses.length > 0 ||
            hasTransitioningHighlight ||
            hasActiveSpawnReveal ||
            trackingViewport,
          runningFlow:
            !prefersReducedMotionRef.current &&
            !windowHiddenRef.current &&
            pulseTopologyEnabledRef.current &&
            hasRunningLineageEdge,
        };
      },
      [acpRuntimeStore, cardFrameRefs, getVisibleNodesWithOverrides, rootRef, syncArrivingWidgets],
    );

    const stopPulseAnimations = useCallback(() => {
      if (pulseRafRef.current !== 0) {
        window.cancelAnimationFrame(pulseRafRef.current);
        pulseRafRef.current = 0;
      }
      if (flowThrottleTimerRef.current !== null) {
        window.clearTimeout(flowThrottleTimerRef.current);
        flowThrottleTimerRef.current = null;
      }
      if (reducedMotionClearTimerRef.current !== null) {
        window.clearTimeout(reducedMotionClearTimerRef.current);
        reducedMotionClearTimerRef.current = null;
      }
      for (const timer of reducedMotionTimersRef.current.values()) {
        window.clearTimeout(timer);
      }
      reducedMotionTimersRef.current.clear();
      reducedMotionArrivingRef.current.clear();
      syncArrivingWidgets(new Map());
    }, [syncArrivingWidgets]);

    const scheduleAnimationNeed = useCallback(
      (need: FrameScheduleNeed) => {
        if (windowHiddenRef.current || !pulseTopologyEnabledRef.current) {
          stopPulseAnimations();
          activePulsesRef.current = [];
          drawTopologyFrame(performance.now());
          return;
        }

        if (prefersReducedMotionRef.current) {
          if (pulseRafRef.current !== 0) {
            window.cancelAnimationFrame(pulseRafRef.current);
            pulseRafRef.current = 0;
          }
          if (flowThrottleTimerRef.current !== null) {
            window.clearTimeout(flowThrottleTimerRef.current);
            flowThrottleTimerRef.current = null;
          }
          if (reducedMotionClearTimerRef.current !== null) {
            window.clearTimeout(reducedMotionClearTimerRef.current);
            reducedMotionClearTimerRef.current = null;
          }
          if (need.highFreq) {
            reducedMotionClearTimerRef.current = window.setTimeout(() => {
              reducedMotionClearTimerRef.current = null;
              drawTopologyFrame(performance.now());
            }, REDUCED_MOTION_PULSE_DURATION_MS + 16);
          }
          return;
        }

        if (!need.highFreq && !need.runningFlow) {
          if (flowThrottleTimerRef.current !== null) {
            window.clearTimeout(flowThrottleTimerRef.current);
            flowThrottleTimerRef.current = null;
          }
          if (pulseRafRef.current !== 0) {
            window.cancelAnimationFrame(pulseRafRef.current);
            pulseRafRef.current = 0;
          }
          return;
        }

        const step = (now: number) => {
          pulseRafRef.current = 0;
          if (
            windowHiddenRef.current ||
            !pulseTopologyEnabledRef.current ||
            prefersReducedMotionRef.current
          ) {
            if (flowThrottleTimerRef.current !== null) {
              window.clearTimeout(flowThrottleTimerRef.current);
              flowThrottleTimerRef.current = null;
            }
            drawTopologyFrame(now);
            return;
          }
          const nextNeed = drawTopologyFrame(now);
          if (nextNeed.highFreq) {
            if (flowThrottleTimerRef.current !== null) {
              window.clearTimeout(flowThrottleTimerRef.current);
              flowThrottleTimerRef.current = null;
            }
            pulseRafRef.current = window.requestAnimationFrame(step);
          } else if (nextNeed.runningFlow) {
            if (flowThrottleTimerRef.current === null) {
              flowThrottleTimerRef.current = window.setTimeout(() => {
                flowThrottleTimerRef.current = null;
                if (
                  pulseRafRef.current === 0 &&
                  !windowHiddenRef.current &&
                  pulseTopologyEnabledRef.current &&
                  !prefersReducedMotionRef.current
                ) {
                  pulseRafRef.current = window.requestAnimationFrame(step);
                }
              }, LINEAGE_FLOW_FRAME_INTERVAL_MS);
            }
          }
        };

        if (need.highFreq) {
          if (flowThrottleTimerRef.current !== null) {
            window.clearTimeout(flowThrottleTimerRef.current);
            flowThrottleTimerRef.current = null;
          }
          if (pulseRafRef.current === 0) {
            pulseRafRef.current = window.requestAnimationFrame(step);
          }
        } else if (need.runningFlow && pulseRafRef.current === 0 && flowThrottleTimerRef.current === null) {
          flowThrottleTimerRef.current = window.setTimeout(() => {
            flowThrottleTimerRef.current = null;
            if (
              pulseRafRef.current === 0 &&
              !windowHiddenRef.current &&
              pulseTopologyEnabledRef.current &&
              !prefersReducedMotionRef.current
            ) {
              pulseRafRef.current = window.requestAnimationFrame(step);
            }
          }, LINEAGE_FLOW_FRAME_INTERVAL_MS);
        }
      },
      [drawTopologyFrame, stopPulseAnimations],
    );

    const startPulseLoopIfNeeded = useCallback(() => {
      if (windowHiddenRef.current || !pulseTopologyEnabledRef.current) {
        stopPulseAnimations();
        activePulsesRef.current = [];
        drawTopologyFrame(performance.now());
        return;
      }

      if (prefersReducedMotionRef.current) {
        const need = drawTopologyFrame(performance.now());
        scheduleAnimationNeed(need);
        return;
      }

      scheduleAnimationNeed({ highFreq: true, runningFlow: false });
    }, [drawTopologyFrame, scheduleAnimationNeed, stopPulseAnimations]);

    useImperativeHandle(
      ref,
      () => ({
        setHoveredWidgetId: (widgetId) => {
          if (!pulseTopologyEnabledRef.current || windowHiddenRef.current) return;
          if (widgetId === null) {
            if (hoveredWidgetIdRef.current === null) return;
            hoveredWidgetIdRef.current = null;
          } else {
            if (hoveredWidgetIdRef.current === widgetId) return;
            hoveredWidgetIdRef.current = widgetId;
          }
          if (prefersReducedMotionRef.current) {
            drawTopologyFrame(performance.now());
            return;
          }
          if (pulseRafRef.current === 0) {
            const need = drawTopologyFrame(performance.now());
            scheduleAnimationNeed(need);
          }
        },
      }),
      [drawTopologyFrame, scheduleAnimationNeed],
    );

    // Clear active pulse trails when switching canvases
    useEffect(() => {
      stopPulseAnimations();
      activePulsesRef.current = [];
      pendingDispatchesRef.current = [];
      edgeHighlightStateRef.current.clear();
      hoveredWidgetIdRef.current = null;
      pulseCoalescerRef.current.reset();
      drawTopologyFrame(performance.now());
    }, [activeCanvasId, drawTopologyFrame, stopPulseAnimations]);

    // Clean up active trails/timers if reduced-motion preference toggles mid-session
    useEffect(() => {
      stopPulseAnimations();
      activePulsesRef.current = [];
      drawTopologyFrame(performance.now());
    }, [drawTopologyFrame, prefersReducedMotion, stopPulseAnimations]);

    // Release active pulse timers/RAF on unmount
    useEffect(() => {
      return () => {
        stopPulseAnimations();
      };
    }, [stopPulseAnimations]);

    const triggerPulseCandidates = useCallback(
      (events: readonly BusEvent[], legacySignal: PulseSignal | null) => {
        const nowMs = performance.now();
        const activeCanvas = activeCanvasIdRef.current;
        const visibleNodes = getVisibleNodesWithOverrides();

        const livePending = pendingDispatchesRef.current.filter((item) => item.expiresAtMs > nowMs);
        pendingDispatchesRef.current = [];

        const candidates: BusEvent[] = [];
        for (const pending of livePending) {
          candidates.push(pending.event);
        }
        for (const event of events) {
          candidates.push(event);
        }

        if (candidates.length === 0 && !legacySignal) {
          return;
        }

        const allKnownIds = new Set<string>();
        for (const b of bundlesRef.current) {
          allKnownIds.add(b.package.manifest.id);
        }
        for (const s of visibleAcpSessionsRef.current) {
          allKnownIds.add(s.sessionId);
        }

        const derivedEdges = [];
        for (const event of candidates) {
          const edges = derivePulseEdges(event, visibleNodes, allKnownIds);
          if (edges.length > 0) {
            derivedEdges.push(...edges);
            continue;
          }
          if (event.topic === 'hub.acp.dispatched') {
            const payload =
              event.payload && typeof event.payload === 'object'
                ? (event.payload as Record<string, unknown>)
                : null;
            const targetSessionId =
              payload && typeof payload.targetSessionId === 'string'
                ? payload.targetSessionId.trim()
                : '';
            const payloadCanvasId =
              payload && typeof payload.canvasId === 'string'
                ? payload.canvasId.trim()
                : '';
            if (targetSessionId && (!payloadCanvasId || payloadCanvasId === activeCanvas)) {
              const duplicate = pendingDispatchesRef.current.some(
                (p) =>
                  p.event.ts === event.ts &&
                  (p.event.payload as Record<string, unknown> | undefined)?.targetSessionId ===
                    targetSessionId,
              );
              if (!duplicate) {
                pendingDispatchesRef.current.push({
                  event,
                  expiresAtMs: nowMs + PENDING_DISPATCH_TTL_MS,
                });
              }
            }
          }
        }

        if (legacySignal && visibleNodes.length > 0) {
          const legacyTargets =
            legacySignal.widgetIds && legacySignal.widgetIds.length > 0
              ? legacySignal.widgetIds
              : [legacySignal.widgetId];
          for (const targetId of legacyTargets) {
            if (!visibleNodes.some((n) => n.widgetId === targetId)) continue;
            derivedEdges.push({
              key: `hub-to-widget:hub->${targetId}:legacy`,
              kind: 'hub-to-widget' as const,
              topic: 'system.pulse',
              source: 'legacy:pulse',
              sourceWidgetId: null,
              targetWidgetId: targetId,
              ts: Date.now(),
            });
          }
        }

        const acceptedEdges = pulseCoalescerRef.current.filter(derivedEdges, nowMs);
        if (acceptedEdges.length === 0) {
          return;
        }

        if (prefersReducedMotionRef.current) {
          activePulsesRef.current = [];
          if (pulseRafRef.current !== 0) {
            window.cancelAnimationFrame(pulseRafRef.current);
            pulseRafRef.current = 0;
          }
          for (const edge of acceptedEdges) {
            const color =
              legacySignal && edge.source === 'legacy:pulse'
                ? legacySignal.color
                : resolvePulseColor(edge.topic, tokensRef.current);
            const prevTimer = reducedMotionTimersRef.current.get(edge.targetWidgetId);
            if (prevTimer !== undefined) {
              window.clearTimeout(prevTimer);
            }
            reducedMotionArrivingRef.current.set(edge.targetWidgetId, color);
            const timer = window.setTimeout(() => {
              reducedMotionTimersRef.current.delete(edge.targetWidgetId);
              reducedMotionArrivingRef.current.delete(edge.targetWidgetId);
              syncArrivingWidgets(new Map(reducedMotionArrivingRef.current));
            }, REDUCED_MOTION_PULSE_DURATION_MS);
            reducedMotionTimersRef.current.set(edge.targetWidgetId, timer);
          }
          syncArrivingWidgets(new Map(reducedMotionArrivingRef.current));
          drawTopologyFrame(nowMs);
          return;
        }

        const newAnimations: ActivePulseAnimation[] = acceptedEdges.map((edge) => {
          pulseAnimIdRef.current += 1;
          return {
            id: pulseAnimIdRef.current,
            key: edge.key,
            kind: edge.kind,
            topic: edge.topic,
            sourceWidgetId: edge.sourceWidgetId,
            targetWidgetId: edge.targetWidgetId,
            color:
              legacySignal && edge.source === 'legacy:pulse'
                ? legacySignal.color
                : resolvePulseColor(edge.topic, tokensRef.current),
            startedAtMs: nowMs,
            durationMs: PULSE_DURATION_MS,
          };
        });

        activePulsesRef.current = enqueueBoundedPulses(
          activePulsesRef.current,
          newAnimations,
          nowMs,
          MAX_CONCURRENT_PULSES,
        );

        startPulseLoopIfNeeded();
      },
      [drawTopologyFrame, getVisibleNodesWithOverrides, startPulseLoopIfNeeded, syncArrivingWidgets],
    );

    // Layer 1: Event Bus topology & data-pulse canvas (strictly On-Demand RAF -> 0 FPS when idle)
    const consumePulseItems = useCallback(
      (items: readonly PulseFeedItem[], incomingLegacySignal: PulseSignal | null) => {
        if (windowHiddenRef.current || !pulseTopologyEnabledRef.current) {
          for (const item of items) {
            if (item.seq > lastProcessedPulseSeqRef.current) {
              lastProcessedPulseSeqRef.current = item.seq;
            }
          }
          if (incomingLegacySignal) {
            lastProcessedLegacyPulseIdRef.current = incomingLegacySignal.id;
          }
          stopPulseAnimations();
          activePulsesRef.current = [];
          pendingDispatchesRef.current = [];
          pulseCoalescerRef.current.reset();
          drawTopologyFrame(performance.now());
          return;
        }

        const unseenEvents: BusEvent[] = [];
        for (const item of items) {
          if (item.seq > lastProcessedPulseSeqRef.current) {
            lastProcessedPulseSeqRef.current = item.seq;
            unseenEvents.push(item.event);
          }
        }

        const legacySignal =
          incomingLegacySignal && incomingLegacySignal.id !== lastProcessedLegacyPulseIdRef.current
            ? incomingLegacySignal
            : null;
        if (legacySignal) {
          lastProcessedLegacyPulseIdRef.current = legacySignal.id;
        }

        if (
          unseenEvents.length === 0 &&
          !legacySignal &&
          pendingDispatchesRef.current.length === 0
        ) {
          return;
        }

        triggerPulseCandidates(unseenEvents, legacySignal);
      },
      [drawTopologyFrame, stopPulseAnimations, triggerPulseCandidates],
    );

    useEffect(() => {
      const items = pulseEvents ?? pulseFeedStore?.getSnapshot() ?? [];
      consumePulseItems(items, pulseSignal);
    }, [activeCanvasId, consumePulseItems, pulseEvents, pulseFeedStore, pulseSignal, pulseTopologyEnabled, windowHidden]);

    // Imperatively subscribe to external pulseFeedStore when pulseEvents prop is omitted -> 0 React re-renders
    useEffect(() => {
      if (pulseEvents !== undefined || !pulseFeedStore) return;
      return pulseFeedStore.subscribe(() => {
        consumePulseItems(pulseFeedStore.getSnapshot(), null);
      });
    }, [consumePulseItems, pulseEvents, pulseFeedStore]);

    // Imperatively subscribe to ACP status-only changes (ignores streaming deltas) -> 0 React re-renders
    useEffect(() => {
      if (acpRuntimeById !== undefined || !acpRuntimeStore) return;
      return acpRuntimeStore.subscribeStatus(() => {
        if (windowHiddenRef.current || !pulseTopologyEnabledRef.current) {
          return;
        }
        const hasLineageNow =
          deriveAcpLineageGraph(
            visibleAcpSessionsRef.current,
            activeCanvasIdRef.current,
            visibleBundlesRef.current,
          ).edges.length > 0;
        if (!hasLineageNow && !hadLineageEdgesRef.current) {
          return;
        }
        if (pulseRafRef.current === 0) {
          if (flowThrottleTimerRef.current !== null) {
            window.clearTimeout(flowThrottleTimerRef.current);
            flowThrottleTimerRef.current = null;
          }
          const need = drawTopologyFrame(performance.now());
          scheduleAnimationNeed(need);
        }
      });
    }, [acpRuntimeById, acpRuntimeStore, drawTopologyFrame, scheduleAnimationNeed]);

    // Flush deferred dispatch pulses once a newly spawned child ACP card commits into visibleAcpSessions
    useEffect(() => {
      if (windowHidden || !pulseTopologyEnabled || pendingDispatchesRef.current.length === 0) {
        return;
      }
      triggerPulseCandidates([], null);
    }, [pulseTopologyEnabled, triggerPulseCandidates, visibleAcpSessions, visibleBundles, windowHidden]);

    // Keep persistent lineage trees & hover/selected guides aligned during pan/zoom/drag/resize/theme/status/spawn
    useEffect(() => {
      if (viewportAnimating) {
        viewportAnimStartedAtRef.current = performance.now();
      }
      const hasLineageNow =
        deriveAcpLineageGraph(visibleAcpSessions, activeCanvasId, visibleBundles).edges.length > 0;
      const hasActiveContent =
        hasLineageNow ||
        hadLineageEdgesRef.current ||
        hoveredWidgetIdRef.current !== null ||
        activePulsesRef.current.length > 0 ||
        windowHidden ||
        !pulseTopologyEnabled;
      if (!hasActiveContent) {
        return;
      }
      if (windowHidden || !pulseTopologyEnabled) {
        stopPulseAnimations();
        drawTopologyFrame(performance.now());
        return;
      }
      if (pulseRafRef.current === 0) {
        if (flowThrottleTimerRef.current !== null) {
          window.clearTimeout(flowThrottleTimerRef.current);
          flowThrottleTimerRef.current = null;
        }
        const need = drawTopologyFrame(performance.now());
        scheduleAnimationNeed(need);
      }
    }, [
      acpRuntimeById,
      activeCanvasId,
      dragPreview,
      drawTopologyFrame,
      lineageSpawnedAtByKey,
      prefersReducedMotion,
      pulseTopologyEnabled,
      resizingPreview,
      scheduleAnimationNeed,
      selectedCardIds,
      stopPulseAnimations,
      tokens,
      viewport,
      viewportAnimating,
      viewportSize,
      visibleAcpSessions,
      visibleBundles,
      windowHidden,
    ]);

    return <canvas ref={bgCanvasRef} className="global-pulse-canvas" />;
  },
);

PulseOverlayCanvas.displayName = 'PulseOverlayCanvas';
