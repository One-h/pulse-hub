import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { isLayoutVisibleOnCanvas } from '../canvas-runtime/canvasSync';
import { hasConfigSchemaFields } from '../canvas-runtime/configSchema';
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
  WIDGET_HEADER_HEIGHT,
  type CanvasInteractionMode,
  type DragItemSnapshot,
  type Rect,
  type WidgetBounds,
} from '../canvas-runtime/canvasInteraction';
import {
  computeResizedSize,
  panViewport,
  toCssTransform,
  type ViewportState,
  zoomViewportAt,
} from '../canvas-runtime/Viewport';
import type { AutoLayoutStrategy } from '../canvas-runtime/AutoLayout';
import type {
  ActionSpec,
  CanvasInfo,
  CanvasLayoutItem,
  WidgetBundleDto,
} from '../generated/protocol';
import type { TargetWidgetContext } from '../theme/agentConfig';
import type { DesignTokens } from '../theme/tokens';
import { CanvasCard } from './CanvasCard';
import { SchemaCard } from './SchemaCard';
import { SvgCard } from './SvgCard';

const EMPTY_STATE: Record<string, unknown> = {};

export interface PulseSignal {
  id: number;
  widgetId: string;
  color: string;
}

interface HybridCanvasProps {
  activeCanvasId: string;
  bundles: WidgetBundleDto[];
  canvases: CanvasInfo[];
  states: Record<string, Record<string, unknown>>;
  tokens: DesignTokens;
  windowHidden: boolean;
  lowPower: boolean;
  pulseSignal: PulseSignal | null;
  runningActionKey: string | null;
  onLayoutChange: (item: CanvasLayoutItem, options?: { persist?: boolean }) => void;
  onBatchLayoutChange?: (items: CanvasLayoutItem[], options?: { persist?: boolean }) => void;
  onSwitchCanvas: (canvasId: string) => void;
  onCreateCanvas: (name: string) => void;
  onOpenConfig: (bundle: WidgetBundleDto) => void;
  onTriggerAction: (bundle: WidgetBundleDto, action: ActionSpec) => void;
  onAutoLayout: (strategy: AutoLayoutStrategy) => void;
  onRemixWidget: (target: TargetWidgetContext) => void;
  onRemoveFromCanvas: (widgetId: string) => void;
  onExportWidget: (widgetId: string) => void;
  onDeleteWidget: (widgetId: string) => void;
  onOpenGallery: () => void;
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
  return Boolean(target.closest('button, a, input, textarea, select, [role="button"]'));
}

const SelectIcon: React.FC = () => (
  <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path
      d="M3.2 2.2L12.8 8.3L8.3 9.4L10.6 13.4L8.9 14.3L6.6 10.3L3.5 12.8L3.2 2.2Z"
      fill="currentColor"
    />
  </svg>
);

const HandIcon: React.FC = () => (
  <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path
      d="M6.2 7.5V3.1C6.2 2.5 6.7 2 7.2 2C7.8 2 8.2 2.5 8.2 3.1V6.8M8.2 6.8V2.5C8.2 1.9 8.7 1.5 9.2 1.5C9.8 1.5 10.2 1.9 10.2 2.5V6.8M10.2 6.8V3.4C10.2 2.8 10.7 2.4 11.2 2.4C11.8 2.4 12.2 2.8 12.2 3.4V8.9C12.2 11.8 10.2 14 7.5 14C5.4 14 4 12.7 3.1 10.7L2.2 8.5C1.9 7.9 2.2 7.2 2.8 7C3.3 6.8 3.9 7 4.2 7.5L5.2 9.1V4.5C5.2 3.9 5.7 3.5 6.2 3.5"
      stroke="currentColor"
      strokeWidth="1.35"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

export const HybridCanvas: React.FC<HybridCanvasProps> = ({
  activeCanvasId,
  bundles,
  canvases,
  states,
  tokens,
  windowHidden,
  lowPower,
  pulseSignal,
  runningActionKey,
  onLayoutChange,
  onBatchLayoutChange,
  onSwitchCanvas,
  onCreateCanvas,
  onOpenConfig,
  onTriggerAction,
  onAutoLayout,
  onRemixWidget,
  onRemoveFromCanvas,
  onExportWidget,
  onDeleteWidget,
  onOpenGallery,
}) => {
  const [canvasMenuOpen, setCanvasMenuOpen] = useState(false);
  const [newCanvasName, setNewCanvasName] = useState('');
  const [layoutStrategy, setLayoutStrategy] = useState<AutoLayoutStrategy>('grid');
  const [toolMode, setToolMode] = useState<CanvasInteractionMode>('select');
  const [spaceHeld, setSpaceHeld] = useState(false);
  const [viewport, setViewport] = useState<ViewportState>({
    offsetX: 0,
    offsetY: 0,
    scale: 1,
  });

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

  const effectiveMode: CanvasInteractionMode = toolMode === 'pan' || spaceHeld ? 'pan' : 'select';

  const visibleBundles = useMemo(
    () =>
      bundles.filter(
        (b): b is WidgetBundleDto & { layout: CanvasLayoutItem } =>
          isLayoutVisibleOnCanvas(b.layout, activeCanvasId),
      ),
    [bundles, activeCanvasId],
  );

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

  const onLayoutChangeRef = useRef(onLayoutChange);
  onLayoutChangeRef.current = onLayoutChange;
  const onBatchLayoutChangeRef = useRef(onBatchLayoutChange);
  onBatchLayoutChangeRef.current = onBatchLayoutChange;
  const viewportRef = useRef(viewport);
  viewportRef.current = viewport;
  const activeCanvasIdRef = useRef(activeCanvasId);
  activeCanvasIdRef.current = activeCanvasId;
  const visibleBundlesRef = useRef(visibleBundles);
  visibleBundlesRef.current = visibleBundles;
  const selectedIdsRef = useRef(selectedIds);
  selectedIdsRef.current = selectedIds;
  const effectiveModeRef = useRef(effectiveMode);
  effectiveModeRef.current = effectiveMode;
  const spaceHeldRef = useRef(spaceHeld);
  spaceHeldRef.current = spaceHeld;
  const canvasMenuOpenRef = useRef(canvasMenuOpen);
  canvasMenuOpenRef.current = canvasMenuOpen;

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
        gesture.captureEl.releasePointerCapture(gesture.pointerId);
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

  // Clear active gestures, selection, and menu when switching canvases
  useEffect(() => {
    cancelActiveGesture();
    setSelectedIds(new Set());
    setCanvasMenuOpen(false);
  }, [activeCanvasId, cancelActiveGesture]);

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

  // Release body lock and window listeners on unmount
  useEffect(() => {
    return () => {
      detachListenersRef.current?.();
      detachListenersRef.current = null;
      document.body.classList.remove('ph-canvas-interacting');
      if (rafRef.current !== 0) {
        window.cancelAnimationFrame(rafRef.current);
      }
    };
  }, []);

  // Reset temporary Space-pan when window blurs or hides
  useEffect(() => {
    if (windowHidden && spaceHeldRef.current) {
      spaceHeldRef.current = false;
      setSpaceHeld(false);
    }
  }, [windowHidden]);

  useEffect(() => {
    const releaseSpace = () => {
      if (spaceHeldRef.current) {
        spaceHeldRef.current = false;
        setSpaceHeld(false);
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
          setSpaceHeld(true);
        }
        return;
      }

      if (action.type === 'mode') {
        e.preventDefault();
        setToolMode(action.mode);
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
        if (canvasMenuOpenRef.current) {
          setCanvasMenuOpen(false);
        }
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space' || e.key === ' ') {
        if (spaceHeldRef.current) {
          e.preventDefault();
          spaceHeldRef.current = false;
          setSpaceHeld(false);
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
      const el = cardFrameRefs.current.get(id);
      const totalH = el && el.offsetHeight > 0 ? el.offsetHeight : layout.h + WIDGET_HEADER_HEIGHT;
      return {
        id,
        rect: {
          x: layout.x,
          y: layout.y,
          w: layout.w,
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
            setViewport((prev) => panViewport(prev, dx, dy));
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
              setViewport((prev) => panViewport(prev, finalDx, finalDy));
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
          } else {
            if (!g.shiftKey && selectedIdsRef.current.size > 0) {
              setSelectedIds(new Set());
            }
            if (canvasMenuOpenRef.current) {
              setCanvasMenuOpen(false);
            }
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

  // Layer 1: Global ambient & data-pulse beam Canvas (strictly On-Demand RAF -> 0 FPS when idle)
  useEffect(() => {
    if (!pulseSignal || windowHidden) return;
    const canvas = bgCanvasRef.current;
    if (!canvas) return;

    const targetBundle = visibleBundles.find(
      (b) => b.package.manifest.id === pulseSignal.widgetId,
    );
    if (!targetBundle) return;
    const layout = targetBundle.layout;

    const dpr = window.devicePixelRatio || 1;
    const w = window.innerWidth;
    const h = window.innerHeight;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const startX = w / 2;
    const startY = 34;
    const endX = viewport.offsetX + (layout.x + layout.w / 2) * viewport.scale;
    const endY = viewport.offsetY + (layout.y + 14) * viewport.scale;

    let rafId = 0;
    const durationMs = 520;
    const t0 = performance.now();

    const frame = (now: number) => {
      const progress = Math.min(1, (now - t0) / durationMs);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);

      ctx.strokeStyle = pulseSignal.color;
      ctx.lineWidth = 2;
      ctx.globalAlpha = (1 - progress) * 0.75;
      ctx.beginPath();
      ctx.moveTo(startX, startY);
      const midY = (startY + endY) / 2;
      ctx.bezierCurveTo(startX, midY, endX, midY, endX, endY);
      ctx.stroke();

      // Traveling pulse dot along curve
      const curX = startX + (endX - startX) * progress;
      const curY = startY + (endY - startY) * progress;
      ctx.fillStyle = pulseSignal.color;
      ctx.globalAlpha = 1 - progress * 0.6;
      ctx.beginPath();
      ctx.arc(curX, curY, 4.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = 1;

      if (progress < 1) {
        rafId = window.requestAnimationFrame(frame);
      } else {
        ctx.clearRect(0, 0, w, h);
      }
    };

    rafId = window.requestAnimationFrame(frame);
    return () => {
      window.cancelAnimationFrame(rafId);
      ctx.clearRect(0, 0, w, h);
    };
  }, [pulseSignal, windowHidden, visibleBundles, viewport]);

  const handleWheel: React.WheelEventHandler<HTMLDivElement> = (e) => {
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.08 : 0.92;
    setViewport((prev) => zoomViewportAt(prev, factor, e.clientX, e.clientY));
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
    // Middle mouse pan works in any mode and anywhere on canvas/cards
    if (e.button === 1) {
      startPanGesture(e, e.currentTarget);
      return;
    }
    if (e.button !== 0) return;

    if (effectiveMode === 'pan') {
      startPanGesture(e, e.currentTarget);
      return;
    }

    // In Select mode, only empty canvas background begins marquee selection
    if (e.target === rootRef.current || e.target === stageRef.current) {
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

  const activeCanvasName =
    canvases.find((c) => c.id === activeCanvasId)?.name ?? '默认画布';

  const rootClassNames = [
    'hybrid-canvas-root',
    effectiveMode === 'pan' ? 'mode-pan' : 'mode-select',
    isPanning ? 'is-panning' : '',
    isMarquee ? 'is-marquee' : '',
    spaceHeld ? 'is-space-pan' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div
      ref={rootRef}
      className={rootClassNames}
      data-canvas-mode={effectiveMode}
      onWheel={handleWheel}
      onPointerDown={handleRootPointerDown}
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
          const actions = bundle.package.manifest.actions ?? [];
          const hasConfig = hasConfigSchemaFields(bundle.package.manifest.configSchema);
          const isSelected = selectedIds.has(id);
          const isDraggingThis = Boolean(dragPreview && dragPreview.ids.has(id));
          const isResizingThis = resizingPreview?.id === id;

          const displayX = isDraggingThis && dragPreview ? layout.x + dragPreview.dx : layout.x;
          const displayY = isDraggingThis && dragPreview ? layout.y + dragPreview.dy : layout.y;
          const displayW = isResizingThis && resizingPreview ? resizingPreview.w : layout.w;
          const displayH = isResizingThis && resizingPreview ? resizingPreview.h : layout.h;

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
              className={[
                'widget-frame',
                isSelected ? 'widget-frame-selected' : '',
                isDraggingThis ? 'dragging' : '',
                isResizingThis ? 'widget-frame-resizing' : '',
              ]
                .filter(Boolean)
                .join(' ')}
              style={{
                left: displayX,
                top: displayY,
                width: displayW,
                zIndex: layout.zIndex,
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
                  <span className="widget-kind-tag">{bundle.package.manifest.renderer}</span>
                  {hasConfig && (
                    <button
                      type="button"
                      className="mini-btn mini-btn-config"
                      title="配置参数"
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
                {bundle.package.manifest.renderer === 'canvas-worker' ? (
                  <CanvasCard
                    widgetId={id}
                    code={bundle.package.viewJs}
                    width={displayW}
                    height={displayH}
                    state={widgetState}
                    tokens={tokens}
                    windowHidden={windowHidden}
                    lowPower={lowPower}
                  />
                ) : bundle.package.manifest.renderer === 'svg' ? (
                  <SvgCard title={bundle.package.manifest.name} state={widgetState} />
                ) : (
                  <SchemaCard title={bundle.package.manifest.name} state={widgetState} />
                )}
              </div>

              {actions.length > 0 && (
                <div className="widget-actions-bar" onPointerDown={(e) => e.stopPropagation()}>
                  {actions.map((action) => {
                    const actionKey = `${id}:${action.id}`;
                    const isPending = runningActionKey === actionKey;
                    return (
                      <button
                        key={action.id}
                        type="button"
                        className={`widget-action-btn ${action.requiresConfirm !== false ? 'widget-action-confirm' : ''}`}
                        disabled={isPending}
                        title={`${(action.method ?? 'POST').toUpperCase()} ${action.url}${action.requiresConfirm !== false ? '（需确认）' : ''}`}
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
          当前画布暂无卡片，点击下方 <strong>+ 添加卡片</strong> 放置已有卡片
        </div>
      )}

      <div className="canvas-zoom-dock" onPointerDown={(e) => e.stopPropagation()}>
        <div className="canvas-dock-pill canvas-dock-primary">
          <div className="canvas-mode-group" role="group" aria-label="画布交互模式">
            <button
              type="button"
              data-canvas-mode-btn="select"
              aria-pressed={effectiveMode === 'select'}
              className={`zoom-btn mode-btn ${effectiveMode === 'select' ? 'active' : ''}`}
              title="选择模式 (V)：选择卡片文字、框选与成组拖动（按住 Space 临时平移）"
              onClick={(e) => {
                e.currentTarget.blur();
                setToolMode('select');
              }}
            >
              <SelectIcon />
              <span>选择</span>
              <kbd>V</kbd>
            </button>
            <button
              type="button"
              data-canvas-mode-btn="pan"
              aria-pressed={effectiveMode === 'pan'}
              className={`zoom-btn mode-btn ${effectiveMode === 'pan' ? 'active' : ''}`}
              title="抓手模式 (H)：点击画布或卡片任意位置直接平移"
              onClick={(e) => {
                e.currentTarget.blur();
                setToolMode('pan');
              }}
            >
              <HandIcon />
              <span>抓手</span>
              <kbd>H</kbd>
            </button>
          </div>

          <span className="zoom-sep" />

          <button
            type="button"
            className="zoom-btn"
            title="缩小"
            onClick={() => setViewport((v) => zoomViewportAt(v, 0.88, window.innerWidth / 2, window.innerHeight / 2))}
          >
            −
          </button>
          <span className="zoom-readout">{Math.round(viewport.scale * 100)}%</span>
          <button
            type="button"
            className="zoom-btn"
            title="放大"
            onClick={() => setViewport((v) => zoomViewportAt(v, 1.12, window.innerWidth / 2, window.innerHeight / 2))}
          >
            +
          </button>
          <button
            type="button"
            className="zoom-btn zoom-reset"
            title="重置画布视口"
            onClick={() => setViewport({ offsetX: 0, offsetY: 0, scale: 1 })}
          >
            重置
          </button>
          <span className="zoom-sep" />
          <span className="zoom-count" data-testid="selection-status">
            {selectedIds.size > 0
              ? `已选 ${selectedIds.size}/${visibleBundles.length}`
              : `${visibleBundles.length} 张卡片`}
          </span>
        </div>

        <div className="canvas-dock-pill canvas-dock-secondary">
          {canvasMenuOpen && (
            <div className="canvas-quick-popover" role="menu" aria-label="快速切换画布">
              <div className="canvas-quick-header">
                <span>快速切换画布</span>
                <button
                  type="button"
                  className="icon-btn"
                  onClick={() => setCanvasMenuOpen(false)}
                  title="关闭"
                >
                  ✕
                </button>
              </div>
              <div className="canvas-quick-list">
                {canvases.map((c) => {
                  const isSelected = c.id === activeCanvasId;
                  return (
                    <button
                      key={c.id}
                      type="button"
                      role="menuitemradio"
                      aria-checked={isSelected}
                      className={`canvas-quick-item ${isSelected ? 'active' : ''}`}
                      onClick={() => {
                        onSwitchCanvas(c.id);
                        setCanvasMenuOpen(false);
                      }}
                    >
                      <span>{c.name}</span>
                      {isSelected && <span className="theme-active-pill">当前</span>}
                    </button>
                  );
                })}
              </div>
              <form
                className="canvas-quick-create"
                onSubmit={(e) => {
                  e.preventDefault();
                  const name = newCanvasName.trim();
                  if (!name) return;
                  onCreateCanvas(name);
                  setNewCanvasName('');
                  setCanvasMenuOpen(false);
                }}
              >
                <input
                  value={newCanvasName}
                  onChange={(e) => setNewCanvasName(e.target.value)}
                  placeholder="新画布名称…"
                  aria-label="新画布名称"
                />
                <button type="submit" className="primary-btn" disabled={!newCanvasName.trim()}>
                  新建
                </button>
              </form>
            </div>
          )}

          <button
            type="button"
            className={`zoom-btn canvas-pill-btn ${canvasMenuOpen ? 'active' : ''}`}
            title="快速切换画布（托盘右键菜单亦可切换）"
            onClick={() => setCanvasMenuOpen((prev) => !prev)}
          >
            <span>{activeCanvasName}</span>
            <span className="canvas-pill-caret">▾</span>
          </button>
          <span className="zoom-sep" />
          <button
            type="button"
            className="zoom-btn zoom-btn-accent"
            title="浏览并一键安装内置示例卡片"
            onClick={onOpenGallery}
          >
            + 示例卡片
          </button>
          <span className="zoom-sep" />
          <div className="layout-pill-group">
            {(
              [
                ['grid', '网格'],
                ['masonry', '瀑布'],
                ['focus', '聚焦'],
              ] as const
            ).map(([strat, label]) => (
              <button
                key={strat}
                type="button"
                className={`zoom-btn zoom-reset ${layoutStrategy === strat ? 'active' : ''}`}
                title={`一键${label}布局`}
                onClick={() => {
                  setLayoutStrategy(strat);
                  onAutoLayout(strat);
                  setViewport({ offsetX: 0, offsetY: 0, scale: 1 });
                }}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
};
