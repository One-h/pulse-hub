import React, { useEffect, useMemo, useState } from 'react';
import '../styles/notifications.css';
import { WidgetContextSharingBox } from './WidgetContextSharingBox';
import {
  isValidSecretKeyName,
  normalizeHexForColorInput,
  parseConfigSchemaFields,
  partitionConfigFields,
  resolveWidgetConfig,
  validateAndNormalizeConfigValues,
  type ConfigFieldSpec,
} from '../canvas-runtime/configSchema';
import { isPresetInstalled } from '../canvas-runtime/notificationRules';
import type {
  NotificationPreset,
  NotificationRule,
  WidgetBundleDto,
} from '../generated/protocol';
import { useDeveloperMode } from '../theme/developerMode';
import { formatErrorFeedback } from '../theme/errorFeedback';
import { CollapsibleDetails, InfoTip } from './ui/InfoTip';

interface WidgetConfigModalProps {
  bundle: WidgetBundleDto | null;
  currentConfig: Record<string, unknown>;
  allowAiRead?: boolean;
  secretKeys: string[];
  saving: boolean;
  notificationRules?: NotificationRule[];
  developerMode?: boolean;
  onCreateSecret: (key: string, plaintext: string) => Promise<void>;
  onSave: (widgetId: string, nextConfig: Record<string, unknown>) => Promise<void> | void;
  onToggleAiRead?: (widgetId: string, allowAiRead: boolean) => Promise<void> | void;
  onOpenNotificationsForWidget?: (bundle: WidgetBundleDto) => void;
  onEnableNotificationPreset?: (widgetId: string, preset: NotificationPreset) => Promise<void> | void;
  onClose: () => void;
}

export const WidgetConfigModal: React.FC<WidgetConfigModalProps> = ({
  bundle,
  currentConfig,
  allowAiRead,
  secretKeys,
  saving,
  notificationRules = [],
  developerMode,
  onCreateSecret,
  onSave,
  onToggleAiRead,
  onOpenNotificationsForWidget,
  onEnableNotificationPreset,
  onClose,
}) => {
  const isDevMode = useDeveloperMode(developerMode);
  const schema = bundle?.package.manifest.configSchema;
  const fields = useMemo(() => parseConfigSchemaFields(schema), [schema]);
  const { coreFields, appearanceFields } = useMemo(
    () => partitionConfigFields(fields),
    [fields],
  );

  const [draft, setDraft] = useState<Record<string, unknown>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [appearanceOpen, setAppearanceOpen] = useState(false);
  const [secretCreatorOpen, setSecretCreatorOpen] = useState<Record<string, boolean>>({});
  const [newSecretDrafts, setNewSecretDrafts] = useState<
    Record<string, { key: string; value: string }>
  >({});
  const [secretBusyKey, setSecretBusyKey] = useState<string | null>(null);
  const [savingAiRead, setSavingAiRead] = useState(false);

  const propAllowAiRead =
    allowAiRead ?? bundle?.allowAiRead ?? bundle?.package.manifest.allowAiRead ?? true;
  const [localAllowAiRead, setLocalAllowAiRead] = useState<boolean>(propAllowAiRead);

  useEffect(() => {
    setLocalAllowAiRead(propAllowAiRead);
  }, [propAllowAiRead, bundle?.package.manifest.id]);

  useEffect(() => {
    if (!bundle) {
      setNewSecretDrafts({});
      setSecretCreatorOpen({});
      return;
    }
    setDraft(resolveWidgetConfig(bundle.package.manifest.configSchema, currentConfig));
    setErrors({});
    setAppearanceOpen(coreFields.length === 0 && appearanceFields.length > 0);
    setSecretCreatorOpen({});
    setNewSecretDrafts({});
  }, [bundle, currentConfig, coreFields.length, appearanceFields.length]);

  if (!bundle) return null;

  const widgetId = bundle.package.manifest.id;
  const handleToggleAiSharing = async (nextValue: boolean) => {
    setLocalAllowAiRead(nextValue);
    if (!onToggleAiRead) return;
    setSavingAiRead(true);
    try {
      await onToggleAiRead(widgetId, nextValue);
    } finally {
      setSavingAiRead(false);
    }
  };
  const secretKeySet = new Set(secretKeys);
  const customizedAppearanceCount = appearanceFields.filter((f) => {
    const v = draft[f.key];
    return typeof v === 'string' && v.trim().length > 0;
  }).length;

  const handleResetDefaults = () => {
    setDraft(resolveWidgetConfig(bundle.package.manifest.configSchema, null));
    setErrors({});
  };

  const handleSaveInlineSecret = async (fieldKey: string): Promise<string | null> => {
    const entry = newSecretDrafts[fieldKey];
    const cleanKey = entry?.key.trim() ?? '';
    const cleanVal = entry?.value ?? '';

    if (!cleanKey || !isValidSecretKeyName(cleanKey)) {
      setErrors((prev) => ({
        ...prev,
        [fieldKey]: '请输入合法密钥名（不可含空格或花括号）',
      }));
      return null;
    }
    if (!cleanVal.trim()) {
      setErrors((prev) => ({
        ...prev,
        [fieldKey]: '请输入密钥明文后再写入',
      }));
      return null;
    }

    setSecretBusyKey(fieldKey);
    try {
      await onCreateSecret(cleanKey, cleanVal);
      setDraft((prev) => ({ ...prev, [fieldKey]: cleanKey }));
      setNewSecretDrafts((prev) => {
        const next = { ...prev };
        delete next[fieldKey];
        return next;
      });
      setSecretCreatorOpen((prev) => ({ ...prev, [fieldKey]: false }));
      setErrors((prev) => {
        const next = { ...prev };
        delete next[fieldKey];
        return next;
      });
      return cleanKey;
    } catch (err) {
      setErrors((prev) => ({
        ...prev,
        [fieldKey]: isDevMode
          ? `写入密钥失败：${err instanceof Error ? err.message : String(err)}`
          : formatErrorFeedback('密钥保存失败', err).summary,
      }));
      return null;
    } finally {
      setSecretBusyKey(null);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const nextDraft = { ...draft };
    const nextSecretSet = new Set(secretKeys);

    // If the user opened inline secret creation and filled both key & plaintext, persist it first
    for (const field of fields) {
      if (field.kind !== 'secret' || !secretCreatorOpen[field.key]) continue;
      const pending = newSecretDrafts[field.key];
      if (pending && (pending.key.trim() || pending.value.trim())) {
        const createdKey = await handleSaveInlineSecret(field.key);
        if (!createdKey) return;
        nextDraft[field.key] = createdKey;
        nextSecretSet.add(createdKey);
      }
    }

    const res = validateAndNormalizeConfigValues(fields, nextDraft, {
      availableSecretKeys: nextSecretSet,
    });
    if (!res.ok) {
      setErrors(res.errors);
      if (appearanceFields.some((f) => Boolean(res.errors[f.key]))) {
        setAppearanceOpen(true);
      }
      return;
    }
    setErrors({});
    await onSave(widgetId, res.config);
  };

  const renderFieldCard = (field: ConfigFieldSpec) => {
    const val = draft[field.key];
    const fieldError = errors[field.key];

    if (field.kind === 'boolean') {
      return (
        <div key={field.key} className="config-field-card">
          <label className="config-toggle-row">
            <div className="config-field-meta">
              <span className="config-field-title">
                {field.title}
                {field.required && <span className="config-required">*</span>}
              </span>
              {isDevMode && <code className="config-field-key">{field.key}</code>}
            </div>
            <span className="config-switch">
              <input
                type="checkbox"
                checked={Boolean(val)}
                onChange={(e) =>
                  setDraft((prev) => ({ ...prev, [field.key]: e.target.checked }))
                }
              />
              <span className="config-switch-track" />
            </span>
          </label>
          {field.description && (
            <div className="config-field-desc">{field.description}</div>
          )}
          {fieldError && <div className="config-field-error">{fieldError}</div>}
        </div>
      );
    }

    const rangeHint =
      (field.kind === 'number' || field.kind === 'integer') &&
      (field.minimum !== undefined || field.maximum !== undefined)
        ? `${field.minimum ?? '−∞'} ~ ${field.maximum ?? '+∞'}`
        : null;

    const strVal = val == null ? '' : String(val);
    const secretExists = field.kind === 'secret' && strVal.trim() !== '' && secretKeySet.has(strVal.trim());
    const secretMissing = field.kind === 'secret' && strVal.trim() !== '' && !secretKeySet.has(strVal.trim());
    const inlineSecretOpen = Boolean(secretCreatorOpen[field.key]);
    const inlineSecret = newSecretDrafts[field.key] ?? { key: '', value: '' };

    return (
      <div key={field.key} className="config-field-card">
        <div className="config-field-header">
          <label className="config-field-title" htmlFor={`cfg-${field.key}`}>
            {field.title}
            {field.required && <span className="config-required">*</span>}
          </label>
          <div className="config-field-badges">
            {rangeHint && <span className="config-range-pill">{rangeHint}</span>}
            {field.kind === 'secret' && (
              <span
                className={`config-secret-pill ${
                  secretExists ? 'ok' : secretMissing ? 'warn' : 'muted'
                }`}
              >
                {secretExists ? '🔒 已加密' : secretMissing ? '⚠ 密钥未录入' : '未绑定'}
              </span>
            )}
            {isDevMode && <code className="config-field-key">{field.key}</code>}
          </div>
        </div>

        {field.kind === 'select' && field.options ? (
          <select
            id={`cfg-${field.key}`}
            className="config-input"
            value={strVal}
            onChange={(e) =>
              setDraft((prev) => ({ ...prev, [field.key]: e.target.value }))
            }
          >
            {(!field.required || strVal === '') && (
              <option value="">请选择…</option>
            )}
            {field.options.map((opt) => (
              <option key={String(opt)} value={String(opt)}>
                {String(opt)}
              </option>
            ))}
          </select>
        ) : field.kind === 'number' || field.kind === 'integer' ? (
          <input
            id={`cfg-${field.key}`}
            className="config-input"
            type="number"
            min={field.minimum}
            max={field.maximum}
            step={field.step ?? 'any'}
            placeholder={field.placeholder}
            value={strVal}
            onChange={(e) =>
              setDraft((prev) => ({ ...prev, [field.key]: e.target.value }))
            }
          />
        ) : field.kind === 'color' ? (
          <div className="config-color-row">
            <input
              type="color"
              className="config-color-swatch"
              aria-label={`${field.title} 颜色选择器`}
              value={normalizeHexForColorInput(val)}
              onChange={(e) =>
                setDraft((prev) => ({ ...prev, [field.key]: e.target.value }))
              }
            />
            <input
              id={`cfg-${field.key}`}
              className="config-input config-color-text"
              type="text"
              placeholder={field.placeholder ?? '跟随主题默认（如 #1e293b）'}
              value={strVal}
              onChange={(e) =>
                setDraft((prev) => ({ ...prev, [field.key]: e.target.value }))
              }
            />
            {strVal.trim() !== '' && !field.required && (
              <button
                type="button"
                className="ghost-btn config-clear-btn"
                onClick={() =>
                  setDraft((prev) => ({ ...prev, [field.key]: '' }))
                }
              >
                清除
              </button>
            )}
          </div>
        ) : field.kind === 'secret' ? (
          <div className="config-secret-control">
            <div className="config-secret-row">
              <select
                id={`cfg-${field.key}`}
                className="config-input"
                value={strVal}
                onChange={(e) =>
                  setDraft((prev) => ({ ...prev, [field.key]: e.target.value }))
                }
              >
                <option value="">请选择本地加密密钥…</option>
                {secretKeys.map((k) => (
                  <option key={k} value={k}>
                    {k}
                  </option>
                ))}
                {secretMissing && (
                  <option value={strVal}>{strVal}（尚未写入密钥库）</option>
                )}
              </select>
              <button
                type="button"
                className="ghost-btn config-secret-toggle-btn"
                onClick={() =>
                  setSecretCreatorOpen((prev) => ({
                    ...prev,
                    [field.key]: !inlineSecretOpen,
                  }))
                }
              >
                {inlineSecretOpen ? '收起' : '+ 新建密钥'}
              </button>
            </div>

            {inlineSecretOpen && (
              <div className="config-secret-create">
                <input
                  type="text"
                  className="config-input"
                  aria-label={`${field.title} 新密钥名`}
                  placeholder="新密钥名（如 github_pat）"
                  value={inlineSecret.key}
                  onChange={(e) =>
                    setNewSecretDrafts((prev) => ({
                      ...prev,
                      [field.key]: { ...inlineSecret, key: e.target.value },
                    }))
                  }
                />
                <div className="config-secret-value-row">
                  <input
                    type="password"
                    autoComplete="new-password"
                    className="config-input"
                    aria-label={`${field.title} 新密钥明文`}
                    placeholder="输入密钥内容（本地加密保存，不可回读）"
                    value={inlineSecret.value}
                    onChange={(e) =>
                      setNewSecretDrafts((prev) => ({
                        ...prev,
                        [field.key]: { ...inlineSecret, value: e.target.value },
                      }))
                    }
                  />
                  <button
                    type="button"
                    className="primary-btn config-secret-save-btn"
                    disabled={secretBusyKey === field.key || saving}
                    onClick={() => void handleSaveInlineSecret(field.key)}
                  >
                    {secretBusyKey === field.key ? '写入中…' : '加密写入'}
                  </button>
                </div>
              </div>
            )}
          </div>
        ) : (
          <input
            id={`cfg-${field.key}`}
            className="config-input"
            type="text"
            placeholder={field.placeholder}
            value={strVal}
            onChange={(e) =>
              setDraft((prev) => ({ ...prev, [field.key]: e.target.value }))
            }
          />
        )}

        {field.description && (
          <div className="config-field-desc">{field.description}</div>
        )}
        {fieldError && <div className="config-field-error">{fieldError}</div>}
      </div>
    );
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-card widget-config-modal"
        role="dialog"
        aria-modal="true"
        aria-label={`配置 ${bundle.package.manifest.name}`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="drawer-header">
          <div>
            <strong>设置 · {bundle.package.manifest.name}</strong>
            <div className="modal-subtitle">
              {fields.length > 0 ? '保存后立即生效' : '管理 AI 共享与状态提醒'}
              {isDevMode && fields.length > 0 && (
                <>
                  （基于 <code>manifest.configSchema</code> 生成）
                </>
              )}
            </div>
          </div>
          <button type="button" className="icon-btn" aria-label="关闭配置面板" onClick={onClose}>
            ✕
          </button>
        </div>

        <form className="config-form" onSubmit={(e) => void handleSubmit(e)}>
          {fields.length === 0 ? (
            <div className="config-empty-fields-note">
              暂无额外参数设置，可在下方管理 AI 共享与提醒。
            </div>
          ) : (
            <div className="config-field-list">
              {coreFields.map(renderFieldCard)}

              {appearanceFields.length > 0 && (
                <div className="config-appearance-section">
                  <button
                    type="button"
                    className="config-appearance-toggle"
                    aria-expanded={appearanceOpen}
                    onClick={() => setAppearanceOpen((prev) => !prev)}
                  >
                    <span className="config-appearance-title">
                      <span>外观覆盖</span>
                      <span className="config-appearance-count">{appearanceFields.length} 项</span>
                      {customizedAppearanceCount > 0 && (
                        <span className="theme-active-pill">已自定义 {customizedAppearanceCount}</span>
                      )}
                    </span>
                    <span className="config-appearance-chevron" aria-hidden="true">
                      {appearanceOpen ? '▾' : '▸'}
                    </span>
                  </button>

                  {appearanceOpen && (
                    <div className="config-appearance-body">
                      {appearanceFields.map(renderFieldCard)}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {fields.length > 0 && (
            <div className="modal-hint" style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              <span>密钥类参数均在本地加密保存，不会明文读取。</span>
              <InfoTip text="敏感凭证仅在发起授权请求时自动附加，修改后可随时覆盖。" />
            </div>
          )}

          <WidgetContextSharingBox
            widgetName={bundle.package.manifest.name}
            allowAiRead={localAllowAiRead}
            isDevMode={isDevMode}
            busy={saving || savingAiRead}
            onToggle={(next) => void handleToggleAiSharing(next)}
          />

          {isDevMode && (
            <CollapsibleDetails summary="参数注入技术细节">
              普通参数通过 <code>{'{{config:<key>}}'}</code> 安全注入数据源与 <code>logic.js</code>；
              <code>format: &quot;secret&quot;</code> 仅在后端 AES-256-GCM 解密注入 Header。
            </CollapsibleDetails>
          )}

          {(onOpenNotificationsForWidget || (bundle.package.manifest.notificationPresets?.length ?? 0) > 0) && (
            <div className="widget-config-notif-box">
              <div className="setting-row-between">
                <div>
                  <div className="config-field-title">状态提醒规则</div>
                  <div className="config-field-desc">
                    {isDevMode
                      ? `订阅主题：${bundle.package.manifest.topics.length > 0 ? bundle.package.manifest.topics.join(', ') : '暂无声明主题'}`
                      : '当卡片出现异常或重要变化时自动提醒'}
                  </div>
                </div>
                {onOpenNotificationsForWidget && (
                  <button
                    type="button"
                    className="ghost-btn"
                    onClick={() => onOpenNotificationsForWidget(bundle)}
                  >
                    🔔 配置此卡提醒
                  </button>
                )}
              </div>

              {(bundle.package.manifest.notificationPresets?.length ?? 0) > 0 && (
                <div className="widget-config-preset-list">
                  {bundle.package.manifest.notificationPresets!.map((preset) => {
                    const enabled = isPresetInstalled(notificationRules, widgetId, preset);
                    return (
                      <div key={preset.id} className="widget-config-preset-row">
                        <span className="config-field-desc">
                          推荐预设：<strong>{preset.name}</strong>
                        </span>
                        {onEnableNotificationPreset && (
                          <button
                            type="button"
                            className={enabled ? 'ghost-btn' : 'primary-btn'}
                            disabled={enabled || saving}
                            onClick={() => void onEnableNotificationPreset(widgetId, preset)}
                          >
                            {enabled ? '✓ 已启用' : '一键启用'}
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          <div className="modal-footer-actions">
            {fields.length > 0 ? (
              <>
                <button type="button" className="ghost-btn" onClick={handleResetDefaults} disabled={saving}>
                  恢复默认
                </button>
                <div className="btn-row">
                  <button type="button" className="ghost-btn" onClick={onClose} disabled={saving}>
                    取消
                  </button>
                  <button type="submit" className="primary-btn" disabled={saving}>
                    {saving ? '应用中…' : '保存并生效'}
                  </button>
                </div>
              </>
            ) : (
              <>
                <span />
                <button type="button" className="primary-btn" onClick={onClose} disabled={savingAiRead}>
                  完成
                </button>
              </>
            )}
          </div>
        </form>
      </div>
    </div>
  );
};
