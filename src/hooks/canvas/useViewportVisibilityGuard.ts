import { useRef } from 'react';
import type { ViewportState } from '../../canvas-runtime/Viewport';
import { evaluateViewportVisibilityGuard } from '../../canvas-runtime/viewportVisibilityGuard';
import type { DesktopSettings } from '@contracts';
import type { WidgetBundleDto } from '../../canvas-runtime/canvasSync';
import { useCoordinatorEvent, type AppCoordinator } from '../../state/appCoordinator';
import { measureViewportSafeMetrics } from './useCanvasViewport';

export interface UseViewportVisibilityGuardParams {
  coordinator: AppCoordinator;
  desktopSettingsRef: React.MutableRefObject<DesktopSettings>;
  bundlesRef: React.MutableRefObject<WidgetBundleDto[]>;
  viewportRef: React.MutableRefObject<ViewportState>;
  userViewportSeqRef: React.MutableRefObject<number>;
  isEdgeAdapted: boolean;
  applyRecoveredViewport: (next: ViewportState, canvasId?: string) => void;
}

/**
 * Watches `canvasHydrated` lifecycle transitions (startup bootstrap and canvas switches)
 * and ensures unpinned visible ACP cards / stage cards are never stranded outside the
 * recovered viewport, while strictly preserving user-saved viewports when cards are
 * already in view or the user manually moved the viewport.
 */
export function useViewportVisibilityGuard({
  coordinator,
  desktopSettingsRef,
  bundlesRef,
  viewportRef,
  userViewportSeqRef,
  isEdgeAdapted,
  applyRecoveredViewport,
}: UseViewportVisibilityGuardParams): void {
  const isEdgeAdaptedRef = useRef(isEdgeAdapted);
  isEdgeAdaptedRef.current = isEdgeAdapted;
  const switchStartUserSeqRef = useRef<number>(userViewportSeqRef.current);

  useCoordinatorEvent(coordinator, 'activeCanvasChanged', () => {
    switchStartUserSeqRef.current = userViewportSeqRef.current;
  });

  useCoordinatorEvent(coordinator, 'canvasHydrated', ({ canvasId, reason }) => {
    if (isEdgeAdaptedRef.current) {
      return;
    }
    if (desktopSettingsRef.current.activeCanvasId !== canvasId) {
      return;
    }
    if (reason === 'bootstrap' && userViewportSeqRef.current > 0) {
      return;
    }
    if (reason === 'switch' && userViewportSeqRef.current !== switchStartUserSeqRef.current) {
      return;
    }

    const { width, height, topInset, bottomInset } = measureViewportSafeMetrics();
    const decision = evaluateViewportVisibilityGuard({
      canvasId,
      bundles: bundlesRef.current,
      acpSessions: coordinator.getAcpSessions(),
      viewport: viewportRef.current,
      containerSize: { width, height },
      insets: { topInset, bottomInset },
    });

    if (decision.shouldAdjust && decision.nextViewport) {
      applyRecoveredViewport(decision.nextViewport, canvasId);
    }
  });
}
