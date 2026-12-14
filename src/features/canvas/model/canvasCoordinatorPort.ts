import { useEffect, useLayoutEffect, useRef } from 'react';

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
  onCanvasActivated?(canvasId: string): Promise<void>;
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
}

export interface GenericCanvasCoordinatorPort
  extends CanvasCrudCoordinatorPort,
    CanvasZonesCoordinatorPort,
    ViewportVisibilityGuardCoordinatorPort {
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
