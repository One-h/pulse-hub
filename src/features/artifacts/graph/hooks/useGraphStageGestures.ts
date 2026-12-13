import type React from 'react';
import { useEffect, useRef } from 'react';
import {
  computeGestureZoomFactor,
  computeWheelZoomFactor,
  isWebKitGestureDedupActive,
  normalizeWheelDelta,
  panGraphViewport,
  resolveGraphWheelPanDelta,
  WEBKIT_GESTURE_DEDUP_WINDOW_MS,
  zoomGraphViewportAt,
  type GraphViewportTransform,
} from '../model/artifactGraph';
import { canElementConsumeWheel } from '../../../../canvas-runtime/canvasInteraction'; // TODO(#378)
import type { WebKitGestureEvent, WebKitGestureState } from '../../../../canvas-runtime/Viewport'; // TODO(#378)

const GRAPH_INSPECTOR_OVERLAY_SELECTOR = '.artifact-graph-detail-panel, .artifact-graph-inspector';

function isGraphInspectorOverlayTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  return Boolean(target.closest(GRAPH_INSPECTOR_OVERLAY_SELECTOR));
}

function hasScrollableGraphDescendant(
  target: EventTarget | null,
  stageEl: Element,
  dx: number,
  dy: number,
): boolean {
  if (!(target instanceof Element)) return false;
  let cur: Element | null = target;
  while (cur && cur !== stageEl) {
    const style = window.getComputedStyle(cur);
    if (
      canElementConsumeWheel(
        {
          overflowY: style.overflowY,
          overflowX: style.overflowX,
          scrollHeight: cur.scrollHeight,
          clientHeight: cur.clientHeight,
          scrollTop: cur.scrollTop,
          scrollWidth: cur.scrollWidth,
          clientWidth: cur.clientWidth,
          scrollLeft: cur.scrollLeft,
        },
        dx,
        dy,
        false,
      )
    ) {
      return true;
    }
    cur = cur.parentElement;
  }
  return false;
}

export interface UseGraphStageGesturesParams {
  stageWrapRef: React.RefObject<HTMLDivElement | null>;
  stageSizeRef: React.RefObject<{ width: number; height: number }>;
  hasContentRef: React.RefObject<boolean>;
  gesturesEnabledRef?: React.RefObject<boolean>;
  onGestureViewportUpdateRef: React.RefObject<
    (
      updater: (current: GraphViewportTransform) => GraphViewportTransform,
      meta?: { kind: 'pan' | 'zoom' },
    ) => void
  >;
}

/**
 * Bind native non-passive `wheel` and macOS WebKit `gesturestart`/`gesturechange`/`gestureend`
 * listeners directly on a Living Graph stage container so two-finger pan, mouse wheel scroll,
 * Shift+wheel horizontal pan, Ctrl/Cmd+wheel zoom, and trackpad pinch work smoothly in both
 * card and focus modes without leaking to the outer canvas or blocking inspector scrolling.
 * When `gesturesEnabledRef` is false (e.g., unselected small card or canvas zoom-out pass-through),
 * stage wheel/pinch listeners yield cleanly so events pass through to the outer canvas.
 */
export function useGraphStageGestures({
  stageWrapRef,
  stageSizeRef,
  hasContentRef,
  gesturesEnabledRef,
  onGestureViewportUpdateRef,
}: UseGraphStageGesturesParams): void {
  const webkitGestureStateRef = useRef<WebKitGestureState>({
    active: false,
    lastScale: 1,
    lastTs: 0,
  });

  useEffect(() => {
    const stageEl = stageWrapRef.current;
    if (!stageEl) return;

    const resetWebKitGesture = () => {
      webkitGestureStateRef.current.active = false;
      webkitGestureStateRef.current.lastScale = 1;
      webkitGestureStateRef.current.lastTs = 0;
    };

    const resolveStageMetrics = () => {
      const rect = stageEl.getBoundingClientRect();
      const localW =
        stageEl.clientWidth > 0
          ? stageEl.clientWidth
          : stageSizeRef.current.width > 0
            ? stageSizeRef.current.width
            : rect.width;
      const localH =
        stageEl.clientHeight > 0
          ? stageEl.clientHeight
          : stageSizeRef.current.height > 0
            ? stageSizeRef.current.height
            : rect.height;
      const rawScaleX =
        rect.width > 0 && localW > 0 && Math.abs(rect.width - localW) > 1
          ? rect.width / localW
          : 1;
      const rawScaleY =
        rect.height > 0 && localH > 0 && Math.abs(rect.height - localH) > 1
          ? rect.height / localH
          : 1;
      const scaleX = Number.isFinite(rawScaleX) && rawScaleX > 0 ? rawScaleX : 1;
      const scaleY = Number.isFinite(rawScaleY) && rawScaleY > 0 ? rawScaleY : 1;
      return { rect, localW, localH, scaleX, scaleY };
    };

    const resolveCursorInStage = (event: {
      clientX?: number;
      clientY?: number;
      pageX?: number;
      pageY?: number;
    }): { x: number; y: number } => {
      const { rect, localW, localH, scaleX, scaleY } = resolveStageMetrics();
      if (
        typeof event.clientX === 'number' &&
        Number.isFinite(event.clientX) &&
        typeof event.clientY === 'number' &&
        Number.isFinite(event.clientY)
      ) {
        return {
          x: (event.clientX - rect.left) / scaleX,
          y: (event.clientY - rect.top) / scaleY,
        };
      }
      if (
        typeof event.pageX === 'number' &&
        Number.isFinite(event.pageX) &&
        typeof event.pageY === 'number' &&
        Number.isFinite(event.pageY)
      ) {
        return {
          x: (event.pageX - window.scrollX - rect.left) / scaleX,
          y: (event.pageY - window.scrollY - rect.top) / scaleY,
        };
      }
      return {
        x: localW / 2,
        y: localH / 2,
      };
    };

    const handleNativeWheel = (e: WheelEvent) => {
      if (gesturesEnabledRef && !gesturesEnabledRef.current) {
        return;
      }
      const isZoomGesture = e.ctrlKey || e.metaKey;
      const pageSize = stageSizeRef.current;

      if (!isZoomGesture) {
        const { dx, dy } = resolveGraphWheelPanDelta(e.deltaX, e.deltaY, e.deltaMode, {
          shiftKey: e.shiftKey,
          pageSize,
        });

        // Allow right-side node detail panel & any scrollable overlay inside stage to scroll natively
        // without propagating out to the main canvas.
        if (
          isGraphInspectorOverlayTarget(e.target) ||
          hasScrollableGraphDescendant(e.target, stageEl, dx, dy)
        ) {
          e.stopPropagation();
          return;
        }

        e.preventDefault();
        e.stopPropagation();

        if (!hasContentRef.current || (dx === 0 && dy === 0)) {
          return;
        }

        const { scaleX, scaleY } = resolveStageMetrics();
        onGestureViewportUpdateRef.current(
          (prev) => panGraphViewport(prev, -dx / scaleX, -dy / scaleY),
          { kind: 'pan' },
        );
        return;
      }

      e.preventDefault();
      e.stopPropagation();

      if (isGraphInspectorOverlayTarget(e.target)) {
        return;
      }

      if (
        isWebKitGestureDedupActive(
          webkitGestureStateRef.current,
          Date.now(),
          WEBKIT_GESTURE_DEDUP_WINDOW_MS,
        )
      ) {
        return;
      }

      const { dy } = normalizeWheelDelta(e.deltaX, e.deltaY, e.deltaMode, pageSize);
      if (!hasContentRef.current || dy === 0) {
        return;
      }

      const factor = computeWheelZoomFactor(dy);
      if (factor === 1) {
        return;
      }

      const cursor = resolveCursorInStage(e);
      onGestureViewportUpdateRef.current(
        (prev) => zoomGraphViewportAt(prev, factor, cursor.x, cursor.y),
        { kind: 'zoom' },
      );
    };

    const handleGestureStart: EventListener = (rawEvent) => {
      if (gesturesEnabledRef && !gesturesEnabledRef.current) {
        return;
      }
      const e = rawEvent as WebKitGestureEvent;
      e.preventDefault();
      e.stopPropagation();
      const startScale =
        typeof e.scale === 'number' && Number.isFinite(e.scale) && e.scale > 0 ? e.scale : 1;
      webkitGestureStateRef.current.active = true;
      webkitGestureStateRef.current.lastScale = startScale;
      webkitGestureStateRef.current.lastTs = Date.now();
    };

    const handleGestureChange: EventListener = (rawEvent) => {
      if (gesturesEnabledRef && !gesturesEnabledRef.current) {
        return;
      }
      const e = rawEvent as WebKitGestureEvent;
      e.preventDefault();
      e.stopPropagation();
      if (typeof e.scale !== 'number' || !Number.isFinite(e.scale) || e.scale <= 0) {
        return;
      }
      const gestureState = webkitGestureStateRef.current;
      const prevScale =
        gestureState.active && gestureState.lastScale > 0 ? gestureState.lastScale : 1;
      const factor = computeGestureZoomFactor(e.scale, prevScale);
      if (gestureState.active) {
        gestureState.lastScale = e.scale;
        gestureState.lastTs = Date.now();
      }
      if (isGraphInspectorOverlayTarget(e.target) || !hasContentRef.current || factor === 1) {
        return;
      }
      const cursor = resolveCursorInStage(e);
      onGestureViewportUpdateRef.current(
        (prev) => zoomGraphViewportAt(prev, factor, cursor.x, cursor.y),
        { kind: 'zoom' },
      );
    };

    const handleGestureEnd: EventListener = (rawEvent) => {
      if (gesturesEnabledRef && !gesturesEnabledRef.current) {
        return;
      }
      rawEvent.preventDefault();
      rawEvent.stopPropagation();
      resetWebKitGesture();
    };

    stageEl.addEventListener('wheel', handleNativeWheel, { passive: false });
    stageEl.addEventListener('gesturestart', handleGestureStart, { passive: false });
    stageEl.addEventListener('gesturechange', handleGestureChange, { passive: false });
    stageEl.addEventListener('gestureend', handleGestureEnd, { passive: false });
    window.addEventListener('blur', resetWebKitGesture);

    return () => {
      stageEl.removeEventListener('wheel', handleNativeWheel);
      stageEl.removeEventListener('gesturestart', handleGestureStart);
      stageEl.removeEventListener('gesturechange', handleGestureChange);
      stageEl.removeEventListener('gestureend', handleGestureEnd);
      window.removeEventListener('blur', resetWebKitGesture);
      resetWebKitGesture();
    };
  }, [gesturesEnabledRef, hasContentRef, onGestureViewportUpdateRef, stageSizeRef, stageWrapRef]);
}
