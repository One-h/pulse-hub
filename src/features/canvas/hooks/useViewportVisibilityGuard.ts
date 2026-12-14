import { useRef } from 'react';
import type { ViewportState } from '../engine/Viewport';
import { evaluateViewportVisibilityGuard } from '../engine/viewportVisibilityGuard';
import type { CardDescriptor } from '../model/cardRegistry';
import type { DesktopSettings } from '@contracts';
import {
  useCanvasCoordinatorEvent,
  type ViewportVisibilityGuardCoordinatorPort,
} from '../model/canvasCoordinatorPort';
import { measureViewportSafeMetrics } from './useCanvasViewport';

export interface UseViewportVisibilityGuardParams {
  coordinator: ViewportVisibilityGuardCoordinatorPort;
  desktopSettingsRef: React.MutableRefObject<DesktopSettings>;
  getCards: (canvasId: string) => readonly CardDescriptor[];
  viewportRef: React.MutableRefObject<ViewportState>;
  userViewportSeqRef: React.MutableRefObject<number>;
  isEdgeAdapted: boolean;
  applyRecoveredViewport: (next: ViewportState, canvasId?: string) => void;
}

/**
 * Watches `canvasHydrated` lifecycle transitions (startup bootstrap and canvas switches)
 * and ensures unpinned visible stage cards are never stranded outside the recovered
 * viewport, while strictly preserving user-saved viewports when cards are already in
 * view or the user manually moved the viewport.
 */
export function useViewportVisibilityGuard({
  coordinator,
  desktopSettingsRef,
  getCards,
  viewportRef,
  userViewportSeqRef,
  isEdgeAdapted,
  applyRecoveredViewport,
}: UseViewportVisibilityGuardParams): void {
  const isEdgeAdaptedRef = useRef(isEdgeAdapted);
  isEdgeAdaptedRef.current = isEdgeAdapted;
  const getCardsRef = useRef(getCards);
  getCardsRef.current = getCards;
  const switchStartUserSeqRef = useRef<number>(userViewportSeqRef.current);

  useCanvasCoordinatorEvent(coordinator, 'activeCanvasChanged', () => {
    switchStartUserSeqRef.current = userViewportSeqRef.current;
  });

  useCanvasCoordinatorEvent(coordinator, 'canvasHydrated', ({ canvasId, reason }) => {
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
      cards: getCardsRef.current(canvasId),
      viewport: viewportRef.current,
      containerSize: { width, height },
      insets: { topInset, bottomInset },
    });

    if (decision.shouldAdjust && decision.nextViewport) {
      applyRecoveredViewport(decision.nextViewport, canvasId);
    }
  });
}
