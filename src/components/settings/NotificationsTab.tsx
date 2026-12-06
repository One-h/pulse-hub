import React, { useMemo, useState } from 'react';
import '../../styles/notifications.css';
import {
  collectDiscoveredTopics,
  CONDITION_OPERATOR_OPTIONS,
  filterRulesForTopics,
  formatConditionInputValue,
  formatConditionSummary,
  isPresetInstalled,
  parseConditionInputValue,
  presetToNotificationRule,
} from '../../canvas-runtime/notificationRules';
import type {
  ConditionMatchMode,
  ConditionOperator,
  EdgeDirection,
  NotificationCondition,
  NotificationHistoryEntry,
  NotificationRule,
  NotificationSettings,
  TopicSummary,
  WidgetBundleDto,
} from '../../generated/protocol';
import { EDGE_DIRECTION_META, EDGE_DIRECTIONS } from '../../theme/desktopConfig';
import { useDeveloperMode } from '../../theme/developerMode';
import { InfoTip } from '../ui/InfoTip';

export interface NotificationTopicFilter {
  widgetId: string;
  widgetName: string;
  topics: string[];
}

interface ConditionDraftRow {
  path: string;
  op: ConditionOperator;
  rawValue: string;
}

interface RuleEditorDraft {
  id: string;
  name: string;
  enabled: boolean;
  topic: string;
  matchMode: ConditionMatchMode;
  conditions: ConditionDraftRow[];
  forSec: string;
  cooldownSec: string;
  osEnabled: boolean;
  osTitle: string;
  osBody: string;
  highlightWidgetId: string;
  summonEdge: '' | EdgeDirection;
  sourceWidgetId: string | null;
}

interface NotificationsSettingsTabProps {
  bundles: WidgetBundleDto[];
  rules: NotificationRule[];
  settings: NotificationSettings;
  history: NotificationHistoryEntry[];
  busTopics: TopicSummary[];
  topicFilter: NotificationTopicFilter | null;
  onClearTopicFilter: () => void;
  onSaveRule: (rule: NotificationRule) => Promise<NotificationRule | null>;
  onToggleRule: (id: string, enabled: boolean) => Promise<void>;
  onDeleteRule: (id: string) => Promise<void>;
  onTestFireRule: (target: { id?: string; rule?: NotificationRule }) => Promise<void>;
  onUpdateSettings: (next: NotificationSettings) => Promise<void>;
  onMarkHistoryRead: (id?: string) => Promise<void>;
  onClearHistory: () => Promise<void>;
  onRefreshData: () => Promise<void>;
  onFocusWidget: (widgetId: string) => void;
  developerMode?: boolean;
  onNotify: (msg: string) => void;
}

function createDraftFromRule(rule?: NotificationRule | null, defaultTopic = ''): RuleEditorDraft {
  if (!rule) {
    return {
      id: '',
      name: '',
      enabled: true,
      topic: defaultTopic || 'system.pulse',
      matchMode: 'all',
      conditions: [{ path: 'cpuPercent', op: 'gt', rawValue: '90' }],
      forSec: '0',
      cooldownSec: '300',
      osEnabled: true,
      osTitle: '触发提醒 · {{topic}}',
      osBody: '检测到条件满足，当前值 {{cpuPercent}}',
      highlightWidgetId: '',
      summonEdge: '',
      sourceWidgetId: null,
    };
  }
  return {
    id: rule.id,
    name: rule.name,
    enabled: rule.enabled,
    topic: rule.topic,
    matchMode: rule.matchMode,
    conditions: rule.conditions.map((c) => ({
      path: c.path,
      op: c.op,
      rawValue: formatConditionInputValue(c.op === 'exists' && c.value === undefined ? true : c.value),
    })),
    forSec: String(rule.forSec ?? 0),
    cooldownSec: String(rule.cooldownSec ?? 300),
    osEnabled: rule.actions.osNotification?.enabled ?? false,
    osTitle: rule.actions.osNotification?.title ?? rule.name,
    osBody: rule.actions.osNotification?.body ?? '',
    highlightWidgetId: rule.actions.highlightWidgetId ?? '',
    summonEdge: rule.actions.summonEdge ?? '',
    sourceWidgetId: rule.sourceWidgetId ?? null,
  };
}

function draftToRule(draft: RuleEditorDraft): { ok: true; rule: NotificationRule } | { ok: false; error: string } {
  const name = draft.name.trim();
  const topic = draft.topic.trim();
  if (!name) return { ok: false, error: '请输入规则名称' };
  if (!topic || /\s/.test(topic)) return { ok: false, error: '请输入有效的订阅主题（不可含空格）' };

  const conditions: NotificationCondition[] = [];
  for (const row of draft.conditions) {
    const path = row.path.trim();
    if (!path) return { ok: false, error: '条件字段路径不能为空' };
    const value = parseConditionInputValue(row.rawValue, row.op);
    if (
      (row.op === 'gt' || row.op === 'gte' || row.op === 'lt' || row.op === 'lte') &&
      typeof value !== 'number'
    ) {
      return { ok: false, error: `数值比较字段 "${path}" 需要填写有效数字` };
    }
    conditions.push({
      path,
      op: row.op,
      value,
    });
  }

  const forSec = Math.max(0, Math.floor(Number(draft.forSec) || 0));
  const cooldownSec = Math.max(0, Math.floor(Number(draft.cooldownSec) || 0));

  return {
    ok: true,
    rule: {
      id: draft.id,
      name,
      enabled: draft.enabled,
      topic,
      matchMode: draft.matchMode,
      conditions,
      forSec,
      cooldownSec,
      actions: {
        osNotification: draft.osEnabled
          ? {
              enabled: true,
              title: draft.osTitle.trim() || name,
              body: draft.osBody.trim() || `主题 ${topic} 满足触发条件`,
            }
          : null,
        highlightWidgetId: draft.highlightWidgetId.trim() || null,
        summonEdge: draft.summonEdge || null,
      },
      sourceWidgetId: draft.sourceWidgetId,
      createdAt: 0,
      updatedAt: 0,
    },
  };
}

function formatHistoryTime(ts: number): string {
  if (!ts) return '--:--:--';
  try {
    return new Date(ts).toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    return String(ts);
  }
}

export const NotificationsSettingsTab: React.FC<NotificationsSettingsTabProps> = ({
  bundles,
  rules,
  settings,
  history,
  busTopics,
  topicFilter,
  onClearTopicFilter,
  onSaveRule,
  onToggleRule,
  onDeleteRule,
  onTestFireRule,
  onUpdateSettings,
  onMarkHistoryRead,
  onClearHistory,
  onRefreshData,
  onFocusWidget,
  developerMode,
  onNotify,
}) => {
  const isDevMode = useDeveloperMode(developerMode);
  const [editorDraft, setEditorDraft] = useState<RuleEditorDraft | null>(null);
  const [editorError, setEditorError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const discoveredTopics = useMemo(
    () => collectDiscoveredTopics(busTopics, bundles),
    [busTopics, bundles],
  );

  const visibleRules = useMemo(
    () => filterRulesForTopics(rules, topicFilter?.topics ?? null),
    [rules, topicFilter],
  );

  const widgetPresets = useMemo(() => {
    const items: Array<{ widgetId: string; widgetName: string; preset: NonNullable<WidgetBundleDto['package']['manifest']['notificationPresets']>[number] }> = [];
    for (const b of bundles) {
      const presets = b.package.manifest.notificationPresets ?? [];
      for (const preset of presets) {
        if (topicFilter && b.package.manifest.id !== topicFilter.widgetId) {
          continue;
        }
        items.push({
          widgetId: b.package.manifest.id,
          widgetName: b.package.manifest.name,
          preset,
        });
      }
    }
    return items;
  }, [bundles, topicFilter]);

  const widgetNameById = useMemo(
    () => new Map(bundles.map((b) => [b.package.manifest.id, b.package.manifest.name])),
    [bundles],
  );

  const unreadCount = useMemo(() => history.filter((h) => !h.read).length, [history]);
  const enabledCount = useMemo(() => rules.filter((r) => r.enabled).length, [rules]);
  const quietHours = settings.quietHours ?? {
    enabled: false,
    startHhmm: '23:00',
    endHhmm: '08:00',
  };

  const openNewRuleEditor = (presetTopic?: string, presetWidgetId?: string) => {
    const defaultTopic =
      presetTopic ?? topicFilter?.topics[0] ?? discoveredTopics[0]?.topic ?? 'system.pulse';
    const base = createDraftFromRule(null, defaultTopic);
    base.highlightWidgetId = presetWidgetId ?? topicFilter?.widgetId ?? '';
    if (defaultTopic.startsWith('alerts')) {
      base.conditions = [{ path: 'severity', op: 'eq', rawValue: 'error' }];
      base.osTitle = '告警通知 · {{title}}';
      base.osBody = '{{detail}} ({{topic}})';
    }
    setEditorError(null);
    setEditorDraft(base);
  };

  const handleSubmitEditor = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editorDraft) return;
    const parsed = draftToRule(editorDraft);
    if (!parsed.ok) {
      setEditorError(parsed.error);
      return;
    }
    setBusy(true);
    setEditorError(null);
    try {
      const saved = await onSaveRule(parsed.rule);
      if (saved) {
        setEditorDraft(null);
      }
    } catch (err) {
      setEditorError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleTestDraft = async () => {
    if (!editorDraft) return;
    const parsed = draftToRule(editorDraft);
    if (!parsed.ok) {
      setEditorError(parsed.error);
      return;
    }
    setBusy(true);
    setEditorError(null);
    try {
      await onTestFireRule({ rule: parsed.rule });
    } finally {
      setBusy(false);
    }
  };

  const handleEnablePreset = async (widgetId: string, preset: (typeof widgetPresets)[number]['preset']) => {
    setBusy(true);
    try {
      const rule = presetToNotificationRule(widgetId, preset);
      await onSaveRule(rule);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="settings-stack" data-testid="notifications-settings-tab">
      <div className="settings-section-box">
        <div className="setting-row-between">
          <div className="token-inspector-title" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <span>
              {isDevMode
                ? '事件总线通知规则引擎（core-bus · 本地确定性评估）'
                : '自动通知与提醒规则'}
            </span>
            <InfoTip text="支持系统桌面通知、高亮相关卡片及自动呼出贴边面板，最小化到托盘时也可后台运行。" />
          </div>
          <span className={`hotkey-status-pill ${settings.notificationsMuted ? 'warn' : 'ok'}`}>
            {settings.notificationsMuted
              ? '已全局静音'
              : `运行中 · ${enabledCount}/${rules.length} 条启用`}
          </span>
        </div>

        <p className="modal-hint">
          {isDevMode
            ? '规则引擎独立运行于 Rust core-bus 与 SQLite 持久化层，即使隐藏至托盘，Push 与 Pull 主题仍可实时评估。'
            : '当卡片数据满足条件时自动发送系统提醒或高亮卡片。'}
        </p>

        <label className="setting-toggle-row">
          <div className="setting-toggle-copy">
            <div className="setting-toggle-title">
              {isDevMode ? '全局静音（notificationsMuted）' : '全局静音'}
              {settings.notificationsMuted && <span className="theme-active-pill">已静音</span>}
            </div>
            <div className="setting-toggle-desc">
              暂停弹出所有通知提醒；解除静音后自动恢复。
            </div>
          </div>
          <input
            type="checkbox"
            className="setting-switch"
            aria-label="全局静音"
            checked={settings.notificationsMuted}
            onChange={(e) =>
              void onUpdateSettings({
                ...settings,
                notificationsMuted: e.target.checked,
              })
            }
          />
        </label>

        <div className="notif-quiet-row">
          <label className="edge-mini-check">
            <input
              type="checkbox"
              aria-label="启用免打扰时段"
              checked={quietHours.enabled}
              onChange={(e) =>
                void onUpdateSettings({
                  ...settings,
                  quietHours: {
                    ...quietHours,
                    enabled: e.target.checked,
                  },
                })
              }
            />
            <span>免打扰时段（Quiet Hours）</span>
          </label>
          <div className="notif-quiet-inputs">
            <input
              type="time"
              aria-label="免打扰开始时间"
              value={quietHours.startHhmm}
              disabled={!quietHours.enabled}
              onChange={(e) =>
                void onUpdateSettings({
                  ...settings,
                  quietHours: { ...quietHours, startHhmm: e.target.value },
                })
              }
            />
            <span>至</span>
            <input
              type="time"
              aria-label="免打扰结束时间"
              value={quietHours.endHhmm}
              disabled={!quietHours.enabled}
              onChange={(e) =>
                void onUpdateSettings({
                  ...settings,
                  quietHours: { ...quietHours, endHhmm: e.target.value },
                })
              }
            />
          </div>
        </div>
      </div>

      {topicFilter && (
        <div className="notif-filter-banner" data-testid="notif-topic-filter-banner">
          <div>
            <strong>卡片筛选：{topicFilter.widgetName}</strong>
            <div className="modal-subtitle">
              订阅主题：{topicFilter.topics.length > 0 ? topicFilter.topics.join(', ') : '无声明主题'}
            </div>
          </div>
          <div className="btn-row">
            <button
              type="button"
              className="primary-btn"
              onClick={() => openNewRuleEditor(topicFilter.topics[0], topicFilter.widgetId)}
            >
              + 为此卡新建规则
            </button>
            <button type="button" className="ghost-btn" onClick={onClearTopicFilter}>
              显示全部规则
            </button>
          </div>
        </div>
      )}

      {widgetPresets.length > 0 && (
        <div className="settings-section-box" data-testid="notif-presets-box">
          <div className="setting-row-between">
            <div className="token-inspector-title">
              {isDevMode ? '卡片推荐提醒预设（一键启用后由 core-bus 接管）' : '推荐提醒预设'}
            </div>
          </div>
          <div className="notif-preset-list">
            {widgetPresets.map(({ widgetId, widgetName, preset }) => {
              const installed = isPresetInstalled(rules, widgetId, preset);
              return (
                <div key={`${widgetId}:${preset.id}`} className="notif-preset-row">
                  <div className="notif-preset-copy">
                    <div className="notif-rule-title-row">
                      <strong>{preset.name}</strong>
                      {isDevMode && <code className="canvas-row-id">{preset.topic}</code>}
                      <span className="gallery-meta-chip">{widgetName}</span>
                    </div>
                    <div className="notif-rule-meta">
                      {preset.description || formatConditionSummary(preset.conditions, preset.matchMode)}
                      {preset.forSec > 0 ? ` · 持续 ${preset.forSec}s` : ''}
                      {preset.cooldownSec > 0 ? ` · 冷却 ${preset.cooldownSec}s` : ''}
                    </div>
                  </div>
                  <button
                    type="button"
                    className={installed ? 'ghost-btn' : 'primary-btn'}
                    disabled={busy || installed}
                    onClick={() => void handleEnablePreset(widgetId, preset)}
                  >
                    {installed ? '✓ 已启用' : '一键启用'}
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}

      <div className="settings-section-box">
        <div className="setting-row-between">
          <div className="token-inspector-title">
            通知规则（{visibleRules.length}
            {topicFilter ? ` / ${rules.length}` : ''}）
          </div>
          <div className="btn-row">
            <button
              type="button"
              className="ghost-btn"
              onClick={() => void onRefreshData()}
              title={isDevMode ? '刷新实时发现的 Event Bus 主题' : '重新扫描可用数据源'}
            >
              {isDevMode ? '刷新主题' : '刷新来源'}
            </button>
            <button
              type="button"
              className="primary-btn"
              onClick={() => openNewRuleEditor()}
              data-testid="notif-new-rule-btn"
            >
              + 新建规则
            </button>
          </div>
        </div>

        {editorDraft && (
          <form
            className="notif-editor-card"
            onSubmit={(e) => void handleSubmitEditor(e)}
            data-testid="notif-rule-editor"
          >
            <div className="setting-row-between">
              <strong>{editorDraft.id ? '编辑通知规则' : '新建通知规则'}</strong>
              <button
                type="button"
                className="ghost-btn"
                onClick={() => {
                  setEditorDraft(null);
                  setEditorError(null);
                }}
              >
                收起
              </button>
            </div>

            <div className="notif-form-grid">
              <label className="edge-control-field">
                <span className="edge-control-label">规则名称</span>
                <input
                  value={editorDraft.name}
                  onChange={(e) =>
                    setEditorDraft((prev) => (prev ? { ...prev, name: e.target.value } : prev))
                  }
                  placeholder="如：CPU 持续高负载告警"
                  aria-label="规则名称"
                />
              </label>

              <label className="edge-control-field">
                <span className="edge-control-label">订阅主题（支持精确或 alerts.* 通配）</span>
                <input
                  list="ph-discovered-topics"
                  value={editorDraft.topic}
                  onChange={(e) =>
                    setEditorDraft((prev) => (prev ? { ...prev, topic: e.target.value } : prev))
                  }
                  placeholder="如 system.pulse 或 alerts.*"
                  aria-label="订阅主题"
                />
                <datalist id="ph-discovered-topics">
                  {discoveredTopics.map((t) => (
                    <option key={t.topic} value={t.topic}>
                      {t.sampleCount > 0 ? `${t.topic} (${t.sampleCount} samples)` : t.topic}
                    </option>
                  ))}
                  <option value="alerts.*">alerts.* (通配告警)</option>
                </datalist>
              </label>
            </div>

            <div className="notif-topic-chips">
              <span className="edge-control-label">已发现主题：</span>
              {discoveredTopics.map((t) => (
                <button
                  key={t.topic}
                  type="button"
                  className={`chip-btn ${editorDraft.topic === t.topic ? 'chip-btn-active' : ''}`}
                  onClick={() =>
                    setEditorDraft((prev) => (prev ? { ...prev, topic: t.topic } : prev))
                  }
                  title={
                    t.sampleCount > 0
                      ? `topic.list 已采样 ${t.sampleCount} 条`
                      : '来自已安装卡片 manifest.topics'
                  }
                >
                  {t.topic}
                  {t.sampleCount > 0 ? ` (${t.sampleCount})` : ''}
                </button>
              ))}
              <button
                type="button"
                className={`chip-btn ${editorDraft.topic === 'alerts.*' ? 'chip-btn-active' : ''}`}
                onClick={() =>
                  setEditorDraft((prev) => (prev ? { ...prev, topic: 'alerts.*' } : prev))
                }
              >
                alerts.*
              </button>
            </div>

            <div className="setting-row-between">
              <span className="edge-control-label">
                {isDevMode ? '触发条件（确定性 JSON Path 谓词）' : '触发条件'}
              </span>
              <div className="btn-row">
                <select
                  className="edge-select"
                  aria-label="条件组合逻辑"
                  value={editorDraft.matchMode}
                  onChange={(e) =>
                    setEditorDraft((prev) =>
                      prev ? { ...prev, matchMode: e.target.value as ConditionMatchMode } : prev,
                    )
                  }
                >
                  <option value="all">全部满足 (ALL)</option>
                  <option value="any">任一满足 (ANY)</option>
                </select>
                <button
                  type="button"
                  className="ghost-btn"
                  onClick={() =>
                    setEditorDraft((prev) =>
                      prev
                        ? {
                            ...prev,
                            conditions: [
                              ...prev.conditions,
                              { path: 'status', op: 'eq', rawValue: 'error' },
                            ],
                          }
                        : prev,
                    )
                  }
                >
                  + 添加条件
                </button>
              </div>
            </div>

            {editorDraft.conditions.length === 0 ? (
              <div className="schema-empty">无字段条件：该主题每次收到事件都将触发规则（受持续时间与冷却控制）。</div>
            ) : (
              <div className="notif-conditions-list">
                {editorDraft.conditions.map((cond, idx) => (
                  <div key={idx} className="notif-condition-row">
                    <input
                      value={cond.path}
                      onChange={(e) =>
                        setEditorDraft((prev) => {
                          if (!prev) return prev;
                          const next = [...prev.conditions];
                          next[idx] = { ...next[idx], path: e.target.value };
                          return { ...prev, conditions: next };
                        })
                      }
                      placeholder={isDevMode ? 'JSON 路径，如 cpuPercent 或 engines[0].status' : '字段名称，如 cpuPercent'}
                      aria-label={`条件 ${idx + 1} 路径`}
                    />
                    <select
                      className="edge-select"
                      aria-label={`条件 ${idx + 1} 操作符`}
                      value={cond.op}
                      onChange={(e) =>
                        setEditorDraft((prev) => {
                          if (!prev) return prev;
                          const next = [...prev.conditions];
                          next[idx] = {
                            ...next[idx],
                            op: e.target.value as ConditionOperator,
                          };
                          return { ...prev, conditions: next };
                        })
                      }
                    >
                      {CONDITION_OPERATOR_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                    <input
                      value={cond.rawValue}
                      disabled={cond.op === 'exists' && cond.rawValue === ''}
                      onChange={(e) =>
                        setEditorDraft((prev) => {
                          if (!prev) return prev;
                          const next = [...prev.conditions];
                          next[idx] = { ...next[idx], rawValue: e.target.value };
                          return { ...prev, conditions: next };
                        })
                      }
                      placeholder={cond.op === 'exists' ? 'true / false (默认 true)' : '比较值'}
                      aria-label={`条件 ${idx + 1} 比较值`}
                    />
                    <button
                      type="button"
                      className="danger-btn"
                      onClick={() =>
                        setEditorDraft((prev) =>
                          prev
                            ? {
                                ...prev,
                                conditions: prev.conditions.filter((_, i) => i !== idx),
                              }
                            : prev,
                        )
                      }
                    >
                      删除
                    </button>
                  </div>
                ))}
              </div>
            )}

            <div className="notif-form-grid">
              <label className="edge-control-field">
                <span className="edge-control-label">
                  {isDevMode ? '持续时长阈值 forSec（秒，0 为立即）' : '持续满足时间（秒，0 为立即）'}
                </span>
                <input
                  type="number"
                  min={0}
                  value={editorDraft.forSec}
                  onChange={(e) =>
                    setEditorDraft((prev) => (prev ? { ...prev, forSec: e.target.value } : prev))
                  }
                  aria-label="持续时长阈值"
                />
              </label>

              <label className="edge-control-field">
                <span className="edge-control-label">
                  {isDevMode ? '冷却防抖 cooldownSec（秒，默认 300）' : '重复提醒间隔（秒，默认 300）'}
                </span>
                <input
                  type="number"
                  min={0}
                  value={editorDraft.cooldownSec}
                  onChange={(e) =>
                    setEditorDraft((prev) =>
                      prev ? { ...prev, cooldownSec: e.target.value } : prev,
                    )
                  }
                  aria-label="冷却时长"
                />
              </label>
            </div>

            <div className="notif-actions-config">
              <label className="edge-mini-check">
                <input
                  type="checkbox"
                  checked={editorDraft.osEnabled}
                  onChange={(e) =>
                    setEditorDraft((prev) =>
                      prev ? { ...prev, osEnabled: e.target.checked } : prev,
                    )
                  }
                />
                <span>发送系统桌面通知（支持 {'{{field}}'} 模板插值）</span>
              </label>

              {editorDraft.osEnabled && (
                <div className="notif-form-grid">
                  <label className="edge-control-field">
                    <span className="edge-control-label">通知标题模板</span>
                    <input
                      value={editorDraft.osTitle}
                      onChange={(e) =>
                        setEditorDraft((prev) =>
                          prev ? { ...prev, osTitle: e.target.value } : prev,
                        )
                      }
                      aria-label="通知标题模板"
                    />
                  </label>
                  <label className="edge-control-field">
                    <span className="edge-control-label">通知正文模板</span>
                    <input
                      value={editorDraft.osBody}
                      onChange={(e) =>
                        setEditorDraft((prev) =>
                          prev ? { ...prev, osBody: e.target.value } : prev,
                        )
                      }
                      aria-label="通知正文模板"
                    />
                  </label>
                </div>
              )}

              <div className="notif-form-grid">
                <label className="edge-control-field">
                  <span className="edge-control-label">高亮关联卡片（可选）</span>
                  <select
                    className="edge-select"
                    aria-label="高亮关联卡片"
                    value={editorDraft.highlightWidgetId}
                    onChange={(e) =>
                      setEditorDraft((prev) =>
                        prev ? { ...prev, highlightWidgetId: e.target.value } : prev,
                      )
                    }
                  >
                    <option value="">不关联卡片</option>
                    {bundles.map((b) => (
                      <option key={b.package.manifest.id} value={b.package.manifest.id}>
                        {isDevMode
                          ? `${b.package.manifest.name} (${b.package.manifest.id})`
                          : b.package.manifest.name}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="edge-control-field">
                  <span className="edge-control-label">自动唤起边缘抽屉（可选）</span>
                  <select
                    className="edge-select"
                    aria-label="自动唤起边缘抽屉"
                    value={editorDraft.summonEdge}
                    onChange={(e) =>
                      setEditorDraft((prev) =>
                        prev
                          ? { ...prev, summonEdge: e.target.value as '' | EdgeDirection }
                          : prev,
                      )
                    }
                  >
                    <option value="">不唤起边缘抽屉</option>
                    {EDGE_DIRECTIONS.map((dir) => (
                      <option key={dir} value={dir}>
                        {isDevMode ? `${EDGE_DIRECTION_META[dir].label} (${dir})` : EDGE_DIRECTION_META[dir].label}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
            </div>

            {editorError && <div className="canvas-card-error">{editorError}</div>}

            <div className="modal-footer-actions">
              <button
                type="button"
                className="ghost-btn"
                disabled={busy}
                onClick={() => void handleTestDraft()}
              >
                测试触发当前草稿
              </button>
              <div className="btn-row">
                <button
                  type="button"
                  className="ghost-btn"
                  onClick={() => {
                    setEditorDraft(null);
                    setEditorError(null);
                  }}
                >
                  取消
                </button>
                <button type="submit" className="primary-btn" disabled={busy}>
                  {busy ? '保存中…' : '保存规则'}
                </button>
              </div>
            </div>
          </form>
        )}

        {visibleRules.length === 0 ? (
          <div className="schema-empty">
            {topicFilter
              ? `当前没有针对「${topicFilter.widgetName}」订阅主题的通知规则，可点击上方「+ 为此卡新建规则」或一键启用推荐预设。`
              : '暂无通知规则。点击右上角「+ 新建规则」或启用下方卡片推荐预设。'}
          </div>
        ) : (
          <div className="notif-rule-list">
            {visibleRules.map((rule) => {
              const targetWidgetName = rule.actions.highlightWidgetId
                ? widgetNameById.get(rule.actions.highlightWidgetId) ??
                  rule.actions.highlightWidgetId
                : null;
              return (
                <div
                  key={rule.id}
                  className={`notif-rule-card ${rule.enabled ? 'enabled' : 'disabled'}`}
                  data-rule-id={rule.id}
                >
                  <div className="notif-rule-header">
                    <div className="notif-rule-title-row">
                      <input
                        type="checkbox"
                        className="setting-switch"
                        aria-label={`启用规则 ${rule.name}`}
                        checked={rule.enabled}
                        onChange={(e) => void onToggleRule(rule.id, e.target.checked)}
                      />
                      <strong>{rule.name}</strong>
                      {isDevMode && <code className="canvas-row-id">{rule.topic}</code>}
                    </div>
                    <div className="btn-row">
                      <button
                        type="button"
                        className="ghost-btn"
                        disabled={busy}
                        onClick={() => {
                          if (settings.notificationsMuted) {
                            onNotify('当前已全局静音，测试触发仅用于验证规则动作');
                          }
                          void onTestFireRule({ id: rule.id });
                        }}
                      >
                        测试触发
                      </button>
                      <button
                        type="button"
                        className="ghost-btn"
                        onClick={() => {
                          setEditorError(null);
                          setEditorDraft(createDraftFromRule(rule));
                        }}
                      >
                        编辑
                      </button>
                      <button
                        type="button"
                        className="danger-btn"
                        disabled={busy}
                        onClick={() => void onDeleteRule(rule.id)}
                      >
                        删除
                      </button>
                    </div>
                  </div>

                  <div className="notif-rule-meta">
                    <span>{formatConditionSummary(rule.conditions, rule.matchMode)}</span>
                    <span> · 持续 {rule.forSec}s</span>
                    <span> · 冷却 {rule.cooldownSec}s</span>
                  </div>

                  <div className="notif-action-tags">
                    {rule.actions.osNotification?.enabled && (
                      <span className="gallery-meta-chip">🔔 系统通知</span>
                    )}
                    {targetWidgetName && (
                      <span className="gallery-meta-chip">✨ 高亮 {targetWidgetName}</span>
                    )}
                    {rule.actions.summonEdge && (
                      <span className="gallery-meta-chip">
                        {EDGE_DIRECTION_META[rule.actions.summonEdge].glyph}{' '}
                        {EDGE_DIRECTION_META[rule.actions.summonEdge].label}
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <div className="settings-section-box" data-testid="notif-history-box">
        <div className="setting-row-between">
          <div className="token-inspector-title">
            最近触发历史（{history.length}）
            {unreadCount > 0 && <span className="theme-active-pill">未读 {unreadCount}</span>}
          </div>
          <div className="btn-row">
            <button
              type="button"
              className="ghost-btn"
              disabled={unreadCount === 0}
              onClick={() => void onMarkHistoryRead(undefined)}
            >
              全部已读
            </button>
            <button
              type="button"
              className="danger-btn"
              disabled={history.length === 0}
              onClick={() => void onClearHistory()}
            >
              清空历史
            </button>
          </div>
        </div>

        {history.length === 0 ? (
          <div className="schema-empty">暂无通知触发记录。</div>
        ) : (
          <div className="notif-history-list">
            {history.map((entry) => (
              <div
                key={entry.id}
                className={`notif-history-row ${entry.read ? 'read' : 'unread'}`}
              >
                <div className="notif-history-top">
                  <div className="notif-rule-title-row">
                    {!entry.read && <span className="notif-unread-dot" aria-label="未读" />}
                    <strong>{entry.title}</strong>
                    {entry.isTest && <span className="theme-active-pill">测试</span>}
                    {isDevMode && <code className="canvas-row-id">{entry.topic}</code>}
                  </div>
                  <span className="schema-feed-meta">{formatHistoryTime(entry.firedAt)}</span>
                </div>

                <div className="notif-history-body">{entry.body}</div>

                <div className="notif-history-footer">
                  <span className="notif-rule-meta">
                    规则：{entry.ruleName}
                    {entry.payloadPreview ? ` · ${entry.payloadPreview}` : ''}
                  </span>
                  <div className="btn-row">
                    {!entry.read && (
                      <button
                        type="button"
                        className="ghost-btn"
                        onClick={() => void onMarkHistoryRead(entry.id)}
                      >
                        标为已读
                      </button>
                    )}
                    {entry.highlightWidgetId && (
                      <button
                        type="button"
                        className="ghost-btn"
                        onClick={() => onFocusWidget(entry.highlightWidgetId!)}
                      >
                        查看卡片
                      </button>
                    )}
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
