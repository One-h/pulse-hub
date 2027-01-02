import { createContext, useContext } from 'react';
import { KeyedExternalStore, useKeyedStoreValue } from '@shared/lib/keyedExternalStore';

export type WidgetRuntimeState = Record<string, unknown>;
export type WidgetStateMap = Record<string, WidgetRuntimeState>;

export const EMPTY_WIDGET_STATE: WidgetRuntimeState = Object.freeze({});

/**
 * External per-widget runtime state store.
 *
 * High-frequency Event Bus `onEvent` updates write here directly instead of
 * triggering `App` top-level `setState`. Each `WidgetCardFrame` (or open
 * `ArtifactFocusModal`) subscribes only to its own `widgetId` via React 19
 * `useSyncExternalStore`.
 */
export class WidgetRuntimeStore {
  private readonly store: KeyedExternalStore<WidgetRuntimeState>;

  constructor(initial?: Readonly<WidgetStateMap>) {
    this.store = new KeyedExternalStore<WidgetRuntimeState>(initial);
  }

  getState(widgetId: string): WidgetRuntimeState | undefined {
    return this.store.get(widgetId);
  }

  getStateOrFallback(
    widgetId: string,
    fallback: WidgetRuntimeState = EMPTY_WIDGET_STATE,
  ): WidgetRuntimeState {
    return this.store.get(widgetId) ?? fallback;
  }

  /**
   * Read-only snapshot of all widget states (for `toContext`, AI Actions,
   * tests, and debugging).
   */
  getSnapshot(): Readonly<WidgetStateMap> {
    return this.store.getSnapshot();
  }

  setState(widgetId: string, nextState: WidgetRuntimeState): boolean {
    return this.store.set(widgetId, nextState);
  }

  updateState(
    widgetId: string,
    updater: (prev: WidgetRuntimeState | undefined) => WidgetRuntimeState,
  ): boolean {
    return this.store.update(widgetId, updater);
  }

  /**
   * Seed missing widget states from freshly loaded bundles without overwriting
   * newer live runtime states already in memory.
   */
  mergeStates(nextStates: Readonly<WidgetStateMap>): string[] {
    return this.store.seedMissing(nextStates);
  }

  deleteState(widgetId: string): boolean {
    return this.store.delete(widgetId);
  }

  /**
   * Remove runtime state entries for widgets no longer present in `validWidgetIds`
   * so deleted/uninstalled cards never leak in long-running sessions.
   */
  pruneNotIn(validWidgetIds: ReadonlySet<string>): string[] {
    const snapshot = this.store.getSnapshot();
    const staleIds: string[] = [];
    for (const widgetId of Object.keys(snapshot)) {
      if (!validWidgetIds.has(widgetId)) {
        staleIds.push(widgetId);
      }
    }
    return staleIds.length > 0 ? this.store.deleteMany(staleIds) : [];
  }

  replaceAll(nextStates: Readonly<WidgetStateMap>): string[] {
    return this.store.replaceAll(nextStates);
  }

  subscribeWidget(widgetId: string, listener: () => void): () => void {
    return this.store.subscribeKey(widgetId, listener);
  }

  subscribe(listener: () => void): () => void {
    return this.store.subscribe(listener);
  }

  /** @internal */
  getInternalStore(): KeyedExternalStore<WidgetRuntimeState> {
    return this.store;
  }
}

export function createWidgetRuntimeStore(initial?: Readonly<WidgetStateMap>): WidgetRuntimeStore {
  return new WidgetRuntimeStore(initial);
}

export const WidgetRuntimeStoreContext = createContext<WidgetRuntimeStore | null>(null);

export function useWidgetRuntimeStore(): WidgetRuntimeStore | null {
  return useContext(WidgetRuntimeStoreContext);
}

/**
 * Subscribe only to a single `widgetId`'s runtime state.
 * Pass `null` for `widgetId` to disable subscription (e.g. when a prop override
 * is explicitly provided or a modal is closed).
 */
export function useWidgetState(
  widgetId: string | null | undefined,
  storeOverride?: WidgetRuntimeStore | null,
): WidgetRuntimeState | undefined {
  const ctxStore = useWidgetRuntimeStore();
  const activeStore = storeOverride ?? ctxStore;
  return useKeyedStoreValue(activeStore?.getInternalStore(), widgetId);
}
