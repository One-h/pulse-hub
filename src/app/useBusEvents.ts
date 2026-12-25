import { useCallback, useEffect, useRef, useState } from 'react';
import { pulseTopologyPrefs, type CanvasSyncCoordinator } from '@features/canvas';
import { toPlainRecord } from '@shared/lib/plainRecord';
import {
  widgetHelpers,
  widgetSandbox,
  type widgetStores,
  type WidgetRuntimeStore,
} from '@features/widgets';

type PersistWidgetStateFn = (widgetId: string, state: Record<string, unknown>) => void;
type PulseFeedStore = ReturnType<typeof widgetStores.createPulseFeedStore>;
import type {
  AcpRoutingHistoryEntry,
  BusEvent,
  CanvasLayoutItem,
  CanvasViewport,
  DesktopSettings,
  DesktopStateDto,
  DetectedAcpAgent,
  EdgeDirection,
  EdgeHotkeysStatus,
  HitlInboxSnapshot,
  NotificationSettings,
  NotificationTriggerEvent,
  ResolvedLocale,
  RuntimeInfo,
  WidgetBundle,
} from '@contracts';
import {
  useCoordinatorEvent,
  useCoordinatorHandler,
  useIsomorphicLayoutEffect,
  type AppCoordinator,
} from '@app/appCoordinator';
import type { DesignTokens } from '@shared/theme/tokens';
import type { ShowToastFn } from '@shared/hooks/useToast';
import { sendTestBusPush, startAppBusLifecycle } from './busHandlers';

export {
  CoalescedAsyncLoader,
  DEFAULT_HUB_SYNC_COALESCE_MS,
  createHubSystemEventDispatcher,
  dispatchHubSystemEvent,
  type CoalescedAsyncLoaderOptions,
  type HubSystemEventDispatcher,
  type HubSystemEventHandlers,
} from './busHandlers';

export interface UseBusEventsParams {
  activeThemeRef: React.MutableRefObject<DesignTokens>;
  resolvedLocale: ResolvedLocale;
  settingsHydrated?: boolean;
  windowHiddenRef: React.MutableRefObject<boolean>;
  bundlesRef: React.MutableRefObject<WidgetBundle[]>;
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
  loadZones?: (canvasId?: string) => Promise<void>;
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
  setNativeWindowHidden: React.Dispatch<React.SetStateAction<boolean>>;
  setDocumentHidden: React.Dispatch<React.SetStateAction<boolean>>;
  setLowPower: React.Dispatch<React.SetStateAction<boolean>>;
  setHotkeyRegistered: React.Dispatch<React.SetStateAction<boolean>>;
  setHotkeyError: React.Dispatch<React.SetStateAction<string | null>>;
  setQuickCaptureHotkeyRegistered?: React.Dispatch<React.SetStateAction<boolean>>;
  setQuickCaptureHotkeyError?: React.Dispatch<React.SetStateAction<string | null>>;
  setEdgeHotkeys: React.Dispatch<React.SetStateAction<EdgeHotkeysStatus | null>>;
  setActiveEdge: React.Dispatch<React.SetStateAction<EdgeDirection | null>>;
  setSettingsOpen: React.Dispatch<React.SetStateAction<boolean>>;
  showToast: ShowToastFn;
}

export function useBusEvents(params: UseBusEventsParams) {
  const {
    resolvedLocale,
    settingsHydrated = true,
    windowHiddenRef,
    bundlesRef,
    widgetRuntimeStore,
    pulseFeedStore,
    coordinator,
    configsRef,
    persistWidgetState,
    showToast,
  } = params;

  const [runtime, setRuntime] = useState<RuntimeInfo | null>(null);
  const runtimeRef = useRef<RuntimeInfo | null>(runtime);
  runtimeRef.current = runtime;
  const [pulseTopologyEnabled, setPulseTopologyEnabled] = useState<boolean>(() =>
    pulseTopologyPrefs.load(),
  );
  const pulseTopologyEnabledRef = useRef(pulseTopologyEnabled);
  pulseTopologyEnabledRef.current = pulseTopologyEnabled;
  const resolvedLocaleRef = useRef<ResolvedLocale>(resolvedLocale);
  resolvedLocaleRef.current = resolvedLocale;
  const lastLogicLocaleRef = useRef<ResolvedLocale>(resolvedLocale);
  const wasSettingsHydratedRef = useRef<boolean>(settingsHydrated);
  const latestParamsRef = useRef(params);
  latestParamsRef.current = params;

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
      pulseTopologyPrefs.save(enabled);
      if (!enabled) {
        pulseFeedStore.clear();
      }
    },
    [pulseFeedStore],
  );

  const dispatchEventsToWidgets = useCallback(
    async (events: BusEvent[], targetBundles: WidgetBundle[], persistInTauri: boolean) => {
      emitPulseEvents(events);
      await Promise.all(
        targetBundles.map(async (b) => {
          const id = b.package.manifest.id;
          const logicCode = b.package.logicJs;
          const resolvedConfig = widgetHelpers.resolveWidgetConfig(
            b.package.manifest.configSchema,
            configsRef.current[id] ?? b.config?.config ?? null,
          );
          for (const event of events) {
            if (!(b.package.manifest.topics ?? []).includes(event.topic)) continue;
            coordinator.setLastWidgetEvent(id, event);
            if (!logicCode) continue;
            const prevState = widgetRuntimeStore.getState(id) ?? toPlainRecord(b.state?.state);
            try {
              const nextState = await widgetSandbox.runLogicInSandbox(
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
    const p = latestParamsRef.current;
    return startAppBusLifecycle({
      activeThemeRef: p.activeThemeRef,
      resolvedLocaleRef,
      bundlesRef: p.bundlesRef,
      configsRef: p.configsRef,
      desktopSettingsRef: p.desktopSettingsRef,
      canvasSyncRef: p.canvasSyncRef,
      widgetRuntimeStore: p.widgetRuntimeStore,
      coordinator: p.coordinator,
      persistWidgetState: p.persistWidgetState,
      emitPulseEvents,
      cancelPendingWidgetState: p.cancelPendingWidgetState,
      applyDesktopSettings: p.applyDesktopSettings,
      commitDesktopSettingsState: p.commitDesktopSettingsState,
      refreshDesktopState: p.refreshDesktopState,
      hydrateCanvasViewports: p.hydrateCanvasViewports,
      getSyncViewportOnCanvasSwitch: () => latestParamsRef.current.syncViewportOnCanvasSwitch,
      refreshSecretKeys: p.refreshSecretKeys,
      loadCanvases: p.loadCanvases,
      loadWidgets: p.loadWidgets,
      getLoadAcpSessions: () => latestParamsRef.current.loadAcpSessions,
      getLoadZones: () => latestParamsRef.current.loadZones,
      getApplyWidgetPatch: () => latestParamsRef.current.applyWidgetPatch,
      getApplyLayoutPatch: () => latestParamsRef.current.applyLayoutPatch,
      getApplyLayoutRemoval: () => latestParamsRef.current.applyLayoutRemoval,
      getApplyAcpLayoutPatch: () => latestParamsRef.current.applyAcpLayoutPatch,
      getOnAcpAutoResumed: () => latestParamsRef.current.onAcpAutoResumed,
      applyDetectedAgents: p.applyDetectedAgents,
      applyHitlSnapshot: p.applyHitlSnapshot,
      applyNotificationTrigger: p.applyNotificationTrigger,
      applyNotificationSettings: p.applyNotificationSettings,
      applyAcpRoutingHistoryUpdate: p.applyAcpRoutingHistoryUpdate,
      refreshNotificationData: p.refreshNotificationData,
      setRuntime,
      setNativeWindowHidden: p.setNativeWindowHidden,
      setDocumentHidden: p.setDocumentHidden,
      setLowPower: p.setLowPower,
      setHotkeyRegistered: p.setHotkeyRegistered,
      setHotkeyError: p.setHotkeyError,
      setQuickCaptureHotkeyRegistered: p.setQuickCaptureHotkeyRegistered,
      setQuickCaptureHotkeyError: p.setQuickCaptureHotkeyError,
      setEdgeHotkeys: p.setEdgeHotkeys,
      setActiveEdge: p.setActiveEdge,
      setSettingsOpen: p.setSettingsOpen,
      showToast: p.showToast,
    });
  }, [coordinator, emitPulseEvents, widgetRuntimeStore]);

  const simulatePush = useCallback(
    () =>
      sendTestBusPush({
        runtime,
        locale: resolvedLocaleRef.current,
        showToast,
      }),
    [runtime, showToast],
  );

  useEffect(() => {
    if (!settingsHydrated || !wasSettingsHydratedRef.current) {
      wasSettingsHydratedRef.current = settingsHydrated;
      lastLogicLocaleRef.current = resolvedLocale;
      return;
    }
    if (lastLogicLocaleRef.current === resolvedLocale) return;
    lastLogicLocaleRef.current = resolvedLocale;
    void widgetHelpers.refreshWidgetsForLocale({
      bundles: bundlesRef.current,
      configs: configsRef.current,
      locale: resolvedLocale,
      widgetRuntimeStore,
      persistWidgetState,
      getLastWidgetEvent: (id) => coordinator.getLastWidgetEvent(id),
    });
  }, [bundlesRef, configsRef, coordinator, persistWidgetState, resolvedLocale, settingsHydrated, widgetRuntimeStore]);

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
