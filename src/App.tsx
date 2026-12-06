import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { computeAutoLayout, type AutoLayoutStrategy } from './canvas-runtime/AutoLayout';
import type { CanvasInteractionMode } from './canvas-runtime/canvasInteraction';
import {
  isEditableTarget,
  parseCanvasShortcut,
  resolveCanvasFromShortcut,
} from './canvas-runtime/canvasShortcuts';
import { globalCanvasWorkerPool } from './canvas-runtime/CanvasWorkerPool';
import { globalHtmlSandboxPool } from './canvas-runtime/HtmlSandboxPool';
import type { ViewportState } from './canvas-runtime/Viewport';
import {
  buildPreviewSeedEvents,
  buildPreviewSeedInitialStates,
  executePreviewAction,
  loadPreviewBundles,
  loadPreviewCanvases,
  loadPreviewHitlSnapshot,
  loadPreviewLayoutsByCanvas,
  loadPreviewSecretKeys,
  savePreviewCanvases,
  savePreviewConfig,
  savePreviewLayout,
  savePreviewLayoutsByCanvas,
  savePreviewSecretKeyName,
  savePreviewState,
} from './canvas-runtime/browserPreview';
import {
  CanvasSyncCoordinator,
  clearStaleCanvasLayouts,
  createUniquePreviewCanvasId,
  isLayoutVisibleOnCanvas,
  projectBundlesForCanvas,
  removeWidgetFromAllCanvases,
  removeWidgetFromCanvasLayoutMap,
  upsertCanvasLayoutMap,
} from './canvas-runtime/canvasSync';
import { getVisibleBarActions } from './canvas-runtime/cardGeometry';
import {
  evaluateWidgetConfigReadiness,
  resolveWidgetConfig,
} from './canvas-runtime/configSchema';
import {
  buildPreviewTriggerAndHistory,
  collectDiscoveredTopics,
  createEmptyPreviewRuleRuntime,
  DEFAULT_NOTIFICATION_SETTINGS,
  evaluatePreviewEventAgainstRules,
  loadPreviewNotificationHistory,
  loadPreviewNotificationRules,
  loadPreviewNotificationSettings,
  MAX_PREVIEW_NOTIFICATION_HISTORY,
  presetToNotificationRule,
  savePreviewNotificationHistory,
  savePreviewNotificationRules,
  savePreviewNotificationSettings,
} from './canvas-runtime/notificationRules';
import { verifyWidgetInSandbox } from './canvas-runtime/SandboxVerifier';
import { runLogicInSandbox } from './canvas-runtime/WorkerHost';
import {
  loadPulseTopologyEnabled,
  savePulseTopologyEnabled,
} from './canvas-runtime/pulseTopology';
import { AcpDrawer } from './components/AcpDrawer';
import {
  ActionConfirmModal,
  type PendingActionConfirm,
} from './components/ActionConfirmModal';
import { BottomDock } from './components/BottomDock';
import { EdgeDrawerResizeHandle } from './components/EdgeDrawerResizeHandle';
import { FramelessTitleBar } from './components/FramelessTitleBar';
import {
  applyPreviewAskSubmission,
  applyPreviewDismissPresent,
  detectNewAttentionCard,
  EMPTY_HITL_SNAPSHOT,
} from './components/hitlHelpers';
import { HitlTray } from './components/HitlTray';
import {
  HybridCanvas,
  type PulseFeedItem,
  type PulseSignal,
  type WidgetAlertHighlight,
} from './components/HybridCanvas';
import type { NotificationTopicFilter } from './components/NotificationsSettingsTab';
import { SettingsModal, type SettingsTab } from './components/SettingsModal';
import { WidgetConfigModal } from './components/WidgetConfigModal';
import type {
  ActionExecutionOutcome,
  ActionExecutionResult,
  ActionSpec,
  BusEvent,
  CanvasInfo,
  CanvasLayoutItem,
  DesktopSettings,
  EdgeDirection,
  HitlAskResult,
  HitlAskSubmission,
  HitlInboxSnapshot,
  NotificationHistoryEntry,
  NotificationPreset,
  NotificationRule,
  NotificationSettings,
  NotificationTriggerEvent,
  RuntimeInfo,
  SandboxVerifyRequest,
  TopicSummary,
  WidgetBundleDto,
  WidgetPackage,
} from './generated/protocol';
import {
  loadAgentPreference,
  saveAgentPreference,
  type AgentPreference,
  type DetectedAcpAgent,
  type TargetWidgetContext,
} from './theme/agentConfig';
import {
  applyFramelessGlassToDom,
  DEFAULT_DESKTOP_SETTINGS,
  EDGE_DIRECTION_META,
  findHotkeyConflict,
  loadPreviewDesktopSettings,
  savePreviewDesktopSettings,
  type DesktopStateDto,
  type EdgeHotkeysStatus,
} from './theme/desktopConfig';
import {
  applyThemeTokensToDom,
  loadSavedThemeId,
  saveThemeId,
  THEMES,
  type ThemeId,
} from './theme/tokens';
import { computeNextWidgetLayout } from './widgets/builtinCatalog';
import { buildSampleEventsForWidget } from './widgets/previewRuntime';

interface ToastState {
  id: number;
  message: string;
  tone: 'info' | 'success' | 'error';
}

const EMPTY_WIDGET_CONFIG: Record<string, unknown> = {};

interface EdgeDrawerResizeDto {
  edge: EdgeDirection;
  sizePercent: number;
  innerWidth: number;
  innerHeight: number;
}

export interface AppProps {
  initialActiveEdge?: EdgeDirection | null;
  initialFramelessGlass?: boolean;
}

export function getHudDragRegion(activeEdge: EdgeDirection | null): 'deep' | 'false' {
  return activeEdge ? 'false' : 'deep';
}

function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

function formatActionResponseSummary(response: unknown): string {
  if (response == null || response === '') return '';
  if (typeof response === 'string') {
    const trimmed = response.trim();
    return trimmed ? ` · ${trimmed.slice(0, 60)}` : '';
  }
  if (typeof response === 'object' && !Array.isArray(response)) {
    const rec = response as Record<string, unknown>;
    if (typeof rec.message === 'string' && rec.message.trim()) {
      return ` · ${rec.message.trim().slice(0, 60)}`;
    }
    if (typeof rec.status === 'string' && rec.status.trim()) {
      return ` · ${rec.status.trim()}`;
    }
  }
  return '';
}

export const App: React.FC<AppProps> = ({
  initialActiveEdge = null,
  initialFramelessGlass,
}) => {
  const [themeId, setThemeId] = useState<ThemeId>(() => loadSavedThemeId());
  const activeTheme = THEMES[themeId];
  const activeThemeRef = useRef(activeTheme);
  activeThemeRef.current = activeTheme;

  const [runtime, setRuntime] = useState<RuntimeInfo | null>(null);
  const [canvases, setCanvases] = useState<CanvasInfo[]>(() =>
    isTauriRuntime() ? [{ id: 'default', name: '默认画布', sortOrder: 0 }] : loadPreviewCanvases(),
  );
  const canvasesRef = useRef<CanvasInfo[]>(canvases);

  const [desktopSettings, setDesktopSettings] = useState<DesktopSettings>(() => {
    const base = isTauriRuntime()
      ? DEFAULT_DESKTOP_SETTINGS
      : (() => {
          const loaded = loadPreviewDesktopSettings();
          return canvases.some((c) => c.id === loaded.activeCanvasId)
            ? loaded
            : { ...loaded, activeCanvasId: canvases[0]?.id ?? 'default' };
        })();
    return initialFramelessGlass !== undefined
      ? { ...base, framelessGlass: initialFramelessGlass }
      : base;
  });
  const desktopSettingsRef = useRef<DesktopSettings>(desktopSettings);
  const canvasSyncRef = useRef<CanvasSyncCoordinator | null>(null);
  if (!canvasSyncRef.current) {
    canvasSyncRef.current = new CanvasSyncCoordinator(desktopSettings.activeCanvasId);
  }
  const activeCanvasId = desktopSettings.activeCanvasId;

  const [hotkeyRegistered, setHotkeyRegistered] = useState(false);
  const [hotkeyError, setHotkeyError] = useState<string | null>(null);
  const [edgeHotkeys, setEdgeHotkeys] = useState<EdgeHotkeysStatus | null>(null);
  const [edgeErrors, setEdgeErrors] = useState<Partial<Record<EdgeDirection, string>>>({});
  const [activeEdge, setActiveEdge] = useState<EdgeDirection | null>(initialActiveEdge);

  const demoLayoutsByCanvasRef = useRef<Record<string, CanvasLayoutItem[]>>(
    isTauriRuntime() ? {} : loadPreviewLayoutsByCanvas(),
  );
  const [viewport, setViewport] = useState<ViewportState>({
    offsetX: 0,
    offsetY: 0,
    scale: 1,
  });
  const [toolMode, setToolMode] = useState<CanvasInteractionMode>('select');
  const [spaceHeld, setSpaceHeld] = useState(false);
  const [selectedCount, setSelectedCount] = useState(0);
  const effectiveMode: CanvasInteractionMode = toolMode === 'pan' || spaceHeld ? 'pan' : 'select';

  const [bundles, setBundles] = useState<WidgetBundleDto[]>([]);
  const [states, setStates] = useState<Record<string, Record<string, unknown>>>({});
  const [configs, setConfigs] = useState<Record<string, Record<string, unknown>>>({});
  const [secretKeys, setSecretKeys] = useState<string[]>(() =>
    isTauriRuntime() ? [] : loadPreviewSecretKeys(),
  );
  const secretKeySet = useMemo(() => new Set(secretKeys), [secretKeys]);
  const secretKeySetRef = useRef<Set<string>>(secretKeySet);
  secretKeySetRef.current = secretKeySet;
  const [documentHidden, setDocumentHidden] = useState(() =>
    typeof document !== 'undefined' ? document.hidden : false,
  );
  const [nativeWindowHidden, setNativeWindowHidden] = useState(false);
  const windowHidden = documentHidden || nativeWindowHidden;
  const windowHiddenRef = useRef(windowHidden);
  windowHiddenRef.current = windowHidden;
  const [lowPower, setLowPower] = useState(false);
  const [toast, setToast] = useState<ToastState | null>(null);
  const [pulseTopologyEnabled, setPulseTopologyEnabled] = useState<boolean>(() =>
    loadPulseTopologyEnabled(),
  );
  const pulseTopologyEnabledRef = useRef(pulseTopologyEnabled);
  pulseTopologyEnabledRef.current = pulseTopologyEnabled;
  const [pulseFeed, setPulseFeed] = useState<PulseFeedItem[]>([]);
  const pulseSeqRef = useRef(0);
  const [pulseSignal, setPulseSignal] = useState<PulseSignal | null>(null);

  const [agents, setAgents] = useState<DetectedAcpAgent[]>([]);
  const [agentPref, setAgentPref] = useState<AgentPreference>(() => loadAgentPreference());

  const [acpOpen, setAcpOpen] = useState(false);
  const [hitlSnapshot, setHitlSnapshot] = useState<HitlInboxSnapshot>(() =>
    isTauriRuntime() ? EMPTY_HITL_SNAPSHOT : loadPreviewHitlSnapshot(),
  );
  const hitlSnapshotRef = useRef<HitlInboxSnapshot>(hitlSnapshot);
  const [hitlTrayOpen, setHitlTrayOpen] = useState<boolean>(
    () => !isTauriRuntime() && hitlSnapshot.hasAttention,
  );
  const [hitlBusyId, setHitlBusyId] = useState<string | null>(null);
  const [targetWidget, setTargetWidget] = useState<TargetWidgetContext | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>('appearance');
  const [galleryBusyId, setGalleryBusyId] = useState<string | null>(null);

  const [notificationRules, setNotificationRules] = useState<NotificationRule[]>(() =>
    isTauriRuntime() ? [] : loadPreviewNotificationRules(),
  );
  const [notificationSettings, setNotificationSettings] = useState<NotificationSettings>(() =>
    isTauriRuntime() ? DEFAULT_NOTIFICATION_SETTINGS : loadPreviewNotificationSettings(),
  );
  const [notificationHistory, setNotificationHistory] = useState<NotificationHistoryEntry[]>(() =>
    isTauriRuntime() ? [] : loadPreviewNotificationHistory(),
  );
  const [busTopics, setBusTopics] = useState<TopicSummary[]>([]);
  const [notificationTopicFilter, setNotificationTopicFilter] =
    useState<NotificationTopicFilter | null>(null);
  const [highlightedWidgets, setHighlightedWidgets] = useState<
    Record<string, WidgetAlertHighlight>
  >({});

  const notificationRulesRef = useRef<NotificationRule[]>(notificationRules);
  notificationRulesRef.current = notificationRules;
  const notificationSettingsRef = useRef<NotificationSettings>(notificationSettings);
  notificationSettingsRef.current = notificationSettings;
  const notificationHistoryRef = useRef<NotificationHistoryEntry[]>(notificationHistory);
  notificationHistoryRef.current = notificationHistory;
  const seenNotificationIdsRef = useRef<Set<string>>(new Set());
  const previewRuleRuntimeRef = useRef(createEmptyPreviewRuleRuntime());

  const installedWidgetIds = useMemo(
    () => new Set(bundles.map((b) => b.package.manifest.id)),
    [bundles],
  );

  const [configTargetId, setConfigTargetId] = useState<string | null>(null);
  const [savingConfig, setSavingConfig] = useState(false);
  const [pendingAction, setPendingAction] = useState<PendingActionConfirm | null>(null);
  const [runningActionKey, setRunningActionKey] = useState<string | null>(null);
  const [lastActionOutcome, setLastActionOutcome] = useState<ActionExecutionOutcome | null>(null);
  const actionOutcomeSeqRef = useRef(0);

  const bundlesRef = useRef<WidgetBundleDto[]>([]);
  bundlesRef.current = bundles;
  const statesRef = useRef<Record<string, Record<string, unknown>>>({});
  statesRef.current = states;
  const configsRef = useRef<Record<string, Record<string, unknown>>>({});
  configsRef.current = configs;
  const lastEventsRef = useRef<Record<string, BusEvent>>({});
  const recentTopicEventsRef = useRef<Record<string, BusEvent>>({});

  const applyBundles = useCallback(
    (nextOrUpdater: WidgetBundleDto[] | ((prev: WidgetBundleDto[]) => WidgetBundleDto[])) => {
      const next =
        typeof nextOrUpdater === 'function' ? nextOrUpdater(bundlesRef.current) : nextOrUpdater;
      bundlesRef.current = next;
      setBundles(next);
      return next;
    },
    [],
  );

  const applyCanvases = useCallback(
    (nextOrUpdater: CanvasInfo[] | ((prev: CanvasInfo[]) => CanvasInfo[])) => {
      const next =
        typeof nextOrUpdater === 'function' ? nextOrUpdater(canvasesRef.current) : nextOrUpdater;
      canvasesRef.current = next;
      setCanvases(next);
      if (!isTauriRuntime()) {
        savePreviewCanvases(next);
      }
      return next;
    },
    [],
  );

  const applyLayoutsByCanvas = useCallback(
    (
      nextOrUpdater:
        | Record<string, CanvasLayoutItem[]>
        | ((prev: Record<string, CanvasLayoutItem[]>) => Record<string, CanvasLayoutItem[]>),
    ) => {
      const next =
        typeof nextOrUpdater === 'function'
          ? nextOrUpdater(demoLayoutsByCanvasRef.current)
          : nextOrUpdater;
      demoLayoutsByCanvasRef.current = next;
      if (!isTauriRuntime()) {
        savePreviewLayoutsByCanvas(next);
      }
      return next;
    },
    [],
  );

  const commitDesktopSettingsState = useCallback(
    (next: DesktopSettings, prevCanvasId: string) => {
      desktopSettingsRef.current = next;
      setDesktopSettings(next);
      if (next.activeCanvasId !== prevCanvasId) {
        applyBundles((cur) =>
          isTauriRuntime()
            ? clearStaleCanvasLayouts(cur, next.activeCanvasId)
            : projectBundlesForCanvas(cur, demoLayoutsByCanvasRef.current, next.activeCanvasId),
        );
      }
    },
    [applyBundles],
  );

  const applyDesktopSettings = useCallback(
    (nextOrUpdater: DesktopSettings | ((prev: DesktopSettings) => DesktopSettings)) => {
      const prev = desktopSettingsRef.current;
      const next = typeof nextOrUpdater === 'function' ? nextOrUpdater(prev) : nextOrUpdater;
      canvasSyncRef.current?.syncActiveCanvasId(next.activeCanvasId);
      commitDesktopSettingsState(next, prev.activeCanvasId);
      return next;
    },
    [commitDesktopSettingsState],
  );

  const toggleAcpDrawer = () => {
    setAcpOpen((prev) => {
      if (prev) {
        setTargetWidget(null);
      }
      return !prev;
    });
  };

  const handleRemixWidget = (target: TargetWidgetContext) => {
    setTargetWidget(target);
    setAcpOpen(true);
  };

  useEffect(() => {
    applyThemeTokensToDom(activeTheme);
    saveThemeId(themeId);
  }, [activeTheme, themeId]);

  useEffect(() => {
    applyFramelessGlassToDom(desktopSettings.framelessGlass);
    if (!isTauriRuntime()) {
      savePreviewDesktopSettings(desktopSettings);
    }
  }, [desktopSettings]);

  useEffect(() => {
    if (windowHidden) {
      globalCanvasWorkerPool.freezeAll();
      setPulseFeed([]);
    }
  }, [windowHidden]);

  const emitPulseEvents = useCallback((events: readonly BusEvent[]) => {
    if (!pulseTopologyEnabledRef.current || windowHiddenRef.current || events.length === 0) {
      return;
    }
    const items: PulseFeedItem[] = events.map((event) => {
      pulseSeqRef.current += 1;
      return { seq: pulseSeqRef.current, event };
    });
    setPulseFeed((prev) => {
      const combined = [...prev, ...items];
      return combined.length > 32 ? combined.slice(-32) : combined;
    });
  }, []);

  const handleSetPulseTopologyEnabled = useCallback((enabled: boolean) => {
    pulseTopologyEnabledRef.current = enabled;
    setPulseTopologyEnabled(enabled);
    savePulseTopologyEnabled(enabled);
    if (!enabled) {
      setPulseFeed([]);
    }
  }, []);

  useEffect(() => {
    globalHtmlSandboxPool.setMaxActive(desktopSettings.maxActiveHtmlSandboxes);
  }, [desktopSettings.maxActiveHtmlSandboxes]);

  const handleUpdateAgentPref = (next: AgentPreference) => {
    setAgentPref(next);
    saveAgentPreference(next);
  };

  const showToast = useCallback((message: string, tone: ToastState['tone'] = 'info') => {
    const id = Date.now() + Math.random();
    setToast({ id, message, tone });
    window.setTimeout(() => setToast((cur) => (cur?.id === id ? null : cur)), 3600);
  }, []);

  const refreshNotificationData = useCallback(async () => {
    if (!isTauriRuntime()) {
      const rules = loadPreviewNotificationRules();
      const nSettings = loadPreviewNotificationSettings();
      const history = loadPreviewNotificationHistory();
      notificationRulesRef.current = rules;
      notificationSettingsRef.current = nSettings;
      notificationHistoryRef.current = history;
      setNotificationRules(rules);
      setNotificationSettings(nSettings);
      setNotificationHistory(history);
      const previewTopics: TopicSummary[] = Object.values(recentTopicEventsRef.current).map(
        (evt) => ({
          topic: evt.topic,
          sampleCount: 1,
          lastTs: evt.ts,
        }),
      );
      setBusTopics(collectDiscoveredTopics(previewTopics, bundlesRef.current));
      return;
    }

    try {
      const [rules, nSettings, history, topics] = await Promise.all([
        invoke<NotificationRule[]>('list_notification_rules'),
        invoke<NotificationSettings>('get_notification_settings'),
        invoke<NotificationHistoryEntry[]>('list_notification_history', { limit: 100 }),
        invoke<TopicSummary[]>('list_bus_topics'),
      ]);
      notificationRulesRef.current = rules;
      notificationSettingsRef.current = nSettings;
      notificationHistoryRef.current = history;
      setNotificationRules(rules);
      setNotificationSettings(nSettings);
      setNotificationHistory(history);
      setBusTopics(topics);

      setHighlightedWidgets((prev) => {
        const next = { ...prev };
        for (const item of history) {
          if (!item.read && item.highlightWidgetId && !next[item.highlightWidgetId]) {
            next[item.highlightWidgetId] = {
              historyId: item.id,
              ruleId: item.ruleId,
              ruleName: item.ruleName,
              title: item.title,
              body: item.body,
              firedAt: item.firedAt,
            };
          }
        }
        return next;
      });
    } catch {
      // Ignore outside initialized backend
    }
  }, []);

  const applyNotificationTrigger = useCallback(
    (trigger: NotificationTriggerEvent, skipHistoryAppend = false) => {
      if (seenNotificationIdsRef.current.has(trigger.historyId)) {
        return;
      }
      seenNotificationIdsRef.current.add(trigger.historyId);
      if (seenNotificationIdsRef.current.size > 400) {
        const recent = Array.from(seenNotificationIdsRef.current).slice(-200);
        seenNotificationIdsRef.current = new Set(recent);
      }

      if (trigger.highlightWidgetId) {
        const targetId = trigger.highlightWidgetId;
        setHighlightedWidgets((prev) => ({
          ...prev,
          [targetId]: {
            historyId: trigger.historyId,
            ruleId: trigger.ruleId,
            ruleName: trigger.ruleName,
            title: trigger.title,
            body: trigger.body,
            firedAt: trigger.firedAt,
          },
        }));
        setPulseSignal({
          id: Date.now() + Math.random(),
          widgetId: targetId,
          color: activeThemeRef.current.colors.warning,
        });
      }

      if (!isTauriRuntime()) {
        if (!skipHistoryAppend) {
          const entry: NotificationHistoryEntry = {
            id: trigger.historyId,
            ruleId: trigger.ruleId,
            ruleName: trigger.ruleName,
            topic: trigger.topic,
            title: trigger.title,
            body: trigger.body,
            highlightWidgetId: trigger.highlightWidgetId ?? null,
            summonEdge: trigger.summonEdge ?? null,
            payloadPreview: trigger.payloadPreview ?? null,
            read: false,
            isTest: trigger.isTest,
            firedAt: trigger.firedAt,
          };
          const nextHistory = [entry, ...notificationHistoryRef.current].slice(
            0,
            MAX_PREVIEW_NOTIFICATION_HISTORY,
          );
          notificationHistoryRef.current = nextHistory;
          setNotificationHistory(nextHistory);
          savePreviewNotificationHistory(nextHistory);
        }
        showToast(
          `🔔 ${trigger.title}${trigger.body ? ` · ${trigger.body}` : ''}`,
          trigger.isTest ? 'info' : 'success',
        );
        return;
      }

      void invoke<NotificationHistoryEntry[]>('list_notification_history', { limit: 100 })
        .then((history) => {
          notificationHistoryRef.current = history;
          setNotificationHistory(history);
        })
        .catch(() => {});
    },
    [showToast],
  );

  const applyHitlSnapshot = useCallback((next: HitlInboxSnapshot) => {
    const prev = hitlSnapshotRef.current;
    if (detectNewAttentionCard(prev, next)) {
      setHitlTrayOpen(true);
    }
    hitlSnapshotRef.current = next;
    setHitlSnapshot(next);
  }, []);

  const markWindowVisibleFromFrontend = useCallback(() => {
    if (typeof document !== 'undefined' && document.hidden) {
      return;
    }
    setDocumentHidden(false);
    setNativeWindowHidden(false);
    if (isTauriRuntime()) {
      void invoke('set_window_hidden', { hidden: false }).catch(() => {});
    }
  }, []);

  const refreshDesktopState = useCallback(async () => {
    if (!isTauriRuntime()) return;
    const sync = canvasSyncRef.current;
    const reqSeq = sync?.nextSettingsSeq() ?? 0;
    try {
      const dto = await invoke<DesktopStateDto>('get_desktop_state');
      if (!sync || sync.isLatestSettingsSeq(reqSeq)) {
        const resolved = sync ? sync.resolveEffectiveDesktopSettings(dto.settings) : dto.settings;
        commitDesktopSettingsState(resolved, desktopSettingsRef.current.activeCanvasId);
      }
      setHotkeyRegistered(dto.hotkeyRegistered);
      setHotkeyError(dto.hotkeyError ?? null);
      setEdgeHotkeys(dto.edgeHotkeys ?? null);
      setActiveEdge(dto.activeEdge ?? null);
      const hasDomFocus =
        typeof document !== 'undefined' &&
        !document.hidden &&
        typeof document.hasFocus === 'function' &&
        document.hasFocus();
      if (dto.windowHidden && hasDomFocus) {
        setDocumentHidden(false);
        setNativeWindowHidden(false);
        void invoke('set_window_hidden', { hidden: false }).catch(() => {});
        return { ...dto, windowHidden: false };
      }
      setNativeWindowHidden(dto.windowHidden);
      return dto;
    } catch {
      return undefined;
    }
  }, [commitDesktopSettingsState]);

  const persistWidgetState = useCallback(
    (widgetId: string, nextState: Record<string, unknown>) => {
      if (isTauriRuntime()) {
        void invoke('save_widget_state', { widgetId, state: nextState }).catch(() => {});
      } else {
        savePreviewState(widgetId, nextState);
      }
    },
    [],
  );

  const handleUpdateWidgetState = useCallback(
    (widgetId: string, nextState: Record<string, unknown>) => {
      statesRef.current = { ...statesRef.current, [widgetId]: nextState };
      setStates((prev) => ({ ...prev, [widgetId]: nextState }));
      applyBundles((prev) =>
        prev.map((b) =>
          b.package.manifest.id === widgetId
            ? {
                ...b,
                state: { widgetId, state: nextState, updatedAt: Date.now() },
              }
            : b,
        ),
      );
      persistWidgetState(widgetId, nextState);
    },
    [applyBundles, persistWidgetState],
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
            if (!b.package.manifest.topics.includes(event.topic)) continue;
            lastEventsRef.current[id] = event;

            if (!logicCode) continue;

            const prevState = statesRef.current[id] ?? b.state?.state ?? {};
            try {
              const nextState = await runLogicInSandbox(logicCode, event, prevState, resolvedConfig);
              statesRef.current = { ...statesRef.current, [id]: nextState };
              setStates((s) => ({ ...s, [id]: nextState }));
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
    [emitPulseEvents, persistWidgetState],
  );

  const refreshSecretKeys = useCallback(async () => {
    if (!isTauriRuntime()) {
      const keys = loadPreviewSecretKeys();
      setSecretKeys(keys);
      return keys;
    }
    try {
      const list = await invoke<string[]>('list_secret_keys');
      setSecretKeys(list);
      return list;
    } catch {
      return [];
    }
  }, []);

  const handleCreateSecret = useCallback(
    async (key: string, plaintext: string) => {
      const cleanKey = key.trim();
      if (!cleanKey || !plaintext.trim()) {
        throw new Error('密钥名与密钥内容不能为空');
      }
      if (!isTauriRuntime()) {
        const next = savePreviewSecretKeyName(cleanKey);
        setSecretKeys(next);
        showToast(`已记录加密密钥名 {{secret:${cleanKey}}}（预览模式）`, 'success');
        return;
      }
      await invoke('set_secret', { key: cleanKey, value: plaintext });
      await refreshSecretKeys();
      showToast(`已加密写入 {{secret:${cleanKey}}}`, 'success');
    },
    [refreshSecretKeys, showToast],
  );

  const loadCanvases = useCallback(async () => {
    if (!isTauriRuntime()) return;
    const sync = canvasSyncRef.current;
    const reqSeq = sync?.beginLoadCanvases() ?? 0;
    try {
      const list = await invoke<CanvasInfo[]>('list_canvases');
      if (sync && !sync.shouldApplyCanvasesResult(reqSeq)) {
        return;
      }
      applyCanvases(list);
      const fallback = sync?.resolveMissingCanvasFallback(reqSeq, list) ?? null;
      if (fallback) {
        applyDesktopSettings((prev) => ({ ...prev, activeCanvasId: fallback }));
      }
    } catch (err) {
      showToast(`加载画布失败：${err instanceof Error ? err.message : String(err)}`, 'error');
    }
  }, [applyCanvases, applyDesktopSettings, showToast]);

  const loadWidgets = useCallback(
    async (canvasId?: string) => {
      const sync = canvasSyncRef.current;
      const { seq: reqSeq, targetCanvasId } = sync
        ? sync.beginLoadWidgets(canvasId)
        : { seq: 0, targetCanvasId: canvasId ?? desktopSettingsRef.current.activeCanvasId };

      if (!isTauriRuntime()) {
        const basePreview = loadPreviewBundles();
        const baseIds = new Set(basePreview.map((b) => b.package.manifest.id));
        const extraInstalled = bundlesRef.current.filter(
          (b) => !baseIds.has(b.package.manifest.id),
        );
        const previewList = projectBundlesForCanvas(
          [...basePreview, ...extraInstalled],
          demoLayoutsByCanvasRef.current,
          targetCanvasId,
        );
        if (sync && !sync.shouldApplyWidgetsResult(reqSeq, targetCanvasId)) {
          return;
        }
        const nextStates: Record<string, Record<string, unknown>> = {};
        const nextConfigs: Record<string, Record<string, unknown>> = {};
        for (const b of previewList) {
          const id = b.package.manifest.id;
          if (b.state?.state) {
            nextStates[id] = b.state.state;
          }
          nextConfigs[id] = resolveWidgetConfig(
            b.package.manifest.configSchema,
            b.config?.config ?? null,
          );
        }
        applyBundles(previewList);
        setConfigs(nextConfigs);
        configsRef.current = nextConfigs;
        setStates((prev) => ({ ...nextStates, ...prev }));

        const seeds = buildPreviewSeedEvents();
        const seedInitialStates = buildPreviewSeedInitialStates();
        for (const b of previewList) {
          const id = b.package.manifest.id;
          const seedEvent = seeds[id];
          if (!seedEvent) continue;
          if (!lastEventsRef.current[id]) {
            lastEventsRef.current[id] = seedEvent;
          }
          if (!b.state?.state && b.package.logicJs) {
            const resolvedCfg = nextConfigs[id] ?? {};
            const initialState = seedInitialStates[id] ?? {};
            void runLogicInSandbox(b.package.logicJs, seedEvent, initialState, resolvedCfg)
              .then((nextState) => {
                setStates((prev) => ({ ...prev, [id]: nextState }));
                savePreviewState(id, nextState);
              })
              .catch(() => {});
          }
        }
        return;
      }

      try {
        const list = await invoke<WidgetBundleDto[]>('list_widgets_with_state', {
          canvasId: targetCanvasId,
        });
        if (sync && !sync.shouldApplyWidgetsResult(reqSeq, targetCanvasId)) {
          return;
        }
        applyBundles(list);
        const nextStates: Record<string, Record<string, unknown>> = {};
        const nextConfigs: Record<string, Record<string, unknown>> = {};
        for (const b of list) {
          const id = b.package.manifest.id;
          if (b.state?.state) {
            nextStates[id] = b.state.state;
          }
          nextConfigs[id] = resolveWidgetConfig(
            b.package.manifest.configSchema,
            b.config?.config ?? null,
          );
        }
        setConfigs(nextConfigs);
        configsRef.current = nextConfigs;
        setStates((prev) => ({ ...nextStates, ...prev }));

        const missingStateBundles = list.filter((b) => {
          const id = b.package.manifest.id;
          return !nextStates[id] && !statesRef.current[id] && b.package.manifest.topics.length > 0;
        });
        if (missingStateBundles.length > 0) {
          const replayMap = new Map<string, BusEvent>();
          const missingTopics = new Set<string>();
          for (const b of missingStateBundles) {
            for (const topic of b.package.manifest.topics) {
              const cached = recentTopicEventsRef.current[topic];
              if (cached) {
                replayMap.set(topic, cached);
              } else {
                missingTopics.add(topic);
              }
            }
          }
          if (missingTopics.size > 0) {
            try {
              const fetched = await invoke<BusEvent[]>('get_recent_topic_events', {
                topics: Array.from(missingTopics),
              });
              for (const evt of fetched) {
                recentTopicEventsRef.current[evt.topic] = evt;
                const prev = replayMap.get(evt.topic);
                if (!prev || evt.ts >= prev.ts) {
                  replayMap.set(evt.topic, evt);
                }
              }
            } catch {
              // Ignore if backend sample replay is unavailable
            }
          }
          if (sync && !sync.shouldApplyWidgetsResult(reqSeq, targetCanvasId)) {
            return;
          }
          const freshBundles = missingStateBundles.filter(
            (b) => !statesRef.current[b.package.manifest.id],
          );
          if (replayMap.size > 0 && freshBundles.length > 0) {
            await dispatchEventsToWidgets(Array.from(replayMap.values()), freshBundles, true);
          }
        }
      } catch (err) {
        if (!sync || sync.shouldApplyWidgetsResult(reqSeq, targetCanvasId)) {
          showToast(`加载卡片失败：${err instanceof Error ? err.message : String(err)}`, 'error');
        }
      }
    },
    [applyBundles, dispatchEventsToWidgets, showToast],
  );

  const activeCanvasIdRef = useRef<string>(activeCanvasId);
  activeCanvasIdRef.current = activeCanvasId;
  const handleSwitchCanvasRef = useRef<(canvasId: string) => Promise<void>>(async () => {});
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        toggleAcpDrawer();
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key === ',') {
        e.preventDefault();
        setSettingsOpen((prev) => !prev);
        return;
      }

      const action = parseCanvasShortcut(e);
      if (action) {
        const activeEl = typeof document !== 'undefined' ? document.activeElement : null;
        if (isEditableTarget(e.target) || isEditableTarget(activeEl)) {
          return;
        }
        e.preventDefault();
        const target = resolveCanvasFromShortcut(
          canvasesRef.current,
          activeCanvasIdRef.current,
          action,
        );
        if (target && target.id !== activeCanvasIdRef.current) {
          void handleSwitchCanvasRef.current(target.id);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  useEffect(() => {
    const syncFromDocument = () => {
      const hidden = document.hidden;
      setDocumentHidden(hidden);
      if (!hidden) {
        setNativeWindowHidden(false);
      }
      if (isTauriRuntime()) {
        void invoke('set_window_hidden', { hidden }).catch(() => {});
      }
    };
    const onWindowFocus = () => {
      setLowPower(false);
      markWindowVisibleFromFrontend();
    };
    syncFromDocument();
    document.addEventListener('visibilitychange', syncFromDocument);
    window.addEventListener('focus', onWindowFocus);
    return () => {
      document.removeEventListener('visibilitychange', syncFromDocument);
      window.removeEventListener('focus', onWindowFocus);
    };
  }, [markWindowVisibleFromFrontend]);

  useEffect(() => {
    let disposed = false;

    if (!isTauriRuntime()) {
      void loadWidgets(desktopSettingsRef.current.activeCanvasId);
      const onPreviewHitl = (e: Event) => {
        const custom = e as CustomEvent<HitlInboxSnapshot>;
        if (custom.detail && typeof custom.detail === 'object') {
          applyHitlSnapshot(custom.detail);
        }
      };
      window.addEventListener('pulse-hub:preview-hitl', onPreviewHitl);
      return () => {
        disposed = true;
        window.removeEventListener('pulse-hub:preview-hitl', onPreviewHitl);
      };
    }

    let ws: WebSocket | null = null;
    const unlisteners: Array<() => void> = [];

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
          const prevCanvasId = desktopSettingsRef.current.activeCanvasId;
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
          }
          void loadWidgets(canvasId);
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
          notificationSettingsRef.current = next;
          setNotificationSettings(next);
        });

        const info = await invoke<RuntimeInfo>('get_runtime_info');
        setRuntime(info);
        await refreshSecretKeys();
        await loadCanvases();
        const desktopDto = await refreshDesktopState();
        await loadWidgets(desktopDto?.settings.activeCanvasId ?? 'default');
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
        setAgents(detected);
        if (!loadAgentPreference().selectedId) {
          const first = detected.find((a) => a.installed);
          if (first) {
            handleUpdateAgentPref({ ...loadAgentPreference(), selectedId: first.id });
          }
        }

        ws = new WebSocket(info.wsUrl);
        ws.onmessage = async (msg) => {
          const parsed = JSON.parse(String(msg.data)) as
            | BusEvent
            | ({ type: 'widget.verify.request' } & SandboxVerifyRequest)
            | { type: 'notification.fired'; notification: NotificationTriggerEvent };
          if ('type' in parsed && parsed.type === 'widget.verify.request') {
            const verifyResult = await verifyWidgetInSandbox(parsed, activeThemeRef.current);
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
          if ('type' in parsed && parsed.type === 'notification.fired') {
            applyNotificationTrigger(parsed.notification);
            return;
          }

          const event = parsed as BusEvent;
          if (!event.topic.startsWith('hub.')) {
            recentTopicEventsRef.current[event.topic] = event;
          }
          if (event.topic === 'hub.hitl.updated') {
            applyHitlSnapshot(event.payload as HitlInboxSnapshot);
            return;
          }
          if (event.topic === 'hub.canvas.updated') {
            await loadCanvases();
            await loadWidgets();
            return;
          }
          if (
            event.topic === 'hub.widget.updated' ||
            event.topic === 'hub.widget.deleted' ||
            event.topic === 'hub.layout.updated'
          ) {
            await loadWidgets();
            return;
          }

          emitPulseEvents([event]);

          for (const b of bundlesRef.current) {
            const id = b.package.manifest.id;
            if (!b.package.manifest.topics.includes(event.topic)) continue;
            lastEventsRef.current[id] = event;

            const logicCode = b.package.logicJs;
            if (!logicCode) continue;

            const prevState = statesRef.current[id] ?? b.state?.state ?? {};
            const resolvedConfig = resolveWidgetConfig(
              b.package.manifest.configSchema,
              configsRef.current[id],
            );

            void runLogicInSandbox(logicCode, event, prevState, resolvedConfig)
              .then((nextState) => {
                statesRef.current = { ...statesRef.current, [id]: nextState };
                setStates((s) => ({ ...s, [id]: nextState }));
                persistWidgetState(id, nextState);
              })
              .catch(() => {
                // Isolated logic failure does not affect other widgets
              });
          }
        };
      } catch (err) {
        showToast(`底座初始化失败：${err instanceof Error ? err.message : String(err)}`, 'error');
      }
    };

    void bootstrap();
    return () => {
      disposed = true;
      ws?.close();
      for (const fn of unlisteners) {
        fn();
      }
    };
  }, [
    applyDesktopSettings,
    applyHitlSnapshot,
    applyNotificationTrigger,
    commitDesktopSettingsState,
    emitPulseEvents,
    loadCanvases,
    loadWidgets,
    persistWidgetState,
    refreshDesktopState,
    refreshNotificationData,
    refreshSecretKeys,
    showToast,
  ]);

  const handleUpdateDesktopSettings = async (
    nextOrUpdater: DesktopSettings | ((prev: DesktopSettings) => DesktopSettings),
    targetEdge: EdgeDirection | null = null,
  ): Promise<boolean> => {
    const prevSnapshot = desktopSettingsRef.current;
    const next =
      typeof nextOrUpdater === 'function' ? nextOrUpdater(prevSnapshot) : nextOrUpdater;

    if (!isTauriRuntime()) {
      const conflict = findHotkeyConflict(next);
      if (conflict) {
        if (conflict.edge) {
          setEdgeErrors((prev) => ({ ...prev, [conflict.edge as EdgeDirection]: conflict.message }));
        } else {
          setHotkeyError(conflict.message);
        }
        showToast(conflict.message, 'error');
        return false;
      }

      applyDesktopSettings(next);
      setHotkeyError(null);
      if (targetEdge) {
        setEdgeErrors((prev) => {
          const copy = { ...prev };
          delete copy[targetEdge];
          return copy;
        });
      } else {
        setEdgeErrors({});
      }

      if (next.alwaysOnTop !== prevSnapshot.alwaysOnTop) {
        showToast(next.alwaysOnTop ? '已开启窗口置顶（Always-on-Top）' : '已取消窗口置顶');
      } else if (next.framelessGlass !== prevSnapshot.framelessGlass) {
        showToast(next.framelessGlass ? '已开启无边框半透明玻璃态' : '已恢复常规窗口边框');
      } else if (targetEdge) {
        const meta = EDGE_DIRECTION_META[targetEdge];
        showToast(`已更新${meta.label}配置`, 'success');
      } else if (next.globalHotkey !== prevSnapshot.globalHotkey) {
        showToast(`已更新全局快捷键：${next.globalHotkey}`);
      }
      return true;
    }

    try {
      const saved = await invoke<DesktopSettings>('update_desktop_settings', { settings: next });
      const sync = canvasSyncRef.current;
      const prevCanvasId = desktopSettingsRef.current.activeCanvasId;
      const resolved = sync ? sync.resolveEffectiveDesktopSettings(saved) : saved;
      sync?.nextSettingsSeq();
      commitDesktopSettingsState(resolved, prevCanvasId);
      setHotkeyError(null);
      if (targetEdge) {
        setEdgeErrors((prev) => {
          const copy = { ...prev };
          delete copy[targetEdge];
          return copy;
        });
      } else {
        setEdgeErrors({});
      }
      await refreshDesktopState();
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (targetEdge) {
        setEdgeErrors((prev) => ({ ...prev, [targetEdge]: msg }));
      } else {
        setHotkeyError(msg);
      }
      await refreshDesktopState();
      showToast(msg, 'error');
      return false;
    }
  };

  const handleSummonEdge = async (edge: EdgeDirection | null) => {
    if (!isTauriRuntime()) {
      if (edge === null) {
        setActiveEdge(null);
        showToast('已恢复标准居中窗口视图');
        return;
      }
      const slot = desktopSettingsRef.current.edgeSummon[edge];
      const targetCanvasId = canvasesRef.current.some((c) => c.id === slot.canvasId)
        ? slot.canvasId
        : 'default';
      const targetName = canvasesRef.current.find((c) => c.id === targetCanvasId)?.name ?? targetCanvasId;
      setActiveEdge(edge);
      applyDesktopSettings((prev) => ({ ...prev, activeCanvasId: targetCanvasId }));
      setSettingsOpen(false);
      showToast(
        `已预览${EDGE_DIRECTION_META[edge].label}（${slot.sizePercent}%）并切换至「${targetName}」`,
        'success',
      );
      return;
    }

    try {
      await invoke('summon_edge', { edge });
      setSettingsOpen(false);
      await refreshDesktopState();
    } catch (err) {
      showToast(`边缘呼出失败：${err instanceof Error ? err.message : String(err)}`, 'error');
    }
  };

  const commitEdgeSizePercentState = useCallback(
    (edge: EdgeDirection, sizePercent: number) => {
      applyDesktopSettings((prev) => ({
        ...prev,
        edgeSummon: {
          ...prev.edgeSummon,
          [edge]: {
            ...prev.edgeSummon[edge],
            sizePercent,
          },
        },
      }));
    },
    [applyDesktopSettings],
  );

  const handleEdgeResizeFrame = useCallback(
    async (
      edge: EdgeDirection,
      sizePx: number,
      previewPercent: number,
    ): Promise<number | null> => {
      if (!isTauriRuntime()) {
        return previewPercent;
      }
      try {
        const res = await invoke<EdgeDrawerResizeDto>('resize_edge_drawer', {
          edge,
          sizePx,
          persist: false,
        });
        return res.sizePercent;
      } catch {
        return null;
      }
    },
    [],
  );

  const handleEdgeResizeCommit = useCallback(
    async (edge: EdgeDirection, sizePx: number, previewPercent: number): Promise<void> => {
      if (!isTauriRuntime()) {
        commitEdgeSizePercentState(edge, previewPercent);
        return;
      }
      try {
        const res = await invoke<EdgeDrawerResizeDto>('resize_edge_drawer', {
          edge,
          sizePx,
          persist: true,
        });
        commitEdgeSizePercentState(edge, res.sizePercent);
      } catch (err) {
        showToast(
          `调整贴边尺寸失败：${err instanceof Error ? err.message : String(err)}`,
          'error',
        );
      }
    },
    [commitEdgeSizePercentState, showToast],
  );

  const handleEdgeResizePercentStep = useCallback(
    async (edge: EdgeDirection, nextPercent: number): Promise<void> => {
      if (!isTauriRuntime()) {
        commitEdgeSizePercentState(edge, nextPercent);
        return;
      }
      try {
        const res = await invoke<EdgeDrawerResizeDto>('resize_edge_drawer', {
          edge,
          sizePercent: nextPercent,
          persist: true,
        });
        commitEdgeSizePercentState(edge, res.sizePercent);
      } catch (err) {
        showToast(
          `调整贴边尺寸失败：${err instanceof Error ? err.message : String(err)}`,
          'error',
        );
      }
    },
    [commitEdgeSizePercentState, showToast],
  );

  const handleSwitchCanvas = async (canvasId: string) => {
    if (!isTauriRuntime()) {
      applyDesktopSettings((prev) => ({ ...prev, activeCanvasId: canvasId }));
      const targetName = canvasesRef.current.find((c) => c.id === canvasId)?.name ?? canvasId;
      showToast(`已切换至画布：${targetName}`);
      return;
    }

    const sync = canvasSyncRef.current;
    const prevSettings = desktopSettingsRef.current;
    const switchSeq = sync?.beginSwitchCanvas(canvasId) ?? 0;
    const optimistic: DesktopSettings = { ...prevSettings, activeCanvasId: canvasId };
    commitDesktopSettingsState(optimistic, prevSettings.activeCanvasId);

    try {
      const saved = sync
        ? await sync.enqueueSwitch(switchSeq, () =>
            invoke<DesktopSettings>('switch_canvas', { canvasId }),
          )
        : await invoke<DesktopSettings>('switch_canvas', { canvasId });

      if (!saved || (sync && !sync.commitSwitchCanvas(switchSeq, saved.activeCanvasId))) {
        return;
      }
      commitDesktopSettingsState(saved, desktopSettingsRef.current.activeCanvasId);
      await loadWidgets(saved.activeCanvasId);
      const targetName =
        canvasesRef.current.find((c) => c.id === saved.activeCanvasId)?.name ??
        saved.activeCanvasId;
      showToast(`已切换至画布：${targetName}`);
    } catch (err) {
      if (!sync || sync.rollbackSwitchCanvas(switchSeq, prevSettings.activeCanvasId)) {
        commitDesktopSettingsState(prevSettings, desktopSettingsRef.current.activeCanvasId);
        void loadWidgets(prevSettings.activeCanvasId);
        showToast(`切换画布失败：${err instanceof Error ? err.message : String(err)}`);
      }
    }
  };
  handleSwitchCanvasRef.current = handleSwitchCanvas;

  const handleCreateCanvas = async (name: string) => {
    const clean = name.trim();
    if (!clean) return;
    if (!isTauriRuntime()) {
      const id = createUniquePreviewCanvasId(canvasesRef.current);
      const nextOrder = canvasesRef.current.reduce((max, c) => Math.max(max, c.sortOrder), 0) + 1;
      const created: CanvasInfo = { id, name: clean, sortOrder: nextOrder };
      applyCanvases((prev) => [...prev, created]);
      applyLayoutsByCanvas((prev) => ({ ...prev, [id]: [] }));
      applyDesktopSettings((prev) => ({ ...prev, activeCanvasId: id }));
      showToast(`已创建画布「${clean}」`, 'success');
      return;
    }

    const sync = canvasSyncRef.current;
    const createGuard = sync?.beginCreateCanvas();
    try {
      const created = await invoke<CanvasInfo>('create_canvas', { name: clean });
      applyCanvases((prev) => (prev.some((c) => c.id === created.id) ? prev : [...prev, created]));
      void loadCanvases();
      if (
        !sync ||
        !createGuard ||
        sync.shouldSwitchToCreatedCanvas(createGuard.createSeq, createGuard.switchSeqAtStart)
      ) {
        await handleSwitchCanvas(created.id);
      }
    } catch (err) {
      showToast(`创建画布失败：${err instanceof Error ? err.message : String(err)}`, 'error');
    }
  };

  const handleRenameCanvas = async (canvasId: string, name: string) => {
    const clean = name.trim();
    if (!clean) return;
    if (!isTauriRuntime()) {
      applyCanvases((prev) => prev.map((c) => (c.id === canvasId ? { ...c, name: clean } : c)));
      showToast(`已重命名画布为「${clean}」`, 'success');
      return;
    }
    try {
      await invoke('rename_canvas', { id: canvasId, name: clean });
      await loadCanvases();
      showToast(`已重命名画布为「${clean}」`, 'success');
    } catch (err) {
      showToast(`重命名失败：${err instanceof Error ? err.message : String(err)}`, 'error');
    }
  };

  const handleDeleteCanvas = async (canvasId: string) => {
    if (canvasId === 'default') return;
    const target = canvasesRef.current.find((c) => c.id === canvasId);
    if (!isTauriRuntime()) {
      applyCanvases((prev) => prev.filter((c) => c.id !== canvasId));
      applyLayoutsByCanvas((prev) => {
        const next = { ...prev };
        delete next[canvasId];
        return next;
      });
      if (desktopSettingsRef.current.activeCanvasId === canvasId) {
        applyDesktopSettings((prev) => ({ ...prev, activeCanvasId: 'default' }));
      }
      showToast(`已删除画布「${target?.name ?? canvasId}」`);
      return;
    }
    const ok = window.confirm(`确认删除画布「${target?.name ?? canvasId}」？（不会删除已安装的卡片插件）`);
    if (!ok) return;
    try {
      const deleted = await invoke<boolean>('delete_canvas', { id: canvasId });
      if (deleted && desktopSettingsRef.current.activeCanvasId === canvasId) {
        applyDesktopSettings((prev) => ({ ...prev, activeCanvasId: 'default' }));
      }
      await loadCanvases();
      const dto = await refreshDesktopState();
      await loadWidgets(
        dto?.settings.activeCanvasId ?? canvasSyncRef.current?.getActiveCanvasId() ?? 'default',
      );
      showToast(`已删除画布「${target?.name ?? canvasId}」`);
    } catch (err) {
      showToast(`删除画布失败：${err instanceof Error ? err.message : String(err)}`, 'error');
    }
  };

  const handleAddWidgetToCanvas = async (widgetId: string) => {
    const cid = desktopSettingsRef.current.activeCanvasId;
    const bundle = bundlesRef.current.find((b) => b.package.manifest.id === widgetId);
    if (!bundle) return;
    const placedOnCanvas = bundlesRef.current.filter((b) =>
      isLayoutVisibleOnCanvas(b.layout, cid),
    );
    const item = computeNextWidgetLayout(
      placedOnCanvas,
      widgetId,
      bundle.package.manifest.defaultSize,
      cid,
      getVisibleBarActions(bundle.package.manifest).length > 0,
    );
    if (!isTauriRuntime()) {
      applyLayoutsByCanvas((prev) => upsertCanvasLayoutMap(prev, item));
      applyBundles((prev) =>
        prev.map((b) => (b.package.manifest.id === widgetId ? { ...b, layout: item } : b)),
      );
      return;
    }
    applyBundles((prev) =>
      prev.map((b) => (b.package.manifest.id === widgetId ? { ...b, layout: item } : b)),
    );
    try {
      await invoke('save_layout', { item });
    } catch (err) {
      showToast(`添加卡片失败：${err instanceof Error ? err.message : String(err)}`, 'error');
    }
  };

  const handleRemoveFromCanvas = async (widgetId: string) => {
    const cid = desktopSettingsRef.current.activeCanvasId;
    if (!isTauriRuntime()) {
      applyLayoutsByCanvas((prev) => removeWidgetFromCanvasLayoutMap(prev, cid, widgetId));
      applyBundles((prev) =>
        prev.map((b) => (b.package.manifest.id === widgetId ? { ...b, layout: null } : b)),
      );
      showToast('已从当前画布移出卡片');
      return;
    }
    applyBundles((prev) =>
      prev.map((b) => (b.package.manifest.id === widgetId ? { ...b, layout: null } : b)),
    );
    try {
      await invoke('remove_widget_from_canvas', { canvasId: cid, widgetId });
      showToast('已从当前画布移出卡片');
    } catch (err) {
      showToast(`移出失败：${err instanceof Error ? err.message : String(err)}`, 'error');
    }
  };

  const handleBatchLayoutChange = (
    items: CanvasLayoutItem[],
    options?: { persist?: boolean },
  ) => {
    if (items.length === 0) return;
    const currentCanvasId = desktopSettingsRef.current.activeCanvasId;
    const normalizedItems = items.map((item) => ({
      ...item,
      canvasId: item.canvasId || currentCanvasId,
    }));
    const activeItemsByWidget = new Map(
      normalizedItems
        .filter((item) => item.canvasId === currentCanvasId)
        .map((item) => [item.widgetId, item]),
    );
    if (activeItemsByWidget.size > 0) {
      applyBundles((prev) =>
        prev.map((b) => {
          const nextLayout = activeItemsByWidget.get(b.package.manifest.id);
          return nextLayout ? { ...b, layout: nextLayout } : b;
        }),
      );
    }
    if (options?.persist === false) return;
    if (!isTauriRuntime()) {
      for (const item of normalizedItems) {
        savePreviewLayout(item);
      }
      applyLayoutsByCanvas((prev) => {
        let next = prev;
        for (const item of normalizedItems) {
          next = upsertCanvasLayoutMap(next, item);
        }
        return next;
      });
      return;
    }
    void Promise.all(
      normalizedItems.map((item) => invoke('save_layout', { item }).catch(() => {})),
    );
  };

  const handleLayoutChange = (item: CanvasLayoutItem, options?: { persist?: boolean }) => {
    handleBatchLayoutChange([item], options);
  };

  const handleInstallBuiltinWidget = async (pkg: WidgetPackage) => {
    const id = pkg.manifest.id;
    const cid = desktopSettingsRef.current.activeCanvasId;
    setGalleryBusyId(id);
    try {
      const placedOnCanvas = bundlesRef.current.filter((b) => isLayoutVisibleOnCanvas(b.layout, cid));
      const layout = computeNextWidgetLayout(
        placedOnCanvas,
        id,
        pkg.manifest.defaultSize,
        cid,
        getVisibleBarActions(pkg.manifest).length > 0,
      );
      if (isTauriRuntime()) {
        await invoke('install_widget_package', { package: pkg });
        await invoke('save_layout', { item: layout });
        await loadWidgets();
      } else {
        const nextBundle: WidgetBundleDto = { package: pkg, state: null, layout };
        applyBundles((prev) => [...prev.filter((b) => b.package.manifest.id !== id), nextBundle]);
        applyLayoutsByCanvas((prev) => upsertCanvasLayoutMap(prev, layout));
        const readiness = evaluateWidgetConfigReadiness(
          pkg.manifest.configSchema,
          configsRef.current[id] ?? null,
          secretKeySetRef.current,
        );
        if (readiness.ready) {
          const samples = buildSampleEventsForWidget(id);
          await dispatchEventsToWidgets(samples, [nextBundle], false);
        }
      }
      showToast(`已安装示例卡片「${pkg.manifest.name}」`);
    } catch (err) {
      showToast(`安装失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setGalleryBusyId(null);
    }
  };

  const handleInstallAllBuiltinWidgets = async (pkgs: WidgetPackage[]) => {
    if (pkgs.length === 0) return;
    const cid = desktopSettingsRef.current.activeCanvasId;
    setGalleryBusyId('__all__');
    try {
      let workingBundles = [...bundlesRef.current];
      const addedBundles: WidgetBundleDto[] = [];

      for (const pkg of pkgs) {
        const id = pkg.manifest.id;
        const placedOnCanvas = workingBundles.filter((b) =>
          isLayoutVisibleOnCanvas(b.layout, cid),
        );
        const layout = computeNextWidgetLayout(
          placedOnCanvas,
          id,
          pkg.manifest.defaultSize,
          cid,
          getVisibleBarActions(pkg.manifest).length > 0,
        );
        if (isTauriRuntime()) {
          await invoke('install_widget_package', { package: pkg });
          await invoke('save_layout', { item: layout });
        }
        const bundle: WidgetBundleDto = { package: pkg, state: null, layout };
        workingBundles = [...workingBundles.filter((b) => b.package.manifest.id !== id), bundle];
        addedBundles.push(bundle);
      }

      if (isTauriRuntime()) {
        await loadWidgets();
      } else {
        applyBundles(workingBundles);
        applyLayoutsByCanvas((prev) => {
          let next = prev;
          for (const b of addedBundles) {
            if (b.layout) {
              next = upsertCanvasLayoutMap(next, b.layout);
            }
          }
          return next;
        });
        const readyBundles = addedBundles.filter((b) =>
          evaluateWidgetConfigReadiness(
            b.package.manifest.configSchema,
            configsRef.current[b.package.manifest.id] ?? null,
            secretKeySetRef.current,
          ).ready,
        );
        const samples = readyBundles.flatMap((b) =>
          buildSampleEventsForWidget(b.package.manifest.id),
        );
        await dispatchEventsToWidgets(samples, readyBundles, false);
      }
      showToast(`已一键安装 ${pkgs.length} 张示例卡片`);
    } catch (err) {
      showToast(`批量安装失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setGalleryBusyId(null);
    }
  };

  const removeWidgetCore = async (widgetId: string) => {
    if (isTauriRuntime()) {
      await invoke('delete_widget', { widgetId, confirmed: true });
      await loadWidgets();
    } else {
      applyBundles((prev) => prev.filter((b) => b.package.manifest.id !== widgetId));
      applyLayoutsByCanvas((prev) => removeWidgetFromAllCanvases(prev, widgetId));
      setStates((prev) => {
        const next = { ...prev };
        delete next[widgetId];
        return next;
      });
    }
  };

  const handleAutoLayout = async (strategy: AutoLayoutStrategy) => {
    const cid = desktopSettingsRef.current.activeCanvasId;
    if (isTauriRuntime()) {
      try {
        const items = await invoke<CanvasLayoutItem[]>('auto_layout_canvas', {
          strategy,
          canvasId: cid,
        });
        if (cid === canvasSyncRef.current?.getActiveCanvasId()) {
          applyBundles((prev) =>
            prev.map((b) => {
              const match = items.find((i) => i.widgetId === b.package.manifest.id);
              return match ? { ...b, layout: match } : b;
            }),
          );
        }
        showToast(`已一键整理为 ${strategy} 布局`, 'success');
      } catch (err) {
        showToast(`自动布局失败：${err instanceof Error ? err.message : String(err)}`, 'error');
      }
      return;
    }

    const activeBundles = bundlesRef.current.filter((b) =>
      cid === 'default'
        ? !b.layout || isLayoutVisibleOnCanvas(b.layout, cid)
        : isLayoutVisibleOnCanvas(b.layout, cid),
    );
    const items = computeAutoLayout(activeBundles, strategy, undefined, cid);
    applyLayoutsByCanvas((prev) => ({ ...prev, [cid]: items }));
    applyBundles((prev) =>
      prev.map((b) => {
        const match = items.find((i) => i.widgetId === b.package.manifest.id);
        return match ? { ...b, layout: match } : b;
      }),
    );
    showToast(`已一键整理为 ${strategy} 布局`, 'success');
  };

  const handleSaveWidgetConfig = async (
    widgetId: string,
    nextConfig: Record<string, unknown>,
  ) => {
    setSavingConfig(true);
    try {
      let updatedAt = Date.now();
      if (isTauriRuntime()) {
        const saved = await invoke<{ updatedAt: number }>('save_widget_config', {
          widgetId,
          config: nextConfig,
        });
        updatedAt = saved.updatedAt;
      } else {
        savePreviewConfig(widgetId, nextConfig);
      }

      setConfigs((prev) => {
        const next = { ...prev, [widgetId]: nextConfig };
        configsRef.current = next;
        return next;
      });
      applyBundles((prev) =>
        prev.map((b) =>
          b.package.manifest.id === widgetId
            ? { ...b, config: { widgetId, config: nextConfig, updatedAt } }
            : b,
        ),
      );

      const bundle = bundlesRef.current.find((b) => b.package.manifest.id === widgetId);
      if (bundle?.package.logicJs) {
        const currentState = statesRef.current[widgetId] ?? bundle.state?.state ?? {};
        const prevEvent = lastEventsRef.current[widgetId];
        const previewFallbackEvent = !isTauriRuntime()
          ? buildSampleEventsForWidget(widgetId)[0]
          : undefined;
        const eventToRun: BusEvent = prevEvent
          ? { ...prevEvent, ts: Date.now(), source: 'ui:config' }
          : previewFallbackEvent
            ? { ...previewFallbackEvent, ts: Date.now(), source: 'ui:config' }
            : {
                topic: bundle.package.manifest.topics[0] ?? 'hub.config.updated',
                payload: currentState,
                ts: Date.now(),
                source: 'ui:config',
              };

        if (previewFallbackEvent && !prevEvent) {
          lastEventsRef.current[widgetId] = previewFallbackEvent;
        }

        const nextState = await runLogicInSandbox(
          bundle.package.logicJs,
          eventToRun,
          currentState,
          nextConfig,
        );
        statesRef.current = { ...statesRef.current, [widgetId]: nextState };
        setStates((prev) => ({ ...prev, [widgetId]: nextState }));
        persistWidgetState(widgetId, nextState);
      }

      setConfigTargetId(null);
      showToast(`已保存「${bundle?.package.manifest.name ?? widgetId}」配置并立即生效`, 'success');
    } catch (err) {
      showToast(`保存配置失败：${err instanceof Error ? err.message : String(err)}`, 'error');
    } finally {
      setSavingConfig(false);
    }
  };

  const executeWidgetAction = useCallback(
    async (
      bundle: WidgetBundleDto,
      action: ActionSpec,
      confirmed: boolean,
      payload?: Record<string, unknown>,
    ) => {
      const widgetId = bundle.package.manifest.id;
      const actionKey = `${widgetId}:${action.id}`;
      setRunningActionKey(actionKey);
      try {
        const result: ActionExecutionResult = isTauriRuntime()
          ? await invoke<ActionExecutionResult>('execute_widget_action', {
              widgetId,
              actionId: action.id,
              confirmed,
              payload: payload ?? null,
            })
          : await executePreviewAction(bundle, action.id, confirmed, payload);

        if (!isTauriRuntime() && action.type === 'bus_publish' && result.response) {
          const respRec = result.response as { event?: BusEvent };
          if (respRec.event && typeof respRec.event.topic === 'string') {
            recentTopicEventsRef.current[respRec.event.topic] = respRec.event;
            void dispatchEventsToWidgets([respRec.event], bundlesRef.current, false);
          }
        }

        if (!isTauriRuntime() && action.type === 'http_webhook' && action.url) {
          try {
            const parsedUrl = new URL(action.url);
            const pushMatch = /^\/api\/v1\/push\/([^/]+)$/.exec(parsedUrl.pathname);
            if (
              pushMatch &&
              (parsedUrl.hostname === '127.0.0.1' || parsedUrl.hostname === 'localhost')
            ) {
              const topic = decodeURIComponent(pushMatch[1]);
              await dispatchEventsToWidgets(
                [
                  {
                    topic,
                    payload: action.body ?? result.response ?? {},
                    ts: Date.now(),
                    source: `widget:${widgetId}`,
                  },
                ],
                bundlesRef.current,
                false,
              );
            }
          } catch {
            // Ignore malformed action URLs
          }
        }

        const summary = formatActionResponseSummary(result.response);
        actionOutcomeSeqRef.current += 1;
        setLastActionOutcome({
          seq: actionOutcomeSeqRef.current,
          widgetId,
          actionId: action.id,
          ok: true,
          status: result.status,
          response: result.response,
        });
        if (action.type === 'bus_publish') {
          showToast(`已发布到总线 ${action.topic ?? ''}（${result.label}）`, 'success');
        } else {
          showToast(`操作「${result.label}」执行成功（HTTP ${result.status}）${summary}`, 'success');
        }
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        actionOutcomeSeqRef.current += 1;
        setLastActionOutcome({
          seq: actionOutcomeSeqRef.current,
          widgetId,
          actionId: action.id,
          ok: false,
          error: errMsg,
        });
        showToast(`操作「${action.label}」失败：${errMsg}`, 'error');
      } finally {
        setRunningActionKey((cur) => (cur === actionKey ? null : cur));
        setPendingAction(null);
      }
    },
    [dispatchEventsToWidgets, showToast],
  );

  const handleTriggerAction = useCallback(
    (bundle: WidgetBundleDto, action: ActionSpec, payload?: Record<string, unknown>) => {
      if (action.requiresConfirm !== false) {
        setPendingAction({ bundle, action, payload });
        return;
      }
      void executeWidgetAction(bundle, action, false, payload);
    },
    [executeWidgetAction],
  );

  const handleTriggerActionById = useCallback(
    (
      widgetId: string,
      actionId: string,
      payload?: Record<string, unknown>,
    ): { ok: boolean; error?: string } => {
      const bundle = bundlesRef.current.find((b) => b.package.manifest.id === widgetId);
      if (!bundle) {
        return { ok: false, error: `widget '${widgetId}' not found` };
      }
      const action = bundle.package.manifest.actions.find((a) => a.id === actionId);
      if (!action) {
        return { ok: false, error: `action '${actionId}' is not declared in manifest.actions` };
      }
      handleTriggerAction(bundle, action, payload);
      return { ok: true };
    },
    [handleTriggerAction],
  );

  const handleSandboxStateUpdate = useCallback(
    (widgetId: string, incomingState: Record<string, unknown>, merge: boolean) => {
      const bundle = bundlesRef.current.find((b) => b.package.manifest.id === widgetId);
      const prev = statesRef.current[widgetId] ?? bundle?.state?.state ?? {};
      const nextState = merge ? { ...prev, ...incomingState } : incomingState;
      statesRef.current = { ...statesRef.current, [widgetId]: nextState };
      setStates((s) => ({ ...s, [widgetId]: nextState }));
      persistWidgetState(widgetId, nextState);
    },
    [persistWidgetState],
  );

  const handleExportWidget = async (widgetId: string) => {
    if (!isTauriRuntime()) {
      showToast('浏览器预览模式不支持导出本地 .pulsewidget 文件');
      return;
    }
    try {
      const exportedPath = await invoke<string>('export_widget_package', { widgetId });
      showToast(`已导出分享包：${exportedPath}`, 'success');
    } catch (err) {
      showToast(`导出失败：${err instanceof Error ? err.message : String(err)}`, 'error');
    }
  };

  const handleDeleteWidget = async (widgetId: string) => {
    const ok = window.confirm(`确认删除卡片 "${widgetId}" 及其本地状态？`);
    if (!ok) return;
    try {
      await removeWidgetCore(widgetId);
      showToast(isTauriRuntime() ? `已删除卡片 ${widgetId}` : `已在预览视图移除卡片 ${widgetId}`);
    } catch (err) {
      showToast(`删除失败：${err instanceof Error ? err.message : String(err)}`, 'error');
    }
  };

  const handleRemoveBuiltinWidget = async (widgetId: string) => {
    setGalleryBusyId(widgetId);
    try {
      await removeWidgetCore(widgetId);
      showToast(`已移出画布：${widgetId}`);
    } catch (err) {
      showToast(`移出失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setGalleryBusyId(null);
    }
  };

  const handleDisconnectAgent = async () => {
    if (!runtime) return;
    await invoke('acp_disconnect');
    showToast('已回收外部 Agent 子进程（0 MB）');
  };

  const handleSubmitHitlAsk = async (submission: HitlAskSubmission) => {
    setHitlBusyId(submission.requestId);
    try {
      if (isTauriRuntime()) {
        await invoke<HitlAskResult>('submit_hitl_response', { submission });
        const latest = await invoke<HitlInboxSnapshot>('list_hitl_cards');
        applyHitlSnapshot(latest);
      } else {
        applyHitlSnapshot(applyPreviewAskSubmission(hitlSnapshotRef.current, submission));
      }
      showToast(
        submission.status === 'dismissed'
          ? '已忽略交互请求'
          : submission.choice
            ? `已提交响应：${submission.choice}`
            : '已提交交互表单响应',
        'success',
      );
    } catch (err) {
      showToast(`提交响应失败：${err instanceof Error ? err.message : String(err)}`, 'error');
    } finally {
      setHitlBusyId((cur) => (cur === submission.requestId ? null : cur));
    }
  };

  const handleDismissHitlPresent = async (cardId: string) => {
    setHitlBusyId(cardId);
    try {
      if (isTauriRuntime()) {
        await invoke<boolean>('dismiss_hitl_present_card', { cardId });
        const latest = await invoke<HitlInboxSnapshot>('list_hitl_cards');
        applyHitlSnapshot(latest);
      } else {
        applyHitlSnapshot(applyPreviewDismissPresent(hitlSnapshotRef.current, cardId));
      }
      showToast('已清除临时通知卡片');
    } catch (err) {
      showToast(`清除失败：${err instanceof Error ? err.message : String(err)}`, 'error');
    } finally {
      setHitlBusyId((cur) => (cur === cardId ? null : cur));
    }
  };

  const simulatePush = async () => {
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
        recentTopicEventsRef.current[evt.topic] = evt;
      }
      await dispatchEventsToWidgets(events, bundles, false);
      const previewTriggers: NotificationTriggerEvent[] = [];
      for (const evt of events) {
        const res = evaluatePreviewEventAgainstRules(
          evt,
          notificationRulesRef.current,
          notificationSettingsRef.current,
          previewRuleRuntimeRef.current,
        );
        previewTriggers.push(...res.triggers);
      }
      for (const trigger of previewTriggers) {
        applyNotificationTrigger(trigger);
        if (trigger.summonEdge) {
          void handleSummonEdge(trigger.summonEdge);
        }
      }
      if (previewTriggers.length === 0) {
        showToast('已发送测试 Push 事件（预览模式）');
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
    showToast('已发送测试 Push 事件');
  };

  const configBundle =
    configTargetId !== null
      ? bundles.find((b) => b.package.manifest.id === configTargetId) ?? null
      : null;

  const activeEdgeAutoAdapt = activeEdge
    ? desktopSettings.edgeSummon[activeEdge].autoAdaptLayout
    : false;
  const activeEdgeSizePercent = activeEdge
    ? desktopSettings.edgeSummon[activeEdge].sizePercent
    : 30;
  const hudDragRegion = getHudDragRegion(activeEdge);

  const openSettingsAt = (tab: SettingsTab) => {
    setSettingsTab(tab);
    setSettingsOpen(true);
    if (tab === 'notifications') {
      void refreshNotificationData();
    }
  };

  const handleSaveNotificationRule = async (
    rule: NotificationRule,
  ): Promise<NotificationRule | null> => {
    if (!isTauriRuntime()) {
      const now = Date.now();
      const normalized: NotificationRule = {
        ...rule,
        id: rule.id.trim() || `preview-rule-${now}-${Math.random().toString(36).slice(2, 6)}`,
        createdAt: rule.createdAt > 0 ? rule.createdAt : now,
        updatedAt: now,
      };
      const existing = notificationRulesRef.current;
      const next = existing.some((r) => r.id === normalized.id)
        ? existing.map((r) => (r.id === normalized.id ? normalized : r))
        : [...existing, normalized];
      notificationRulesRef.current = next;
      setNotificationRules(next);
      savePreviewNotificationRules(next);
      showToast(`已保存通知规则「${normalized.name}」`, 'success');
      return normalized;
    }

    try {
      const saved = await invoke<NotificationRule>('save_notification_rule', { rule });
      await refreshNotificationData();
      showToast(`已保存通知规则「${saved.name}」`, 'success');
      return saved;
    } catch (err) {
      showToast(`保存通知规则失败：${err instanceof Error ? err.message : String(err)}`, 'error');
      return null;
    }
  };

  const handleToggleNotificationRule = async (id: string, enabled: boolean) => {
    if (!isTauriRuntime()) {
      const next = notificationRulesRef.current.map((r) =>
        r.id === id ? { ...r, enabled, updatedAt: Date.now() } : r,
      );
      notificationRulesRef.current = next;
      setNotificationRules(next);
      savePreviewNotificationRules(next);
      return;
    }

    try {
      await invoke('set_notification_rule_enabled', { id, enabled });
      await refreshNotificationData();
    } catch (err) {
      showToast(`切换规则失败：${err instanceof Error ? err.message : String(err)}`, 'error');
    }
  };

  const handleDeleteNotificationRule = async (id: string) => {
    if (!isTauriRuntime()) {
      const next = notificationRulesRef.current.filter((r) => r.id !== id);
      notificationRulesRef.current = next;
      setNotificationRules(next);
      savePreviewNotificationRules(next);
      showToast('已删除通知规则');
      return;
    }

    try {
      await invoke('delete_notification_rule', { id });
      await refreshNotificationData();
      showToast('已删除通知规则');
    } catch (err) {
      showToast(`删除规则失败：${err instanceof Error ? err.message : String(err)}`, 'error');
    }
  };

  const handleTestFireNotificationRule = async (target: {
    id?: string;
    rule?: NotificationRule;
  }) => {
    if (!isTauriRuntime()) {
      const rule =
        target.rule ?? notificationRulesRef.current.find((r) => r.id === target.id) ?? null;
      if (!rule) return;
      const sampleEvt: BusEvent = recentTopicEventsRef.current[rule.topic] ?? {
        topic: rule.topic.includes('*') ? rule.topic.replace('*', 'sample') : rule.topic,
        payload: {
          cpuPercent: 94.2,
          memoryPercent: 89.5,
          totalWaiting: 2,
          title: '测试告警事件',
          detail: '来自通知规则引擎测试触发',
          severity: 'warning',
          status: 'error',
        },
        ts: Date.now(),
        source: 'preview:test-fire',
      };
      const { trigger } = buildPreviewTriggerAndHistory(rule, sampleEvt, Date.now(), true);
      applyNotificationTrigger(trigger);
      if (trigger.summonEdge) {
        void handleSummonEdge(trigger.summonEdge);
      }
      return;
    }

    try {
      const trigger = await invoke<NotificationTriggerEvent>('test_fire_notification_rule', {
        id: target.id ?? null,
        rule: target.rule ?? null,
      });
      applyNotificationTrigger(trigger);
      showToast(`已测试触发「${trigger.ruleName}」`, 'success');
    } catch (err) {
      showToast(`测试触发失败：${err instanceof Error ? err.message : String(err)}`, 'error');
    }
  };

  const handleUpdateNotificationSettings = async (next: NotificationSettings) => {
    if (!isTauriRuntime()) {
      notificationSettingsRef.current = next;
      setNotificationSettings(next);
      savePreviewNotificationSettings(next);
      showToast(next.notificationsMuted ? '已开启通知全局静音' : '已更新通知全局设置');
      return;
    }

    try {
      const saved = await invoke<NotificationSettings>('update_notification_settings', {
        settings: next,
      });
      notificationSettingsRef.current = saved;
      setNotificationSettings(saved);
      showToast(saved.notificationsMuted ? '已开启通知全局静音' : '已更新通知全局设置');
    } catch (err) {
      showToast(`更新通知设置失败：${err instanceof Error ? err.message : String(err)}`, 'error');
    }
  };

  const handleMarkNotificationHistoryRead = async (id?: string) => {
    if (!isTauriRuntime()) {
      const next = notificationHistoryRef.current.map((h) =>
        !id || h.id === id ? { ...h, read: true } : h,
      );
      notificationHistoryRef.current = next;
      setNotificationHistory(next);
      savePreviewNotificationHistory(next);
      if (!id) {
        setHighlightedWidgets({});
      } else {
        setHighlightedWidgets((prev) => {
          const copy = { ...prev };
          for (const [wid, alert] of Object.entries(copy)) {
            if (alert.historyId === id) {
              delete copy[wid];
            }
          }
          return copy;
        });
      }
      return;
    }

    try {
      await invoke('mark_notification_history_read', { id: id ?? null });
      await refreshNotificationData();
      if (!id) {
        setHighlightedWidgets({});
      } else {
        setHighlightedWidgets((prev) => {
          const copy = { ...prev };
          for (const [wid, alert] of Object.entries(copy)) {
            if (alert.historyId === id) {
              delete copy[wid];
            }
          }
          return copy;
        });
      }
    } catch {
      // Ignore read errors
    }
  };

  const handleClearNotificationHistory = async () => {
    if (!isTauriRuntime()) {
      notificationHistoryRef.current = [];
      setNotificationHistory([]);
      savePreviewNotificationHistory([]);
      setHighlightedWidgets({});
      showToast('已清空通知触发历史');
      return;
    }

    try {
      await invoke('clear_notification_history');
      notificationHistoryRef.current = [];
      setNotificationHistory([]);
      setHighlightedWidgets({});
      showToast('已清空通知触发历史');
    } catch (err) {
      showToast(`清空历史失败：${err instanceof Error ? err.message : String(err)}`, 'error');
    }
  };

  const handleOpenNotificationsForWidget = useCallback(
    (bundle: WidgetBundleDto) => {
      setConfigTargetId(null);
      setNotificationTopicFilter({
        widgetId: bundle.package.manifest.id,
        widgetName: bundle.package.manifest.name,
        topics: bundle.package.manifest.topics,
      });
      setSettingsTab('notifications');
      setSettingsOpen(true);
      void refreshNotificationData();
    },
    [refreshNotificationData],
  );

  const handleEnableNotificationPreset = async (
    widgetId: string,
    preset: NotificationPreset,
  ) => {
    const rule = presetToNotificationRule(widgetId, preset);
    await handleSaveNotificationRule(rule);
  };

  const handleDismissWidgetHighlight = (widgetId: string) => {
    const current = highlightedWidgets[widgetId];
    setHighlightedWidgets((prev) => {
      const copy = { ...prev };
      delete copy[widgetId];
      return copy;
    });
    if (current?.historyId) {
      void handleMarkNotificationHistoryRead(current.historyId);
    }
  };

  const handleFocusHighlightedWidget = (widgetId: string) => {
    setSettingsOpen(false);
    setPulseSignal({
      id: Date.now() + Math.random(),
      widgetId,
      color: activeThemeRef.current.colors.warning,
    });
  };

  const unreadNotificationCount = useMemo(
    () => notificationHistory.filter((h) => !h.read).length,
    [notificationHistory],
  );

  return (
    <div
      className={`app-shell ${desktopSettings.framelessGlass ? 'glass-mode' : ''} ${
        activeEdge ? `edge-drawer-mode edge-drawer-${activeEdge}` : ''
      }`}
      data-edge-mode={activeEdge ?? 'standard'}
    >
      {desktopSettings.framelessGlass && (
        <FramelessTitleBar
          closeToTray={desktopSettings.closeToTray}
          edgeLocked={activeEdge !== null}
          onExitFrameless={() =>
            void handleUpdateDesktopSettings((prev) => ({ ...prev, framelessGlass: false }))
          }
          onFeedback={(message) => showToast(message)}
        />
      )}

      <header className="hud-dock hud-dock-minimal" data-tauri-drag-region={hudDragRegion}>
        <div className="hud-left" data-tauri-drag-region={hudDragRegion}>
          <span className="hud-brand-mark" />
          <span className="hud-brand">Pulse Hub</span>
          {activeEdge && (
            <button
              type="button"
              className="hud-status-pill"
              data-tauri-drag-region="false"
              onClick={() => void handleSummonEdge(null)}
              title="点击恢复常规居中窗口"
            >
              <span>{EDGE_DIRECTION_META[activeEdge].glyph}</span>
              <span>{EDGE_DIRECTION_META[activeEdge].shortLabel}贴边</span>
              <span>· 恢复</span>
            </button>
          )}
        </div>

        <nav className="hud-actions">
          <button
            type="button"
            data-testid="hud-hitl-trigger"
            className={`dock-btn hitl-hud-btn ${hitlTrayOpen ? 'active' : ''} ${
              hitlSnapshot.hasAttention
                ? 'is-attention'
                : hitlSnapshot.pendingAskCount > 0
                  ? 'has-pending'
                  : ''
            }`}
            data-tauri-drag-region="false"
            onClick={() => setHitlTrayOpen((prev) => !prev)}
            title="打开 Agent 交互收件箱 (ui.ask / ui.present)"
          >
            {hitlSnapshot.hasAttention && <span className="hitl-hud-pulse-dot" aria-hidden="true" />}
            <span>交互</span>
            {hitlSnapshot.totalCount > 0 && (
              <span className="hitl-hud-count" data-testid="hud-hitl-count">
                {hitlSnapshot.pendingAskCount > 0
                  ? hitlSnapshot.pendingAskCount
                  : hitlSnapshot.ephemeralCards.length}
              </span>
            )}
          </button>
          <button
            type="button"
            className={`dock-btn dock-btn-primary ${acpOpen ? 'active' : ''}`}
            data-tauri-drag-region="false"
            onClick={toggleAcpDrawer}
            title="呼出 Agent (⌘K)"
          >
            Agent <kbd>⌘K</kbd>
          </button>
          <button
            type="button"
            className="dock-btn"
            data-tauri-drag-region="false"
            onClick={() => openSettingsAt('appearance')}
            title="设置 (⌘,)"
          >
            ⚙ 设置
            {unreadNotificationCount > 0 && (
              <span className="dock-alert-badge" title={`${unreadNotificationCount} 条未读提醒`}>
                {unreadNotificationCount}
              </span>
            )}
          </button>
        </nav>
      </header>

      {toast && (
        <div className={`hud-toast hud-toast-${toast.tone}`} role="status">
          {toast.message}
        </div>
      )}

      <HybridCanvas
        activeCanvasId={activeCanvasId}
        activeEdge={activeEdge}
        edgeAutoAdapt={activeEdgeAutoAdapt}
        bundles={bundles}
        states={states}
        configs={configs}
        secretKeySet={secretKeySet}
        tokens={activeTheme}
        viewport={viewport}
        toolMode={toolMode}
        spaceHeld={spaceHeld}
        effectiveMode={effectiveMode}
        windowHidden={windowHidden}
        lowPower={lowPower}
        pulseSignal={pulseSignal}
        highlightedWidgets={highlightedWidgets}
        pulseEvents={pulseFeed}
        pulseTopologyEnabled={pulseTopologyEnabled}
        runningActionKey={runningActionKey}
        lastActionOutcome={lastActionOutcome}
        onViewportChange={setViewport}
        onChangeToolMode={setToolMode}
        onSpaceHeldChange={setSpaceHeld}
        onSelectionCountChange={setSelectedCount}
        onLayoutChange={handleLayoutChange}
        onBatchLayoutChange={handleBatchLayoutChange}
        onUpdateWidgetState={handleUpdateWidgetState}
        onOpenConfig={(bundle) => setConfigTargetId(bundle.package.manifest.id)}
        onOpenWidgetNotifications={handleOpenNotificationsForWidget}
        onDismissWidgetHighlight={handleDismissWidgetHighlight}
        onTriggerAction={handleTriggerAction}
        onTriggerActionById={handleTriggerActionById}
        onSandboxStateUpdate={handleSandboxStateUpdate}
        onRemixWidget={handleRemixWidget}
        onRemoveFromCanvas={(id) => void handleRemoveFromCanvas(id)}
        onExportWidget={(id) => void handleExportWidget(id)}
        onDeleteWidget={(id) => void handleDeleteWidget(id)}
        onRequestUnhide={markWindowVisibleFromFrontend}
      />

      <WidgetConfigModal
        bundle={configBundle}
        currentConfig={
          configBundle ? configs[configBundle.package.manifest.id] ?? EMPTY_WIDGET_CONFIG : EMPTY_WIDGET_CONFIG
        }
        secretKeys={secretKeys}
        saving={savingConfig}
        notificationRules={notificationRules}
        onCreateSecret={handleCreateSecret}
        onSave={handleSaveWidgetConfig}
        onOpenNotificationsForWidget={handleOpenNotificationsForWidget}
        onEnableNotificationPreset={handleEnableNotificationPreset}
        onClose={() => setConfigTargetId(null)}
      />

      <ActionConfirmModal
        pending={pendingAction}
        busy={
          pendingAction !== null &&
          runningActionKey === `${pendingAction.bundle.package.manifest.id}:${pendingAction.action.id}`
        }
        onConfirm={(pending) =>
          executeWidgetAction(pending.bundle, pending.action, true, pending.payload)
        }
        onCancel={() => {
          if (pendingAction) {
            actionOutcomeSeqRef.current += 1;
            setLastActionOutcome({
              seq: actionOutcomeSeqRef.current,
              widgetId: pendingAction.bundle.package.manifest.id,
              actionId: pendingAction.action.id,
              ok: false,
              error: 'cancelled',
            });
          }
          setPendingAction(null);
        }}
      />

      <EdgeDrawerResizeHandle
        activeEdge={activeEdge}
        currentSizePercent={activeEdgeSizePercent}
        onResizeFrame={handleEdgeResizeFrame}
        onResizeCommit={handleEdgeResizeCommit}
        onResizePercentStep={handleEdgeResizePercentStep}
      />

      <BottomDock
        viewport={viewport}
        effectiveMode={effectiveMode}
        selectedCount={selectedCount}
        canvases={canvases}
        activeCanvasId={activeCanvasId}
        activeEdge={activeEdge}
        edgeAutoAdapt={activeEdgeAutoAdapt}
        bundles={bundles}
        galleryBusyId={galleryBusyId}
        pulseTopologyEnabled={pulseTopologyEnabled}
        onViewportChange={setViewport}
        onChangeToolMode={setToolMode}
        onResetViewport={() => setViewport({ offsetX: 0, offsetY: 0, scale: 1 })}
        onAutoLayout={(s) => void handleAutoLayout(s)}
        onTogglePulseTopology={() =>
          handleSetPulseTopologyEnabled(!pulseTopologyEnabledRef.current)
        }
        onSelectCanvas={(id) => void handleSwitchCanvas(id)}
        onCreateCanvas={(name) => void handleCreateCanvas(name)}
        onRenameCanvas={(id, name) => void handleRenameCanvas(id, name)}
        onDeleteCanvas={(id) => void handleDeleteCanvas(id)}
        onAddWidgetToCanvas={(id) => void handleAddWidgetToCanvas(id)}
        onRemoveWidgetFromCanvas={(id) => void handleRemoveFromCanvas(id)}
        onInstallBuiltinWidget={handleInstallBuiltinWidget}
        onInstallAllBuiltinWidgets={handleInstallAllBuiltinWidgets}
      />

      <HitlTray
        open={hitlTrayOpen}
        acpOpen={acpOpen}
        snapshot={hitlSnapshot}
        busyId={hitlBusyId}
        onSubmitAsk={handleSubmitHitlAsk}
        onDismissPresent={handleDismissHitlPresent}
        onClose={() => setHitlTrayOpen(false)}
      />

      <AcpDrawer
        open={acpOpen}
        runtime={runtime}
        agents={agents}
        agentPref={agentPref}
        targetWidget={targetWidget}
        onClearTarget={() => setTargetWidget(null)}
        onChangeAgentPref={handleUpdateAgentPref}
        onOpenSettings={() => openSettingsAt('agent')}
        onClose={() => {
          setAcpOpen(false);
          setTargetWidget(null);
        }}
      />

      <SettingsModal
        open={settingsOpen}
        tab={settingsTab}
        runtime={runtime}
        activeTheme={activeTheme}
        desktopSettings={desktopSettings}
        hotkeyRegistered={hotkeyRegistered}
        hotkeyError={hotkeyError}
        edgeHotkeys={edgeHotkeys}
        edgeErrors={edgeErrors}
        activeEdge={activeEdge}
        canvases={canvases}
        agents={agents}
        agentPref={agentPref}
        installedWidgetIds={installedWidgetIds}
        galleryBusyId={galleryBusyId}
        bundles={bundles}
        notificationRules={notificationRules}
        notificationSettings={notificationSettings}
        notificationHistory={notificationHistory}
        busTopics={busTopics}
        notificationTopicFilter={notificationTopicFilter}
        onClearNotificationTopicFilter={() => setNotificationTopicFilter(null)}
        onSaveNotificationRule={handleSaveNotificationRule}
        onToggleNotificationRule={handleToggleNotificationRule}
        onDeleteNotificationRule={handleDeleteNotificationRule}
        onTestFireNotificationRule={handleTestFireNotificationRule}
        onUpdateNotificationSettings={handleUpdateNotificationSettings}
        onMarkNotificationHistoryRead={handleMarkNotificationHistoryRead}
        onClearNotificationHistory={handleClearNotificationHistory}
        onRefreshNotificationData={refreshNotificationData}
        onFocusHighlightedWidget={handleFocusHighlightedWidget}
        pulseTopologyEnabled={pulseTopologyEnabled}
        onSelectTab={(nextTab) => {
          setSettingsTab(nextTab);
          if (nextTab === 'notifications') {
            void refreshNotificationData();
          }
        }}
        onSelectTheme={setThemeId}
        onTogglePulseTopology={handleSetPulseTopologyEnabled}
        onUpdateDesktopSettings={handleUpdateDesktopSettings}
        onSummonEdge={(edge) => void handleSummonEdge(edge)}
        onSwitchCanvas={(id) => void handleSwitchCanvas(id)}
        onCreateCanvas={(name) => void handleCreateCanvas(name)}
        onDeleteCanvas={(id) => void handleDeleteCanvas(id)}
        onToggleWindowVisibility={() => {
          if (isTauriRuntime()) {
            void invoke('toggle_window_visibility');
          }
        }}
        onChangeAgentPref={handleUpdateAgentPref}
        onDisconnectAgent={() => void handleDisconnectAgent()}
        onInstallBuiltinWidget={handleInstallBuiltinWidget}
        onInstallAllBuiltinWidgets={handleInstallAllBuiltinWidgets}
        onRemoveBuiltinWidget={handleRemoveBuiltinWidget}
        onWidgetInstalled={() => void loadWidgets()}
        onSecretsChanged={() => void refreshSecretKeys()}
        onSimulatePush={() => void simulatePush()}
        onNotify={(msg) => showToast(msg)}
        onClose={() => setSettingsOpen(false)}
      />
    </div>
  );
};
