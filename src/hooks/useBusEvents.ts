import { useCallback, useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type { CanvasSyncCoordinator } from '../canvas-runtime/canvasSync';
import { resolveWidgetConfig } from '../canvas-runtime/configSchema';
import {
  loadPulseTopologyEnabled,
  savePulseTopologyEnabled,
} from '../canvas-runtime/pulseTopology';
import { verifyWidgetInSandbox } from '../canvas-runtime/SandboxVerifier';
import { runLogicInSandbox, runToContextInSandbox } from '../canvas-runtime/WorkerHost';
import type {
  AcpRoutingHistoryEntry,
  BusEvent,
  CanvasLayoutItem,
  CanvasViewport,
  DesktopSettings,
  EdgeDirection,
  HitlInboxSnapshot,
  NotificationSettings,
  NotificationTriggerEvent,
  ResolvedLocale,
  SandboxContextRequest,
  SandboxVerifyRequest,
} from '@contracts';
import { toPlainRecord, type WidgetBundleDto } from '../canvas-runtime/canvasSync';
import type { RuntimeInfo } from '../state/appCoordinator';
import { getDictionary } from '../i18n';
import {
  useCoordinatorEvent,
  useCoordinatorHandler,
  useIsomorphicLayoutEffect,
  type AppCoordinator,
} from '../state/appCoordinator';
import type { PulseFeedStore } from '../state/pulseFeedStore';
import type { WidgetRuntimeStore } from '../state/widgetRuntimeStore';
import type { DetectedAcpAgent } from '../theme/agentConfig';
import type { DesktopStateDto, EdgeHotkeysStatus } from '../theme/desktopConfig';
import type { DesignTokens } from '../theme/tokens';
import { buildSampleEventsForWidget } from '../widgets/previewRuntime';
import type { ShowToastFn } from './useToast';
import type { PersistWidgetStateFn } from './canvas/useWidgetStore';
import { isTauriRuntime } from './useDesktopSettings';

export const DEFAULT_HUB_SYNC_COALESCE_MS = 120;

type TimerHandle = ReturnType<typeof globalThis.setTimeout>;

export interface CoalescedAsyncLoaderOptions {
  debounceMs?: number;
  now?: () => number;
}

/**
 * Coalesces rapid bursts and overlapping in-flight executions of an async reload
 * function (`loadAcpSessions` / `loadWidgets`).
 *
 * - Multiple calls arriving within `debounceMs` (default 120ms) merge into a single
 *   trailing invocation.
 * - Calls arriving while an execution is already in flight never spawn concurrent
 *   requests; instead a single follow-up execution is scheduled once the in-flight
 *   request settles.
 * - `flush()` cancels any pending timer and triggers immediate execution (coalescing
 *   with an in-flight call if one is active).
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

function isValidLayoutItem(raw: unknown): raw is CanvasLayoutItem {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const item = raw as Record<string, unknown>;
  return (
    typeof item.widgetId === 'string' &&
    item.widgetId.length > 0 &&
    typeof item.x === 'number' &&
    Number.isFinite(item.x) &&
    typeof item.y === 'number' &&
    Number.isFinite(item.y) &&
    typeof item.w === 'number' &&
    Number.isFinite(item.w) &&
    typeof item.h === 'number' &&
    Number.isFinite(item.h)
  );
}

export interface HubSystemEventHandlers {
  applyHitlSnapshot: (next: HitlInboxSnapshot) => void;
  applyGraphPatch?: (widgetId: string, nextState: Record<string, unknown>) => boolean;
  /**
   * Incrementally patch a known widget's state (e.g. `canvas_rich_patch`) in place
   * without triggering a full `loadWidgets()` reload.
   */
  applyWidgetPatch?: (
    widgetId: string,
    nextState: Record<string, unknown>,
    meta?: { version?: number; updatedAt?: number },
  ) => boolean;
  /**
   * Incrementally patch layouts of known widgets without full `loadWidgets()`.
   * Returns `true` when every widgetId is already known; `false` triggers fallback reload.
   */
  applyLayoutPatch?: (items: readonly CanvasLayoutItem[], canvasId?: string) => boolean;
  /**
   * Incrementally remove a known widget's layout from a canvas without full `loadWidgets()`.
   */
  applyLayoutRemoval?: (widgetId: string, canvasId?: string) => boolean;
  /**
   * Incrementally patch layouts of known ACP sessions without full `loadAcpSessions()`.
   * Returns `true` when every sessionId is already known; `false` triggers fallback reload.
   */
  applyAcpLayoutPatch?: (items: readonly CanvasLayoutItem[], canvasId?: string) => boolean;
  cancelPendingWidgetState?: (widgetId: string) => boolean;
  loadCanvases: () => Promise<void>;
  loadWidgets: (canvasId?: string) => Promise<void>;
  loadAcpSessions?: (canvasId?: string) => Promise<void>;
  onAcpAutoResumed?: (sessionIds: string[]) => void;
  refreshNotificationData: () => Promise<void>;
}

/**
 * Route internal `hub.*` bus sync events to the matching frontend state loaders.
 * Returns `true` when the event was handled as a host sync event and should not trigger widget logic.
 */
export async function dispatchHubSystemEvent(
  event: BusEvent,
  handlers: HubSystemEventHandlers,
): Promise<boolean> {
  if (event.topic === 'hub.hitl.updated') {
    handlers.applyHitlSnapshot(event.payload as HitlInboxSnapshot);
    return true;
  }
  if (event.topic === 'hub.canvas.updated') {
    await handlers.loadCanvases();
    await handlers.loadWidgets();
    await handlers.loadAcpSessions?.();
    return true;
  }
  if (event.topic === 'hub.acp.auto_resumed') {
    const payload = event.payload as { sessionIds?: unknown[] } | undefined;
    const ids = Array.isArray(payload?.sessionIds)
      ? payload.sessionIds.filter((id): id is string => typeof id === 'string')
      : [];
    if (ids.length > 0) {
      handlers.onAcpAutoResumed?.(ids);
    }
    await handlers.loadAcpSessions?.();
    return true;
  }
  if (event.topic === 'hub.acp.updated') {
    await handlers.loadAcpSessions?.();
    return true;
  }
  if (event.topic === 'hub.notification.rules.updated') {
    await handlers.refreshNotificationData();
    return true;
  }
  if (event.topic === 'hub.graph.patched') {
    const payload = event.payload as
      | {
          action?: string;
          widgetId?: string;
          state?: Record<string, unknown>;
        }
      | undefined;
    const wid = typeof payload?.widgetId === 'string' ? payload.widgetId : '';
    const nextState =
      payload?.state && typeof payload.state === 'object' && !Array.isArray(payload.state)
        ? payload.state
        : null;
    const appliedInPlace =
      Boolean(wid) && nextState !== null && Boolean(handlers.applyGraphPatch?.(wid, nextState));
    if (!appliedInPlace) {
      await handlers.loadWidgets();
    }
    if (payload?.action === 'forked') {
      await handlers.loadAcpSessions?.();
    }
    return true;
  }
  if (event.topic === 'hub.layout.updated') {
    const payload = event.payload as
      | {
          canvasId?: unknown;
          widgetId?: unknown;
          removed?: unknown;
          items?: unknown;
          acpItems?: unknown;
        }
      | undefined;
    const payloadCanvasId =
      typeof payload?.canvasId === 'string' && payload.canvasId.trim().length > 0
        ? payload.canvasId.trim()
        : undefined;

    if (payload?.removed === true) {
      const removedId = typeof payload.widgetId === 'string' ? payload.widgetId : '';
      const patchedRemoval =
        Boolean(removedId) && Boolean(handlers.applyLayoutRemoval?.(removedId, payloadCanvasId));
      if (!patchedRemoval) {
        await handlers.loadWidgets();
      }
      return true;
    }

    const hasItemsField = Array.isArray(payload?.items);
    const hasAcpItemsField = Array.isArray(payload?.acpItems);

    let widgetsHandled = false;
    if (hasItemsField && handlers.applyLayoutPatch) {
      const rawItems = payload.items as unknown[];
      if (rawItems.every(isValidLayoutItem)) {
        widgetsHandled =
          rawItems.length === 0 ? true : handlers.applyLayoutPatch(rawItems, payloadCanvasId);
      }
    } else if (!hasItemsField && hasAcpItemsField && handlers.applyLayoutPatch) {
      widgetsHandled = true;
    }

    if (!widgetsHandled) {
      await handlers.loadWidgets();
    }

    if (hasAcpItemsField && (payload.acpItems as unknown[]).length > 0) {
      const rawAcpItems = payload.acpItems as unknown[];
      const acpHandled =
        rawAcpItems.every(isValidLayoutItem) && handlers.applyAcpLayoutPatch
          ? handlers.applyAcpLayoutPatch(rawAcpItems, payloadCanvasId)
          : false;
      if (!acpHandled) {
        await handlers.loadAcpSessions?.();
      }
    }
    return true;
  }
  if (event.topic === 'hub.widget.updated' || event.topic === 'hub.widget.deleted') {
    if (event.topic === 'hub.widget.deleted') {
      const payload = event.payload as { widgetId?: unknown; id?: unknown } | undefined;
      const deletedId =
        typeof payload?.widgetId === 'string'
          ? payload.widgetId
          : typeof payload?.id === 'string'
            ? payload.id
            : '';
      if (deletedId) {
        handlers.cancelPendingWidgetState?.(deletedId);
      }
    } else if (event.topic === 'hub.widget.updated') {
      const payload = event.payload as
        | {
            widgetId?: unknown;
            patched?: unknown;
            version?: unknown;
            updatedAt?: unknown;
            state?: Record<string, unknown>;
          }
        | undefined;
      const wid = typeof payload?.widgetId === 'string' ? payload.widgetId : '';
      const nextState =
        payload?.state && typeof payload.state === 'object' && !Array.isArray(payload.state)
          ? payload.state
          : null;
      if (payload?.patched === true && wid && nextState !== null) {
        const version =
          typeof payload.version === 'number' && Number.isFinite(payload.version)
            ? payload.version
            : undefined;
        const updatedAt =
          typeof payload.updatedAt === 'number' && Number.isFinite(payload.updatedAt)
            ? payload.updatedAt
            : undefined;
        const appliedInPlace = handlers.applyWidgetPatch
          ? handlers.applyWidgetPatch(wid, nextState, { version, updatedAt })
          : Boolean(handlers.applyGraphPatch?.(wid, nextState));
        if (appliedInPlace) {
          return true;
        }
      }
    }
    await handlers.loadWidgets();
    return true;
  }
  return false;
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
        event.topic === 'hub.acp.updated' ||
        event.topic === 'hub.widget.updated' ||
        event.topic === 'hub.layout.updated'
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

export interface UseBusEventsParams {
  activeThemeRef: React.MutableRefObject<DesignTokens>;
  resolvedLocale: ResolvedLocale;
  windowHiddenRef: React.MutableRefObject<boolean>;
  bundlesRef: React.MutableRefObject<WidgetBundleDto[]>;
  widgetRuntimeStore: WidgetRuntimeStore;
  pulseFeedStore: PulseFeedStore;
  coordinator: AppCoordinator;
  configsRef: React.MutableRefObject<Record<string, Record<string, unknown>>>;
  persistWidgetState: PersistWidgetStateFn;
  cancelPendingWidgetState?: (widgetId: string) => boolean;
  desktopSettingsRef: React.MutableRefObject<DesktopSettings>;
  canvasSyncRef: React.MutableRefObject<CanvasSyncCoordinator | null>;
  applyDesktopSettings: (
    nextOrUpdater: DesktopSettings | ((prev: DesktopSettings) => DesktopSettings),
  ) => DesktopSettings;
  commitDesktopSettingsState: (next: DesktopSettings, prevCanvasId: string) => void;
  refreshDesktopState: () => Promise<DesktopStateDto | undefined>;
  hydrateCanvasViewports?: (
    viewports: Record<string, CanvasViewport>,
    targetCanvasId?: string,
  ) => void;
  syncViewportOnCanvasSwitch?: (canvasId: string) => void;
  refreshSecretKeys: () => Promise<string[]>;
  loadCanvases: () => Promise<void>;
  loadWidgets: (canvasId?: string) => Promise<void>;
  loadAcpSessions?: (canvasId?: string) => Promise<void>;
  applyWidgetPatch?: (
    widgetId: string,
    nextState: Record<string, unknown>,
    meta?: { version?: number; updatedAt?: number },
  ) => boolean;
  applyLayoutPatch?: (items: readonly CanvasLayoutItem[], canvasId?: string) => boolean;
  applyLayoutRemoval?: (widgetId: string, canvasId?: string) => boolean;
  applyAcpLayoutPatch?: (items: readonly CanvasLayoutItem[], canvasId?: string) => boolean;
  onAcpAutoResumed?: (sessionIds: string[]) => void;
  applyDetectedAgents: (detected: DetectedAcpAgent[]) => void;
  applyHitlSnapshot: (next: HitlInboxSnapshot) => void;
  applyNotificationTrigger: (trigger: NotificationTriggerEvent, skipHistoryAppend?: boolean) => void;
  applyNotificationSettings: (next: NotificationSettings) => void;
  applyAcpRoutingHistoryUpdate?: (entry: AcpRoutingHistoryEntry) => void;
  refreshNotificationData: () => Promise<void>;
  evaluatePreviewNotificationEvents: (events: readonly BusEvent[]) => number;
  setNativeWindowHidden: React.Dispatch<React.SetStateAction<boolean>>;
  setDocumentHidden: React.Dispatch<React.SetStateAction<boolean>>;
  setLowPower: React.Dispatch<React.SetStateAction<boolean>>;
  setHotkeyRegistered: React.Dispatch<React.SetStateAction<boolean>>;
  setHotkeyError: React.Dispatch<React.SetStateAction<string | null>>;
  setEdgeHotkeys: React.Dispatch<React.SetStateAction<EdgeHotkeysStatus | null>>;
  setActiveEdge: React.Dispatch<React.SetStateAction<EdgeDirection | null>>;
  setSettingsOpen: React.Dispatch<React.SetStateAction<boolean>>;
  showToast: ShowToastFn;
}

export function useBusEvents({
  activeThemeRef,
  resolvedLocale,
  windowHiddenRef,
  bundlesRef,
  widgetRuntimeStore,
  pulseFeedStore,
  coordinator,
  configsRef,
  persistWidgetState,
  cancelPendingWidgetState,
  desktopSettingsRef,
  canvasSyncRef,
  applyDesktopSettings,
  commitDesktopSettingsState,
  refreshDesktopState,
  hydrateCanvasViewports,
  syncViewportOnCanvasSwitch,
  refreshSecretKeys,
  loadCanvases,
  loadWidgets,
  loadAcpSessions,
  applyWidgetPatch,
  applyLayoutPatch,
  applyLayoutRemoval,
  applyAcpLayoutPatch,
  onAcpAutoResumed,
  applyDetectedAgents,
  applyHitlSnapshot,
  applyNotificationTrigger,
  applyNotificationSettings,
  applyAcpRoutingHistoryUpdate,
  refreshNotificationData,
  evaluatePreviewNotificationEvents,
  setNativeWindowHidden,
  setDocumentHidden,
  setLowPower,
  setHotkeyRegistered,
  setHotkeyError,
  setEdgeHotkeys,
  setActiveEdge,
  setSettingsOpen,
  showToast,
}: UseBusEventsParams) {
  const [runtime, setRuntime] = useState<RuntimeInfo | null>(null);
  const runtimeRef = useRef<RuntimeInfo | null>(runtime);
  runtimeRef.current = runtime;
  const [pulseTopologyEnabled, setPulseTopologyEnabled] = useState<boolean>(() =>
    loadPulseTopologyEnabled(),
  );
  const pulseTopologyEnabledRef = useRef(pulseTopologyEnabled);
  pulseTopologyEnabledRef.current = pulseTopologyEnabled;
  const resolvedLocaleRef = useRef<ResolvedLocale>(resolvedLocale);
  resolvedLocaleRef.current = resolvedLocale;
  const lastLogicLocaleRef = useRef<ResolvedLocale>(resolvedLocale);
  const onAcpAutoResumedRef = useRef(onAcpAutoResumed);
  onAcpAutoResumedRef.current = onAcpAutoResumed;
  const loadAcpSessionsRef = useRef(loadAcpSessions);
  loadAcpSessionsRef.current = loadAcpSessions;
  const applyWidgetPatchRef = useRef(applyWidgetPatch);
  applyWidgetPatchRef.current = applyWidgetPatch;
  const applyLayoutPatchRef = useRef(applyLayoutPatch);
  applyLayoutPatchRef.current = applyLayoutPatch;
  const applyLayoutRemovalRef = useRef(applyLayoutRemoval);
  applyLayoutRemovalRef.current = applyLayoutRemoval;
  const applyAcpLayoutPatchRef = useRef(applyAcpLayoutPatch);
  applyAcpLayoutPatchRef.current = applyAcpLayoutPatch;
  const syncViewportOnCanvasSwitchRef = useRef(syncViewportOnCanvasSwitch);
  syncViewportOnCanvasSwitchRef.current = syncViewportOnCanvasSwitch;

  useIsomorphicLayoutEffect(
    () => coordinator.registerRuntimeInfoReader(() => runtimeRef.current),
    [coordinator],
  );

  useCoordinatorEvent(coordinator, 'windowHidden', () => {
    pulseFeedStore.clear();
  });

  const emitPulseEvents = useCallback(
    (events: readonly BusEvent[]) => {
      if (!pulseTopologyEnabledRef.current || windowHiddenRef.current || events.length === 0) {
        return;
      }
      pulseFeedStore.emit(events);
    },
    [pulseFeedStore, windowHiddenRef],
  );

  useCoordinatorHandler(coordinator, 'emitPulseEvents', emitPulseEvents);

  const handleSetPulseTopologyEnabled = useCallback(
    (enabled: boolean) => {
      pulseTopologyEnabledRef.current = enabled;
      setPulseTopologyEnabled(enabled);
      savePulseTopologyEnabled(enabled);
      if (!enabled) {
        pulseFeedStore.clear();
      }
    },
    [pulseFeedStore],
  );

  const dispatchEventsToWidgets = useCallback(
    async (
      events: BusEvent[],
      targetBundles: WidgetBundleDto[],
      persistInTauri: boolean,
    ) => {
      emitPulseEvents(events);

      await Promise.all(
        targetBundles.map(async (b) => {
          const id = b.package.manifest.id;
          const logicCode = b.package.logicJs;
          const resolvedConfig = resolveWidgetConfig(
            b.package.manifest.configSchema,
            configsRef.current[id] ?? b.config?.config ?? null,
          );

          for (const event of events) {
            if (!(b.package.manifest.topics ?? []).includes(event.topic)) continue;
            coordinator.setLastWidgetEvent(id, event);

            if (!logicCode) continue;

            const prevState = widgetRuntimeStore.getState(id) ?? toPlainRecord(b.state?.state);
            try {
              const nextState = await runLogicInSandbox(
                logicCode,
                event,
                prevState,
                resolvedConfig,
                { locale: resolvedLocaleRef.current },
              );
              widgetRuntimeStore.setState(id, nextState);
              if (persistInTauri) {
                persistWidgetState(id, nextState);
              }
            } catch {
              // Isolated logic failure does not affect other widgets
            }
          }
        }),
      );
    },
    [configsRef, coordinator, emitPulseEvents, persistWidgetState, widgetRuntimeStore],
  );

  useCoordinatorHandler(coordinator, 'dispatchEventsToWidgets', dispatchEventsToWidgets);

  useEffect(() => {
    let disposed = false;

    if (!isTauriRuntime()) {
      const initialCanvasId = desktopSettingsRef.current.activeCanvasId;
      void Promise.all([
        loadWidgets(initialCanvasId),
        loadAcpSessionsRef.current?.(initialCanvasId) ?? Promise.resolve(),
      ]).then(() => {
        if (!disposed) {
          coordinator.emit('canvasHydrated', {
            canvasId: desktopSettingsRef.current.activeCanvasId ?? 'default',
            reason: 'bootstrap',
          });
        }
      });
      return () => {
        disposed = true;
      };
    }

    let ws: WebSocket | null = null;
    const unlisteners: Array<() => void> = [];
    const hubDispatcher = createHubSystemEventDispatcher({
      applyHitlSnapshot,
      applyGraphPatch: (widgetId, nextState) => {
        const exists = bundlesRef.current.some((b) => b.package.manifest.id === widgetId);
        if (!exists) return false;
        widgetRuntimeStore.setState(widgetId, nextState);
        return true;
      },
      applyWidgetPatch: (widgetId, nextState, meta) => {
        if (applyWidgetPatchRef.current) {
          return Boolean(applyWidgetPatchRef.current(widgetId, nextState, meta));
        }
        const exists = bundlesRef.current.some((b) => b.package.manifest.id === widgetId);
        if (!exists) return false;
        widgetRuntimeStore.setState(widgetId, nextState);
        return true;
      },
      applyLayoutPatch: (items, canvasId) =>
        Boolean(applyLayoutPatchRef.current?.(items, canvasId)),
      applyLayoutRemoval: (widgetId, canvasId) =>
        Boolean(applyLayoutRemovalRef.current?.(widgetId, canvasId)),
      applyAcpLayoutPatch: (items, canvasId) =>
        Boolean(applyAcpLayoutPatchRef.current?.(items, canvasId)),
      cancelPendingWidgetState,
      loadCanvases,
      loadWidgets,
      loadAcpSessions: () => loadAcpSessionsRef.current?.() ?? Promise.resolve(),
      onAcpAutoResumed: (ids) => onAcpAutoResumedRef.current?.(ids),
      refreshNotificationData,
    });

    const registerListener = async <T,>(
      eventName: string,
      handler: (payload: T) => void,
    ) => {
      const fn = await listen<T>(eventName, (ev) => handler(ev.payload));
      if (disposed) {
        fn();
      } else {
        unlisteners.push(fn);
      }
    };

    const bootstrap = async () => {
      try {
        await registerListener<boolean>('window-focus-changed', (focused) => {
          setLowPower(!focused);
          if (focused) {
            if (typeof document !== 'undefined' && !document.hidden) {
              setDocumentHidden(false);
            }
            setNativeWindowHidden(false);
          }
        });
        await registerListener<boolean>('window-visibility-changed', (hidden) => {
          const nextHidden = Boolean(hidden);
          setNativeWindowHidden(nextHidden);
          if (!nextHidden && typeof document !== 'undefined' && !document.hidden) {
            setDocumentHidden(false);
          }
        });
        await registerListener<DesktopStateDto>('desktop-state-changed', (dto) => {
          setHotkeyRegistered(dto.hotkeyRegistered);
          setHotkeyError(dto.hotkeyError ?? null);
          setEdgeHotkeys(dto.edgeHotkeys ?? null);
          setActiveEdge(dto.activeEdge ?? null);
          const nextHidden = Boolean(dto.windowHidden);
          setNativeWindowHidden(nextHidden);
          if (!nextHidden && typeof document !== 'undefined' && !document.hidden) {
            setDocumentHidden(false);
          }
        });
        await registerListener<DesktopSettings>('desktop-settings-changed', (next) => {
          const sync = canvasSyncRef.current;
          const prevCanvasId = desktopSettingsRef.current.activeCanvasId ?? 'default';
          const resolved = sync ? sync.resolveEffectiveDesktopSettings(next) : next;
          sync?.nextSettingsSeq();
          commitDesktopSettingsState(resolved, prevCanvasId);
          void refreshDesktopState();
        });
        await registerListener<{ edge: EdgeDirection | null; autoAdaptLayout: boolean }>(
          'edge-mode-changed',
          (payload) => {
            setActiveEdge(payload.edge ?? null);
          },
        );
        await registerListener<string>('canvas-switched', (canvasId) => {
          const sync = canvasSyncRef.current;
          if (sync && !sync.shouldAcceptExternalCanvasSwitch(canvasId)) {
            return;
          }
          if (desktopSettingsRef.current.activeCanvasId !== canvasId) {
            applyDesktopSettings((prev) => ({ ...prev, activeCanvasId: canvasId }));
          } else {
            syncViewportOnCanvasSwitchRef.current?.(canvasId);
          }
          void Promise.all([
            loadWidgets(canvasId),
            loadAcpSessionsRef.current?.(canvasId) ?? Promise.resolve(),
          ]).then(() => {
            if (!disposed && desktopSettingsRef.current.activeCanvasId === canvasId) {
              coordinator.emit('canvasHydrated', { canvasId, reason: 'switch' });
            }
          });
        });
        await registerListener<unknown>('canvas-list-changed', () => {
          void loadCanvases();
        });
        await registerListener<boolean>('open-settings', () => {
          setSettingsOpen(true);
        });
        await registerListener<NotificationTriggerEvent>('notification-fired', (trigger) => {
          applyNotificationTrigger(trigger);
        });
        await registerListener<NotificationSettings>('notification-settings-changed', (next) => {
          applyNotificationSettings(next);
        });
        await registerListener<AcpRoutingHistoryEntry>('acp-routing-updated', (entry) => {
          applyAcpRoutingHistoryUpdate?.(entry);
        });

        const info = await invoke<RuntimeInfo>('get_runtime_info');
        if (disposed) return;
        setRuntime(info);
        const [, , savedViewports] = await Promise.all([
          refreshSecretKeys(),
          loadCanvases(),
          invoke<Record<string, CanvasViewport>>('list_canvas_viewports').catch(
            () => ({} as Record<string, CanvasViewport>),
          ),
        ]);
        if (disposed) return;
        // Hydrate saved viewports BEFORE refreshDesktopState() updates activeCanvasId so
        // activeCanvasChanged -> syncViewportOnCanvasSwitch already sees persisted coordinates.
        hydrateCanvasViewports?.(savedViewports);
        const desktopDto = await refreshDesktopState();
        if (disposed) return;
        const resolvedCanvasId =
          desktopDto?.settings.activeCanvasId ??
          desktopSettingsRef.current.activeCanvasId ??
          'default';
        if (desktopSettingsRef.current.activeCanvasId === resolvedCanvasId) {
          hydrateCanvasViewports?.(savedViewports, resolvedCanvasId);
        }
        await Promise.all([
          loadWidgets(resolvedCanvasId),
          loadAcpSessionsRef.current?.(resolvedCanvasId) ?? Promise.resolve(),
        ]);
        if (disposed) return;
        if (desktopSettingsRef.current.activeCanvasId === resolvedCanvasId) {
          coordinator.emit('canvasHydrated', { canvasId: resolvedCanvasId, reason: 'bootstrap' });
        }
        await refreshNotificationData();
        try {
          const initialHitl = await invoke<HitlInboxSnapshot>('list_hitl_cards');
          if (!disposed) {
            applyHitlSnapshot(initialHitl);
          }
        } catch {
          // Ignore if HITL store is unavailable during early startup
        }

        const detected = await invoke<DetectedAcpAgent[]>('acp_detect_agents');
        applyDetectedAgents(detected);

        ws = new WebSocket(info.wsUrl);
        ws.onmessage = async (msg) => {
          const parsed = JSON.parse(String(msg.data)) as
            | BusEvent
            | ({ type: 'widget.verify.request' } & SandboxVerifyRequest)
            | ({ type: 'widget.context.request' } & SandboxContextRequest)
            | { type: 'notification.fired'; notification: NotificationTriggerEvent }
            | { type: 'acp.routing.updated'; entry: AcpRoutingHistoryEntry };
          if ('type' in parsed && parsed.type === 'widget.verify.request') {
            const verifyResult = await verifyWidgetInSandbox(
              parsed,
              activeThemeRef.current,
              undefined,
              resolvedLocaleRef.current,
            );
            if (ws && ws.readyState === WebSocket.OPEN) {
              ws.send(
                JSON.stringify({
                  type: 'widget.verify.result',
                  requestId: parsed.requestId,
                  result: verifyResult,
                }),
              );
            }
            return;
          }
          if ('type' in parsed && parsed.type === 'widget.context.request') {
            const targetWs = ws;
            void runToContextInSandbox(
              parsed.logicJs,
              parsed.state ?? {},
              parsed.config ?? {},
            ).then((contextResult) => {
              if (targetWs && targetWs.readyState === WebSocket.OPEN) {
                targetWs.send(
                  JSON.stringify({
                    type: 'widget.context.result',
                    requestId: parsed.requestId,
                    result: contextResult,
                  }),
                );
              }
            });
            return;
          }
          if ('type' in parsed && parsed.type === 'notification.fired') {
            applyNotificationTrigger(parsed.notification);
            return;
          }
          if ('type' in parsed && parsed.type === 'acp.routing.updated') {
            applyAcpRoutingHistoryUpdate?.(parsed.entry);
            return;
          }

          const event = parsed as BusEvent;
          if (!event.topic.startsWith('hub.')) {
            coordinator.setRecentTopicEvent(event.topic, event);
          }
          if (
            event.topic === 'hub.widget.updated' ||
            event.topic === 'hub.layout.updated' ||
            event.topic === 'hub.widget.deleted'
          ) {
            coordinator.emit('busArtifactSignal', {
              kind:
                event.topic === 'hub.widget.updated'
                  ? 'widget_updated'
                  : event.topic === 'hub.layout.updated'
                    ? 'layout_updated'
                    : 'widget_deleted',
              event,
            });
          }
          if (await hubDispatcher.dispatch(event)) {
            return;
          }

          emitPulseEvents([event]);

          for (const b of bundlesRef.current) {
            const id = b.package.manifest.id;
            if (!(b.package.manifest.topics ?? []).includes(event.topic)) continue;
            coordinator.setLastWidgetEvent(id, event);

            const logicCode = b.package.logicJs;
            if (!logicCode) continue;

            const prevState = widgetRuntimeStore.getState(id) ?? toPlainRecord(b.state?.state);
            const resolvedConfig = resolveWidgetConfig(
              b.package.manifest.configSchema,
              configsRef.current[id],
            );

            void runLogicInSandbox(logicCode, event, prevState, resolvedConfig, {
              locale: resolvedLocaleRef.current,
            })
              .then((nextState) => {
                widgetRuntimeStore.setState(id, nextState);
                persistWidgetState(id, nextState);
              })
              .catch(() => {
                // Isolated logic failure does not affect other widgets
              });
          }
        };
      } catch (err) {
        showToast(getDictionary(resolvedLocaleRef.current).toasts.initBusFailed, 'error', {
          details: err,
        });
      }
    };

    void bootstrap();
    return () => {
      disposed = true;
      hubDispatcher.dispose();
      ws?.close();
      for (const fn of unlisteners) {
        fn();
      }
    };
  }, [
    activeThemeRef,
    applyDesktopSettings,
    applyDetectedAgents,
    applyHitlSnapshot,
    applyNotificationSettings,
    applyNotificationTrigger,
    applyAcpRoutingHistoryUpdate,
    bundlesRef,
    canvasSyncRef,
    commitDesktopSettingsState,
    configsRef,
    coordinator,
    desktopSettingsRef,
    emitPulseEvents,
    loadCanvases,
    loadWidgets,
    persistWidgetState,
    cancelPendingWidgetState,
    refreshDesktopState,
    refreshNotificationData,
    refreshSecretKeys,
    setActiveEdge,
    setDocumentHidden,
    setEdgeHotkeys,
    setHotkeyError,
    setHotkeyRegistered,
    setLowPower,
    setNativeWindowHidden,
    setSettingsOpen,
    showToast,
    widgetRuntimeStore,
  ]);

  const simulatePush = useCallback(async () => {
    const val = Math.floor(20 + Math.random() * 75);
    const remainingSec = Math.floor(300 + Math.random() * 1100);

    if (!runtime) {
      const now = Date.now();
      const events: BusEvent[] = [
        {
          topic: 'system.pulse',
          payload: { value: val, cpuPercent: val, status: val >= 80 ? 'error' : 'ok' },
          ts: now,
          source: 'preview:push',
        },
        {
          topic: 'system.metrics',
          payload: {
            service: 'Pulse Core',
            status: val >= 80 ? 'degraded' : 'healthy',
            latencyMs: Math.floor(4 + Math.random() * 25),
          },
          ts: now,
          source: 'preview:push',
        },
        {
          topic: 'focus.timer',
          payload: {
            mode: val >= 75 ? 'break' : 'focus',
            label: val >= 75 ? 'Short Break' : 'Deep Work',
            remainingSec,
            totalSec: 25 * 60,
            cycle: 3,
          },
          ts: now,
          source: 'preview:push',
        },
        {
          topic: 'alerts.webhook',
          payload: {
            title: val >= 80 ? 'High Load Spike' : 'Release Build #42',
            detail: val >= 80 ? `CPU ${val}% spike` : 'macOS + Win green',
            severity: val >= 80 ? 'warning' : 'ok',
          },
          ts: now,
          source: 'preview:push',
        },
        {
          topic: 'ops.cockpit',
          payload: {
            cpuPercent: val,
            memoryUsedMb: 10240 + Math.round(val * 40),
            memoryTotalMb: 16384,
            latencyMs: Math.floor(8 + Math.random() * 22),
            rps: 400 + val * 6,
          },
          ts: now,
          source: 'preview:push',
        },
        {
          topic: 'agent.tasks.push',
          payload: {
            engine: val >= 60 ? 'opencode' : 'claude',
            sessionId: 'preview-sim-1',
            status: val >= 55 ? 'waiting' : 'running',
            label: val >= 55 ? 'Approve simulated diff' : 'Running preview check',
            updatedAt: now,
          },
          ts: now,
          source: 'preview:push',
        },
      ];
      for (const evt of events) {
        coordinator.setRecentTopicEvent(evt.topic, evt);
      }
      await dispatchEventsToWidgets(events, bundlesRef.current, false);
      const firedCount = evaluatePreviewNotificationEvents(events);
      if (firedCount === 0) {
        showToast(getDictionary(resolvedLocaleRef.current).toasts.sentTestPushPreview);
      }
      return;
    }

    const headers = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${runtime.token}`,
    };
    await Promise.all([
      fetch(`${runtime.baseUrl}/api/v1/push/system.pulse`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ value: val, status: val >= 80 ? 'error' : 'ok' }),
      }),
      fetch(`${runtime.baseUrl}/api/v1/push/system.metrics`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          service: 'Pulse Core',
          status: val >= 80 ? 'degraded' : 'healthy',
          latencyMs: Math.floor(4 + Math.random() * 25),
        }),
      }),
      fetch(`${runtime.baseUrl}/api/v1/push/focus.timer`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          mode: val >= 75 ? 'break' : 'focus',
          label: val >= 75 ? 'Short Break' : 'Deep Work',
          remainingSec,
          totalSec: 25 * 60,
          cycle: 3,
        }),
      }),
      fetch(`${runtime.baseUrl}/api/v1/push/alerts.webhook`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          title: val >= 80 ? 'High Load Spike' : 'Release Build #42',
          detail: val >= 80 ? `CPU ${val}% spike` : 'macOS + Win green',
          severity: val >= 80 ? 'warning' : 'ok',
        }),
      }),
    ]);
    showToast(getDictionary(resolvedLocaleRef.current).toasts.sentTestPush);
  }, [
    bundlesRef,
    coordinator,
    dispatchEventsToWidgets,
    evaluatePreviewNotificationEvents,
    runtime,
    showToast,
  ]);

  useEffect(() => {
    if (lastLogicLocaleRef.current === resolvedLocale) {
      return;
    }
    lastLogicLocaleRef.current = resolvedLocale;
    const bundles = bundlesRef.current;
    if (bundles.length === 0) {
      return;
    }
    const now = Date.now();
    void Promise.all(
      bundles.map(async (b) => {
        const id = b.package.manifest.id;
        const logicCode = b.package.logicJs;
        if (!logicCode) return;
        const prevState = widgetRuntimeStore.getState(id) ?? toPlainRecord(b.state?.state);
        const resolvedConfig = resolveWidgetConfig(
          b.package.manifest.configSchema,
          configsRef.current[id] ?? b.config?.config ?? null,
        );
        const prevEvent = coordinator.getLastWidgetEvent(id);
        const previewFallback = !isTauriRuntime()
          ? buildSampleEventsForWidget(id, now, resolvedLocale)[0]
          : undefined;
        const eventToRun: BusEvent = prevEvent
          ? { ...prevEvent, ts: now, source: 'ui:locale' }
          : previewFallback
            ? { ...previewFallback, ts: now, source: 'ui:locale' }
            : {
                topic: (b.package.manifest.topics ?? [])[0] ?? 'hub.locale.changed',
                payload: prevState,
                ts: now,
                source: 'ui:locale',
              };
        try {
          const nextState = await runLogicInSandbox(
            logicCode,
            eventToRun,
            prevState,
            resolvedConfig,
            { locale: resolvedLocale },
          );
          widgetRuntimeStore.setState(id, nextState);
          if (isTauriRuntime()) {
            persistWidgetState(id, nextState);
          }
        } catch {
          // Localized refresh errors are non-fatal
        }
      }),
    );
  }, [
    bundlesRef,
    configsRef,
    coordinator,
    persistWidgetState,
    resolvedLocale,
    widgetRuntimeStore,
  ]);

  return {
    runtime,
    pulseTopologyEnabled,
    pulseTopologyEnabledRef,
    pulseFeedStore,
    emitPulseEvents,
    handleSetPulseTopologyEnabled,
    dispatchEventsToWidgets,
    simulatePush,
  };
}
