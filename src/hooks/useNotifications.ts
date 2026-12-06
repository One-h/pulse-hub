import { useCallback, useMemo, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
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
} from '../canvas-runtime/notificationRules';
import type { PulseSignal, WidgetAlertHighlight } from '../components/HybridCanvas';
import type { NotificationTopicFilter } from '../components/settings/NotificationsTab';
import type { SettingsTab } from '../components/SettingsModal';
import type {
  BusEvent,
  EdgeDirection,
  NotificationHistoryEntry,
  NotificationPreset,
  NotificationRule,
  NotificationSettings,
  NotificationTriggerEvent,
  TopicSummary,
  WidgetBundleDto,
} from '../generated/protocol';
import type { DesignTokens } from '../theme/tokens';
import type { ToastTone } from './useAgentSession';
import { getDictionary, getCurrentLocale, resolveWidgetName } from '../i18n';
import { isTauriRuntime } from './useDesktopSettings';

export interface UseNotificationsParams {
  activeThemeRef: React.MutableRefObject<DesignTokens>;
  bundlesRef: React.MutableRefObject<WidgetBundleDto[]>;
  recentTopicEventsRef: React.MutableRefObject<Record<string, BusEvent>>;
  onSummonEdge: (edge: EdgeDirection | null) => Promise<void>;
  setConfigTargetId: React.Dispatch<React.SetStateAction<string | null>>;
  setSettingsTab: React.Dispatch<React.SetStateAction<SettingsTab>>;
  setSettingsOpen: React.Dispatch<React.SetStateAction<boolean>>;
  showToast: (message: string, tone?: ToastTone) => void;
}

/**
 * Manage Event Bus notification rules, global quiet settings, unread alert history,
 * card alert highlights, and preview-mode rule evaluation.
 */
export function useNotifications({
  activeThemeRef,
  bundlesRef,
  recentTopicEventsRef,
  onSummonEdge,
  setConfigTargetId,
  setSettingsTab,
  setSettingsOpen,
  showToast,
}: UseNotificationsParams) {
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
  const onSummonEdgeRef = useRef(onSummonEdge);
  onSummonEdgeRef.current = onSummonEdge;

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
  }, [bundlesRef, recentTopicEventsRef]);

  const applyNotificationSettings = useCallback((next: NotificationSettings) => {
    notificationSettingsRef.current = next;
    setNotificationSettings(next);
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
    [activeThemeRef, showToast],
  );

  const evaluatePreviewEvents = useCallback(
    (events: readonly BusEvent[]): number => {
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
          void onSummonEdgeRef.current(trigger.summonEdge);
        }
      }
      return previewTriggers.length;
    },
    [applyNotificationTrigger],
  );

  const handleSaveNotificationRule = useCallback(
    async (rule: NotificationRule): Promise<NotificationRule | null> => {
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
        showToast(getDictionary().toasts.notifSavedRule(normalized.name), 'success');
        return normalized;
      }

      try {
        const saved = await invoke<NotificationRule>('save_notification_rule', { rule });
        await refreshNotificationData();
        showToast(getDictionary().toasts.notifSavedRule(saved.name), 'success');
        return saved;
      } catch (err) {
        showToast(
          getDictionary().toasts.notifSaveFailed(err instanceof Error ? err.message : String(err)),
          'error',
        );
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
        await invoke('set_notification_rule_enabled', { id, enabled });
        await refreshNotificationData();
      } catch (err) {
        showToast(
          getDictionary().toasts.notifToggleFailed(err instanceof Error ? err.message : String(err)),
          'error',
        );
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
        showToast(getDictionary().toasts.notifDeletedRule);
        return;
      }

      try {
        await invoke('delete_notification_rule', { id });
        await refreshNotificationData();
        showToast(getDictionary().toasts.notifDeletedRule);
      } catch (err) {
        showToast(
          getDictionary().toasts.notifDeleteFailed(err instanceof Error ? err.message : String(err)),
          'error',
        );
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
        const sampleEvt: BusEvent = recentTopicEventsRef.current[rule.topic] ?? {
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
        const { trigger } = buildPreviewTriggerAndHistory(rule, sampleEvt, Date.now(), true);
        applyNotificationTrigger(trigger);
        if (trigger.summonEdge) {
          void onSummonEdgeRef.current(trigger.summonEdge);
        }
        return;
      }

      try {
        const trigger = await invoke<NotificationTriggerEvent>('test_fire_notification_rule', {
          id: target.id ?? null,
          rule: target.rule ?? null,
        });
        applyNotificationTrigger(trigger);
        showToast(getDictionary().toasts.notifTestTriggered(trigger.ruleName), 'success');
      } catch (err) {
        showToast(
          getDictionary().toasts.notifTestFailed(err instanceof Error ? err.message : String(err)),
          'error',
        );
      }
    },
    [applyNotificationTrigger, recentTopicEventsRef, showToast],
  );

  const handleUpdateNotificationSettings = useCallback(
    async (next: NotificationSettings) => {
      if (!isTauriRuntime()) {
        notificationSettingsRef.current = next;
        setNotificationSettings(next);
        savePreviewNotificationSettings(next);
        const { toasts } = getDictionary();
        showToast(next.notificationsMuted ? toasts.notifMutedOn : toasts.notifSettingsUpdated);
        return;
      }

      try {
        const saved = await invoke<NotificationSettings>('update_notification_settings', {
          settings: next,
        });
        notificationSettingsRef.current = saved;
        setNotificationSettings(saved);
        const { toasts } = getDictionary();
        showToast(saved.notificationsMuted ? toasts.notifMutedOn : toasts.notifSettingsUpdated);
      } catch (err) {
        showToast(
          getDictionary().toasts.notifSettingsFailed(err instanceof Error ? err.message : String(err)),
          'error',
        );
      }
    },
    [showToast],
  );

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
      await invoke('clear_notification_history');
      notificationHistoryRef.current = [];
      setNotificationHistory([]);
      setHighlightedWidgets({});
      showToast(getDictionary().toasts.notifClearedHistory);
    } catch (err) {
      showToast(
        getDictionary().toasts.notifClearHistoryFailed(err instanceof Error ? err.message : String(err)),
        'error',
      );
    }
  }, [showToast]);

  const handleOpenNotificationsForWidget = useCallback(
    (bundle: WidgetBundleDto) => {
      setConfigTargetId(null);
      setNotificationTopicFilter({
        widgetId: bundle.package.manifest.id,
        widgetName: resolveWidgetName(bundle.package.manifest, getCurrentLocale()),
        topics: bundle.package.manifest.topics,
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

  const handleFocusHighlightedWidget = useCallback(
    (widgetId: string) => {
      setSettingsOpen(false);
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
    pulseSignal,
    highlightedWidgets,
    notificationRules,
    notificationSettings,
    notificationHistory,
    busTopics,
    notificationTopicFilter,
    unreadNotificationCount,
    setNotificationTopicFilter,
    refreshNotificationData,
    applyNotificationSettings,
    applyNotificationTrigger,
    evaluatePreviewEvents,
    handleSaveNotificationRule,
    handleToggleNotificationRule,
    handleDeleteNotificationRule,
    handleTestFireNotificationRule,
    handleUpdateNotificationSettings,
    handleMarkNotificationHistoryRead,
    handleClearNotificationHistory,
    handleOpenNotificationsForWidget,
    handleEnableNotificationPreset,
    handleDismissWidgetHighlight,
    handleFocusHighlightedWidget,
  };
}
