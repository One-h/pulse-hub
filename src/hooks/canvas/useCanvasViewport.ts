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
import type { CanvasViewport, DesktopSettings, RenderedBox } from '@contracts';
import type { WidgetBundleDto } from '../../canvas-runtime/canvasSync';
import type { AppCoordinator } from '../../state/appCoordinator';
import { createViewportStore, type ViewportStore } from '../../state/viewportStore';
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
  viewportStore?: ViewportStore;
}

export function useCanvasViewport({
  desktopSettingsRef,
  bundlesRef,
  coordinator,
  viewportStore: viewportStoreProp,
}: UseCanvasViewportParams) {
  const viewportsByCanvasRef = useRef<Record<string, ViewportState>>(
    loadInitialPreviewViewports(),
  );
  const [fallbackStore] = useState<ViewportStore>(() => createViewportStore());
  const viewportStore = viewportStoreProp ?? fallbackStore;
  const initializedStoreRef = useRef(false);
  if (!initializedStoreRef.current) {
    initializedStoreRef.current = true;
    const initialCid = desktopSettingsRef.current.activeCanvasId ?? 'default';
    const initialVp = viewportsByCanvasRef.current[initialCid]
      ? { ...viewportsByCanvasRef.current[initialCid] }
      : { ...DEFAULT_VIEWPORT };
    viewportStore.commit(initialVp, { animating: false });
  }
  const viewportRef = useRef<ViewportState>(viewportStore.getLiveViewport());
  const userViewportSeqRef = useRef<number>(0);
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
    viewportStore.setAnimating(false);
  }, [viewportStore]);

  const triggerViewportAnimation = useCallback(() => {
    if (typeof window === 'undefined') return;
    if (viewportAnimTimerRef.current !== null) {
      window.clearTimeout(viewportAnimTimerRef.current);
    }
    viewportStore.setAnimating(true);
    viewportAnimTimerRef.current = window.setTimeout(() => {
      viewportAnimTimerRef.current = null;
      viewportStore.setAnimating(false);
    }, 250);
  }, [viewportStore]);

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

  const applyFastPathViewport = useCallback(
    (nextOrUpdater: React.SetStateAction<ViewportState>): ViewportState => {
      if (viewportAnimTimerRef.current !== null && typeof window !== 'undefined') {
        window.clearTimeout(viewportAnimTimerRef.current);
        viewportAnimTimerRef.current = null;
      }
      const rawNext =
        typeof nextOrUpdater === 'function' ? nextOrUpdater(viewportRef.current) : nextOrUpdater;
      const sanitized = sanitizeViewportState(rawNext);
      viewportRef.current = sanitized;
      viewportStore.setLive(sanitized);
      return sanitized;
    },
    [viewportStore],
  );

  const commitFastPathViewport = useCallback(
    (nextOverride?: ViewportState) => {
      clearViewportAnimation();
      userViewportSeqRef.current += 1;
      const sanitized = sanitizeViewportState(nextOverride ?? viewportRef.current);
      viewportRef.current = sanitized;
      viewportStore.commit(sanitized, { animating: false });
      persistViewportForCanvas(desktopSettingsRef.current.activeCanvasId ?? 'default', sanitized, false);
    },
    [clearViewportAnimation, desktopSettingsRef, persistViewportForCanvas, viewportStore],
  );

  const setViewport = useCallback(
    (nextOrUpdater: React.SetStateAction<ViewportState>) => {
      clearViewportAnimation();
      userViewportSeqRef.current += 1;
      const rawNext =
        typeof nextOrUpdater === 'function' ? nextOrUpdater(viewportRef.current) : nextOrUpdater;
      const sanitized = sanitizeViewportState(rawNext);
      viewportRef.current = sanitized;
      viewportStore.commit(sanitized, { animating: false });
      persistViewportForCanvas(desktopSettingsRef.current.activeCanvasId ?? 'default', sanitized, false);
    },
    [clearViewportAnimation, desktopSettingsRef, persistViewportForCanvas, viewportStore],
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
      const cid = targetCanvasId ?? desktopSettingsRef.current.activeCanvasId ?? 'default';
      const next = normalized[cid] ? { ...normalized[cid] } : { ...DEFAULT_VIEWPORT };
      viewportRef.current = next;
      if (!areViewportsEqual(viewportStore.getSnapshot(), next)) {
        viewportStore.commit(next, { animating: false });
      }
    },
    [desktopSettingsRef, viewportStore],
  );

  const applyRecoveredViewport = useCallback(
    (next: ViewportState, canvasId?: string) => {
      const cid = canvasId ?? desktopSettingsRef.current.activeCanvasId ?? 'default';
      const sanitized = sanitizeViewportState(next);
      clearViewportAnimation();
      if (areViewportsEqual(viewportRef.current, sanitized)) {
        return;
      }
      viewportRef.current = sanitized;
      viewportStore.commit(sanitized, { animating: false });
      persistViewportForCanvas(cid, sanitized, true);
    },
    [clearViewportAnimation, desktopSettingsRef, persistViewportForCanvas, viewportStore],
  );

  const syncViewportOnCanvasSwitch = useCallback(
    (nextCanvasId: string) => {
      clearViewportAnimation();
      flushPendingViewportSave();
      const saved = viewportsByCanvasRef.current[nextCanvasId];
      const nextViewport = saved ? { ...saved } : { ...DEFAULT_VIEWPORT };
      viewportRef.current = nextViewport;
      viewportStore.commit(nextViewport, { animating: false });
    },
    [clearViewportAnimation, flushPendingViewportSave, viewportStore],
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
        viewportStore.commit(zero, { animating: false });
        return;
      }
      const cid = desktopSettingsRef.current.activeCanvasId ?? 'default';
      const restored = viewportsByCanvasRef.current[cid]
        ? { ...viewportsByCanvasRef.current[cid] }
        : { ...DEFAULT_VIEWPORT };
      viewportRef.current = restored;
      viewportStore.commit(restored, { animating: false });
    },
    [clearViewportAnimation, desktopSettingsRef, viewportStore],
  );

  const handleResetViewport = useCallback(() => {
    userViewportSeqRef.current += 1;
    triggerViewportAnimation();
    const zero = { ...DEFAULT_VIEWPORT };
    viewportRef.current = zero;
    viewportStore.commit(zero, { animating: true });
    persistViewportForCanvas(desktopSettingsRef.current.activeCanvasId ?? 'default', zero, true);
  }, [desktopSettingsRef, persistViewportForCanvas, triggerViewportAnimation, viewportStore]);

  const commitViewport = useCallback(
    (next: ViewportState) => {
      clearViewportAnimation();
      userViewportSeqRef.current += 1;
      const sanitized = sanitizeViewportState(next);
      viewportRef.current = sanitized;
      viewportStore.commit(sanitized, { animating: false });
      persistViewportForCanvas(desktopSettingsRef.current.activeCanvasId ?? 'default', sanitized, true);
    },
    [clearViewportAnimation, desktopSettingsRef, persistViewportForCanvas, viewportStore],
  );

  const applyAnimatedViewport = useCallback(
    (next: ViewportState, canvasId?: string) => {
      const cid = canvasId ?? desktopSettingsRef.current.activeCanvasId ?? 'default';
      userViewportSeqRef.current += 1;
      triggerViewportAnimation();
      const sanitized = sanitizeViewportState(next);
      viewportRef.current = sanitized;
      viewportStore.commit(sanitized, { animating: true });
      persistViewportForCanvas(cid, sanitized, true);
    },
    [desktopSettingsRef, persistViewportForCanvas, triggerViewportAnimation, viewportStore],
  );

  const jumpViewport = useCallback(
    (next: ViewportState) => {
      applyAnimatedViewport(next);
    },
    [applyAnimatedViewport],
  );

  const handleFitToView = useCallback(
    (container?: ViewportContainerMetricsInput) => {
      const cid = desktopSettingsRef.current.activeCanvasId ?? 'default';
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
      const cid = canvasId ?? desktopSettingsRef.current.activeCanvasId ?? 'default';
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
      const cid = canvasId ?? desktopSettingsRef.current.activeCanvasId ?? 'default';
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
    viewportStore,
    viewportRef,
    userViewportSeqRef,
    setViewport,
    applyFastPathViewport,
    commitFastPathViewport,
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
