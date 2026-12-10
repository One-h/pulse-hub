import { createContext, useCallback, useContext, useSyncExternalStore } from 'react';
import { DEFAULT_VIEWPORT, type ViewportState } from '../canvas-runtime/Viewport';
import type { ViewportStore } from './viewportStore';

const NOOP_SUBSCRIBE = () => () => {};

export const ViewportStoreContext = createContext<ViewportStore | null>(null);

export function useOptionalViewportStore(): ViewportStore | null {
  return useContext(ViewportStoreContext);
}

export function useViewportStore(): ViewportStore {
  const store = useContext(ViewportStoreContext);
  if (!store) {
    throw new Error('useViewportStore must be used inside <ViewportStoreContext.Provider>');
  }
  return store;
}

export function useCommittedViewport(fallback?: ViewportState): ViewportState {
  const store = useContext(ViewportStoreContext);
  const subscribe = useCallback(
    (listener: () => void) => (store ? store.subscribe(listener) : NOOP_SUBSCRIBE),
    [store],
  );
  const getSnapshot = useCallback(
    () => (fallback !== undefined ? fallback : store ? store.getSnapshot() : DEFAULT_VIEWPORT),
    [fallback, store],
  );
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export function useViewportAnimating(fallback?: boolean): boolean {
  const store = useContext(ViewportStoreContext);
  const subscribe = useCallback(
    (listener: () => void) => (store ? store.subscribe(listener) : NOOP_SUBSCRIBE),
    [store],
  );
  const getSnapshot = useCallback(
    () => (fallback !== undefined ? fallback : store ? store.isViewportAnimating() : false),
    [fallback, store],
  );
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export function useViewportZoomPercent(fallbackScale?: number): number {
  const store = useContext(ViewportStoreContext);
  const subscribe = useCallback(
    (listener: () => void) => (store ? store.subscribe(listener) : NOOP_SUBSCRIBE),
    [store],
  );
  const getSnapshot = useCallback(
    () =>
      fallbackScale !== undefined
        ? Math.round(fallbackScale * 100)
        : store
          ? store.getZoomPercent()
          : Math.round(DEFAULT_VIEWPORT.scale * 100),
    [fallbackScale, store],
  );
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
