import React, { useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react';
import {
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
  type VisibleWidgetNode,
} from '../canvas-runtime/pulseTopology';
import { computeCanvasBackingSize, type ViewportState } from '../canvas-runtime/Viewport';
import type { BusEvent, CanvasLayoutItem, WidgetBundleDto } from '../generated/protocol';
import type { DesignTokens } from '../theme/tokens';

export interface PulseSignal {
  id: number;
  widgetId: string;
  color: string;
}

export interface PulseFeedItem {
  seq: number;
  event: BusEvent;
}

export interface PulseOverlayCanvasHandle {
  setHoveredWidgetId: (widgetId: string | null) => void;
}

interface PulseOverlayCanvasProps {
  rootRef: React.RefObject<HTMLDivElement | null>;
  activeCanvasId: string;
  bundles: WidgetBundleDto[];
  visibleBundles: Array<WidgetBundleDto & { layout: CanvasLayoutItem }>;
  viewport: ViewportState;
  viewportSize: { width: number; height: number };
  tokens: DesignTokens;
  windowHidden: boolean;
  pulseTopologyEnabled: boolean;
  pulseSignal: PulseSignal | null;
  pulseEvents: readonly PulseFeedItem[];
  dragPreview: { ids: Set<string>; dx: number; dy: number } | null;
  resizingPreview: { id: string; w: number; h: number } | null;
  onPulseGlowTargets: (targetIds: Set<string>) => void;
  onResetPulseGlow: () => void;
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
      activeCanvasId,
      bundles,
      visibleBundles,
      viewport,
      viewportSize,
      tokens,
      windowHidden,
      pulseTopologyEnabled,
      pulseSignal,
      pulseEvents,
      dragPreview,
      resizingPreview,
      onPulseGlowTargets,
      onResetPulseGlow,
    },
    ref,
  ) => {
    const bgCanvasRef = useRef<HTMLCanvasElement | null>(null);
    const prefersReducedMotion = usePrefersReducedMotion();

    const viewportRef = useRef(viewport);
    viewportRef.current = viewport;
    const activeCanvasIdRef = useRef(activeCanvasId);
    activeCanvasIdRef.current = activeCanvasId;
    const bundlesRef = useRef(bundles);
    bundlesRef.current = bundles;
    const visibleBundlesRef = useRef(visibleBundles);
    visibleBundlesRef.current = visibleBundles;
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

    const hoveredWidgetIdRef = useRef<string | null>(null);
    const activePulsesRef = useRef<ActivePulseAnimation[]>([]);
    const pulseCoalescerRef = useRef<PulseBurstCoalescer>(new PulseBurstCoalescer());
    const pulseRafRef = useRef<number>(0);
    const reducedMotionClearTimerRef = useRef<number | null>(null);
    const pulseAnimIdRef = useRef<number>(0);
    const lastProcessedPulseSeqRef = useRef<number>(0);
    const lastProcessedLegacyPulseIdRef = useRef<number | null>(null);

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
        overrides.set(rp.id, { ...prev, w: rp.w, h: rp.h });
      }
      return collectVisibleWidgetNodes(
        visibleBundlesRef.current,
        activeCanvasIdRef.current,
        overrides.size > 0 ? overrides : undefined,
      );
    }, []);

    const drawTopologyFrame = useCallback(
      (nowMs: number): boolean => {
        const canvas = bgCanvasRef.current;
        if (!canvas) return false;
        const ctx = canvas.getContext('2d');
        if (!ctx) return false;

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
          return false;
        }

        const livePulses = activePulsesRef.current.filter(
          (p) => nowMs - p.startedAtMs < p.durationMs,
        );
        activePulsesRef.current = livePulses;

        const visibleNodes = getVisibleNodesWithOverrides();
        const hoveredId = hoveredWidgetIdRef.current;
        const hoverEdges =
          hoveredId && !dragPreviewRef.current && !resizingPreviewRef.current
            ? deriveStaticHoverEdges(hoveredId, visibleNodes)
            : [];

        const rootRect = rootRef.current?.getBoundingClientRect();
        const stageOrigin = {
          x: rootRect ? rootRect.left - rect.left : 0,
          y: rootRect ? rootRect.top - rect.top : 0,
        };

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
          visibleNodes,
          viewport: viewportRef.current,
          stageOrigin,
          hubOrigin,
          tokens: tokensRef.current,
          nowMs,
          reducedMotion: prefersReducedMotionRef.current,
        });

        return livePulses.length > 0;
      },
      [getVisibleNodesWithOverrides, rootRef],
    );

    const stopPulseAnimations = useCallback(() => {
      if (pulseRafRef.current !== 0) {
        window.cancelAnimationFrame(pulseRafRef.current);
        pulseRafRef.current = 0;
      }
      if (reducedMotionClearTimerRef.current !== null) {
        window.clearTimeout(reducedMotionClearTimerRef.current);
        reducedMotionClearTimerRef.current = null;
      }
    }, []);

    const startPulseLoopIfNeeded = useCallback(() => {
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
        const hasLive = drawTopologyFrame(performance.now());
        if (reducedMotionClearTimerRef.current !== null) {
          window.clearTimeout(reducedMotionClearTimerRef.current);
          reducedMotionClearTimerRef.current = null;
        }
        if (hasLive) {
          reducedMotionClearTimerRef.current = window.setTimeout(() => {
            reducedMotionClearTimerRef.current = null;
            drawTopologyFrame(performance.now());
          }, REDUCED_MOTION_PULSE_DURATION_MS + 16);
        }
        return;
      }

      if (pulseRafRef.current !== 0) return;

      const step = (now: number) => {
        if (
          windowHiddenRef.current ||
          !pulseTopologyEnabledRef.current ||
          prefersReducedMotionRef.current
        ) {
          pulseRafRef.current = 0;
          drawTopologyFrame(now);
          return;
        }
        const hasMore = drawTopologyFrame(now);
        if (hasMore) {
          pulseRafRef.current = window.requestAnimationFrame(step);
        } else {
          pulseRafRef.current = 0;
        }
      };

      pulseRafRef.current = window.requestAnimationFrame(step);
    }, [drawTopologyFrame, stopPulseAnimations]);

    useImperativeHandle(
      ref,
      () => ({
        setHoveredWidgetId: (widgetId) => {
          if (!pulseTopologyEnabledRef.current || windowHiddenRef.current) return;
          if (widgetId === null) {
            if (hoveredWidgetIdRef.current === null) return;
            hoveredWidgetIdRef.current = null;
          } else {
            hoveredWidgetIdRef.current = widgetId;
          }
          if (pulseRafRef.current === 0) {
            drawTopologyFrame(performance.now());
          }
        },
      }),
      [drawTopologyFrame],
    );

    // Clear active pulse trails when switching canvases
    useEffect(() => {
      stopPulseAnimations();
      activePulsesRef.current = [];
      hoveredWidgetIdRef.current = null;
      pulseCoalescerRef.current.reset();
      onResetPulseGlow();
      drawTopologyFrame(performance.now());
    }, [activeCanvasId, drawTopologyFrame, onResetPulseGlow, stopPulseAnimations]);

    // Release active pulse timers/RAF on unmount
    useEffect(() => {
      return () => {
        stopPulseAnimations();
      };
    }, [stopPulseAnimations]);

    // Layer 1: Event Bus topology & data-pulse canvas (strictly On-Demand RAF -> 0 FPS when idle)
    useEffect(() => {
      if (windowHidden || !pulseTopologyEnabled) {
        for (const item of pulseEvents) {
          if (item.seq > lastProcessedPulseSeqRef.current) {
            lastProcessedPulseSeqRef.current = item.seq;
          }
        }
        if (pulseSignal) {
          lastProcessedLegacyPulseIdRef.current = pulseSignal.id;
        }
        stopPulseAnimations();
        activePulsesRef.current = [];
        pulseCoalescerRef.current.reset();
        onResetPulseGlow();
        drawTopologyFrame(performance.now());
        return;
      }

      const unseenEvents: BusEvent[] = [];
      for (const item of pulseEvents) {
        if (item.seq > lastProcessedPulseSeqRef.current) {
          lastProcessedPulseSeqRef.current = item.seq;
          unseenEvents.push(item.event);
        }
      }

      const legacySignal =
        pulseSignal && pulseSignal.id !== lastProcessedLegacyPulseIdRef.current ? pulseSignal : null;
      if (legacySignal) {
        lastProcessedLegacyPulseIdRef.current = legacySignal.id;
      }

      if (unseenEvents.length === 0 && !legacySignal) {
        return;
      }

      const nowMs = performance.now();
      const visibleNodes = getVisibleNodesWithOverrides();
      if (visibleNodes.length === 0) {
        return;
      }
      const allKnownIds = new Set(bundlesRef.current.map((b) => b.package.manifest.id));
      const derivedEdges = unseenEvents.flatMap((event) =>
        derivePulseEdges(event, visibleNodes, allKnownIds),
      );

      if (legacySignal && visibleNodes.some((n) => n.widgetId === legacySignal.widgetId)) {
        derivedEdges.push({
          key: `hub-to-widget:hub->${legacySignal.widgetId}:legacy`,
          kind: 'hub-to-widget',
          topic: 'system.pulse',
          source: 'legacy:pulse',
          sourceWidgetId: null,
          targetWidgetId: legacySignal.widgetId,
          ts: Date.now(),
        });
      }

      const acceptedEdges = pulseCoalescerRef.current.filter(derivedEdges, nowMs);
      if (acceptedEdges.length === 0) {
        return;
      }

      const durationMs = prefersReducedMotion ? REDUCED_MOTION_PULSE_DURATION_MS : PULSE_DURATION_MS;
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
          durationMs,
        };
      });

      activePulsesRef.current = enqueueBoundedPulses(
        activePulsesRef.current,
        newAnimations,
        nowMs,
        MAX_CONCURRENT_PULSES,
      );

      if (!prefersReducedMotion) {
        const targetIds = new Set(newAnimations.map((anim) => anim.targetWidgetId));
        if (targetIds.size > 0) {
          onPulseGlowTargets(targetIds);
        }
      }

      startPulseLoopIfNeeded();
    }, [
      activeCanvasId,
      drawTopologyFrame,
      getVisibleNodesWithOverrides,
      onPulseGlowTargets,
      onResetPulseGlow,
      prefersReducedMotion,
      pulseEvents,
      pulseSignal,
      pulseTopologyEnabled,
      startPulseLoopIfNeeded,
      stopPulseAnimations,
      windowHidden,
    ]);

    // Keep static hover/reduced-motion canvas guides aligned during pan/zoom/drag/resize/theme changes
    useEffect(() => {
      if (pulseRafRef.current !== 0) return;
      if (
        hoveredWidgetIdRef.current !== null ||
        activePulsesRef.current.length > 0 ||
        windowHidden ||
        !pulseTopologyEnabled
      ) {
        drawTopologyFrame(performance.now());
      }
    }, [
      dragPreview,
      drawTopologyFrame,
      pulseTopologyEnabled,
      resizingPreview,
      tokens,
      viewport,
      viewportSize,
      visibleBundles,
      windowHidden,
    ]);

    return <canvas ref={bgCanvasRef} className="global-pulse-canvas" />;
  },
);

PulseOverlayCanvas.displayName = 'PulseOverlayCanvas';
