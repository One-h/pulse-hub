import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  clearAcpRoutingHistory,
  clearNotificationHistory,
  clearWebhookDeliveries,
  deleteNotificationRule,
  deleteScheduledTrigger,
  deleteWebhookTarget,
  getNotificationSettings,
  listAcpRoutingHistory,
  listBusTopics,
  listNotificationHistory,
  listNotificationRules,
  listScheduledTriggers,
  listWebhookDeliveries,
  listWebhookTargets,
  markNotificationHistoryRead,
  saveNotificationRule,
  saveScheduledTrigger,
  saveWebhookTarget,
  setNotificationRuleEnabled,
  setScheduledTriggerEnabled,
  setWebhookTargetEnabled,
  testFireNotificationRule,
  testFireScheduledTrigger,
  testSendWebhookTarget,
  updateNotificationSettings,
} from '@platform/api/notifications';
import { publishLocalBusEvents } from '@platform/events/busSocket';
import { getRuntimeMode } from '@platform/runtime';
import {
  DEFAULT_NOTIFICATION_SETTINGS,
  presetToNotificationRule,
  type NotificationTopicFilter,
} from '../model/notificationRules';
import {
  checkOsNotificationPermission,
  DEFAULT_OS_NOTIFICATION_PERMISSION,
  normalizeNotificationSettings,
  requestOsNotificationPermission,
  sendTestOsNotification,
} from '../model/osNotifications';
import type { PulseSignal } from '@features/canvas';
import type { WidgetCardFrame } from '@features/widgets';

type WidgetAlertHighlight = NonNullable<React.ComponentProps<typeof WidgetCardFrame>['alertHighlight']>;
import type { SettingsTab } from '@shared/ui/settings-kit';
import type {
  AcpRouteDispatchEvent,
  AcpRoutingHistoryEntry,
  BusEvent,
  EdgeDirection,
  NotificationHistoryEntry,
  NotificationPreset,
  NotificationRule,
  NotificationSettings,
  NotificationTriggerEvent,
  OsNotificationPermissionInfo,
  ScheduledTrigger,
  TopicSummary,
  WebhookDeliveryEntry,
  WebhookTarget,
  WebhookTestSendResult,
  WidgetBundle,
  WidgetPackage,
} from '@contracts';
import type { DesignTokens } from '@shared/theme/tokens';
import { getDictionary, getCurrentLocale, resolveWidgetName } from '@shared/i18n';
import type { ShowToastFn } from '@shared/hooks/useToast';

const useIsomorphicLayoutEffect =
  typeof window !== 'undefined' ? useLayoutEffect : useEffect;

export interface PreviewAcpRouteDeliveryResult {
  ok: boolean;
  sessionLabel?: string;
  error?: string;
}

export interface NotificationsCoordinatorPort {
  emit(event: 'notificationCenterOpened'): void;
  on(event: 'hitlTrayOpened', listener: () => void): () => void;
  registerHandler(name: 'refreshNotificationData', handler: () => Promise<void>): () => void;
  registerHandler(
    name: 'evaluatePreviewNotificationEvents',
    handler: (events: readonly BusEvent[]) => void,
  ): () => void;
  registerHandler(
    name: 'syncArtifactFeedbackRules',
    handler: (
      action: 'sync' | 'disable' | 'cleanup',
      pkgOrWidgetId: WidgetPackage | string,
      enabled?: boolean,
    ) => Promise<void>,
  ): () => void;
  hasHandler(name: 'deliverPreviewAcpRoute'): boolean;
  deliverPreviewAcpRoute(
    dispatch: AcpRouteDispatchEvent,
  ): Promise<PreviewAcpRouteDeliveryResult>;
  emitPulseEvents(events: readonly BusEvent[]): void;
  getRecentTopicEvent(topic: string): BusEvent | undefined;
  getAllRecentTopicEvents(): BusEvent[];
}

export interface UseNotificationsParams {
  activeThemeRef: React.MutableRefObject<DesignTokens>;
  bundlesRef: React.MutableRefObject<WidgetBundle[]>;
  coordinator: NotificationsCoordinatorPort;
  onSummonEdge: (edge: EdgeDirection | null) => Promise<void>;
  setConfigTargetId: React.Dispatch<React.SetStateAction<string | null>>;
  setSettingsTab: React.Dispatch<React.SetStateAction<SettingsTab>>;
  setSettingsOpen: React.Dispatch<React.SetStateAction<boolean>>;
  showToast: ShowToastFn;
}

/**
 * Manage Event Bus notification rules, global quiet/routing-pause settings, unread alert history,
 * ACP routing history, card alert highlights, and preview-mode rule evaluation.
 */
export function useNotifications({
  activeThemeRef,
  coordinator,
  setConfigTargetId,
  setSettingsTab,
  setSettingsOpen,
  showToast,
}: UseNotificationsParams) {
  const [notificationCenterOpen, setNotificationCenterOpen] = useState(false);
  const notificationCenterOpenRef = useRef(notificationCenterOpen);
  notificationCenterOpenRef.current = notificationCenterOpen;
  const [pulseSignal, setPulseSignal] = useState<PulseSignal | null>(null);
  const [notificationRules, setNotificationRules] = useState<NotificationRule[]>([]);
  const [scheduledTriggers, setScheduledTriggers] = useState<ScheduledTrigger[]>([]);
  const [webhookTargets, setWebhookTargets] = useState<WebhookTarget[]>([]);
  const [webhookDeliveries, setWebhookDeliveries] = useState<WebhookDeliveryEntry[]>([]);
  const [notificationSettings, setNotificationSettings] = useState<NotificationSettings>(
    DEFAULT_NOTIFICATION_SETTINGS,
  );
  const [notificationHistory, setNotificationHistory] = useState<NotificationHistoryEntry[]>([]);
  const [acpRoutingHistory, setAcpRoutingHistory] = useState<AcpRoutingHistoryEntry[]>([]);
  const [busTopics, setBusTopics] = useState<TopicSummary[]>([]);
  const [osNotificationPermission, setOsNotificationPermission] =
    useState<OsNotificationPermissionInfo>(DEFAULT_OS_NOTIFICATION_PERMISSION);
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
  const acpRoutingHistoryRef = useRef<AcpRoutingHistoryEntry[]>(acpRoutingHistory);
  acpRoutingHistoryRef.current = acpRoutingHistory;
  const seenNotificationIdsRef = useRef<Set<string>>(new Set());

  const refreshOsNotificationPermission = useCallback(async () => {
    const info = await checkOsNotificationPermission();
    setOsNotificationPermission(info);
    return info;
  }, []);

  const refreshNotificationData = useCallback(async () => {
    void refreshOsNotificationPermission();
    try {
      const [rules, triggers, webhooks, deliveries, nSettings, history, routingHistory, topics] =
        await Promise.all([
          listNotificationRules(),
          listScheduledTriggers().catch(() => []),
          listWebhookTargets().catch(() => []),
          listWebhookDeliveries({ limit: 100 }).catch(() => []),
          getNotificationSettings(),
          listNotificationHistory(100),
          listAcpRoutingHistory(100).catch(() => []),
          listBusTopics(),
        ]);
      const normalizedSettings = normalizeNotificationSettings(nSettings);
      notificationRulesRef.current = rules;
      notificationSettingsRef.current = normalizedSettings;
      notificationHistoryRef.current = history;
      acpRoutingHistoryRef.current = routingHistory;
      setNotificationRules(rules);
      setScheduledTriggers(triggers);
      setWebhookTargets(webhooks);
      setWebhookDeliveries(deliveries);
      setNotificationSettings(normalizedSettings);
      setNotificationHistory(history);
      setAcpRoutingHistory(routingHistory);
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
  }, [refreshOsNotificationPermission]);

  const applyNotificationSettings = useCallback((next: NotificationSettings) => {
    const normalized = normalizeNotificationSettings(next);
    notificationSettingsRef.current = normalized;
    setNotificationSettings(normalized);
  }, []);

  const applyAcpRoutingHistoryUpdate = useCallback((entry: AcpRoutingHistoryEntry) => {
    const prev = acpRoutingHistoryRef.current;
    const exists = prev.some((item) => item.id === entry.id);
    const next = exists
      ? prev.map((item) => (item.id === entry.id ? entry : item))
      : [entry, ...prev].slice(0, 200);
    acpRoutingHistoryRef.current = next;
    setAcpRoutingHistory(next);
  }, []);

  const applyNotificationTrigger = useCallback(
    (trigger: NotificationTriggerEvent) => {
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

      if (getRuntimeMode() === 'preview') {
        showToast(
          `🔔 ${trigger.title}${trigger.body ? ` · ${trigger.body}` : ''}`,
          trigger.isTest ? 'info' : 'success',
        );
      }

      void listNotificationHistory(100)
        .then((history) => {
          notificationHistoryRef.current = history;
          setNotificationHistory(history);
        })
        .catch(() => {});
    },
    [activeThemeRef, showToast],
  );

  const evaluatePreviewEvents = useCallback((events: readonly BusEvent[]): number => {
    publishLocalBusEvents(events);
    return events.length;
  }, []);

  const handleSaveNotificationRule = useCallback(
    async (rule: NotificationRule): Promise<NotificationRule | null> => {
      try {
        const saved = await saveNotificationRule(rule);
        await refreshNotificationData();
        showToast(getDictionary().toasts.notifSavedRule(saved.name), 'success');
        return saved;
      } catch (err) {
        showToast(getDictionary().toasts.notifSaveFailed, 'error', { details: err });
        return null;
      }
    },
    [refreshNotificationData, showToast],
  );

  const handleToggleNotificationRule = useCallback(
    async (id: string, enabled: boolean) => {
      try {
        await setNotificationRuleEnabled({ id, enabled });
        await refreshNotificationData();
      } catch (err) {
        showToast(getDictionary().toasts.notifToggleFailed, 'error', { details: err });
      }
    },
    [refreshNotificationData, showToast],
  );

  const handleDeleteNotificationRule = useCallback(
    async (id: string) => {
      try {
        await deleteNotificationRule(id);
        await refreshNotificationData();
        showToast(getDictionary().toasts.notifDeletedRule);
      } catch (err) {
        showToast(getDictionary().toasts.notifDeleteFailed, 'error', { details: err });
      }
    },
    [refreshNotificationData, showToast],
  );

  const handleTestFireNotificationRule = useCallback(
    async (target: { id?: string; rule?: NotificationRule }) => {
      try {
        const trigger = await testFireNotificationRule({
          id: target.id ?? null,
          rule: target.rule ?? null,
        });
        applyNotificationTrigger(trigger);
        await refreshNotificationData();
        showToast(getDictionary().toasts.notifTestTriggered(trigger.ruleName), 'success');
      } catch (err) {
        showToast(getDictionary().toasts.notifTestFailed, 'error', { details: err });
      }
    },
    [applyNotificationTrigger, refreshNotificationData, showToast],
  );

  const handleSaveScheduledTrigger = useCallback(
    async (trigger: ScheduledTrigger): Promise<ScheduledTrigger | null> => {
      try {
        const saved = await saveScheduledTrigger(trigger);
        await refreshNotificationData();
        showToast(getDictionary().toasts.scheduleSaved(saved.name), 'success');
        return saved;
      } catch (err) {
        showToast(getDictionary().toasts.scheduleSaveFailed, 'error', { details: err });
        return null;
      }
    },
    [refreshNotificationData, showToast],
  );

  const handleToggleScheduledTrigger = useCallback(
    async (id: string, enabled: boolean) => {
      try {
        await setScheduledTriggerEnabled({ id, enabled });
        await refreshNotificationData();
      } catch (err) {
        showToast(getDictionary().toasts.scheduleToggleFailed, 'error', { details: err });
      }
    },
    [refreshNotificationData, showToast],
  );

  const handleDeleteScheduledTrigger = useCallback(
    async (id: string) => {
      try {
        await deleteScheduledTrigger(id);
        await refreshNotificationData();
        showToast(getDictionary().toasts.scheduleDeleted);
      } catch (err) {
        showToast(getDictionary().toasts.scheduleDeleteFailed, 'error', { details: err });
      }
    },
    [refreshNotificationData, showToast],
  );

  const handleTestFireScheduledTrigger = useCallback(
    async (target: { id?: string; trigger?: ScheduledTrigger }) => {
      try {
        const res = await testFireScheduledTrigger({
          id: target.id ?? null,
          trigger: target.trigger ?? null,
        });
        await refreshNotificationData();
        const label =
          target.trigger?.name ??
          scheduledTriggers.find((item) => item.id === target.id)?.name ??
          res.triggerId;
        showToast(
          getDictionary().toasts.scheduleTestFired(label, res.matchedRuleCount),
          'success',
        );
      } catch (err) {
        showToast(getDictionary().toasts.scheduleTestFailed, 'error', { details: err });
      }
    },
    [refreshNotificationData, scheduledTriggers, showToast],
  );

  const handleSaveWebhookTarget = useCallback(
    async (target: WebhookTarget): Promise<WebhookTarget | null> => {
      try {
        const saved = await saveWebhookTarget(target);
        await refreshNotificationData();
        showToast(getDictionary().toasts.webhookSaved(saved.name), 'success');
        return saved;
      } catch (err) {
        showToast(getDictionary().toasts.webhookSaveFailed, 'error', { details: err });
        return null;
      }
    },
    [refreshNotificationData, showToast],
  );

  const handleToggleWebhookTarget = useCallback(
    async (id: string, enabled: boolean) => {
      try {
        await setWebhookTargetEnabled({ id, enabled });
        await refreshNotificationData();
      } catch (err) {
        showToast(getDictionary().toasts.webhookToggleFailed, 'error', { details: err });
      }
    },
    [refreshNotificationData, showToast],
  );

  const handleDeleteWebhookTarget = useCallback(
    async (id: string) => {
      try {
        await deleteWebhookTarget(id);
        await refreshNotificationData();
        showToast(getDictionary().toasts.webhookDeleted);
      } catch (err) {
        showToast(getDictionary().toasts.webhookDeleteFailed, 'error', { details: err });
      }
    },
    [refreshNotificationData, showToast],
  );

  const handleTestSendWebhookTarget = useCallback(
    async (target: {
      id?: string;
      target?: WebhookTarget;
    }): Promise<WebhookTestSendResult | null> => {
      const targetName =
        target.target?.name ??
        webhookTargets.find((item) => item.id === target.id)?.name ??
        'Webhook';
      try {
        const res = await testSendWebhookTarget({
          id: target.id ?? null,
          target: target.target ?? null,
        });
        await refreshNotificationData();
        const { toasts } = getDictionary();
        if (res.delivered) {
          showToast(toasts.webhookTestSent(res.targetName || targetName, res.httpStatus ?? null), 'success');
        } else {
          showToast(toasts.webhookTestFailed(res.targetName || targetName), 'error', {
            details: res.errorMessage ?? undefined,
          });
        }
        return res;
      } catch (err) {
        showToast(getDictionary().toasts.webhookTestFailed(targetName), 'error', {
          details: err,
        });
        return null;
      }
    },
    [refreshNotificationData, showToast, webhookTargets],
  );

  const handleClearWebhookDeliveries = useCallback(async () => {
    try {
      await clearWebhookDeliveries();
      setWebhookDeliveries([]);
      showToast(getDictionary().toasts.webhookDeliveriesCleared);
    } catch (err) {
      showToast(getDictionary().toasts.notifClearHistoryFailed, 'error', { details: err });
    }
  }, [showToast]);

  const handleUpdateNotificationSettings = useCallback(
    async (next: NotificationSettings) => {
      const normalizedNext = normalizeNotificationSettings(next);
      const prevPaused = Boolean(notificationSettingsRef.current.autoRoutingPaused);
      const nextPaused = Boolean(normalizedNext.autoRoutingPaused);
      const pauseChanged = prevPaused !== nextPaused;
      const prevMuted = Boolean(notificationSettingsRef.current.notificationsMuted);
      const nextMuted = Boolean(normalizedNext.notificationsMuted);
      const muteTurnedOn = !prevMuted && nextMuted;

      try {
        const saved = normalizeNotificationSettings(
          await updateNotificationSettings(normalizedNext),
        );
        notificationSettingsRef.current = saved;
        setNotificationSettings(saved);
        const { toasts } = getDictionary();
        if (pauseChanged) {
          showToast(
            saved.autoRoutingPaused ? toasts.notifRoutingPaused : toasts.notifRoutingResumed,
          );
        } else {
          showToast(muteTurnedOn ? toasts.notifMutedOn : toasts.notifSettingsUpdated);
        }
      } catch (err) {
        showToast(getDictionary().toasts.notifSettingsFailed, 'error', { details: err });
      }
    },
    [showToast],
  );

  const handleRequestOsNotificationPermission = useCallback(async () => {
    const info = await requestOsNotificationPermission();
    setOsNotificationPermission(info);
    const { toasts } = getDictionary();
    if (info.state === 'granted') {
      showToast(toasts.osNotifPermGranted, 'success');
    } else if (info.state === 'denied') {
      showToast(toasts.osNotifPermDenied, 'error');
    } else {
      showToast(toasts.osNotifPermUnknown);
    }
  }, [showToast]);

  const handleSendTestOsNotification = useCallback(async () => {
    const dict = getDictionary();
    try {
      const res = await sendTestOsNotification({
        title: dict.notificationsTab.osTestDefaultTitle,
        body: dict.notificationsTab.osTestDefaultBody,
      });
      setOsNotificationPermission((prev) => ({
        ...prev,
        state: res.permissionState,
      }));
      if (res.sent) {
        showToast(
          notificationSettingsRef.current.notificationsMuted
            ? dict.toasts.osNotifTestSentMuted
            : dict.toasts.osNotifTestSent,
          'success',
        );
      } else if (res.error === 'browser_preview_fallback') {
        showToast(dict.toasts.osNotifTestPreview);
      } else {
        showToast(dict.toasts.osNotifTestFailed, 'error', {
          details: res.error ?? undefined,
        });
      }
    } catch (err) {
      showToast(dict.toasts.osNotifTestFailed, 'error', { details: err });
    }
  }, [showToast]);

  const handleToggleAutoRoutingPaused = useCallback(
    async (paused?: boolean) => {
      const cur = notificationSettingsRef.current;
      const nextPaused = paused !== undefined ? paused : !cur.autoRoutingPaused;
      await handleUpdateNotificationSettings({
        ...cur,
        autoRoutingPaused: nextPaused,
      });
    },
    [handleUpdateNotificationSettings],
  );

  const handleClearAcpRoutingHistory = useCallback(async () => {
    try {
      await clearAcpRoutingHistory();
      acpRoutingHistoryRef.current = [];
      setAcpRoutingHistory([]);
      showToast(getDictionary().toasts.notifClearedRoutingHistory);
    } catch (err) {
      showToast(getDictionary().toasts.notifClearHistoryFailed, 'error', { details: err });
    }
  }, [showToast]);

  const handleMarkNotificationHistoryRead = useCallback(
    async (id?: string) => {
      try {
        await markNotificationHistoryRead(id ?? null);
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
    },
    [refreshNotificationData],
  );

  const handleClearNotificationHistory = useCallback(async () => {
    try {
      await clearNotificationHistory();
      notificationHistoryRef.current = [];
      setNotificationHistory([]);
      setHighlightedWidgets({});
      showToast(getDictionary().toasts.notifClearedHistory);
    } catch (err) {
      showToast(getDictionary().toasts.notifClearHistoryFailed, 'error', { details: err });
    }
  }, [showToast]);

  const handleOpenNotificationsForWidget = useCallback(
    (bundle: WidgetBundle) => {
      setConfigTargetId(null);
      setNotificationTopicFilter({
        widgetId: bundle.package.manifest.id,
        widgetName: resolveWidgetName(bundle.package.manifest, getCurrentLocale()),
        topics: bundle.package.manifest.topics ?? [],
      });
      setSettingsTab('notifications');
      setSettingsOpen(true);
      void refreshNotificationData();
    },
    [refreshNotificationData, setConfigTargetId, setSettingsOpen, setSettingsTab],
  );

  const handleEnableNotificationPreset = useCallback(
    async (widgetId: string, preset: NotificationPreset) => {
      const rule = presetToNotificationRule(widgetId, preset);
      await handleSaveNotificationRule(rule);
    },
    [handleSaveNotificationRule],
  );

  const handleDismissWidgetHighlight = useCallback(
    (widgetId: string) => {
      const current = highlightedWidgets[widgetId];
      setHighlightedWidgets((prev) => {
        const copy = { ...prev };
        delete copy[widgetId];
        return copy;
      });
      if (current?.historyId) {
        void handleMarkNotificationHistoryRead(current.historyId);
      }
    },
    [handleMarkNotificationHistoryRead, highlightedWidgets],
  );

  const openNotificationCenter = useCallback(() => {
    coordinator.emit('notificationCenterOpened');
    setSettingsOpen(false);
    notificationCenterOpenRef.current = true;
    setNotificationCenterOpen(true);
    void refreshNotificationData();
  }, [coordinator, refreshNotificationData, setSettingsOpen]);

  const closeNotificationCenter = useCallback(() => {
    notificationCenterOpenRef.current = false;
    setNotificationCenterOpen(false);
  }, []);

  const refreshNotificationDataRef = useRef(refreshNotificationData);
  refreshNotificationDataRef.current = refreshNotificationData;
  const evaluatePreviewEventsRef = useRef(evaluatePreviewEvents);
  evaluatePreviewEventsRef.current = evaluatePreviewEvents;
  const syncArtifactFeedbackRulesHandlerRef = useRef<
    (
      action: 'sync' | 'disable' | 'cleanup',
      pkgOrWidgetId: WidgetPackage | string,
      enabled?: boolean,
    ) => Promise<void>
  >(async () => {});
  syncArtifactFeedbackRulesHandlerRef.current = async () => {
    await refreshNotificationData();
  };

  useIsomorphicLayoutEffect(() => {
    return coordinator.on('hitlTrayOpened', () => {
      closeNotificationCenter();
    });
  }, [closeNotificationCenter, coordinator]);

  useIsomorphicLayoutEffect(() => {
    return coordinator.registerHandler('refreshNotificationData', () =>
      refreshNotificationDataRef.current(),
    );
  }, [coordinator]);

  useIsomorphicLayoutEffect(() => {
    return coordinator.registerHandler('evaluatePreviewNotificationEvents', (events) => {
      evaluatePreviewEventsRef.current(events);
    });
  }, [coordinator]);

  useIsomorphicLayoutEffect(() => {
    return coordinator.registerHandler(
      'syncArtifactFeedbackRules',
      (action, pkgOrWidgetId, enabled) =>
        syncArtifactFeedbackRulesHandlerRef.current(action, pkgOrWidgetId, enabled),
    );
  }, [coordinator]);

  const toggleNotificationCenter = useCallback(() => {
    const next = !notificationCenterOpenRef.current;
    if (next) {
      coordinator.emit('notificationCenterOpened');
      setSettingsOpen(false);
      void refreshNotificationData();
    }
    notificationCenterOpenRef.current = next;
    setNotificationCenterOpen(next);
  }, [coordinator, refreshNotificationData, setSettingsOpen]);

  const handleFocusHighlightedWidget = useCallback(
    (widgetId: string) => {
      setSettingsOpen(false);
      notificationCenterOpenRef.current = false;
      setNotificationCenterOpen(false);
      setPulseSignal({
        id: Date.now() + Math.random(),
        widgetId,
        color: activeThemeRef.current.colors.warning,
      });
    },
    [activeThemeRef, setSettingsOpen],
  );

  const unreadNotificationCount = useMemo(
    () => notificationHistory.filter((h) => !h.read).length,
    [notificationHistory],
  );

  return {
    notificationCenterOpen,
    setNotificationCenterOpen,
    openNotificationCenter,
    closeNotificationCenter,
    toggleNotificationCenter,
    pulseSignal,
    highlightedWidgets,
    notificationRules,
    scheduledTriggers,
    webhookTargets,
    webhookDeliveries,
    notificationSettings,
    notificationHistory,
    acpRoutingHistory,
    busTopics,
    osNotificationPermission,
    notificationTopicFilter,
    unreadNotificationCount,
    setNotificationTopicFilter,
    refreshNotificationData,
    refreshOsNotificationPermission,
    applyNotificationSettings,
    applyNotificationTrigger,
    applyAcpRoutingHistoryUpdate,
    evaluatePreviewEvents,
    handleSaveNotificationRule,
    handleToggleNotificationRule,
    handleDeleteNotificationRule,
    handleTestFireNotificationRule,
    handleSaveScheduledTrigger,
    handleToggleScheduledTrigger,
    handleDeleteScheduledTrigger,
    handleTestFireScheduledTrigger,
    handleSaveWebhookTarget,
    handleToggleWebhookTarget,
    handleDeleteWebhookTarget,
    handleTestSendWebhookTarget,
    handleClearWebhookDeliveries,
    handleUpdateNotificationSettings,
    handleRequestOsNotificationPermission,
    handleSendTestOsNotification,
    handleToggleAutoRoutingPaused,
    handleMarkNotificationHistoryRead,
    handleClearNotificationHistory,
    handleClearAcpRoutingHistory,
    handleOpenNotificationsForWidget,
    handleEnableNotificationPreset,
    handleDismissWidgetHighlight,
    handleFocusHighlightedWidget,
  };
}
