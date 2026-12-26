import {
  HUB_TOPICS,
  HUB_TOPIC_WILDCARD,
  type AcpRoutingHistoryEntry,
  type BusEvent,
  type CanvasLayoutItem,
  type CanvasViewport,
  type DesktopSettings,
  type DesktopStateDto,
  type DetectedAcpAgent,
  type EdgeDirection,
  type EdgeHotkeysStatus,
  type HitlInboxSnapshot,
  type HubBusEvent,
  type HubBusEventHandler,
  type HubTopic,
  type NotificationSettings,
  type NotificationTriggerEvent,
  type ResolvedLocale,
  type RuntimeInfo,
  type WidgetBundle,
} from '@contracts';
import { isPreviewUnsupportedError, sendTestPush } from '@platform/api';
import { detectAcpAgents } from '@platform/api/acp';
import { listCanvasViewports } from '@platform/api/canvas';
import { getRuntimeInfo } from '@platform/api/desktop';
import { listHitlCards } from '@platform/api/hitl';
import { connectBusSocket, type BusSocketConnection } from '@platform/events/busSocket';
import { agentBusHandlers } from '@features/agent';
import { artifactsBusHandlers, type BusArtifactSignalKind } from '@features/artifacts';
import { canvasBusHandlers, type CanvasSyncCoordinator } from '@features/canvas';
import { hitlBusHandlers } from '@features/hitl';
import { notificationsBusHandlers } from '@features/notifications';
import {
  widgetSandbox,
  widgetsBusHandlers,
  type WidgetRuntimeStore,
} from '@features/widgets';

type PersistWidgetStateFn = (widgetId: string, state: Record<string, unknown>) => void;
import {
  dispatchRegisteredBusEvent,
  sortRegisteredBusHandlers,
  type RegisteredBusHandlerEntry,
} from '@platform/events';
import {
  HOST_EVENT_NAMES,
  listenHostEvent,
  type HostEventName,
  type HostEventPayloadMap,
} from '@platform/events/hostEvents';
import { getDictionary } from '@shared/i18n';
import type { DesignTokens } from '@shared/theme/tokens';
import type { ShowToastFn } from '@shared/hooks/useToast';
import type { AppCoordinator } from './appCoordinator';

export const DEFAULT_HUB_SYNC_COALESCE_MS = 120;

type TimerHandle = ReturnType<typeof globalThis.setTimeout>;

export interface CoalescedAsyncLoaderOptions {
  debounceMs?: number;
  now?: () => number;
}

/**
 * Coalesces rapid bursts and overlapping in-flight executions of an async reload
 * function (`loadAcpSessions` / `loadWidgets`).
 */
export class CoalescedAsyncLoader {
  private readonly fn: () => Promise<void>;
  private readonly debounceMs: number;
  private readonly now: () => number;

  private timerId: TimerHandle | null = null;
  private inFlight = false;
  private rerunRequested = false;
  private lastRequestedAt = 0;
  private disposed = false;
  private pendingWaiters: Array<() => void> = [];
  private activeRunWaiters: Array<() => void> = [];

  constructor(fn: () => Promise<void>, options: CoalescedAsyncLoaderOptions = {}) {
    this.fn = fn;
    this.debounceMs = Math.max(0, Math.floor(options.debounceMs ?? DEFAULT_HUB_SYNC_COALESCE_MS));
    this.now = options.now ?? (() => Date.now());
  }

  schedule(): Promise<void> {
    if (this.disposed) return Promise.resolve();
    this.lastRequestedAt = this.now();
    return new Promise<void>((resolve) => {
      this.pendingWaiters.push(resolve);
      if (this.inFlight) {
        this.rerunRequested = true;
        return;
      }
      if (this.timerId !== null) {
        globalThis.clearTimeout(this.timerId);
        this.timerId = null;
      }
      if (this.debounceMs <= 0) {
        void this.execute();
        return;
      }
      this.timerId = globalThis.setTimeout(() => {
        this.timerId = null;
        void this.execute();
      }, this.debounceMs);
    });
  }

  flush(): Promise<void> {
    if (this.disposed) return Promise.resolve();
    if (this.timerId !== null) {
      globalThis.clearTimeout(this.timerId);
      this.timerId = null;
    }
    return new Promise<void>((resolve) => {
      this.pendingWaiters.push(resolve);
      if (this.inFlight) {
        this.rerunRequested = true;
        return;
      }
      void this.execute();
    });
  }

  dispose(): void {
    this.disposed = true;
    if (this.timerId !== null) {
      globalThis.clearTimeout(this.timerId);
      this.timerId = null;
    }
    this.rerunRequested = false;
    this.resolveAll(this.pendingWaiters);
    this.resolveAll(this.activeRunWaiters);
  }

  private resolveAll(list: Array<() => void>): void {
    if (list.length === 0) return;
    const copy = list.splice(0, list.length);
    for (const resolve of copy) {
      resolve();
    }
  }

  private async execute(): Promise<void> {
    if (this.disposed || this.inFlight) return;
    this.inFlight = true;
    const waiters = this.pendingWaiters.splice(0, this.pendingWaiters.length);
    this.activeRunWaiters.push(...waiters);
    try {
      await this.fn();
    } catch {
      // Errors are surfaced by the underlying loader's own toast/error handling
    } finally {
      this.inFlight = false;
      this.resolveAll(this.activeRunWaiters);
      if (!this.disposed && this.rerunRequested) {
        this.rerunRequested = false;
        const elapsed = this.now() - this.lastRequestedAt;
        const delay = Math.max(0, this.debounceMs - elapsed);
        if (delay <= 0) {
          void this.execute();
        } else {
          this.timerId = globalThis.setTimeout(() => {
            this.timerId = null;
            void this.execute();
          }, delay);
        }
      }
    }
  }
}

export interface HubSystemEventHandlers {
  applyHitlSnapshot: (next: HitlInboxSnapshot) => void;
  applyGraphPatch?: (widgetId: string, nextState: Record<string, unknown>) => boolean;
  applyWidgetPatch?: (
    widgetId: string,
    nextState: Record<string, unknown>,
    meta?: { version?: number; updatedAt?: number },
  ) => boolean;
  applyLayoutPatch?: (items: readonly CanvasLayoutItem[], canvasId?: string) => boolean;
  applyLayoutRemoval?: (widgetId: string, canvasId?: string) => boolean;
  applyAcpLayoutPatch?: (items: readonly CanvasLayoutItem[], canvasId?: string) => boolean;
  cancelPendingWidgetState?: (widgetId: string) => boolean;
  loadCanvases: () => Promise<void>;
  loadWidgets: (canvasId?: string) => Promise<void>;
  loadAcpSessions?: (canvasId?: string) => Promise<void>;
  loadZones?: (canvasId?: string) => Promise<void>;
  onAcpAutoResumed?: (sessionIds: string[]) => void;
  refreshNotificationData: () => Promise<void>;
}

function wrapHubHandler<T extends HubTopic, TDeps>(
  _topic: T,
  handler: HubBusEventHandler<T, TDeps>,
): (event: BusEvent, deps: TDeps) => boolean | void | Promise<boolean | void> {
  return (event, deps) => handler(event as HubBusEvent<T>, deps);
}

/**
 * Aggregated `hub.*` system event handlers collected from individual features
 * in deterministic domain order.
 */
export const SYSTEM_HUB_BUS_HANDLERS: readonly RegisteredBusHandlerEntry<HubSystemEventHandlers>[] =
  sortRegisteredBusHandlers<HubSystemEventHandlers>([
    {
      id: `hitl:${HUB_TOPICS.hitlUpdated}`,
      feature: 'hitl',
      pattern: HUB_TOPICS.hitlUpdated,
      order: 10,
      handle: wrapHubHandler(HUB_TOPICS.hitlUpdated, hitlBusHandlers[HUB_TOPICS.hitlUpdated]),
    },
    {
      id: `canvas:${HUB_TOPICS.canvasUpdated}`,
      feature: 'canvas',
      pattern: HUB_TOPICS.canvasUpdated,
      order: 20,
      handle: wrapHubHandler(
        HUB_TOPICS.canvasUpdated,
        canvasBusHandlers[HUB_TOPICS.canvasUpdated],
      ),
    },
    {
      id: `canvas:${HUB_TOPICS.zonesUpdated}`,
      feature: 'canvas',
      pattern: HUB_TOPICS.zonesUpdated,
      order: 21,
      handle: wrapHubHandler(
        HUB_TOPICS.zonesUpdated,
        canvasBusHandlers[HUB_TOPICS.zonesUpdated],
      ),
    },
    {
      id: `agent:${HUB_TOPICS.acpAutoResumed}`,
      feature: 'agent',
      pattern: HUB_TOPICS.acpAutoResumed,
      order: 30,
      handle: wrapHubHandler(
        HUB_TOPICS.acpAutoResumed,
        agentBusHandlers[HUB_TOPICS.acpAutoResumed],
      ),
    },
    {
      id: `agent:${HUB_TOPICS.acpUpdated}`,
      feature: 'agent',
      pattern: HUB_TOPICS.acpUpdated,
      order: 31,
      handle: wrapHubHandler(HUB_TOPICS.acpUpdated, agentBusHandlers[HUB_TOPICS.acpUpdated]),
    },
    {
      id: `notifications:${HUB_TOPICS.notificationRulesUpdated}`,
      feature: 'notifications',
      pattern: HUB_TOPICS.notificationRulesUpdated,
      order: 40,
      handle: wrapHubHandler(
        HUB_TOPICS.notificationRulesUpdated,
        notificationsBusHandlers[HUB_TOPICS.notificationRulesUpdated],
      ),
    },
    {
      id: `notifications:${HUB_TOPICS.scheduledTriggersUpdated}`,
      feature: 'notifications',
      pattern: HUB_TOPICS.scheduledTriggersUpdated,
      order: 41,
      handle: wrapHubHandler(
        HUB_TOPICS.scheduledTriggersUpdated,
        notificationsBusHandlers[HUB_TOPICS.scheduledTriggersUpdated],
      ),
    },
    {
      id: `notifications:${HUB_TOPICS.webhookTargetsUpdated}`,
      feature: 'notifications',
      pattern: HUB_TOPICS.webhookTargetsUpdated,
      order: 42,
      handle: wrapHubHandler(
        HUB_TOPICS.webhookTargetsUpdated,
        notificationsBusHandlers[HUB_TOPICS.webhookTargetsUpdated],
      ),
    },
    {
      id: `artifacts:${HUB_TOPICS.graphPatched}`,
      feature: 'artifacts',
      pattern: HUB_TOPICS.graphPatched,
      order: 50,
      handle: wrapHubHandler(
        HUB_TOPICS.graphPatched,
        artifactsBusHandlers[HUB_TOPICS.graphPatched],
      ),
    },
    {
      id: `widgets:${HUB_TOPICS.layoutUpdated}`,
      feature: 'widgets',
      pattern: HUB_TOPICS.layoutUpdated,
      order: 60,
      handle: wrapHubHandler(
        HUB_TOPICS.layoutUpdated,
        widgetsBusHandlers[HUB_TOPICS.layoutUpdated],
      ),
    },
    {
      id: `widgets:${HUB_TOPICS.widgetDeleted}`,
      feature: 'widgets',
      pattern: HUB_TOPICS.widgetDeleted,
      order: 61,
      handle: wrapHubHandler(
        HUB_TOPICS.widgetDeleted,
        widgetsBusHandlers[HUB_TOPICS.widgetDeleted],
      ),
    },
    {
      id: `widgets:${HUB_TOPICS.widgetUpdated}`,
      feature: 'widgets',
      pattern: HUB_TOPICS.widgetUpdated,
      order: 62,
      handle: wrapHubHandler(
        HUB_TOPICS.widgetUpdated,
        widgetsBusHandlers[HUB_TOPICS.widgetUpdated],
      ),
    },
  ]);

/**
 * Route internal `hub.*` bus sync events to the matching feature handlers.
 * Returns `true` when the event was handled as a host sync event and should not trigger widget logic.
 */
export async function dispatchHubSystemEvent(
  event: BusEvent,
  handlers: HubSystemEventHandlers,
): Promise<boolean> {
  return dispatchRegisteredBusEvent(event, SYSTEM_HUB_BUS_HANDLERS, handlers);
}

export interface HubSystemEventDispatcher {
  dispatch: (event: BusEvent) => Promise<boolean>;
  dispose: () => void;
}

/**
 * Wraps `dispatchHubSystemEvent` with trailing debounce + in-flight coalescing
 * for high-frequency `hub.acp.updated` and `hub.widget.updated` bursts while
 * keeping incremental `hub.layout.updated` patches synchronous and zero-IPC.
 */
export function createHubSystemEventDispatcher(
  handlers: HubSystemEventHandlers,
  options: CoalescedAsyncLoaderOptions = {},
): HubSystemEventDispatcher {
  const widgetLoader = new CoalescedAsyncLoader(() => handlers.loadWidgets(), options);
  const acpLoader = new CoalescedAsyncLoader(
    () => handlers.loadAcpSessions?.() ?? Promise.resolve(),
    options,
  );

  const coalescedHandlers: HubSystemEventHandlers = {
    ...handlers,
    loadWidgets: () => widgetLoader.schedule(),
    loadAcpSessions: handlers.loadAcpSessions ? () => acpLoader.schedule() : undefined,
  };

  const immediateHandlers: HubSystemEventHandlers = {
    ...handlers,
    loadWidgets: () => widgetLoader.flush(),
    loadAcpSessions: handlers.loadAcpSessions ? () => acpLoader.flush() : undefined,
  };

  return {
    dispatch: (event: BusEvent) => {
      if (
        event.topic === HUB_TOPICS.acpUpdated ||
        event.topic === HUB_TOPICS.widgetUpdated ||
        event.topic === HUB_TOPICS.layoutUpdated
      ) {
        return dispatchHubSystemEvent(event, coalescedHandlers);
      }
      return dispatchHubSystemEvent(event, immediateHandlers);
    },
    dispose: () => {
      widgetLoader.dispose();
      acpLoader.dispose();
    },
  };
}

export interface AppBusEventDeps {
  coordinator: AppCoordinator;
  hubDispatcher: HubSystemEventDispatcher;
  widgetRuntimeStore: WidgetRuntimeStore;
  persistWidgetState: PersistWidgetStateFn;
  emitPulseEvents: (events: readonly BusEvent[]) => void;
  getBundles: () => readonly WidgetBundle[];
  getConfigs: () => Record<string, Record<string, unknown>>;
  getLocale: () => ResolvedLocale;
}

function emitArtifactSignalFromDeps(
  deps: AppBusEventDeps,
  kind: BusArtifactSignalKind,
  event: BusEvent,
): void {
  deps.coordinator.emit('busArtifactSignal', { kind, event });
}

/**
 * Ordered workspace Bus event pipeline assembled from all features:
 *
 * Cross-feature ordering invariants (MUST preserve):
 * 1. `order: 10` (`widgets.recordRecentNonHubTopic`): cache recent non-`hub.*` topic events
 *    before downstream consumers inspect or short-circuit them.
 * 2. `order: 20` (`artifacts` pre-signals): emit `busArtifactSignal` for `hub.widget.updated`,
 *    `hub.layout.updated`, and `hub.widget.deleted` BEFORE `hubDispatcher` mutates or coalesces
 *    widget/layout state (non-terminal: returns `false`).
 * 3. `order: 30` (`hub.*` system handlers): dispatch exact `hub.*` domain handlers via
 *    `hubDispatcher` (coalesced vs immediate flush). Handled `hub.*` events terminate here (`true`).
 * 4. `order: 100` (`widgets['*']`): catch-all fallback for external/widget topics — emits
 *    pulse topology signals and runs matching widgets' `logic.js` sandboxes.
 */
export const APP_BUS_HANDLERS: readonly RegisteredBusHandlerEntry<AppBusEventDeps>[] =
  sortRegisteredBusHandlers([
    {
      id: 'widgets:recent-non-hub-topic',
      feature: 'widgets',
      pattern: '*',
      order: 10,
      handle: (event, deps) =>
        widgetsBusHandlers.recordRecentNonHubTopic(event, {
          getBundles: deps.getBundles,
          getConfigs: deps.getConfigs,
          getLocale: deps.getLocale,
          widgetRuntimeStore: deps.widgetRuntimeStore,
          persistWidgetState: deps.persistWidgetState,
          emitPulseEvents: deps.emitPulseEvents,
          setLastWidgetEvent: (id, evt) => deps.coordinator.setLastWidgetEvent(id, evt),
          setRecentTopicEvent: (topic, evt) => deps.coordinator.setRecentTopicEvent(topic, evt),
        }),
    },
    {
      id: 'artifacts:signal-widget-updated',
      feature: 'artifacts',
      pattern: HUB_TOPICS.widgetUpdated,
      order: 20,
      handle: (event, deps) =>
        artifactsBusHandlers.onWidgetUpdatedSignal(event, {
          loadWidgets: async () => {},
          emitArtifactSignal: (kind, evt) => emitArtifactSignalFromDeps(deps, kind, evt),
        }),
    },
    {
      id: 'artifacts:signal-layout-updated',
      feature: 'artifacts',
      pattern: HUB_TOPICS.layoutUpdated,
      order: 20,
      handle: (event, deps) =>
        artifactsBusHandlers.onLayoutUpdatedSignal(event, {
          loadWidgets: async () => {},
          emitArtifactSignal: (kind, evt) => emitArtifactSignalFromDeps(deps, kind, evt),
        }),
    },
    {
      id: 'artifacts:signal-widget-deleted',
      feature: 'artifacts',
      pattern: HUB_TOPICS.widgetDeleted,
      order: 20,
      handle: (event, deps) =>
        artifactsBusHandlers.onWidgetDeletedSignal(event, {
          loadWidgets: async () => {},
          emitArtifactSignal: (kind, evt) => emitArtifactSignalFromDeps(deps, kind, evt),
        }),
    },
    {
      id: 'hub:system-dispatcher',
      feature: 'app',
      pattern: HUB_TOPIC_WILDCARD,
      order: 30,
      handle: (event, deps) => deps.hubDispatcher.dispatch(event),
    },
    {
      id: 'widgets:topic-dispatch',
      feature: 'widgets',
      pattern: '*',
      order: 100,
      handle: (event, deps) =>
        widgetsBusHandlers['*'](event, {
          getBundles: deps.getBundles,
          getConfigs: deps.getConfigs,
          getLocale: deps.getLocale,
          widgetRuntimeStore: deps.widgetRuntimeStore,
          persistWidgetState: deps.persistWidgetState,
          emitPulseEvents: deps.emitPulseEvents,
          setLastWidgetEvent: (id, evt) => deps.coordinator.setLastWidgetEvent(id, evt),
        }),
    },
  ]);

export function dispatchAppBusEvent(
  event: BusEvent,
  deps: AppBusEventDeps,
): Promise<boolean> {
  return dispatchRegisteredBusEvent(event, APP_BUS_HANDLERS, deps);
}

export interface AppHostListenerDeps {
  isDisposed: () => boolean;
  unlisteners: Array<() => void>;
  coordinator: AppCoordinator;
  desktopSettingsRef: { current: DesktopSettings };
  canvasSyncRef: { current: CanvasSyncCoordinator | null };
  applyDesktopSettings: (
    nextOrUpdater: DesktopSettings | ((prev: DesktopSettings) => DesktopSettings),
  ) => DesktopSettings;
  commitDesktopSettingsState: (next: DesktopSettings, prevCanvasId: string) => void;
  refreshDesktopState: () => Promise<DesktopStateDto | undefined>;
  syncViewportOnCanvasSwitch?: (canvasId: string) => void;
  loadCanvases: () => Promise<void>;
  loadWidgets: (canvasId?: string) => Promise<void>;
  loadAcpSessions?: (canvasId?: string) => Promise<void>;
  applyNotificationTrigger: (trigger: NotificationTriggerEvent, skipHistoryAppend?: boolean) => void;
  applyNotificationSettings: (next: NotificationSettings) => void;
  applyAcpRoutingHistoryUpdate?: (entry: AcpRoutingHistoryEntry) => void;
  setNativeWindowHidden: (hidden: boolean) => void;
  setDocumentHidden: (hidden: boolean) => void;
  setLowPower: (lowPower: boolean) => void;
  setHotkeyRegistered: (registered: boolean) => void;
  setHotkeyError: (err: string | null) => void;
  setQuickCaptureHotkeyRegistered?: (registered: boolean) => void;
  setQuickCaptureHotkeyError?: (err: string | null) => void;
  setEdgeHotkeys: (status: EdgeHotkeysStatus | null) => void;
  setActiveEdge: (edge: EdgeDirection | null) => void;
  setSettingsOpen: (open: boolean) => void;
}

export async function registerAppHostListeners(deps: AppHostListenerDeps): Promise<void> {
  const registerListener = async <K extends HostEventName, P = HostEventPayloadMap[K]>(
    eventName: K,
    handler: (payload: P) => void,
  ) => {
    const fn = await listenHostEvent<K, P>(eventName, handler);
    if (deps.isDisposed()) {
      fn();
    } else {
      deps.unlisteners.push(fn);
    }
  };

  await registerListener(HOST_EVENT_NAMES.windowFocusChanged, (focused) => {
    deps.setLowPower(!focused);
    if (focused) {
      if (typeof document !== 'undefined' && !document.hidden) {
        deps.setDocumentHidden(false);
      }
      deps.setNativeWindowHidden(false);
    }
  });
  await registerListener(HOST_EVENT_NAMES.windowVisibilityChanged, (hidden) => {
    const nextHidden = Boolean(hidden);
    deps.setNativeWindowHidden(nextHidden);
    if (!nextHidden && typeof document !== 'undefined' && !document.hidden) {
      deps.setDocumentHidden(false);
    }
  });
  await registerListener<typeof HOST_EVENT_NAMES.desktopStateChanged, DesktopStateDto>(
    HOST_EVENT_NAMES.desktopStateChanged,
    (dto) => {
      deps.setHotkeyRegistered(dto.hotkeyRegistered);
      deps.setHotkeyError(dto.hotkeyError ?? null);
      deps.setQuickCaptureHotkeyRegistered?.(Boolean(dto.quickCaptureHotkeyRegistered));
      deps.setQuickCaptureHotkeyError?.(dto.quickCaptureHotkeyError ?? null);
      deps.setEdgeHotkeys(dto.edgeHotkeys ?? null);
      deps.setActiveEdge(dto.activeEdge ?? null);
      const nextHidden = Boolean(dto.windowHidden);
      deps.setNativeWindowHidden(nextHidden);
      if (!nextHidden && typeof document !== 'undefined' && !document.hidden) {
        deps.setDocumentHidden(false);
      }
    },
  );
  await registerListener(HOST_EVENT_NAMES.desktopSettingsChanged, (next) => {
    const sync = deps.canvasSyncRef.current;
    const prevCanvasId = deps.desktopSettingsRef.current.activeCanvasId ?? 'default';
    const resolved = sync ? sync.resolveEffectiveDesktopSettings(next) : next;
    sync?.nextSettingsSeq();
    deps.commitDesktopSettingsState(resolved, prevCanvasId);
    void deps.refreshDesktopState();
  });
  await registerListener(HOST_EVENT_NAMES.edgeModeChanged, (payload) => {
    deps.setActiveEdge(payload.edge ?? null);
  });
  await registerListener(HOST_EVENT_NAMES.canvasSwitched, (canvasId) => {
    const sync = deps.canvasSyncRef.current;
    if (sync && !sync.shouldAcceptExternalCanvasSwitch(canvasId)) {
      return;
    }
    if (deps.desktopSettingsRef.current.activeCanvasId !== canvasId) {
      deps.applyDesktopSettings((prev) => ({ ...prev, activeCanvasId: canvasId }));
    } else {
      deps.syncViewportOnCanvasSwitch?.(canvasId);
    }
    void Promise.all([
      deps.loadWidgets(canvasId),
      deps.loadAcpSessions?.(canvasId) ?? Promise.resolve(),
    ]).then(() => {
      if (!deps.isDisposed() && deps.desktopSettingsRef.current.activeCanvasId === canvasId) {
        deps.coordinator.emit('canvasHydrated', { canvasId, reason: 'switch' });
      }
    });
  });
  await registerListener(HOST_EVENT_NAMES.canvasListChanged, () => {
    void deps.loadCanvases();
  });
  await registerListener(HOST_EVENT_NAMES.openSettings, () => {
    deps.setSettingsOpen(true);
  });
  await registerListener(HOST_EVENT_NAMES.notificationFired, (trigger) => {
    deps.applyNotificationTrigger(trigger);
  });
  await registerListener(HOST_EVENT_NAMES.notificationSettingsChanged, (next) => {
    deps.applyNotificationSettings(next);
  });
  await registerListener(HOST_EVENT_NAMES.acpRoutingUpdated, (entry) => {
    deps.applyAcpRoutingHistoryUpdate?.(entry);
  });
}

export async function sendTestBusPush(params: {
  runtime: RuntimeInfo | null;
  locale: ResolvedLocale;
  showToast: ShowToastFn;
}): Promise<void> {
  await sendTestPush();
  const toasts = getDictionary(params.locale).toasts;
  params.showToast(params.runtime ? toasts.sentTestPush : toasts.sentTestPushPreview);
}

export interface StartAppBusLifecycleParams {
  activeThemeRef: { current: DesignTokens };
  resolvedLocaleRef: { current: ResolvedLocale };
  bundlesRef: { current: WidgetBundle[] };
  configsRef: { current: Record<string, Record<string, unknown>> };
  desktopSettingsRef: { current: DesktopSettings };
  canvasSyncRef: { current: CanvasSyncCoordinator | null };
  widgetRuntimeStore: WidgetRuntimeStore;
  coordinator: AppCoordinator;
  persistWidgetState: PersistWidgetStateFn;
  emitPulseEvents: (events: readonly BusEvent[]) => void;
  cancelPendingWidgetState?: (widgetId: string) => boolean;
  applyDesktopSettings: (
    nextOrUpdater: DesktopSettings | ((prev: DesktopSettings) => DesktopSettings),
  ) => DesktopSettings;
  commitDesktopSettingsState: (next: DesktopSettings, prevCanvasId: string) => void;
  refreshDesktopState: () => Promise<DesktopStateDto | undefined>;
  hydrateCanvasViewports?: (
    viewports: Record<string, CanvasViewport>,
    targetCanvasId?: string,
  ) => void;
  getSyncViewportOnCanvasSwitch: () => ((canvasId: string) => void) | undefined;
  refreshSecretKeys: () => Promise<string[]>;
  loadCanvases: () => Promise<void>;
  loadWidgets: (canvasId?: string) => Promise<void>;
  getLoadAcpSessions: () => ((canvasId?: string) => Promise<void>) | undefined;
  getLoadZones?: () => ((canvasId?: string) => Promise<void>) | undefined;
  getApplyWidgetPatch: () =>
    | ((
        widgetId: string,
        nextState: Record<string, unknown>,
        meta?: { version?: number; updatedAt?: number },
      ) => boolean)
    | undefined;
  getApplyLayoutPatch: () =>
    | ((items: readonly CanvasLayoutItem[], canvasId?: string) => boolean)
    | undefined;
  getApplyLayoutRemoval: () => ((widgetId: string, canvasId?: string) => boolean) | undefined;
  getApplyAcpLayoutPatch: () =>
    | ((items: readonly CanvasLayoutItem[], canvasId?: string) => boolean)
    | undefined;
  getOnAcpAutoResumed: () => ((sessionIds: string[]) => void) | undefined;
  applyDetectedAgents: (detected: DetectedAcpAgent[]) => void;
  applyHitlSnapshot: (next: HitlInboxSnapshot) => void;
  applyNotificationTrigger: (trigger: NotificationTriggerEvent, skipHistoryAppend?: boolean) => void;
  applyNotificationSettings: (next: NotificationSettings) => void;
  applyAcpRoutingHistoryUpdate?: (entry: AcpRoutingHistoryEntry) => void;
  refreshNotificationData: () => Promise<void>;
  setRuntime: (info: RuntimeInfo | null) => void;
  setNativeWindowHidden: (hidden: boolean) => void;
  setDocumentHidden: (hidden: boolean) => void;
  setLowPower: (lowPower: boolean) => void;
  setHotkeyRegistered: (registered: boolean) => void;
  setHotkeyError: (err: string | null) => void;
  setQuickCaptureHotkeyRegistered?: (registered: boolean) => void;
  setQuickCaptureHotkeyError?: (err: string | null) => void;
  setEdgeHotkeys: (status: EdgeHotkeysStatus | null) => void;
  setActiveEdge: (edge: EdgeDirection | null) => void;
  setSettingsOpen: (open: boolean) => void;
  showToast: ShowToastFn;
}

export function startAppBusLifecycle(params: StartAppBusLifecycleParams): () => void {
  let disposed = false;
  let wsConn: BusSocketConnection | null = null;
  const unlisteners: Array<() => void> = [];

  const hubDispatcher = createHubSystemEventDispatcher({
    applyHitlSnapshot: params.applyHitlSnapshot,
    applyGraphPatch: (widgetId, nextState) => {
      if (!params.bundlesRef.current.some((b) => b.package.manifest.id === widgetId)) return false;
      params.widgetRuntimeStore.setState(widgetId, nextState);
      return true;
    },
    applyWidgetPatch: (widgetId, nextState, meta) => {
      const fn = params.getApplyWidgetPatch();
      if (fn) {
        return Boolean(fn(widgetId, nextState, meta));
      }
      if (!params.bundlesRef.current.some((b) => b.package.manifest.id === widgetId)) return false;
      params.widgetRuntimeStore.setState(widgetId, nextState);
      return true;
    },
    applyLayoutPatch: (items, canvasId) => Boolean(params.getApplyLayoutPatch()?.(items, canvasId)),
    applyLayoutRemoval: (widgetId, canvasId) =>
      Boolean(params.getApplyLayoutRemoval()?.(widgetId, canvasId)),
    applyAcpLayoutPatch: (items, canvasId) =>
      Boolean(params.getApplyAcpLayoutPatch()?.(items, canvasId)),
    cancelPendingWidgetState: params.cancelPendingWidgetState,
    loadCanvases: params.loadCanvases,
    loadWidgets: params.loadWidgets,
    loadAcpSessions: () => params.getLoadAcpSessions()?.() ?? Promise.resolve(),
    loadZones: () => params.getLoadZones?.()?.() ?? Promise.resolve(),
    onAcpAutoResumed: (ids) => params.getOnAcpAutoResumed()?.(ids),
    refreshNotificationData: params.refreshNotificationData,
  });

  const bootstrap = async () => {
    try {
      await registerAppHostListeners({
        isDisposed: () => disposed,
        unlisteners,
        coordinator: params.coordinator,
        desktopSettingsRef: params.desktopSettingsRef,
        canvasSyncRef: params.canvasSyncRef,
        applyDesktopSettings: params.applyDesktopSettings,
        commitDesktopSettingsState: params.commitDesktopSettingsState,
        refreshDesktopState: params.refreshDesktopState,
        syncViewportOnCanvasSwitch: (cid) => params.getSyncViewportOnCanvasSwitch()?.(cid),
        loadCanvases: params.loadCanvases,
        loadWidgets: params.loadWidgets,
        loadAcpSessions: (cid) => params.getLoadAcpSessions()?.(cid) ?? Promise.resolve(),
        applyNotificationTrigger: params.applyNotificationTrigger,
        applyNotificationSettings: params.applyNotificationSettings,
        applyAcpRoutingHistoryUpdate: params.applyAcpRoutingHistoryUpdate,
        setNativeWindowHidden: params.setNativeWindowHidden,
        setDocumentHidden: params.setDocumentHidden,
        setLowPower: params.setLowPower,
        setHotkeyRegistered: params.setHotkeyRegistered,
        setHotkeyError: params.setHotkeyError,
        setQuickCaptureHotkeyRegistered: params.setQuickCaptureHotkeyRegistered,
        setQuickCaptureHotkeyError: params.setQuickCaptureHotkeyError,
        setEdgeHotkeys: params.setEdgeHotkeys,
        setActiveEdge: params.setActiveEdge,
        setSettingsOpen: params.setSettingsOpen,
      });

      const info = await getRuntimeInfo().catch((err) => {
        if (isPreviewUnsupportedError(err)) return null;
        throw err;
      });
      if (disposed) return;
      if (info) params.setRuntime(info);

      const [, , savedViewports] = await Promise.all([
        params.refreshSecretKeys(),
        params.loadCanvases(),
        listCanvasViewports().catch(() => ({}) as Record<string, CanvasViewport>),
      ]);
      if (disposed) return;

      // Hydrate saved viewports BEFORE refreshDesktopState() updates activeCanvasId so
      // activeCanvasChanged -> syncViewportOnCanvasSwitch already sees persisted coordinates.
      params.hydrateCanvasViewports?.(savedViewports);
      const desktopDto = await params.refreshDesktopState();
      if (disposed) return;

      const resolvedCanvasId =
        desktopDto?.settings.activeCanvasId ??
        params.desktopSettingsRef.current.activeCanvasId ??
        'default';
      if (params.desktopSettingsRef.current.activeCanvasId === resolvedCanvasId) {
        params.hydrateCanvasViewports?.(savedViewports, resolvedCanvasId);
      }
      await Promise.all([
        params.loadWidgets(resolvedCanvasId),
        params.getLoadAcpSessions()?.(resolvedCanvasId) ?? Promise.resolve(),
      ]);
      if (disposed) return;

      if (params.desktopSettingsRef.current.activeCanvasId === resolvedCanvasId) {
        params.coordinator.emit('canvasHydrated', {
          canvasId: resolvedCanvasId,
          reason: 'bootstrap',
        });
      }
      await params.refreshNotificationData();
      try {
        const initialHitl = await listHitlCards();
        if (!disposed) params.applyHitlSnapshot(initialHitl);
      } catch {
        // Ignore if HITL store is unavailable during early startup
      }
      params.applyDetectedAgents(await detectAcpAgents());

      wsConn = connectBusSocket(info?.wsUrl ?? '', {
        onWidgetVerifyRequest: (req) =>
          widgetSandbox.verifyWidgetInSandbox(
            req,
            params.activeThemeRef.current,
            undefined,
            params.resolvedLocaleRef.current,
          ),
        onWidgetContextRequest: (req) =>
          widgetSandbox.runToContextInSandbox(req.logicJs, req.state ?? {}, req.config ?? {}),
        onNotificationFired: (notification) => params.applyNotificationTrigger(notification),
        onAcpRoutingUpdated: (entry) => params.applyAcpRoutingHistoryUpdate?.(entry),
        onBusEvent: (event) =>
          dispatchAppBusEvent(event, {
            coordinator: params.coordinator,
            hubDispatcher,
            widgetRuntimeStore: params.widgetRuntimeStore,
            persistWidgetState: params.persistWidgetState,
            emitPulseEvents: params.emitPulseEvents,
            getBundles: () => params.bundlesRef.current,
            getConfigs: () => params.configsRef.current,
            getLocale: () => params.resolvedLocaleRef.current,
          }).then(() => undefined),
      });
    } catch (err) {
      params.showToast(getDictionary(params.resolvedLocaleRef.current).toasts.initBusFailed, 'error', {
        details: err,
      });
    }
  };

  void bootstrap();
  return () => {
    disposed = true;
    hubDispatcher.dispose();
    wsConn?.close();
    for (const fn of unlisteners) fn();
  };
}
