import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { EdgeDirection } from '@contracts';
import { getDictionary, useI18n, type ResolvedLocale } from '@shared/i18n';
import { EDGE_SIZE_MAX_PERCENT, EDGE_SIZE_MIN_PERCENT } from '@features/settings';
import './edge-drawer.css';

export type InwardSide = 'right' | 'left' | 'bottom' | 'top';
export type ResizeAxis = 'horizontal' | 'vertical';

export interface InwardResizeHandleSpec {
  edge: EdgeDirection;
  inwardSide: InwardSide;
  axis: ResizeAxis;
  cursor: 'col-resize' | 'row-resize';
  ariaOrientation: 'vertical' | 'horizontal';
  ariaLabel: string;
  title: string;
}

export const INWARD_RESIZE_HANDLE_SPECS: Record<EdgeDirection, InwardResizeHandleSpec> = {
  left: {
    edge: 'left',
    inwardSide: 'right',
    axis: 'horizontal',
    cursor: 'col-resize',
    ariaOrientation: 'vertical',
    ariaLabel: getDictionary('zh-CN').edgeDrawer.ariaLabel('left'),
    title: '拖动右侧边缘向内/向外调整抽屉宽度（20%–60%）',
  },
  right: {
    edge: 'right',
    inwardSide: 'left',
    axis: 'horizontal',
    cursor: 'col-resize',
    ariaOrientation: 'vertical',
    ariaLabel: getDictionary('zh-CN').edgeDrawer.ariaLabel('right'),
    title: '拖动左侧边缘向内/向外调整抽屉宽度（20%–60%）',
  },
  top: {
    edge: 'top',
    inwardSide: 'bottom',
    axis: 'vertical',
    cursor: 'row-resize',
    ariaOrientation: 'horizontal',
    ariaLabel: getDictionary('zh-CN').edgeDrawer.ariaLabel('top'),
    title: '拖动下侧边缘向上/向下调整抽屉高度（20%–60%）',
  },
  bottom: {
    edge: 'bottom',
    inwardSide: 'top',
    axis: 'vertical',
    cursor: 'row-resize',
    ariaOrientation: 'horizontal',
    ariaLabel: getDictionary('zh-CN').edgeDrawer.ariaLabel('bottom'),
    title: '拖动上侧边缘向上/向下调整抽屉高度（20%–60%）',
  },
};

export function getInwardResizeHandleSpec(
  edge: EdgeDirection | null,
  locale?: ResolvedLocale,
  percent?: number,
): InwardResizeHandleSpec | null {
  if (!edge) return null;
  const base = INWARD_RESIZE_HANDLE_SPECS[edge];
  const ed = getDictionary(locale).edgeDrawer;
  return {
    ...base,
    ariaLabel: ed.ariaLabel(edge),
    title: percent !== undefined ? ed.resizeTitle(edge, percent) : ed.dragOrScroll,
  };
}

export function clampEdgeSizePercent(percent: number): number {
  if (!Number.isFinite(percent)) return EDGE_SIZE_MIN_PERCENT;
  return Math.min(EDGE_SIZE_MAX_PERCENT, Math.max(EDGE_SIZE_MIN_PERCENT, Math.round(percent)));
}

/**
 * Signed inward growth delta in screen pixels: positive widens/tallens the drawer,
 * negative shrinks it while keeping the anchored screen edge fixed.
 */
export function computeInwardDeltaPx(
  edge: EdgeDirection,
  startScreenCoord: number,
  currentScreenCoord: number,
): number {
  const raw = currentScreenCoord - startScreenCoord;
  return edge === 'left' || edge === 'top' ? raw : -raw;
}

export function computeTargetInnerExtent(
  edge: EdgeDirection,
  startInnerExtent: number,
  startScreenCoord: number,
  currentScreenCoord: number,
): number {
  const delta = computeInwardDeltaPx(edge, startScreenCoord, currentScreenCoord);
  return Math.max(1, startInnerExtent + delta);
}

export function computePreviewSizePercent(
  edge: EdgeDirection,
  startPercent: number,
  startScreenCoord: number,
  currentScreenCoord: number,
  referenceExtent: number,
): number {
  const safeRef = Math.max(1, referenceExtent);
  const delta = computeInwardDeltaPx(edge, startScreenCoord, currentScreenCoord);
  return clampEdgeSizePercent(startPercent + (delta / safeRef) * 100);
}

export function computeSteppedEdgePercent(
  edge: EdgeDirection,
  currentPercent: number,
  key: string,
  shiftKey: boolean,
): number | null {
  const step = shiftKey ? 5 : 2;
  const deltaByKey: Partial<Record<EdgeDirection, Record<string, number>>> = {
    left: { ArrowRight: step, ArrowLeft: -step },
    right: { ArrowLeft: step, ArrowRight: -step },
    top: { ArrowDown: step, ArrowUp: -step },
    bottom: { ArrowUp: step, ArrowDown: -step },
  };
  const delta = deltaByKey[edge]?.[key];
  if (delta === undefined) return null;
  return clampEdgeSizePercent(currentPercent + delta);
}

export interface EdgeDrawerResizeHandleProps {
  activeEdge: EdgeDirection | null;
  currentSizePercent: number;
  onResizeFrame?: (
    edge: EdgeDirection,
    targetInnerPx: number,
    previewPercent: number,
  ) => Promise<number | null> | number | null;
  onResizeCommit: (
    edge: EdgeDirection,
    targetInnerPx: number,
    previewPercent: number,
  ) => Promise<number | null | void> | number | null | void;
  onResizePercentStep?: (edge: EdgeDirection, nextPercent: number) => Promise<void> | void;
}

interface ActiveDragSession {
  edge: EdgeDirection;
  axis: ResizeAxis;
  startScreenCoord: number;
  startInnerExtent: number;
  startPercent: number;
  referenceExtent: number;
  latestTargetPx: number;
  latestPreviewPercent: number;
}

export const EdgeDrawerResizeHandle: React.FC<EdgeDrawerResizeHandleProps> = ({
  activeEdge,
  currentSizePercent,
  onResizeFrame,
  onResizeCommit,
  onResizePercentStep,
}) => {
  const { resolvedLocale } = useI18n();
  const [isResizing, setIsResizing] = useState(false);
  const [livePercent, setLivePercent] = useState<number | null>(null);
  const displayPercent = livePercent ?? clampEdgeSizePercent(currentSizePercent);
  const spec = getInwardResizeHandleSpec(activeEdge, resolvedLocale, displayPercent);

  const dragRef = useRef<ActiveDragSession | null>(null);
  const rafIdRef = useRef<number>(0);
  const inFlightRef = useRef(false);
  const needsFlushRef = useRef(false);
  const detachListenersRef = useRef<(() => void) | null>(null);

  const onResizeFrameRef = useRef(onResizeFrame);
  onResizeFrameRef.current = onResizeFrame;
  const onResizeCommitRef = useRef(onResizeCommit);
  onResizeCommitRef.current = onResizeCommit;

  const clearBodyResizeLock = useCallback(() => {
    if (typeof document === 'undefined') return;
    document.body.classList.remove('ph-edge-resizing-x', 'ph-edge-resizing-y');
  }, []);

  const cleanupDrag = useCallback(
    (commit: boolean) => {
      const session = dragRef.current;
      dragRef.current = null;
      needsFlushRef.current = false;
      if (rafIdRef.current !== 0 && typeof window !== 'undefined') {
        window.cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = 0;
      }
      detachListenersRef.current?.();
      detachListenersRef.current = null;
      clearBodyResizeLock();
      setIsResizing(false);
      setLivePercent(null);

      if (commit && session) {
        void onResizeCommitRef.current(
          session.edge,
          session.latestTargetPx,
          session.latestPreviewPercent,
        );
      }
    },
    [clearBodyResizeLock],
  );

  // Reset any active drag if edge mode changes or unmounts
  useEffect(() => {
    return () => {
      cleanupDrag(false);
    };
  }, [activeEdge, cleanupDrag]);

  const scheduleFrameFlush = useCallback(() => {
    if (typeof window === 'undefined' || rafIdRef.current !== 0) return;

    const tick = () => {
      rafIdRef.current = 0;
      const session = dragRef.current;
      if (!session) return;

      if (inFlightRef.current) {
        needsFlushRef.current = true;
        return;
      }

      const handler = onResizeFrameRef.current;
      if (!handler) {
        setLivePercent(session.latestPreviewPercent);
        return;
      }

      inFlightRef.current = true;
      void Promise.resolve(
        handler(session.edge, session.latestTargetPx, session.latestPreviewPercent),
      )
        .then((reportedPercent) => {
          if (dragRef.current && typeof reportedPercent === 'number') {
            setLivePercent(reportedPercent);
          } else if (dragRef.current) {
            setLivePercent(dragRef.current.latestPreviewPercent);
          }
        })
        .catch(() => {})
        .finally(() => {
          inFlightRef.current = false;
          if (needsFlushRef.current && dragRef.current) {
            needsFlushRef.current = false;
            scheduleFrameFlush();
          }
        });
    };

    rafIdRef.current = window.requestAnimationFrame(tick);
  }, []);

  if (!spec || !activeEdge) {
    return null;
  }

  const handlePointerDown: React.PointerEventHandler<HTMLDivElement> = (e) => {
    if (e.button !== 0 || typeof window === 'undefined') return;
    e.preventDefault();
    e.stopPropagation();

    cleanupDrag(false);

    const isHorizontal = spec.axis === 'horizontal';
    const startScreenCoord = isHorizontal ? e.screenX : e.screenY;
    const startInnerExtent = isHorizontal ? window.innerWidth : window.innerHeight;
    const clampedCurrentPercent = clampEdgeSizePercent(currentSizePercent);
    const referenceExtent = Math.max(1, startInnerExtent);

    dragRef.current = {
      edge: activeEdge,
      axis: spec.axis,
      startScreenCoord,
      startInnerExtent,
      startPercent: clampedCurrentPercent,
      referenceExtent,
      latestTargetPx: startInnerExtent,
      latestPreviewPercent: clampedCurrentPercent,
    };

    setIsResizing(true);
    setLivePercent(clampedCurrentPercent);

    if (typeof document !== 'undefined') {
      document.body.classList.add(
        isHorizontal ? 'ph-edge-resizing-x' : 'ph-edge-resizing-y',
      );
    }

    try {
      e.currentTarget.setPointerCapture?.(e.pointerId);
    } catch {
      // Ignore synthetic/non-capturable pointer errors
    }

    const onPointerMove = (moveEvent: PointerEvent) => {
      const session = dragRef.current;
      if (!session) return;
      const curCoord =
        session.axis === 'horizontal' ? moveEvent.screenX : moveEvent.screenY;
      session.latestTargetPx = computeTargetInnerExtent(
        session.edge,
        session.startInnerExtent,
        session.startScreenCoord,
        curCoord,
      );
      session.latestPreviewPercent = computePreviewSizePercent(
        session.edge,
        session.startPercent,
        session.startScreenCoord,
        curCoord,
        session.referenceExtent,
      );
      scheduleFrameFlush();
    };

    const onPointerUp = () => cleanupDrag(true);
    const onPointerCancel = () => cleanupDrag(false);
    const onWindowBlur = () => cleanupDrag(true);

    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerCancel);
    window.addEventListener('blur', onWindowBlur);

    detachListenersRef.current = () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerCancel);
      window.removeEventListener('blur', onWindowBlur);
    };
  };

  const handleKeyDown: React.KeyboardEventHandler<HTMLDivElement> = (e) => {
    const nextPercent = computeSteppedEdgePercent(
      activeEdge,
      currentSizePercent,
      e.key,
      e.shiftKey,
    );
    if (nextPercent === null) return;
    e.preventDefault();
    e.stopPropagation();
    void onResizePercentStep?.(activeEdge, nextPercent);
  };

  return (
    <div
      role="separator"
      tabIndex={0}
      aria-orientation={spec.ariaOrientation}
      aria-label={spec.ariaLabel}
      aria-valuemin={EDGE_SIZE_MIN_PERCENT}
      aria-valuemax={EDGE_SIZE_MAX_PERCENT}
      aria-valuenow={displayPercent}
      title={spec.title}
      data-testid="edge-drawer-resize-handle"
      data-edge-resize-handle={activeEdge}
      data-inward-side={spec.inwardSide}
      data-resize-axis={spec.axis}
      data-tauri-drag-region="false"
      className={`edge-drawer-resize-handle is-inward-${spec.inwardSide} ${
        isResizing ? 'is-resizing' : ''
      }`}
      style={{ cursor: spec.cursor }}
      onPointerDown={handlePointerDown}
      onKeyDown={handleKeyDown}
    >
      <span className="edge-drawer-resize-grip" aria-hidden="true" />
      {isResizing && (
        <span className="edge-resize-readout" aria-live="polite">
          {displayPercent}%
        </span>
      )}
    </div>
  );
};
