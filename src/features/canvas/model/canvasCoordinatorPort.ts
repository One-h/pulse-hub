import { useEffect, useLayoutEffect, useRef } from 'react';
import type { AcpSessionCardRecord, CanvasLayoutItem } from '@contracts';
import type { ArtifactLiveCoordinator } from '@features/artifacts';
import type {
  WidgetActionsCoordinatorPort,
  WidgetStoreCoordinatorPort,
} from '@features/widgets';

export interface CanvasCoordinatorEventMap {
  activeCanvasChanged: { nextCanvasId: string };
  canvasHydrated: { canvasId: string; reason: 'bootstrap' | 'switch' };
  canvasDeleted: { canvasId: string };
  widgetsLoaded: { canvasId: string };
}

export type CanvasCoordinatorEventName = keyof CanvasCoordinatorEventMap;

export interface CanvasCrudCoordinatorPort {
  emit(event: 'activeCanvasChanged', payload: { nextCanvasId: string }): void;
  emit(event: 'canvasHydrated', payload: { canvasId: string; reason: 'bootstrap' | 'switch' }): void;
  emit(event: 'canvasDeleted', payload: { canvasId: string }): void;
  loadAcpSessions(canvasId?: string): Promise<void>;
}

export interface CanvasViewportCoordinatorPort {
  getAcpSessions(): readonly AcpSessionCardRecord[];
}

export interface CanvasZonesCoordinatorPort {
  on<K extends CanvasCoordinatorEventName>(
    event: K,
    listener: (payload: CanvasCoordinatorEventMap[K]) => void,
  ): () => void;
}

export interface ViewportVisibilityGuardCoordinatorPort {
  on<K extends CanvasCoordinatorEventName>(
    event: K,
    listener: (payload: CanvasCoordinatorEventMap[K]) => void,
  ): () => void;
  getAcpSessions(): readonly AcpSessionCardRecord[];
}

export interface WidgetLayoutsCoordinatorPort {
  getAcpSessions(): readonly AcpSessionCardRecord[];
  applyAcpLayouts(items: readonly CanvasLayoutItem[], persist: boolean): void;
  dispatchEventsToWidgets: WidgetStoreCoordinatorPort['dispatchEventsToWidgets'];
}

export interface CanvasCoordinatorPort
  extends WidgetStoreCoordinatorPort,
    WidgetActionsCoordinatorPort,
    ArtifactLiveCoordinator,
    CanvasCrudCoordinatorPort,
    CanvasViewportCoordinatorPort,
    CanvasZonesCoordinatorPort,
    ViewportVisibilityGuardCoordinatorPort,
    WidgetLayoutsCoordinatorPort {
  on<K extends CanvasCoordinatorEventName>(
    event: K,
    listener: (payload: CanvasCoordinatorEventMap[K]) => void,
  ): () => void;
  emit(event: 'activeCanvasChanged', payload: { nextCanvasId: string }): void;
  emit(event: 'canvasHydrated', payload: { canvasId: string; reason: 'bootstrap' | 'switch' }): void;
  emit(event: 'canvasDeleted', payload: { canvasId: string }): void;
  emit(event: 'widgetsLoaded', payload: { canvasId: string }): void;
}

const useIsomorphicLayoutEffect =
  typeof window !== 'undefined' ? useLayoutEffect : useEffect;

export function useCanvasCoordinatorEvent<K extends CanvasCoordinatorEventName>(
  coordinator: CanvasZonesCoordinatorPort | null | undefined,
  event: K,
  listener: (payload: CanvasCoordinatorEventMap[K]) => void,
): void {
  const listenerRef = useRef(listener);
  listenerRef.current = listener;

  useIsomorphicLayoutEffect(() => {
    if (!coordinator) return;
    return coordinator.on(event, (payload) => {
      listenerRef.current(payload);
    });
  }, [coordinator, event]);
}
