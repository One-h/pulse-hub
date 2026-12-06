import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  clientRectToCanvasRect,
  computeGroupDragLayouts,
  exceedsDragThreshold,
  findIntersectingWidgetIds,
  isBlockedUiOverlayTarget,
  isEditableEventTarget,
  mergeMarqueeSelection,
  normalizeRect,
  resolveCanvasShortcut,
  toggleWidgetSelection,
  WIDGET_ACTION_BAR_HEIGHT,
  WIDGET_FRAME_BORDER_PX,
  WIDGET_HEADER_HEIGHT,
  type CanvasInteractionMode,
  type DragItemSnapshot,
  type Rect,
  type WidgetBounds,
} from '../canvas-runtime/canvasInteraction';
import { isLayoutVisibleOnCanvas } from '../canvas-runtime/canvasSync';
import { computeEdgeAdaptedLayout, getVisibleBarActions } from '../canvas-runtime/AutoLayout';
import {
  evaluateWidgetConfigReadiness,
  hasConfigSchemaFields,
} from '../canvas-runtime/configSchema';
import { resolvePackageHtml } from '../canvas-runtime/HtmlSandboxProtocol';
import {
  collectArrivingWidgetColors,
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
import {
  computeCanvasBackingSize,
  computeResizedSize,
  panViewport,
  toCssTransform,
  type ViewportState,
  zoomViewportAt,
} from '../canvas-runtime/Viewport';
import type {
  ActionExecutionOutcome,
  ActionSpec,
  BusEvent,
  CanvasLayoutItem,
  EdgeDirection,
  WidgetBundleDto,
} from '../generated/protocol';
import type { TargetWidgetContext } from '../theme/agentConfig';
import type { DesignTokens } from '../theme/tokens';
import { CanvasCard } from './CanvasCard';
import { HtmlSandboxCard } from './HtmlSandboxCard';
import { SchemaCard } from './SchemaCard';
import { SvgCard } from './SvgCard';
import { WidgetSetupCard } from './WidgetSetupCard';

const EMPTY_STATE: Record<string, unknown> = {};
const EMPTY_PULSE_FEED: readonly PulseFeedItem[] = [];
const EMPTY_CONFIGS: Record<string, Record<string, unknown>> = {};
const EMPTY_SECRET_KEYS = new Set<string>();

/**
 * Determine whether a pointerdown target represents the empty canvas background
 * rather than an interactive widget card or its controls.
 */
export function isCanvasPanTarget(
  target: EventTarget | null,
  currentTarget: EventTarget | null,
): boolean {
  if (!target) return false;
  if (target === currentTarget) return true;
  const candidate = target as { classList?: { contains?: (token: string) => boolean } };
  if (typeof candidate.classList?.contains === 'function') {
    return (
      candidate.classList.contains('hybrid-canvas-root') ||
      candidate.classList.contains('hybrid-canvas-stage')
    );
  }
  return false;
}

export interface PulseSignal {
  id: number;
  widgetId: string;
  color: string;
  widgetIds?: string[];
}

export interface WidgetAlertHighlight {
  historyId: string;
  ruleId: string;
  ruleName: string;
  title: string;
  body: string;
  firedAt: number;
}

export interface PulseFeedItem {
  seq: number;
  event: BusEvent;
}

interface HybridCanvasProps {
  activeCanvasId: string;
  activeEdge?: EdgeDirection | null;
  edgeAutoAdapt?: boolean;
  bundles: WidgetBundleDto[];
  states: Record<string, Record<string, unknown>>;
  configs?: Record<string, Record<string, unknown>>;
  secretKeySet?: Set<string>;
  tokens: DesignTokens;
  viewport: ViewportState;
  toolMode: CanvasInteractionMode;
  spaceHeld: boolean;
  effectiveMode: CanvasInteractionMode;
  windowHidden: boolean;
  lowPower: boolean;
  pulseSignal?: PulseSignal | null;
  highlightedWidgets?: Record<string, WidgetAlertHighlight>;
  pulseEvents?: readonly PulseFeedItem[];
  pulseTopologyEnabled?: boolean;
  runningActionKey: string | null;
  lastActionOutcome: ActionExecutionOutcome | null;
  onViewportChange: React.Dispatch<React.SetStateAction<ViewportState>>;
  onChangeToolMode: (mode: CanvasInteractionMode) => void;
  onSpaceHeldChange: (held: boolean) => void;
  onSelectionCountChange?: (count: number) => void;
  onLayoutChange: (item: CanvasLayoutItem, options?: { persist?: boolean }) => void;
  onBatchLayoutChange?: (items: CanvasLayoutItem[], options?: { persist?: boolean }) => void;
  onUpdateWidgetState?: (widgetId: string, nextState: Record<string, unknown>) => void;
  onOpenConfig: (bundle: WidgetBundleDto) => void;
  onOpenWidgetNotifications?: (bundle: WidgetBundleDto) => void;
  onDismissWidgetHighlight?: (widgetId: string) => void;
  onTriggerAction: (bundle: WidgetBundleDto, action: ActionSpec) => void;
  onTriggerActionById: (
    widgetId: string,
    actionId: string,
    payload?: Record<string, unknown>,
  ) => { ok: boolean; error?: string };
  onSandboxStateUpdate: (widgetId: string, state: Record<string, unknown>, merge: boolean) => void;
  onRemixWidget: (target: TargetWidgetContext) => void;
  onRemoveFromCanvas: (widgetId: string) => void;
  onExportWidget: (widgetId: string) => void;
  onDeleteWidget: (widgetId: string) => void;
  onRequestUnhide?: () => void;
}

type PointerGesture =
  | {
      kind: 'pan';
      pointerId: number;
      captureEl: Element | null;
      startX: number;
      startY: number;
      lastX: number;
      lastY: number;
      pendingDx: number;
      pendingDy: number;
      activated: boolean;
    }
  | {
      kind: 'drag';
      pointerId: number;
      captureEl: Element | null;
      startX: number;
      startY: number;
      anchorId: string;
      shiftKey: boolean;
      wasSelectedAtDown: boolean;
      items: DragItemSnapshot[];
      dx: number;
      dy: number;
      activated: boolean;
    }
  | {
      kind: 'resize';
      pointerId: number;
      captureEl: Element | null;
      startX: number;
      startY: number;
      id: string;
      origW: number;
      origH: number;
      x: number;
      y: number;
      zIndex: number;
      w: number;
      h: number;
      activated: boolean;
    }
  | {
      kind: 'marquee';
      pointerId: number;
      captureEl: Element | null;
      startX: number;
      startY: number;
      curX: number;
      curY: number;
      shiftKey: boolean;
      baseSelectedIds: Set<string>;
      activated: boolean;
    };

function isInteractiveElement(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  return Boolean(
    target.closest('button, a, input, textarea, select, [role="button"], [role="tab"]'),
  );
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

export const HybridCanvas: React.FC<HybridCanvasProps> = ({
  activeCanvasId,
  activeEdge = null,
  edgeAutoAdapt = false,
  bundles,
  states,
  configs = EMPTY_CONFIGS,
  secretKeySet = EMPTY_SECRET_KEYS,
  tokens,
  viewport,
  toolMode,
  spaceHeld,
  effectiveMode,
  windowHidden,
  lowPower,
  pulseSignal = null,
  highlightedWidgets,
  pulseEvents = EMPTY_PULSE_FEED,
  pulseTopologyEnabled = true,
  runningActionKey,
  lastActionOutcome,
  onViewportChange,
  onChangeToolMode,
  onSpaceHeldChange,
  onSelectionCountChange,
  onLayoutChange,
  onBatchLayoutChange,
  onUpdateWidgetState,
  onOpenConfig,
  onOpenWidgetNotifications,
  onDismissWidgetHighlight,
  onTriggerAction,
  onTriggerActionById,
  onSandboxStateUpdate,
  onRemixWidget,
  onRemoveFromCanvas,
  onExportWidget,
  onDeleteWidget,
  onRequestUnhide,
}) => {
  const [viewportSize, setViewportSize] = useState<{ width: number; height: number }>(() =>
    typeof window !== 'undefined'
      ? { width: window.innerWidth, height: window.innerHeight }
      : { width: 1280, height: 800 },
  );
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [isPanning, setIsPanning] = useState(false);
  const [isMarquee, setIsMarquee] = useState(false);
  const [marqueeBox, setMarqueeBox] = useState<Rect | null>(null);
  const [dragPreview, setDragPreview] = useState<{
    ids: Set<string>;
    dx: number;
    dy: number;
  } | null>(null);
  const [resizingPreview, setResizingPreview] = useState<{
    id: string;
    w: number;
    h: number;
  } | null>(null);

  const rawVisibleBundles = useMemo(
    () =>
      bundles.filter(
        (b): b is WidgetBundleDto & { layout: CanvasLayoutItem } =>
          isLayoutVisibleOnCanvas(b.layout, activeCanvasId),
      ),
    [bundles, activeCanvasId],
  );

  const isEdgeAdapted = Boolean(activeEdge && edgeAutoAdapt);
  const visibleBundles = useMemo(() => {
    if (!activeEdge || !edgeAutoAdapt) {
      return rawVisibleBundles;
    }
    const adapted = computeEdgeAdaptedLayout(
      rawVisibleBundles,
      activeEdge,
      viewportSize.width,
      viewportSize.height,
      activeCanvasId,
    );
    const byId = new Map(adapted.map((item) => [item.widgetId, item]));
    return rawVisibleBundles.map((b) => ({
      ...b,
      layout: byId.get(b.package.manifest.id) ?? b.layout,
    }));
  }, [
    rawVisibleBundles,
    activeEdge,
    edgeAutoAdapt,
    viewportSize.width,
    viewportSize.height,
    activeCanvasId,
  ]);

  const visibleIdSet = useMemo(
    () => new Set(visibleBundles.map((b) => b.package.manifest.id)),
    [visibleBundles],
  );

  const bgCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const cardFrameRefs = useRef<Map<string, HTMLDivElement>>(new Map());

  const gestureRef = useRef<PointerGesture | null>(null);
  const detachListenersRef = useRef<(() => void) | null>(null);
  const rafRef = useRef<number>(0);

  const onViewportChangeRef = useRef(onViewportChange);
  onViewportChangeRef.current = onViewportChange;
  const onChangeToolModeRef = useRef(onChangeToolMode);
  onChangeToolModeRef.current = onChangeToolMode;
  const onSpaceHeldChangeRef = useRef(onSpaceHeldChange);
  onSpaceHeldChangeRef.current = onSpaceHeldChange;
  const onLayoutChangeRef = useRef(onLayoutChange);
  onLayoutChangeRef.current = onLayoutChange;
  const onBatchLayoutChangeRef = useRef(onBatchLayoutChange);
  onBatchLayoutChangeRef.current = onBatchLayoutChange;

  const prefersReducedMotion = usePrefersReducedMotion();
  const [arrivingWidgets, setArrivingWidgets] = useState<ReadonlyMap<string, string>>(
    () => new Map(),
  );
  const arrivingWidgetsRef = useRef<ReadonlyMap<string, string>>(new Map());

  const viewportRef = useRef(viewport);
  viewportRef.current = viewport;
  const activeCanvasIdRef = useRef(activeCanvasId);
  activeCanvasIdRef.current = activeCanvasId;
  const bundlesRef = useRef(bundles);
  bundlesRef.current = bundles;
  const visibleBundlesRef = useRef(visibleBundles);
  visibleBundlesRef.current = visibleBundles;
  const selectedIdsRef = useRef(selectedIds);
  selectedIdsRef.current = selectedIds;
  const toolModeRef = useRef(toolMode);
  toolModeRef.current = toolMode;
  const spaceHeldRef = useRef(spaceHeld);
  spaceHeldRef.current = spaceHeld;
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
  const reducedMotionTimersRef = useRef<Map<string, number>>(new Map());
  const reducedMotionArrivingRef = useRef<Map<string, string>>(new Map());
  const pulseAnimIdRef = useRef<number>(0);
  const lastProcessedPulseSeqRef = useRef<number>(0);
  const lastProcessedLegacyPulseIdRef = useRef<number | null>(null);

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
    setArrivingWidgets(next);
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
        syncArrivingWidgets(new Map());
        return false;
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

      if (!prefersReducedMotionRef.current) {
        syncArrivingWidgets(collectArrivingWidgetColors(livePulses, nowMs));
      }

      return livePulses.length > 0;
    },
    [getVisibleNodesWithOverrides, syncArrivingWidgets],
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
    for (const timer of reducedMotionTimersRef.current.values()) {
      window.clearTimeout(timer);
    }
    reducedMotionTimersRef.current.clear();
    reducedMotionArrivingRef.current.clear();
    syncArrivingWidgets(new Map());
  }, [syncArrivingWidgets]);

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

  const commitBatchLayouts = useCallback(
    (items: CanvasLayoutItem[], options?: { persist?: boolean }) => {
      if (items.length === 0) return;
      if (onBatchLayoutChangeRef.current) {
        onBatchLayoutChangeRef.current(items, options);
      } else {
        for (const item of items) {
          onLayoutChangeRef.current(item, options);
        }
      }
    },
    [],
  );

  const unlockInteractionUi = useCallback((gesture: PointerGesture | null) => {
    document.body.classList.remove('ph-canvas-interacting');
    if (
      gesture?.activated &&
      gesture.captureEl &&
      typeof gesture.captureEl.releasePointerCapture === 'function'
    ) {
      try {
        if (
          typeof gesture.captureEl.hasPointerCapture !== 'function' ||
          gesture.captureEl.hasPointerCapture(gesture.pointerId)
        ) {
          gesture.captureEl.releasePointerCapture(gesture.pointerId);
        }
      } catch {
        // Ignore if pointer already released natively or element detached
      }
    }
  }, []);

  const clearGestureVisuals = useCallback(() => {
    if (rafRef.current !== 0) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = 0;
    }
    setIsPanning(false);
    setIsMarquee(false);
    setMarqueeBox(null);
    setDragPreview(null);
    setResizingPreview(null);
  }, []);

  const cancelActiveGesture = useCallback(() => {
    const g = gestureRef.current;
    gestureRef.current = null;
    detachListenersRef.current?.();
    detachListenersRef.current = null;
    unlockInteractionUi(g);
    clearGestureVisuals();
  }, [clearGestureVisuals, unlockInteractionUi]);

  // Clear active gestures, selection, and pulse trails when switching canvases
  useEffect(() => {
    cancelActiveGesture();
    setSelectedIds(new Set());
    stopPulseAnimations();
    activePulsesRef.current = [];
    hoveredWidgetIdRef.current = null;
    pulseCoalescerRef.current.reset();
    drawTopologyFrame(performance.now());
  }, [activeCanvasId, cancelActiveGesture, drawTopologyFrame, stopPulseAnimations]);

  // Prune selection if a card is removed or hidden from the active canvas
  useEffect(() => {
    setSelectedIds((prev) => {
      if (prev.size === 0) return prev;
      let changed = false;
      const next = new Set<string>();
      for (const id of prev) {
        if (visibleIdSet.has(id)) {
          next.add(id);
        } else {
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [visibleIdSet]);

  useEffect(() => {
    onSelectionCountChange?.(selectedIds.size);
  }, [selectedIds, onSelectionCountChange]);

  useEffect(() => {
    const onResize = () => {
      setViewportSize({ width: window.innerWidth, height: window.innerHeight });
      if (
        pulseRafRef.current === 0 &&
        (hoveredWidgetIdRef.current !== null || activePulsesRef.current.length > 0)
      ) {
        drawTopologyFrame(performance.now());
      }
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [drawTopologyFrame]);

  useEffect(() => {
    onViewportChangeRef.current({ offsetX: 0, offsetY: 0, scale: 1 });
  }, [activeEdge, edgeAutoAdapt]);

  // Release body lock, window listeners, and any active pulse timers/RAF on unmount
  useEffect(() => {
    return () => {
      detachListenersRef.current?.();
      detachListenersRef.current = null;
      document.body.classList.remove('ph-canvas-interacting');
      if (rafRef.current !== 0) {
        window.cancelAnimationFrame(rafRef.current);
      }
      stopPulseAnimations();
    };
  }, [stopPulseAnimations]);

  // Reset temporary Space-pan when window blurs or hides
  useEffect(() => {
    if (windowHidden && spaceHeldRef.current) {
      spaceHeldRef.current = false;
      onSpaceHeldChangeRef.current(false);
    }
  }, [windowHidden]);

  useEffect(() => {
    const releaseSpace = () => {
      if (spaceHeldRef.current) {
        spaceHeldRef.current = false;
        onSpaceHeldChangeRef.current(false);
      }
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (
        isEditableEventTarget(e.target) ||
        isEditableEventTarget(document.activeElement) ||
        isBlockedUiOverlayTarget(e.target) ||
        isBlockedUiOverlayTarget(document.activeElement) ||
        Boolean(document.querySelector('.modal-backdrop'))
      ) {
        return;
      }

      const action = resolveCanvasShortcut(e, e.target);
      if (!action) return;

      if (action.type === 'space-pan') {
        e.preventDefault();
        if (!spaceHeldRef.current) {
          spaceHeldRef.current = true;
          onSpaceHeldChangeRef.current(true);
        }
        return;
      }

      if (action.type === 'mode') {
        e.preventDefault();
        if (toolModeRef.current !== action.mode) {
          onChangeToolModeRef.current(action.mode);
        }
        return;
      }

      if (action.type === 'clear-selection') {
        if (gestureRef.current) {
          cancelActiveGesture();
          return;
        }
        if (selectedIdsRef.current.size > 0) {
          setSelectedIds(new Set());
        }
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space' || e.key === ' ') {
        if (spaceHeldRef.current) {
          e.preventDefault();
          spaceHeldRef.current = false;
          onSpaceHeldChangeRef.current(false);
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', releaseSpace);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', releaseSpace);
    };
  }, [cancelActiveGesture]);

  const computeWidgetBoundsList = useCallback((): WidgetBounds[] => {
    return visibleBundlesRef.current.map((bundle) => {
      const id = bundle.package.manifest.id;
      const layout = bundle.layout;
      const hasActions = (bundle.package.manifest.actions?.length ?? 0) > 0;
      const el = cardFrameRefs.current.get(id);
      const totalW =
        el && el.offsetWidth > 0 ? el.offsetWidth : layout.w + WIDGET_FRAME_BORDER_PX;
      const totalH =
        el && el.offsetHeight > 0
          ? el.offsetHeight
          : layout.h +
            WIDGET_HEADER_HEIGHT +
            (hasActions ? WIDGET_ACTION_BAR_HEIGHT : 0) +
            WIDGET_FRAME_BORDER_PX;
      return {
        id,
        rect: {
          x: layout.x,
          y: layout.y,
          w: totalW,
          h: totalH,
        },
      };
    });
  }, []);

  const updateMarqueeSelectionForCoords = useCallback(
    (startX: number, startY: number, curX: number, curY: number, baseIds: Set<string>, additive: boolean) => {
      const rootRect = rootRef.current?.getBoundingClientRect();
      const originX = rootRect?.left ?? 0;
      const originY = rootRect?.top ?? 0;
      const screenRect = normalizeRect(startX, startY, curX, curY);
      const localBox: Rect = {
        x: screenRect.x - originX,
        y: screenRect.y - originY,
        w: screenRect.w,
        h: screenRect.h,
      };
      setMarqueeBox(localBox);

      const canvasRect = clientRectToCanvasRect(
        screenRect,
        viewportRef.current,
        originX,
        originY,
      );
      const hitIds = findIntersectingWidgetIds(canvasRect, computeWidgetBoundsList());
      setSelectedIds(mergeMarqueeSelection(baseIds, hitIds, additive));
    },
    [computeWidgetBoundsList],
  );

  // Synchronously attach window pointer listeners on gesture start so fast first-frame moves never drop
  const beginGesture = useCallback(
    (gesture: PointerGesture) => {
      if (gestureRef.current) {
        cancelActiveGesture();
      }
      gestureRef.current = gesture;

      const flushFrame = () => {
        rafRef.current = 0;
        const g = gestureRef.current;
        if (!g || !g.activated) return;

        if (g.kind === 'pan') {
          const dx = g.pendingDx;
          const dy = g.pendingDy;
          if (dx !== 0 || dy !== 0) {
            g.pendingDx = 0;
            g.pendingDy = 0;
            onViewportChangeRef.current((prev) => panViewport(prev, dx, dy));
          }
          return;
        }

        if (g.kind === 'drag') {
          setDragPreview({
            ids: new Set(g.items.map((item) => item.widgetId)),
            dx: g.dx,
            dy: g.dy,
          });
          return;
        }

        if (g.kind === 'resize') {
          setResizingPreview({ id: g.id, w: g.w, h: g.h });
          return;
        }

        if (g.kind === 'marquee') {
          updateMarqueeSelectionForCoords(
            g.startX,
            g.startY,
            g.curX,
            g.curY,
            g.baseSelectedIds,
            g.shiftKey,
          );
        }
      };

      const scheduleFrame = () => {
        if (rafRef.current === 0) {
          rafRef.current = window.requestAnimationFrame(flushFrame);
        }
      };

      const activateGesture = (g: PointerGesture) => {
        g.activated = true;
        document.body.classList.add('ph-canvas-interacting');
        window.getSelection()?.removeAllRanges();

        if (g.captureEl && typeof g.captureEl.setPointerCapture === 'function') {
          try {
            g.captureEl.setPointerCapture(g.pointerId);
          } catch {
            // Ignore in synthetic environments without active pointer state
          }
        }

        if (g.kind === 'pan') {
          setIsPanning(true);
        } else if (g.kind === 'marquee') {
          setIsMarquee(true);
        } else if (g.kind === 'drag') {
          if (g.shiftKey && !g.wasSelectedAtDown) {
            setSelectedIds((prev) => new Set([...prev, g.anchorId]));
          } else if (!g.shiftKey && !g.wasSelectedAtDown) {
            setSelectedIds(new Set([g.anchorId]));
          }
        }
      };

      const handleMove = (e: PointerEvent) => {
        const g = gestureRef.current;
        if (!g || e.pointerId !== g.pointerId) return;

        if (!g.activated) {
          if (!exceedsDragThreshold(e.clientX - g.startX, e.clientY - g.startY)) {
            return;
          }
          activateGesture(g);
        }

        const scale = viewportRef.current.scale > 0 ? viewportRef.current.scale : 1;

        if (g.kind === 'pan') {
          g.pendingDx += e.clientX - g.lastX;
          g.pendingDy += e.clientY - g.lastY;
          g.lastX = e.clientX;
          g.lastY = e.clientY;
          scheduleFrame();
          return;
        }

        if (g.kind === 'drag') {
          g.dx = (e.clientX - g.startX) / scale;
          g.dy = (e.clientY - g.startY) / scale;
          scheduleFrame();
          return;
        }

        if (g.kind === 'resize') {
          const dx = (e.clientX - g.startX) / scale;
          const dy = (e.clientY - g.startY) / scale;
          const nextSize = computeResizedSize(g.origW, g.origH, dx, dy);
          g.w = nextSize.w;
          g.h = nextSize.h;
          scheduleFrame();
          return;
        }

        if (g.kind === 'marquee') {
          g.curX = e.clientX;
          g.curY = e.clientY;
          scheduleFrame();
        }
      };

      const handleUpOrCancel = (e: PointerEvent) => {
        const g = gestureRef.current;
        if (!g || e.pointerId !== g.pointerId) return;

        gestureRef.current = null;
        detachListenersRef.current?.();
        detachListenersRef.current = null;
        unlockInteractionUi(g);
        if (rafRef.current !== 0) {
          window.cancelAnimationFrame(rafRef.current);
          rafRef.current = 0;
        }

        if (e.type === 'pointercancel') {
          clearGestureVisuals();
          return;
        }

        const scale = viewportRef.current.scale > 0 ? viewportRef.current.scale : 1;

        if (g.kind === 'pan') {
          if (g.activated) {
            const finalDx = g.pendingDx + (e.clientX - g.lastX);
            const finalDy = g.pendingDy + (e.clientY - g.lastY);
            if (finalDx !== 0 || finalDy !== 0) {
              onViewportChangeRef.current((prev) => panViewport(prev, finalDx, finalDy));
            }
          }
          setIsPanning(false);
          return;
        }

        if (g.kind === 'drag') {
          setDragPreview(null);
          if (g.activated) {
            const finalDx = (e.clientX - g.startX) / scale;
            const finalDy = (e.clientY - g.startY) / scale;
            const snapped = computeGroupDragLayouts(
              g.items,
              finalDx,
              finalDy,
              activeCanvasIdRef.current,
            );
            const moved = snapped.some(
              (item, idx) => item.x !== g.items[idx].origX || item.y !== g.items[idx].origY,
            );
            if (moved) {
              commitBatchLayouts(snapped, { persist: true });
            }
          } else if (g.shiftKey) {
            setSelectedIds((prev) => toggleWidgetSelection(prev, g.anchorId));
          } else {
            setSelectedIds(new Set([g.anchorId]));
          }
          return;
        }

        if (g.kind === 'resize') {
          setResizingPreview(null);
          if (g.activated) {
            const finalDx = (e.clientX - g.startX) / scale;
            const finalDy = (e.clientY - g.startY) / scale;
            const { w, h } = computeResizedSize(g.origW, g.origH, finalDx, finalDy);
            if (w !== g.origW || h !== g.origH) {
              onLayoutChangeRef.current(
                {
                  canvasId: activeCanvasIdRef.current,
                  widgetId: g.id,
                  x: g.x,
                  y: g.y,
                  w,
                  h,
                  visible: true,
                  zIndex: g.zIndex,
                },
                { persist: true },
              );
            }
          }
          return;
        }

        if (g.kind === 'marquee') {
          setIsMarquee(false);
          setMarqueeBox(null);
          if (g.activated) {
            updateMarqueeSelectionForCoords(
              g.startX,
              g.startY,
              e.clientX,
              e.clientY,
              g.baseSelectedIds,
              g.shiftKey,
            );
            setMarqueeBox(null);
          } else if (!g.shiftKey && selectedIdsRef.current.size > 0) {
            setSelectedIds(new Set());
          }
        }
      };

      window.addEventListener('pointermove', handleMove);
      window.addEventListener('pointerup', handleUpOrCancel);
      window.addEventListener('pointercancel', handleUpOrCancel);
      detachListenersRef.current = () => {
        window.removeEventListener('pointermove', handleMove);
        window.removeEventListener('pointerup', handleUpOrCancel);
        window.removeEventListener('pointercancel', handleUpOrCancel);
      };
    },
    [
      cancelActiveGesture,
      clearGestureVisuals,
      commitBatchLayouts,
      unlockInteractionUi,
      updateMarqueeSelectionForCoords,
    ],
  );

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

    if (legacySignal) {
      const legacyTargets =
        legacySignal.widgetIds && legacySignal.widgetIds.length > 0
          ? legacySignal.widgetIds
          : [legacySignal.widgetId];
      for (const targetId of legacyTargets) {
        if (!visibleNodes.some((n) => n.widgetId === targetId)) continue;
        derivedEdges.push({
          key: `hub-to-widget:hub->${targetId}:legacy`,
          kind: 'hub-to-widget',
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

    if (prefersReducedMotion) {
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
  }, [
    activeCanvasId,
    drawTopologyFrame,
    getVisibleNodesWithOverrides,
    prefersReducedMotion,
    pulseEvents,
    pulseSignal,
    pulseTopologyEnabled,
    startPulseLoopIfNeeded,
    stopPulseAnimations,
    syncArrivingWidgets,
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
    visibleBundles,
    windowHidden,
  ]);

  const handleWheel: React.WheelEventHandler<HTMLDivElement> = (e) => {
    e.preventDefault();
    if (isEdgeAdapted && !e.ctrlKey && !e.metaKey) {
      if (activeEdge === 'left' || activeEdge === 'right') {
        const totalBottom = visibleBundles.reduce(
          (max, b) => Math.max(max, b.layout.y + b.layout.h + 80),
          viewportSize.height,
        );
        const minOffsetY = Math.min(0, viewportSize.height - totalBottom);
        onViewportChange((prev) => ({
          ...prev,
          offsetX: 0,
          offsetY: Math.max(minOffsetY, Math.min(0, prev.offsetY - e.deltaY)),
        }));
      } else {
        const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
        const totalRight = visibleBundles.reduce(
          (max, b) => Math.max(max, b.layout.x + b.layout.w + 32),
          viewportSize.width,
        );
        const minOffsetX = Math.min(0, viewportSize.width - totalRight);
        onViewportChange((prev) => ({
          ...prev,
          offsetY: 0,
          offsetX: Math.max(minOffsetX, Math.min(0, prev.offsetX - delta)),
        }));
      }
      return;
    }
    const factor = e.deltaY < 0 ? 1.08 : 0.92;
    onViewportChange((prev) => zoomViewportAt(prev, factor, e.clientX, e.clientY));
  };

  const startPanGesture = (e: React.PointerEvent<Element>, captureEl: Element | null) => {
    e.preventDefault();
    beginGesture({
      kind: 'pan',
      pointerId: e.pointerId,
      captureEl,
      startX: e.clientX,
      startY: e.clientY,
      lastX: e.clientX,
      lastY: e.clientY,
      pendingDx: 0,
      pendingDy: 0,
      activated: false,
    });
  };

  const handleRootPointerDown: React.PointerEventHandler<HTMLDivElement> = (e) => {
    if (e.button === 1) {
      startPanGesture(e, e.currentTarget);
      return;
    }
    if (e.button !== 0) return;

    if (effectiveMode === 'pan') {
      startPanGesture(e, e.currentTarget);
      return;
    }

    if (isCanvasPanTarget(e.target, e.currentTarget)) {
      beginGesture({
        kind: 'marquee',
        pointerId: e.pointerId,
        captureEl: rootRef.current,
        startX: e.clientX,
        startY: e.clientY,
        curX: e.clientX,
        curY: e.clientY,
        shiftKey: e.shiftKey,
        baseSelectedIds: new Set(selectedIdsRef.current),
        activated: false,
      });
    }
  };

  const handleStagePointerDownCapture: React.PointerEventHandler<HTMLDivElement> = (e) => {
    if (e.button === 1 || (effectiveMode === 'pan' && e.button === 0)) {
      e.stopPropagation();
      startPanGesture(e, rootRef.current);
    }
  };

  const handleStageClickCapture: React.MouseEventHandler<HTMLDivElement> = (e) => {
    if (effectiveMode === 'pan') {
      e.preventDefault();
      e.stopPropagation();
    }
  };

  const isInteracting = Boolean(isPanning || isMarquee || dragPreview || resizingPreview);

  const rootClassNames = [
    'hybrid-canvas-root',
    effectiveMode === 'pan' ? 'mode-pan' : 'mode-select',
    isPanning ? 'is-panning' : '',
    isMarquee ? 'is-marquee' : '',
    spaceHeld ? 'is-space-pan' : '',
    isInteracting ? 'canvas-interacting' : '',
  ]
    .filter(Boolean)
    .join(' ');

  const cardPointerEventsEnabled = effectiveMode === 'select' && !isInteracting;

  return (
    <div
      ref={rootRef}
      className={rootClassNames}
      data-canvas-mode={effectiveMode}
      onWheel={handleWheel}
      onPointerDown={handleRootPointerDown}
      onLostPointerCapture={(e) => {
        const g = gestureRef.current;
        if (g?.activated && g.pointerId === e.pointerId && g.captureEl === e.currentTarget) {
          cancelActiveGesture();
        }
      }}
    >
      <canvas ref={bgCanvasRef} className="global-pulse-canvas" />

      <div
        ref={stageRef}
        className="hybrid-canvas-stage"
        style={{ transform: toCssTransform(viewport) }}
        onPointerDownCapture={handleStagePointerDownCapture}
        onClickCapture={handleStageClickCapture}
      >
        {visibleBundles.map((bundle) => {
          const id = bundle.package.manifest.id;
          const layout = bundle.layout;
          const widgetState = states[id] ?? bundle.state?.state ?? EMPTY_STATE;
          const widgetConfig = configs[id] ?? bundle.config?.config ?? null;
          const readiness = evaluateWidgetConfigReadiness(
            bundle.package.manifest.configSchema,
            widgetConfig,
            secretKeySet,
          );
          const actions = bundle.package.manifest.actions ?? [];
          const barActions = getVisibleBarActions(bundle.package.manifest);
          const hasConfig = hasConfigSchemaFields(bundle.package.manifest.configSchema);
          const isSelected = selectedIds.has(id);
          const alertHighlight = highlightedWidgets?.[id];
          const isDraggingThis = Boolean(dragPreview && dragPreview.ids.has(id));
          const isResizingThis = resizingPreview?.id === id;

          const displayX = isDraggingThis && dragPreview ? layout.x + dragPreview.dx : layout.x;
          const displayY = isDraggingThis && dragPreview ? layout.y + dragPreview.dy : layout.y;
          const displayW = isResizingThis && resizingPreview ? resizingPreview.w : layout.w;
          const displayH = isResizingThis && resizingPreview ? resizingPreview.h : layout.h;
          const arrivingColor = pulseTopologyEnabled ? arrivingWidgets.get(id) : undefined;
          const isPulseArriving = Boolean(arrivingColor);

          return (
            <div
              key={`${activeCanvasId}:${id}`}
              ref={(node) => {
                if (node) {
                  cardFrameRefs.current.set(id, node);
                } else {
                  cardFrameRefs.current.delete(id);
                }
              }}
              data-widget-id={id}
              data-selected={isSelected ? 'true' : 'false'}
              data-alert-highlighted={alertHighlight ? 'true' : 'false'}
              data-pulse-arrival={isPulseArriving ? 'true' : undefined}
              className={[
                'widget-frame',
                isSelected ? 'widget-frame-selected' : '',
                alertHighlight ? 'widget-frame-alert' : '',
                isDraggingThis ? 'dragging' : '',
                isResizingThis ? 'widget-frame-resizing' : '',
                isPulseArriving ? 'widget-frame-pulse-arrival' : '',
                !readiness.ready ? 'widget-frame-needs-setup' : '',
              ]
                .filter(Boolean)
                .join(' ')}
              style={
                {
                  left: displayX,
                  top: displayY,
                  width: displayW + WIDGET_FRAME_BORDER_PX,
                  zIndex: layout.zIndex,
                  ...(arrivingColor ? { '--ph-pulse-color': arrivingColor } : {}),
                } as React.CSSProperties
              }
              onMouseEnter={() => {
                if (!pulseTopologyEnabledRef.current || windowHiddenRef.current) return;
                hoveredWidgetIdRef.current = id;
                if (pulseRafRef.current === 0) {
                  drawTopologyFrame(performance.now());
                }
              }}
              onMouseLeave={() => {
                if (hoveredWidgetIdRef.current === id) {
                  hoveredWidgetIdRef.current = null;
                  if (pulseRafRef.current === 0) {
                    drawTopologyFrame(performance.now());
                  }
                }
              }}
              onPointerDown={(e) => {
                if (
                  effectiveMode === 'select' &&
                  e.button === 0 &&
                  e.shiftKey &&
                  !isInteractiveElement(e.target)
                ) {
                  e.preventDefault();
                  e.stopPropagation();
                  setSelectedIds((prev) => toggleWidgetSelection(prev, id));
                }
              }}
            >
              <div
                className="widget-drag-bar"
                onPointerDown={(e) => {
                  if (effectiveMode !== 'select' || e.button !== 0) return;
                  e.stopPropagation();

                  const wasSelected = selectedIdsRef.current.has(id);
                  if (!e.shiftKey && !wasSelected) {
                    setSelectedIds(new Set([id]));
                  }

                  const dragIds = new Set<string>();
                  if (wasSelected || e.shiftKey) {
                    for (const sid of selectedIdsRef.current) {
                      dragIds.add(sid);
                    }
                  }
                  dragIds.add(id);

                  const items: DragItemSnapshot[] = visibleBundlesRef.current
                    .filter((b) => dragIds.has(b.package.manifest.id))
                    .map((b) => ({
                      widgetId: b.package.manifest.id,
                      origX: b.layout.x,
                      origY: b.layout.y,
                      w: b.layout.w,
                      h: b.layout.h,
                      zIndex: b.layout.zIndex,
                    }));

                  beginGesture({
                    kind: 'drag',
                    pointerId: e.pointerId,
                    captureEl: e.currentTarget,
                    startX: e.clientX,
                    startY: e.clientY,
                    anchorId: id,
                    shiftKey: e.shiftKey,
                    wasSelectedAtDown: wasSelected,
                    items,
                    dx: 0,
                    dy: 0,
                    activated: false,
                  });
                }}
              >
                <span className="widget-bar-title" title={bundle.package.manifest.name}>
                  {bundle.package.manifest.name}
                </span>
                <div className="widget-bar-actions" onPointerDown={(e) => e.stopPropagation()}>
                  {alertHighlight && (
                    <button
                      type="button"
                      className="widget-alert-pill"
                      title={`${alertHighlight.title}：${alertHighlight.body}（点击消除提醒高亮）`}
                      onClick={() => onDismissWidgetHighlight?.(id)}
                    >
                      🔔 提醒 ×
                    </button>
                  )}
                  <span className="widget-kind-tag">{bundle.package.manifest.renderer}</span>
                  {onOpenWidgetNotifications && bundle.package.manifest.topics.length > 0 && (
                    <button
                      type="button"
                      className="mini-btn"
                      title="配置此卡提醒"
                      aria-label={`配置 ${bundle.package.manifest.name} 提醒`}
                      onClick={() => onOpenWidgetNotifications(bundle)}
                    >
                      🔔
                    </button>
                  )}
                  {hasConfig && (
                    <button
                      type="button"
                      className={`mini-btn mini-btn-config ${!readiness.ready ? 'mini-btn-config-pending' : ''}`}
                      title={!readiness.ready ? '需完成必填配置' : '配置参数'}
                      aria-label={`配置 ${bundle.package.manifest.name}`}
                      onClick={() => onOpenConfig(bundle)}
                    >
                      ⚙
                    </button>
                  )}
                  <button
                    type="button"
                    className="mini-btn mini-btn-agent"
                    title={`用 Agent 修改 ${bundle.package.manifest.name}`}
                    aria-label={`用 Agent 修改 ${bundle.package.manifest.name}`}
                    onClick={() =>
                      onRemixWidget({
                        widgetId: id,
                        name: bundle.package.manifest.name,
                        renderer: bundle.package.manifest.renderer,
                        topics: bundle.package.manifest.topics,
                      })
                    }
                  >
                    ✦ AI
                  </button>
                  <button
                    type="button"
                    className="mini-btn"
                    title="从当前画布移出"
                    onClick={() => onRemoveFromCanvas(id)}
                  >
                    −
                  </button>
                  <button
                    type="button"
                    className="mini-btn"
                    title="导出 .pulsewidget 插件包"
                    onClick={() => onExportWidget(id)}
                  >
                    ↗
                  </button>
                  <button
                    type="button"
                    className="mini-btn mini-btn-danger"
                    title="彻底删除卡片"
                    onClick={() => onDeleteWidget(id)}
                  >
                    ×
                  </button>
                </div>
              </div>

              <div className="widget-content" style={{ width: displayW, height: displayH }}>
                {!readiness.ready ? (
                  <WidgetSetupCard
                    bundle={bundle}
                    readiness={readiness}
                    onConfigure={() => onOpenConfig(bundle)}
                  />
                ) : bundle.package.manifest.renderer === 'canvas-worker' ? (
                  <CanvasCard
                    widgetId={id}
                    code={bundle.package.viewJs ?? ''}
                    width={displayW}
                    height={displayH}
                    state={widgetState}
                    tokens={tokens}
                    windowHidden={windowHidden}
                    lowPower={lowPower}
                    pointerEventsEnabled={cardPointerEventsEnabled}
                    onRequestUnhide={onRequestUnhide}
                    onPointerAction={(actionId) => {
                      const action = actions.find((a) => a.id === actionId);
                      if (action) {
                        onTriggerAction(bundle, action);
                      }
                    }}
                  />
                ) : bundle.package.manifest.renderer === 'html-sandbox' ? (
                  <HtmlSandboxCard
                    widgetId={id}
                    title={bundle.package.manifest.name}
                    html={resolvePackageHtml(bundle.package)}
                    width={displayW}
                    height={displayH}
                    state={widgetState}
                    tokens={tokens}
                    actions={actions}
                    windowHidden={windowHidden}
                    lowPower={lowPower}
                    lastActionOutcome={lastActionOutcome}
                    onStateUpdate={onSandboxStateUpdate}
                    onTriggerActionById={onTriggerActionById}
                  />
                ) : bundle.package.manifest.renderer === 'svg' ? (
                  <SvgCard title={bundle.package.manifest.name} state={widgetState} />
                ) : (
                  <SchemaCard
                    title={bundle.package.manifest.name}
                    state={widgetState}
                    permissions={bundle.package.manifest.permissions}
                    onStateChange={
                      onUpdateWidgetState
                        ? (nextState) => onUpdateWidgetState(id, nextState)
                        : undefined
                    }
                  />
                )}
              </div>

              {readiness.ready && barActions.length > 0 && (
                <div className="widget-actions-bar" onPointerDown={(e) => e.stopPropagation()}>
                  {barActions.map((action) => {
                    const actionKey = `${id}:${action.id}`;
                    const isPending = runningActionKey === actionKey;
                    const targetDesc =
                      action.type === 'bus_publish'
                        ? `BUS ${action.topic ?? ''}`
                        : `${(action.method ?? 'POST').toUpperCase()} ${action.url ?? ''}`;
                    return (
                      <button
                        key={action.id}
                        type="button"
                        className={`widget-action-btn ${action.requiresConfirm !== false ? 'widget-action-confirm' : ''}`}
                        disabled={isPending}
                        title={`${targetDesc}${action.requiresConfirm !== false ? '（需确认）' : ''}`}
                        onClick={() => onTriggerAction(bundle, action)}
                      >
                        {isPending ? '执行中…' : action.label}
                      </button>
                    );
                  })}
                </div>
              )}

              {isResizingThis && (
                <div className="widget-resize-pill">
                  {displayW} × {displayH}
                </div>
              )}

              <div
                role="separator"
                aria-label={`调整 ${bundle.package.manifest.name} 尺寸`}
                title="拖拽调整卡片尺寸（20px 网格吸附）"
                className="widget-resize-handle"
                onPointerDown={(e) => {
                  if (effectiveMode !== 'select' || e.button !== 0) return;
                  e.stopPropagation();
                  e.preventDefault();
                  beginGesture({
                    kind: 'resize',
                    pointerId: e.pointerId,
                    captureEl: e.currentTarget,
                    startX: e.clientX,
                    startY: e.clientY,
                    id,
                    origW: layout.w,
                    origH: layout.h,
                    x: layout.x,
                    y: layout.y,
                    zIndex: layout.zIndex,
                    w: layout.w,
                    h: layout.h,
                    activated: false,
                  });
                }}
              />
            </div>
          );
        })}
      </div>

      {marqueeBox && (
        <div
          className="canvas-marquee-box"
          aria-hidden="true"
          style={{
            left: marqueeBox.x,
            top: marqueeBox.y,
            width: marqueeBox.w,
            height: marqueeBox.h,
          }}
        />
      )}

      {visibleBundles.length === 0 && (
        <div className="canvas-empty-hint">
          当前画布暂无卡片，点击右下角 <strong>+ 添加卡片</strong> 放置或安装卡片
        </div>
      )}
    </div>
  );
};
