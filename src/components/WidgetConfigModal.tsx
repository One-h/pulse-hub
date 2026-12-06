import React, { useEffect, useMemo, useState } from 'react';
import {
  parseConfigSchemaFields,
  resolveWidgetConfig,
  validateAndNormalizeConfigValues,
} from '../canvas-runtime/configSchema';
import { isPresetInstalled } from '../canvas-runtime/notificationRules';
import type {
  NotificationPreset,
  NotificationRule,
  WidgetBundleDto,
} from '../generated/protocol';

interface WidgetConfigModalProps {
  bundle: WidgetBundleDto | null;
  currentConfig: Record<string, unknown>;
  saving: boolean;
  notificationRules?: NotificationRule[];
  onSave: (widgetId: string, nextConfig: Record<string, unknown>) => Promise<void> | void;
  onOpenNotificationsForWidget?: (bundle: WidgetBundleDto) => void;
  onEnableNotificationPreset?: (widgetId: string, preset: NotificationPreset) => Promise<void> | void;
  onClose: () => void;
}

export const WidgetConfigModal: React.FC<WidgetConfigModalProps> = ({
  bundle,
  currentConfig,
  saving,
  notificationRules = [],
  onSave,
  onOpenNotificationsForWidget,
  onEnableNotificationPreset,
  onClose,
}) => {
  const schema = bundle?.package.manifest.configSchema;
  const fields = useMemo(() => parseConfigSchemaFields(schema), [schema]);

  const [draft, setDraft] = useState<Record<string, unknown>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});

  useEffect(() => {
    if (!bundle) return;
    setDraft(resolveWidgetConfig(bundle.package.manifest.configSchema, currentConfig));
    setErrors({});
  }, [bundle, currentConfig]);

  if (!bundle) return null;

  const widgetId = bundle.package.manifest.id;

  const handleResetDefaults = () => {
    setDraft(resolveWidgetConfig(bundle.package.manifest.configSchema, null));
    setErrors({});
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const res = validateAndNormalizeConfigValues(fields, draft);
    if (!res.ok) {
      setErrors(res.errors);
      return;
    }
    setErrors({});
    await onSave(widgetId, res.config);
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
            <strong>参数配置 · {bundle.package.manifest.name}</strong>
            <div className="modal-subtitle">
              基于 <code>manifest.configSchema</code> 生成，保存后持久化并立即传入 <code>logic.js</code>
            </div>
          </div>
          <button type="button" className="icon-btn" aria-label="关闭配置面板" onClick={onClose}>
            ✕
          </button>
        </div>

        <form className="config-form" onSubmit={(e) => void handleSubmit(e)}>
          <div className="config-field-list">
            {fields.map((field) => {
              const val = draft[field.key];
              const fieldError = errors[field.key];

              if (field.kind === 'boolean') {
                return (
                  <div key={field.key} className="config-field-card">
                    <label className="config-toggle-row">
                      <div className="config-field-meta">
                        <span className="config-field-title">{field.title}</span>
                        {field.description && (
                          <span className="config-field-desc">{field.description}</span>
                        )}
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
                  </div>
                );
              }

              return (
                <div key={field.key} className="config-field-card">
                  <div className="config-field-header">
                    <label className="config-field-title" htmlFor={`cfg-${field.key}`}>
                      {field.title}
                      {field.required && <span className="config-required">*</span>}
                    </label>
                    <code className="config-field-key">{field.key}</code>
                  </div>

                  {field.description && (
                    <div className="config-field-desc">{field.description}</div>
                  )}

                  {field.kind === 'select' && field.options ? (
                    <select
                      id={`cfg-${field.key}`}
                      className="config-input"
                      value={val == null ? '' : String(val)}
                      onChange={(e) =>
                        setDraft((prev) => ({ ...prev, [field.key]: e.target.value }))
                      }
                    >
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
                      value={val == null ? '' : String(val)}
                      onChange={(e) =>
                        setDraft((prev) => ({ ...prev, [field.key]: e.target.value }))
                      }
                    />
                  ) : (
                    <input
                      id={`cfg-${field.key}`}
                      className="config-input"
                      type="text"
                      value={val == null ? '' : String(val)}
                      onChange={(e) =>
                        setDraft((prev) => ({ ...prev, [field.key]: e.target.value }))
                      }
                    />
                  )}

                  {fieldError && <div className="config-field-error">{fieldError}</div>}
                </div>
              );
            })}
          </div>

          <div className="modal-hint">
            配置项作为非敏感参数传入 <code>logic.js</code> 的 <code>config</code>；敏感密钥请在「设置 → 插件与密钥」管理。
          </div>

          {(onOpenNotificationsForWidget || (bundle.package.manifest.notificationPresets?.length ?? 0) > 0) && (
            <div className="widget-config-notif-box">
              <div className="setting-row-between">
                <div>
                  <div className="config-field-title">事件总线提醒规则</div>
                  <div className="config-field-desc">
                    订阅主题：
                    {bundle.package.manifest.topics.length > 0
                      ? bundle.package.manifest.topics.join(', ')
                      : '暂无声明主题'}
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
          </div>
        </form>
      </div>
    </div>
  );
};
