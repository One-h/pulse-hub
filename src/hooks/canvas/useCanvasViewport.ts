import { useCallback, useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { isEligibleAcpAutoLayoutCard } from '../../canvas-runtime/AutoLayout';
import { isLayoutVisibleOnCanvas } from '../../canvas-runtime/canvasSync';
import { computeAcpCardRenderedBox, computeRenderedBox } from '../../canvas-runtime/cardGeometry';
import {
  areViewportsEqual,
  computeCenterOnBoxViewport,
  computeFitToViewViewport,
  computeRevealBoxViewport,
  computeViewportWorldRect,
  DEFAULT_FIT_BOTTOM_INSET_PX,
  DEFAULT_FIT_TOP_INSET_PX,
  DEFAULT_VIEWPORT,
  sanitizeViewportState,
  type ViewportState,
} from '../../canvas-runtime/Viewport';
import type {
  CanvasViewport,
  DesktopSettings,
  RenderedBox,
  WidgetBundleDto,
} from '../../generated/protocol';
import type { AppCoordinator } from '../../state/appCoordinator';
import { isTauriRuntime } from '../useDesktopSettings';
import {
  loadInitialPreviewViewports,
  persistPreviewViewport,
  removePreviewCanvasViewport,
} from './canvasPreviewStorage';

export interface ViewportContainerMetricsInput {
  width?: number;
  height?: number;
  topInset?: number;
  bottomInset?: number;
}

export function measureViewportSafeMetrics(container?: ViewportContainerMetricsInput): {
  width: number;
  height: number;
  topInset: number;
  bottomInset: number;
} {
  const rootRect =
    typeof document !== 'undefined'
      ? document.querySelector('.hybrid-canvas-root')?.getBoundingClientRect()
      : undefined;
  const measuredW =
    container?.width ??
    (rootRect && rootRect.width > 0
      ? rootRect.width
      : typeof window !== 'undefined'
        ? window.innerWidth
        : 1280);
  const measuredH =
    container?.height ??
    (rootRect && rootRect.height > 0
      ? rootRect.height
      : typeof window !== 'undefined'
        ? window.innerHeight
        : 800);

  let topInset = container?.topInset ?? DEFAULT_FIT_TOP_INSET_PX;
  let bottomInset = container?.bottomInset ?? DEFAULT_FIT_BOTTOM_INSET_PX;
  if (typeof document !== 'undefined') {
    if (container?.topInset === undefined) {
      const hudRect = document.querySelector('.hud-dock')?.getBoundingClientRect();
      if (hudRect && hudRect.height > 0) {
        topInset = Math.max(DEFAULT_FIT_TOP_INSET_PX, Math.ceil(hudRect.bottom + 8));
      }
    }
    if (container?.bottomInset === undefined) {
      const bottomRect = document.querySelector('.bottom-dock')?.getBoundingClientRect();
      if (bottomRect && bottomRect.height > 0) {
        bottomInset = Math.max(
          DEFAULT_FIT_BOTTOM_INSET_PX,
          Math.ceil(measuredH - bottomRect.top + 8),
        );
      }
    }
  }
  return { width: measuredW, height: measuredH, topInset, bottomInset };
}

export interface UseCanvasViewportParams {
  desktopSettingsRef: React.MutableRefObject<DesktopSettings>;
  bundlesRef: React.MutableRefObject<WidgetBundleDto[]>;
  coordinator: AppCoordinator;
}

export function useCanvasViewport({
  desktopSettingsRef,
  bundlesRef,
  coordinator,
}: UseCanvasViewportParams) {
  const viewportsByCanvasRef = useRef<Record<string, ViewportState>>(
    loadInitialPreviewViewports(),
  );
  const [viewport, setViewportState] = useState<ViewportState>(() => {
    const initialCid = desktopSettingsRef.current.activeCanvasId;
    return viewportsByCanvasRef.current[initialCid]
      ? { ...viewportsByCanvasRef.current[initialCid] }
      : { ...DEFAULT_VIEWPORT };
  });
  const viewportRef = useRef<ViewportState>(viewport);
  const userViewportSeqRef = useRef<number>(0);
  const [viewportAnimating, setViewportAnimating] = useState(false);
  const viewportAnimTimerRef = useRef<number | null>(null);
  const viewportPersistTimerRef = useRef<number | null>(null);
  const pendingTauriViewportRef = useRef<{ canvasId: string; viewport: ViewportState } | null>(
    null,
  );

  const clearViewportAnimation = useCallback(() => {
    if (viewportAnimTimerRef.current !== null && typeof window !== 'undefined') {
      window.clearTimeout(viewportAnimTimerRef.current);
      viewportAnimTimerRef.current = null;
    }
    setViewportAnimating(false);
  }, []);

  const triggerViewportAnimation = useCallback(() => {
    if (typeof window === 'undefined') return;
    if (viewportAnimTimerRef.current !== null) {
      window.clearTimeout(viewportAnimTimerRef.current);
    }
    setViewportAnimating(true);
    viewportAnimTimerRef.current = window.setTimeout(() => {
      viewportAnimTimerRef.current = null;
      setViewportAnimating(false);
    }, 250);
  }, []);

  const flushPendingViewportSave = useCallback(() => {
    if (viewportPersistTimerRef.current !== null && typeof window !== 'undefined') {
      window.clearTimeout(viewportPersistTimerRef.current);
      viewportPersistTimerRef.current = null;
    }
    const pending = pendingTauriViewportRef.current;
    if (pending && isTauriRuntime()) {
      pendingTauriViewportRef.current = null;
      void invoke<CanvasViewport>('save_canvas_viewport', {
        canvasId: pending.canvasId,
        viewport: pending.viewport,
      }).catch(() => undefined);
    }
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleUnload = () => {
      flushPendingViewportSave();
    };
    window.addEventListener('beforeunload', handleUnload);
    window.addEventListener('pagehide', handleUnload);
    return () => {
      window.removeEventListener('beforeunload', handleUnload);
      window.removeEventListener('pagehide', handleUnload);
      if (viewportAnimTimerRef.current !== null) {
        window.clearTimeout(viewportAnimTimerRef.current);
        viewportAnimTimerRef.current = null;
      }
      flushPendingViewportSave();
    };
  }, [flushPendingViewportSave]);

  const persistViewportForCanvas = useCallback(
    (cid: string, nextViewport: ViewportState, immediate = false) => {
      const sanitized = sanitizeViewportState(nextViewport);
      viewportsByCanvasRef.current = {
        ...viewportsByCanvasRef.current,
        [cid]: sanitized,
      };
      if (!isTauriRuntime()) {
        persistPreviewViewport(cid, sanitized);
        return;
      }
      if (viewportPersistTimerRef.current !== null && typeof window !== 'undefined') {
        window.clearTimeout(viewportPersistTimerRef.current);
        viewportPersistTimerRef.current = null;
      }
      if (immediate || typeof window === 'undefined') {
        pendingTauriViewportRef.current = null;
        void invoke<CanvasViewport>('save_canvas_viewport', {
          canvasId: cid,
          viewport: sanitized,
        }).catch(() => undefined);
        return;
      }
      pendingTauriViewportRef.current = { canvasId: cid, viewport: sanitized };
      viewportPersistTimerRef.current = window.setTimeout(() => {
        viewportPersistTimerRef.current = null;
        flushPendingViewportSave();
      }, 180);
    },
    [flushPendingViewportSave],
  );

  const setViewport = useCallback(
    (nextOrUpdater: React.SetStateAction<ViewportState>) => {
      clearViewportAnimation();
      userViewportSeqRef.current += 1;
      const rawNext =
        typeof nextOrUpdater === 'function' ? nextOrUpdater(viewportRef.current) : nextOrUpdater;
      const sanitized = sanitizeViewportState(rawNext);
      viewportRef.current = sanitized;
      setViewportState(sanitized);
      persistViewportForCanvas(desktopSettingsRef.current.activeCanvasId, sanitized, false);
    },
    [clearViewportAnimation, desktopSettingsRef, persistViewportForCanvas],
  );

  const hydrateCanvasViewports = useCallback(
    (saved: Record<string, CanvasViewport>, targetCanvasId?: string) => {
      const normalized: Record<string, ViewportState> = {};
      for (const [cid, vp] of Object.entries(saved)) {
        const cleanId = cid.trim();
        if (!cleanId) continue;
        normalized[cleanId] = sanitizeViewportState(vp);
      }
      viewportsByCanvasRef.current = normalized;
      const cid = targetCanvasId ?? desktopSettingsRef.current.activeCanvasId;
      const next = normalized[cid] ? { ...normalized[cid] } : { ...DEFAULT_VIEWPORT };
      if (!areViewportsEqual(viewportRef.current, next)) {
        viewportRef.current = next;
        setViewportState(next);
      } else {
        viewportRef.current = next;
      }
    },
    [desktopSettingsRef],
  );

  const applyRecoveredViewport = useCallback(
    (next: ViewportState, canvasId?: string) => {
      const cid = canvasId ?? desktopSettingsRef.current.activeCanvasId;
      const sanitized = sanitizeViewportState(next);
      clearViewportAnimation();
      if (areViewportsEqual(viewportRef.current, sanitized)) {
        return;
      }
      viewportRef.current = sanitized;
      setViewportState(sanitized);
      persistViewportForCanvas(cid, sanitized, true);
    },
    [clearViewportAnimation, desktopSettingsRef, persistViewportForCanvas],
  );

  const syncViewportOnCanvasSwitch = useCallback(
    (nextCanvasId: string) => {
      clearViewportAnimation();
      flushPendingViewportSave();
      const saved = viewportsByCanvasRef.current[nextCanvasId];
      const nextViewport = saved ? { ...saved } : { ...DEFAULT_VIEWPORT };
      viewportRef.current = nextViewport;
      setViewportState(nextViewport);
    },
    [clearViewportAnimation, flushPendingViewportSave],
  );

  const removeCanvasViewport = useCallback((canvasId: string, persistPreview = false) => {
    const nextViewports = { ...viewportsByCanvasRef.current };
    delete nextViewports[canvasId];
    viewportsByCanvasRef.current = nextViewports;
    if (persistPreview) {
      removePreviewCanvasViewport(canvasId);
    }
  }, []);

  const handleEdgeAdaptViewportSync = useCallback(
    (isEdgeAdapted: boolean) => {
      clearViewportAnimation();
      if (isEdgeAdapted) {
        const zero = { ...DEFAULT_VIEWPORT };
        viewportRef.current = zero;
        setViewportState(zero);
        return;
      }
      const cid = desktopSettingsRef.current.activeCanvasId;
      const restored = viewportsByCanvasRef.current[cid]
        ? { ...viewportsByCanvasRef.current[cid] }
        : { ...DEFAULT_VIEWPORT };
      viewportRef.current = restored;
      setViewportState(restored);
    },
    [clearViewportAnimation, desktopSettingsRef],
  );

  const handleResetViewport = useCallback(() => {
    userViewportSeqRef.current += 1;
    triggerViewportAnimation();
    const zero = { ...DEFAULT_VIEWPORT };
    viewportRef.current = zero;
    setViewportState(zero);
    persistViewportForCanvas(desktopSettingsRef.current.activeCanvasId, zero, true);
  }, [desktopSettingsRef, persistViewportForCanvas, triggerViewportAnimation]);

  const commitViewport = useCallback(
    (next: ViewportState) => {
      clearViewportAnimation();
      userViewportSeqRef.current += 1;
      const sanitized = sanitizeViewportState(next);
      viewportRef.current = sanitized;
      setViewportState(sanitized);
      persistViewportForCanvas(desktopSettingsRef.current.activeCanvasId, sanitized, true);
    },
    [clearViewportAnimation, desktopSettingsRef, persistViewportForCanvas],
  );

  const applyAnimatedViewport = useCallback(
    (next: ViewportState, canvasId?: string) => {
      const cid = canvasId ?? desktopSettingsRef.current.activeCanvasId;
      userViewportSeqRef.current += 1;
      triggerViewportAnimation();
      const sanitized = sanitizeViewportState(next);
      viewportRef.current = sanitized;
      setViewportState(sanitized);
      persistViewportForCanvas(cid, sanitized, true);
    },
    [desktopSettingsRef, persistViewportForCanvas, triggerViewportAnimation],
  );

  const jumpViewport = useCallback(
    (next: ViewportState) => {
      applyAnimatedViewport(next);
    },
    [applyAnimatedViewport],
  );

  const handleFitToView = useCallback(
    (container?: ViewportContainerMetricsInput) => {
      const cid = desktopSettingsRef.current.activeCanvasId;
      const boxes: RenderedBox[] = [];
      for (const b of bundlesRef.current) {
        if (b.layout && isLayoutVisibleOnCanvas(b.layout, cid) && !b.layout.pinned) {
          boxes.push(computeRenderedBox(b.layout, b.package));
        }
      }
      for (const session of coordinator.getAcpSessions()) {
        if (isEligibleAcpAutoLayoutCard(session, cid)) {
          boxes.push(computeAcpCardRenderedBox(session));
        }
      }

      const { width, height, topInset, bottomInset } = measureViewportSafeMetrics(container);
      const next =
        computeFitToViewViewport(boxes, { width, height }, { topInset, bottomInset }) ?? {
          ...DEFAULT_VIEWPORT,
        };
      applyAnimatedViewport(next, cid);
    },
    [applyAnimatedViewport, bundlesRef, coordinator, desktopSettingsRef],
  );

  const handleCenterOnBox = useCallback(
    (
      box: RenderedBox,
      container?: ViewportContainerMetricsInput,
      canvasId?: string,
      options?: { minComfortScale?: number; maxComfortScale?: number },
    ) => {
      const cid = canvasId ?? desktopSettingsRef.current.activeCanvasId;
      const { width, height, topInset, bottomInset } = measureViewportSafeMetrics(container);
      const baseViewport =
        viewportsByCanvasRef.current[cid] ?? viewportRef.current ?? DEFAULT_VIEWPORT;
      const next = computeCenterOnBoxViewport(
        box,
        { width, height },
        baseViewport,
        { topInset, bottomInset, ...options },
      );
      applyAnimatedViewport(next, cid);
    },
    [applyAnimatedViewport, desktopSettingsRef],
  );

  const handleRevealBox = useCallback(
    (box: RenderedBox, container?: ViewportContainerMetricsInput, canvasId?: string) => {
      const cid = canvasId ?? desktopSettingsRef.current.activeCanvasId;
      const { width, height, topInset, bottomInset } = measureViewportSafeMetrics(container);
      const baseViewport =
        viewportsByCanvasRef.current[cid] ?? viewportRef.current ?? DEFAULT_VIEWPORT;
      const next = computeRevealBoxViewport(
        box,
        { width, height },
        baseViewport,
        { topInset, bottomInset },
      );
      if (!areViewportsEqual(baseViewport, next)) {
        applyAnimatedViewport(next, cid);
      }
    },
    [applyAnimatedViewport, desktopSettingsRef],
  );

  const handleFitBoxesToView = useCallback(
    (
      boxes: readonly RenderedBox[],
      container?: ViewportContainerMetricsInput,
      canvasId?: string,
    ) => {
      if (boxes.length === 0) return;
      const cid = canvasId ?? desktopSettingsRef.current.activeCanvasId;
      const { width, height, topInset, bottomInset } = measureViewportSafeMetrics(container);
      const next =
        computeFitToViewViewport([...boxes], { width, height }, { topInset, bottomInset }) ??
        computeCenterOnBoxViewport(boxes[0], { width, height }, viewportRef.current, {
          topInset,
          bottomInset,
        });
      applyAnimatedViewport(next, cid);
    },
    [applyAnimatedViewport, desktopSettingsRef],
  );

  const getViewportWorldRect = useCallback(
    (container?: ViewportContainerMetricsInput): RenderedBox => {
      const { width, height, topInset, bottomInset } = measureViewportSafeMetrics(container);
      return computeViewportWorldRect(
        viewportRef.current,
        { width, height },
        { topInset, bottomInset },
      );
    },
    [],
  );

  return {
    viewport,
    viewportRef,
    userViewportSeqRef,
    viewportAnimating,
    setViewport,
    commitViewport,
    jumpViewport,
    hydrateCanvasViewports,
    applyRecoveredViewport,
    syncViewportOnCanvasSwitch,
    removeCanvasViewport,
    handleResetViewport,
    handleFitToView,
    handleCenterOnBox,
    handleRevealBox,
    handleFitBoxesToView,
    handleEdgeAdaptViewportSync,
    getViewportWorldRect,
  };
}
