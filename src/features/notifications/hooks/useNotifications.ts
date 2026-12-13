import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  clearAcpRoutingHistory,
  clearNotificationHistory,
  deleteNotificationRule,
  getNotificationSettings,
  listAcpRoutingHistory,
  listBusTopics,
  listNotificationHistory,
  listNotificationRules,
  markNotificationHistoryRead,
  saveNotificationRule,
  setNotificationRuleEnabled,
  testFireNotificationRule,
  updateNotificationSettings,
} from '@platform/api/notifications';
import { isTauriRuntime } from '@platform/runtime';
import {
  buildPreviewManagedFeedbackRules,
  isArtifactFeedbackRuleForWidget,
} from '../model/monitorFeedback';
import {
  buildPreviewAcpDispatchAndHistory,
  buildPreviewTriggerAndHistory,
  clearPreviewDedupForRule,
  collectDiscoveredTopics,
  createEmptyPreviewRuleRuntime,
  DEFAULT_NOTIFICATION_SETTINGS,
  evaluatePreviewEventAgainstRules,
  loadPreviewAcpRoutingHistory,
  loadPreviewNotificationHistory,
  loadPreviewNotificationRules,
  loadPreviewNotificationSettings,
  MAX_PREVIEW_NOTIFICATION_HISTORY,
  presetToNotificationRule,
  savePreviewAcpRoutingHistory,
  savePreviewNotificationHistory,
  savePreviewNotificationRules,
  savePreviewNotificationSettings,
  type NotificationTopicFilter,
} from '../model/notificationRules';
import {
  checkOsNotificationPermission,
  DEFAULT_OS_NOTIFICATION_PERMISSION,
  normalizeNotificationSettings,
  requestOsNotificationPermission,
  sendTestOsNotification,
} from '../model/osNotifications';
import type { PulseSignal, WidgetAlertHighlight } from '../../../components/HybridCanvas'; // TODO(#378)
import type { SettingsTab } from '../../../components/SettingsModal'; // TODO(#378)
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
  TopicSummary,
  WidgetPackage,
} from '@contracts';
import type { WidgetBundleDto } from '../../../canvas-runtime/canvasSync'; // TODO(#378)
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
  bundlesRef: React.MutableRefObject<WidgetBundleDto[]>;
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
  bundlesRef,
  coordinator,
  onSummonEdge,
  setConfigTargetId,
  setSettingsTab,
  setSettingsOpen,
  showToast,
}: UseNotificationsParams) {
  const [notificationCenterOpen, setNotificationCenterOpen] = useState(false);
  const notificationCenterOpenRef = useRef(notificationCenterOpen);
  notificationCenterOpenRef.current = notificationCenterOpen;
  const [pulseSignal, setPulseSignal] = useState<PulseSignal | null>(null);
  const [notificationRules, setNotificationRules] = useState<NotificationRule[]>(() =>
    isTauriRuntime() ? [] : loadPreviewNotificationRules(),
  );
  const [notificationSettings, setNotificationSettings] = useState<NotificationSettings>(() =>
    isTauriRuntime() ? DEFAULT_NOTIFICATION_SETTINGS : loadPreviewNotificationSettings(),
  );
  const [notificationHistory, setNotificationHistory] = useState<NotificationHistoryEntry[]>(() =>
    isTauriRuntime() ? [] : loadPreviewNotificationHistory(),
  );
  const [acpRoutingHistory, setAcpRoutingHistory] = useState<AcpRoutingHistoryEntry[]>(() =>
    isTauriRuntime() ? [] : loadPreviewAcpRoutingHistory(),
  );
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
  const previewRuleRuntimeRef = useRef(createEmptyPreviewRuleRuntime());
  const onSummonEdgeRef = useRef(onSummonEdge);
  onSummonEdgeRef.current = onSummonEdge;

  const refreshOsNotificationPermission = useCallback(async () => {
    const info = await checkOsNotificationPermission();
    setOsNotificationPermission(info);
    return info;
  }, []);

  const refreshNotificationData = useCallback(async () => {
    void refreshOsNotificationPermission();
    if (!isTauriRuntime()) {
      const rules = loadPreviewNotificationRules();
      const nSettings = normalizeNotificationSettings(loadPreviewNotificationSettings());
      const history = loadPreviewNotificationHistory();
      const routingHistory = loadPreviewAcpRoutingHistory();
      const normalizedSettings = normalizeNotificationSettings(nSettings);
      notificationRulesRef.current = rules;
      notificationSettingsRef.current = normalizedSettings;
      notificationHistoryRef.current = history;
      acpRoutingHistoryRef.current = routingHistory;
      setNotificationRules(rules);
      setNotificationSettings(normalizedSettings);
      setNotificationHistory(history);
      setAcpRoutingHistory(routingHistory);
      const previewTopics: TopicSummary[] = coordinator.getAllRecentTopicEvents().map((evt) => ({
        topic: evt.topic,
        sampleCount: 1,
        lastTs: evt.ts,
      }));
      setBusTopics(collectDiscoveredTopics(previewTopics, bundlesRef.current));
      return;
    }

    try {
      const [rules, nSettings, history, routingHistory, topics] = await Promise.all([
        listNotificationRules(),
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
  }, [bundlesRef, coordinator, refreshOsNotificationPermission]);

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
      : [entry, ...prev].slice(0, MAX_PREVIEW_NOTIFICATION_HISTORY);
    acpRoutingHistoryRef.current = next;
    setAcpRoutingHistory(next);
    if (!isTauriRuntime()) {
      savePreviewAcpRoutingHistory(next);
    }
  }, []);

  const dispatchPreviewAcpRoutes = useCallback(
    (
      dispatches: readonly AcpRouteDispatchEvent[],
      pendingEntries: readonly AcpRoutingHistoryEntry[],
      skippedEntries: readonly AcpRoutingHistoryEntry[],
    ) => {
      if (
        dispatches.length === 0 &&
        pendingEntries.length === 0 &&
        skippedEntries.length === 0
      ) {
        return;
      }
      const mergedInitial = [
        ...pendingEntries.slice().reverse(),
        ...skippedEntries.slice().reverse(),
        ...acpRoutingHistoryRef.current,
      ].slice(0, MAX_PREVIEW_NOTIFICATION_HISTORY);
      acpRoutingHistoryRef.current = mergedInitial;
      setAcpRoutingHistory(mergedInitial);
      savePreviewAcpRoutingHistory(mergedInitial);

      for (const dispatch of dispatches) {
        const entry = pendingEntries.find((item) => item.id === dispatch.historyId);
        if (!coordinator.hasHandler('deliverPreviewAcpRoute')) {
          if (entry) {
            applyAcpRoutingHistoryUpdate({
              ...entry,
              status: 'failed',
              errorMessage: getDictionary().notificationRules.routeFailedMissingTarget,
            });
          }
          continue;
        }
        void coordinator.deliverPreviewAcpRoute(dispatch).then((res) => {
          if (res.ok) {
            if (entry) {
              applyAcpRoutingHistoryUpdate({
                ...entry,
                targetSessionLabel: res.sessionLabel ?? entry.targetSessionLabel ?? null,
                status: 'delivered',
                errorMessage: null,
              });
            }
            coordinator.emitPulseEvents([
              {
                topic: 'hub.notification.routed',
                payload: {
                  historyId: dispatch.historyId,
                  ruleId: dispatch.ruleId,
                  ruleName: dispatch.ruleName,
                  topic: dispatch.topic,
                  sourceWidgetId: dispatch.sourceWidgetId ?? null,
                  targetSessionId: dispatch.targetSessionId,
                  targetSessionLabel: res.sessionLabel ?? null,
                  isTest: dispatch.isTest,
                  routedAt: dispatch.routedAt,
                },
                ts: dispatch.routedAt,
                source: `rule:${dispatch.ruleId}`,
              },
            ]);
          } else if (entry) {
            applyAcpRoutingHistoryUpdate({
              ...entry,
              status: 'failed',
              errorMessage:
                res.error || getDictionary().notificationRules.routeFailedMissingTarget,
            });
          }
        });
      }
    },
    [applyAcpRoutingHistoryUpdate, coordinator],
  );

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

      void listNotificationHistory(100)
        .then((history) => {
          notificationHistoryRef.current = history;
          setNotificationHistory(history);
        })
        .catch(() => {});
    },
    [activeThemeRef, showToast],
  );

  const evaluatePreviewEvents = useCallback(
    (events: readonly BusEvent[]): number => {
      const previewTriggers: NotificationTriggerEvent[] = [];
      const allDispatches: AcpRouteDispatchEvent[] = [];
      const allPending: AcpRoutingHistoryEntry[] = [];
      const allSkipped: AcpRoutingHistoryEntry[] = [];
      for (const evt of events) {
        const res = evaluatePreviewEventAgainstRules(
          evt,
          notificationRulesRef.current,
          notificationSettingsRef.current,
          previewRuleRuntimeRef.current,
        );
        previewTriggers.push(...res.triggers);
        allDispatches.push(...res.acpDispatches);
        allPending.push(...res.pendingRoutingEntries);
        allSkipped.push(...res.skippedRoutingEntries);
      }
      for (const trigger of previewTriggers) {
        applyNotificationTrigger(trigger);
        if (trigger.summonEdge) {
          void onSummonEdgeRef.current(trigger.summonEdge);
        }
      }
      dispatchPreviewAcpRoutes(allDispatches, allPending, allSkipped);
      return previewTriggers.length + allDispatches.length;
    },
    [applyNotificationTrigger, dispatchPreviewAcpRoutes],
  );

  const handleSaveNotificationRule = useCallback(
    async (rule: NotificationRule): Promise<NotificationRule | null> => {
      if (!isTauriRuntime()) {
        const now = Date.now();
        const normalized: NotificationRule = {
          ...rule,
          id: (rule.id ?? '').trim() || `preview-rule-${now}-${Math.random().toString(36).slice(2, 6)}`,
          createdAt: (rule.createdAt ?? 0) > 0 ? rule.createdAt : now,
          updatedAt: now,
        };
        const existing = notificationRulesRef.current;
        const next = existing.some((r) => r.id === normalized.id)
          ? existing.map((r) => (r.id === normalized.id ? normalized : r))
          : [...existing, normalized];
        notificationRulesRef.current = next;
        setNotificationRules(next);
        savePreviewNotificationRules(next);
        showToast(getDictionary().toasts.notifSavedRule(normalized.name), 'success');
        return normalized;
      }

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
      if (!isTauriRuntime()) {
        const next = notificationRulesRef.current.filter((r) => r.id !== id);
        notificationRulesRef.current = next;
        setNotificationRules(next);
        savePreviewNotificationRules(next);
        clearPreviewDedupForRule(id);
        showToast(getDictionary().toasts.notifDeletedRule);
        return;
      }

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
      if (!isTauriRuntime()) {
        const rule =
          target.rule ?? notificationRulesRef.current.find((r) => r.id === target.id) ?? null;
        if (!rule) return;
        const dict = getDictionary();
        const sampleEvt: BusEvent = coordinator.getRecentTopicEvent(rule.topic) ?? {
          topic: rule.topic.includes('*') ? rule.topic.replace('*', 'sample') : rule.topic,
          payload: {
            cpuPercent: 94.2,
            memoryPercent: 89.5,
            totalWaiting: 2,
            title: dict.notificationsTab.defaultAlertTitle.replace('{{title}}', 'Test'),
            detail: dict.notificationsTab.defaultMatchBody(rule.topic),
            severity: 'warning',
            status: 'error',
          },
          ts: Date.now(),
          source: 'preview:test-fire',
        };
        const actions = rule.actions ?? {};
        const acpAction = actions.routeToAcpSession;
        const hasAcpRoute = Boolean(acpAction?.enabled && (acpAction.targetSessionId ?? '').trim());
        const hasExplicitAlert =
          Boolean(actions.osNotification?.enabled) ||
          Boolean(actions.highlightWidgetId) ||
          Boolean(actions.summonEdge);
        const now = Date.now();
        if (hasExplicitAlert || !hasAcpRoute) {
          const { trigger } = buildPreviewTriggerAndHistory(rule, sampleEvt, now, true);
          applyNotificationTrigger(trigger);
          if (trigger.summonEdge) {
            void onSummonEdgeRef.current(trigger.summonEdge);
          }
        }
        if (hasAcpRoute && acpAction) {
          const { dispatch, history } = buildPreviewAcpDispatchAndHistory(
            rule,
            sampleEvt,
            acpAction,
            null,
            now,
            true,
          );
          dispatchPreviewAcpRoutes([dispatch], [history], []);
          showToast(dict.toasts.notifTestTriggered(rule.name), 'success');
        }
        return;
      }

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
    [
      applyNotificationTrigger,
      coordinator,
      dispatchPreviewAcpRoutes,
      refreshNotificationData,
      showToast,
    ],
  );

  const handleUpdateNotificationSettings = useCallback(
    async (next: NotificationSettings) => {
      const normalizedNext = normalizeNotificationSettings(next);
      const prevPaused = Boolean(notificationSettingsRef.current.autoRoutingPaused);
      const nextPaused = Boolean(normalizedNext.autoRoutingPaused);
      const pauseChanged = prevPaused !== nextPaused;
      const prevMuted = Boolean(notificationSettingsRef.current.notificationsMuted);
      const nextMuted = Boolean(normalizedNext.notificationsMuted);
      const muteTurnedOn = !prevMuted && nextMuted;
      if (!isTauriRuntime()) {
        notificationSettingsRef.current = normalizedNext;
        setNotificationSettings(normalizedNext);
        savePreviewNotificationSettings(normalizedNext);
        const { toasts } = getDictionary();
        if (pauseChanged) {
          showToast(nextPaused ? toasts.notifRoutingPaused : toasts.notifRoutingResumed);
        } else {
          showToast(muteTurnedOn ? toasts.notifMutedOn : toasts.notifSettingsUpdated);
        }
        return;
      }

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
    if (!isTauriRuntime()) {
      acpRoutingHistoryRef.current = [];
      setAcpRoutingHistory([]);
      savePreviewAcpRoutingHistory([]);
      showToast(getDictionary().toasts.notifClearedRoutingHistory);
      return;
    }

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
    if (!isTauriRuntime()) {
      notificationHistoryRef.current = [];
      setNotificationHistory([]);
      savePreviewNotificationHistory([]);
      setHighlightedWidgets({});
      showToast(getDictionary().toasts.notifClearedHistory);
      return;
    }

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
    (bundle: WidgetBundleDto) => {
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
  syncArtifactFeedbackRulesHandlerRef.current = async (
    action,
    pkgOrWidgetId,
    enabled = true,
  ) => {
    if (isTauriRuntime()) {
      await refreshNotificationData();
      return;
    }
    const widgetId =
      typeof pkgOrWidgetId === 'string' ? pkgOrWidgetId : pkgOrWidgetId.manifest.id;
    const now = Date.now();
    const prev = notificationRulesRef.current;
    let next: NotificationRule[];

    if (action === 'cleanup') {
      next = prev.filter((rule) => {
        const rid = rule.id ?? '';
        if (rid && isArtifactFeedbackRuleForWidget(rid, widgetId)) {
          clearPreviewDedupForRule(rid);
          delete previewRuleRuntimeRef.current.lastFiredAt[rid];
          delete previewRuleRuntimeRef.current.pendingSince[rid];
          return false;
        }
        return true;
      });
    } else if (action === 'disable') {
      next = prev.map((rule) =>
        rule.id && isArtifactFeedbackRuleForWidget(rule.id, widgetId)
          ? { ...rule, enabled: false, updatedAt: now }
          : rule,
      );
    } else {
      if (typeof pkgOrWidgetId === 'string') {
        next = prev.map((rule) =>
          rule.id && isArtifactFeedbackRuleForWidget(rule.id, widgetId)
            ? { ...rule, enabled, updatedAt: now }
            : rule,
        );
      } else {
        const generated = buildPreviewManagedFeedbackRules(pkgOrWidgetId, enabled, now);
        const others = prev.filter((r) => !(r.id && isArtifactFeedbackRuleForWidget(r.id, widgetId)));
        if (!enabled) {
          const disabledExisting = prev
            .filter((r) => Boolean(r.id && isArtifactFeedbackRuleForWidget(r.id, widgetId)))
            .map((r) => ({ ...r, enabled: false, updatedAt: now }));
          next = [...others, ...disabledExisting];
        } else {
          next = [...others, ...generated];
        }
      }
    }

    notificationRulesRef.current = next;
    setNotificationRules(next);
    savePreviewNotificationRules(next);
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
