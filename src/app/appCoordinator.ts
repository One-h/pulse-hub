import { createContext, useContext, useEffect, useLayoutEffect, useRef } from 'react';
import type {
  AcpRouteDispatchEvent,
  AcpSessionCardRecord,
  ActionSpec,
  BusEvent,
  CanvasLayoutItem,
  RuntimeInfo,
  WidgetBundle,
  WidgetPackage,
} from '@contracts';
import type { PreviewAcpRouteDeliveryResult } from '@features/notifications';

export interface BusArtifactSignalEvent {
  kind: 'widget_updated' | 'layout_updated' | 'widget_deleted';
  event: BusEvent;
}

export interface AppCoordinatorEventMap {
  activeCanvasChanged: { nextCanvasId: string };
  canvasHydrated: { canvasId: string; reason: 'bootstrap' | 'switch' };
  widgetsLoaded: { canvasId: string };
  busArtifactSignal: BusArtifactSignalEvent;
  windowHidden: undefined;
  canvasDeleted: { canvasId: string };
  hitlTrayOpened: undefined;
  notificationCenterOpened: undefined;
}

export type AppCoordinatorEventName = keyof AppCoordinatorEventMap;

export interface AppCoordinatorCommandMap {
  dispatchEventsToWidgets: (
    events: BusEvent[],
    targetBundles: WidgetBundle[],
    persistInTauri: boolean,
  ) => Promise<void>;
  emitPulseEvents: (events: readonly BusEvent[]) => void;
  executeAiAction: (
    bundle: WidgetBundle,
    action: ActionSpec,
    confirmed: boolean,
    payload?: Record<string, unknown>,
  ) => Promise<void>;
  applyAcpLayouts: (items: readonly CanvasLayoutItem[], persist: boolean) => void;
  loadAcpSessions: (canvasId?: string) => Promise<void>;
  deliverPreviewAcpRoute: (
    dispatch: AcpRouteDispatchEvent,
  ) => Promise<PreviewAcpRouteDeliveryResult>;
  syncArtifactFeedbackRules: (
    action: 'sync' | 'disable' | 'cleanup',
    pkgOrWidgetId: WidgetPackage | string,
    enabled?: boolean,
  ) => Promise<void>;
  evaluatePreviewNotificationEvents: (events: readonly BusEvent[]) => void;
  refreshNotificationData: () => Promise<void>;
}

export type AppCoordinatorCommandName = keyof AppCoordinatorCommandMap;

type AnyEventListener = (payload: unknown) => void;

const MAX_RECENT_TOPIC_EVENTS = 256;

const useIsomorphicLayoutEffect =
  typeof window !== 'undefined' ? useLayoutEffect : useEffect;

/**
 * Type-safe in-memory frontend coordinator that replaces ad-hoc circular
 * `MutableRefObject` bridges between domain hooks in `App.tsx`.
 *
 * - Events (`on` / `emit`): unidirectional pub/sub for cross-domain notifications
 *   (canvas switches, canvas deletion, window hiding, drawer mutual exclusion).
 * - Commands (`registerHandler` / invoke methods): explicit single-owner command
 *   dispatch (widget bus event dispatch, pulse emissions, AI action execution,
 *   ACP auto-layout sync, preview ACP route delivery).
 * - Shared caches & readers: read-only access to current ACP sessions, runtime
 *   info, last per-widget bus event, and most recent per-topic bus event.
 */
export class AppCoordinator {
  private readonly listeners = new Map<AppCoordinatorEventName, Set<AnyEventListener>>();
  private readonly handlers: Partial<AppCoordinatorCommandMap> = {};
  private acpSessionsReader: () => readonly AcpSessionCardRecord[] = () => [];
  private runtimeInfoReader: () => RuntimeInfo | null = () => null;
  private readonly lastWidgetEvents = new Map<string, BusEvent>();
  private readonly recentTopicEvents = new Map<string, BusEvent>();

  on<K extends AppCoordinatorEventName>(
    event: K,
    listener: (payload: AppCoordinatorEventMap[K]) => void,
  ): () => void {
    let bucket = this.listeners.get(event);
    if (!bucket) {
      bucket = new Set();
      this.listeners.set(event, bucket);
    }
    const fn = listener as AnyEventListener;
    bucket.add(fn);
    return () => {
      const current = this.listeners.get(event);
      if (!current) return;
      current.delete(fn);
      if (current.size === 0) {
        this.listeners.delete(event);
      }
    };
  }

  emit<K extends AppCoordinatorEventName>(
    event: K,
    ...args: AppCoordinatorEventMap[K] extends undefined
      ? [payload?: undefined]
      : [payload: AppCoordinatorEventMap[K]]
  ): void {
    const bucket = this.listeners.get(event);
    if (!bucket || bucket.size === 0) return;
    const payload = args[0];
    for (const listener of Array.from(bucket)) {
      listener(payload);
    }
  }

  registerHandler<K extends AppCoordinatorCommandName>(
    name: K,
    handler: AppCoordinatorCommandMap[K],
  ): () => void {
    this.handlers[name] = handler;
    return () => {
      if (this.handlers[name] === handler) {
        delete this.handlers[name];
      }
    };
  }

  hasHandler(name: AppCoordinatorCommandName): boolean {
    return typeof this.handlers[name] === 'function';
  }

  async dispatchEventsToWidgets(
    events: BusEvent[],
    targetBundles: WidgetBundle[],
    persistInTauri: boolean,
  ): Promise<void> {
    const handler = this.handlers.dispatchEventsToWidgets;
    if (handler) {
      await handler(events, targetBundles, persistInTauri);
    }
  }

  emitPulseEvents(events: readonly BusEvent[]): void {
    this.handlers.emitPulseEvents?.(events);
  }

  async executeAiAction(
    bundle: WidgetBundle,
    action: ActionSpec,
    confirmed: boolean,
    payload?: Record<string, unknown>,
  ): Promise<boolean> {
    const handler = this.handlers.executeAiAction;
    if (!handler) return false;
    await handler(bundle, action, confirmed, payload);
    return true;
  }

  applyAcpLayouts(items: readonly CanvasLayoutItem[], persist: boolean): void {
    this.handlers.applyAcpLayouts?.(items, persist);
  }

  async loadAcpSessions(canvasId?: string): Promise<void> {
    const handler = this.handlers.loadAcpSessions;
    if (handler) {
      await handler(canvasId);
    }
  }

  async onCanvasActivated(canvasId: string): Promise<void> {
    await this.loadAcpSessions(canvasId);
  }

  async deliverPreviewAcpRoute(
    dispatch: AcpRouteDispatchEvent,
  ): Promise<PreviewAcpRouteDeliveryResult> {
    const handler = this.handlers.deliverPreviewAcpRoute;
    if (!handler) {
      return { ok: false, error: 'unavailable' };
    }
    return handler(dispatch);
  }

  async syncArtifactFeedbackRules(
    action: 'sync' | 'disable' | 'cleanup',
    pkgOrWidgetId: WidgetPackage | string,
    enabled?: boolean,
  ): Promise<void> {
    const handler = this.handlers.syncArtifactFeedbackRules;
    if (handler) {
      await handler(action, pkgOrWidgetId, enabled);
    }
  }

  evaluatePreviewNotificationEvents(events: readonly BusEvent[]): void {
    this.handlers.evaluatePreviewNotificationEvents?.(events);
  }

  async refreshNotificationData(): Promise<void> {
    const handler = this.handlers.refreshNotificationData;
    if (handler) {
      await handler();
    }
  }

  registerAcpSessionsReader(reader: () => readonly AcpSessionCardRecord[]): () => void {
    this.acpSessionsReader = reader;
    return () => {
      if (this.acpSessionsReader === reader) {
        this.acpSessionsReader = () => [];
      }
    };
  }

  getAcpSessions(): readonly AcpSessionCardRecord[] {
    return this.acpSessionsReader();
  }

  registerRuntimeInfoReader(reader: () => RuntimeInfo | null): () => void {
    this.runtimeInfoReader = reader;
    return () => {
      if (this.runtimeInfoReader === reader) {
        this.runtimeInfoReader = () => null;
      }
    };
  }

  getRuntimeInfo(): RuntimeInfo | null {
    return this.runtimeInfoReader();
  }

  getLastWidgetEvent(widgetId: string): BusEvent | undefined {
    return this.lastWidgetEvents.get(widgetId);
  }

  setLastWidgetEvent(widgetId: string, event: BusEvent): void {
    this.lastWidgetEvents.set(widgetId, event);
  }

  getRecentTopicEvent(topic: string): BusEvent | undefined {
    return this.recentTopicEvents.get(topic);
  }

  setRecentTopicEvent(topic: string, event: BusEvent): void {
    if (this.recentTopicEvents.has(topic)) {
      this.recentTopicEvents.delete(topic);
    } else if (this.recentTopicEvents.size >= MAX_RECENT_TOPIC_EVENTS) {
      const oldestKey = this.recentTopicEvents.keys().next().value;
      if (oldestKey !== undefined) {
        this.recentTopicEvents.delete(oldestKey);
      }
    }
    this.recentTopicEvents.set(topic, event);
  }

  pruneWidgets(validWidgetIds: ReadonlySet<string>): number {
    let removed = 0;
    for (const widgetId of Array.from(this.lastWidgetEvents.keys())) {
      if (!validWidgetIds.has(widgetId)) {
        this.lastWidgetEvents.delete(widgetId);
        removed += 1;
      }
    }
    return removed;
  }

  getAllRecentTopicEvents(): BusEvent[] {
    return Array.from(this.recentTopicEvents.values());
  }
}

export function createAppCoordinator(): AppCoordinator {
  return new AppCoordinator();
}

export const AppCoordinatorContext = createContext<AppCoordinator | null>(null);

export function useAppCoordinator(): AppCoordinator | null {
  return useContext(AppCoordinatorContext);
}

/**
 * Subscribe a domain hook to a typed `AppCoordinator` event with automatic
 * latest-callback indirection and cleanup on unmount.
 */
export function useCoordinatorEvent<K extends AppCoordinatorEventName>(
  coordinator: AppCoordinator | null | undefined,
  event: K,
  listener: (payload: AppCoordinatorEventMap[K]) => void,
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

/**
 * Register a typed command handler on `AppCoordinator` synchronously after
 * commit (before `useEffect` runs) and unregister it on unmount.
 */
export function useCoordinatorHandler<K extends AppCoordinatorCommandName>(
  coordinator: AppCoordinator | null | undefined,
  name: K,
  handler: AppCoordinatorCommandMap[K],
): void {
  const handlerRef = useRef(handler);
  handlerRef.current = handler;

  useIsomorphicLayoutEffect(() => {
    if (!coordinator) return;
    const stableWrapper = ((...args: unknown[]) =>
      (handlerRef.current as (...a: unknown[]) => unknown)(...args)) as AppCoordinatorCommandMap[K];
    return coordinator.registerHandler(name, stableWrapper);
  }, [coordinator, name]);
}

export { useIsomorphicLayoutEffect };
