import React, { useEffect, useMemo, useState } from 'react';
import { WidgetContextSharingBox } from '../ai-actions/WidgetContextSharingBox';
import {
  isValidSecretKeyName,
  normalizeHexForColorInput,
  parseConfigSchemaFields,
  partitionConfigFields,
  resolveWidgetConfig,
  validateAndNormalizeConfigValues,
  type ConfigFieldSpec,
} from './configSchema';
import { getWidgetNotificationPort } from '../model/widgetPorts';
import type { NotificationPreset, NotificationRule, WidgetBundle } from '@contracts';
import {
  resolveWidgetConfigSchema,
  resolveWidgetName,
  resolveWidgetNotificationPreset,
  useI18n,
} from '@shared/i18n';
import { useDeveloperMode } from '@shared/lib/developerMode';
import { formatErrorFeedback } from '@shared/lib/errorFeedback';
import { CollapsibleDetails, InfoTip } from '@shared/ui/InfoTip';

interface WidgetConfigModalProps {
  bundle: WidgetBundle | null;
  currentConfig: Record<string, unknown>;
  allowAiRead?: boolean;
  secretKeys: string[];
  saving: boolean;
  notificationRules?: NotificationRule[];
  isPresetInstalled?: (
    rules: NotificationRule[],
    widgetId: string,
    preset: NotificationPreset,
  ) => boolean;
  developerMode?: boolean;
  onCreateSecret: (key: string, plaintext: string) => Promise<void>;
  onSave: (widgetId: string, nextConfig: Record<string, unknown>) => Promise<void> | void;
  onToggleAiRead?: (widgetId: string, allowAiRead: boolean) => Promise<void> | void;
  onOpenNotificationsForWidget?: (bundle: WidgetBundle) => void;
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
  isPresetInstalled: isPresetInstalledProp,
  developerMode,
  onCreateSecret,
  onSave,
  onToggleAiRead,
  onOpenNotificationsForWidget,
  onEnableNotificationPreset,
  onClose,
}) => {
  const { resolvedLocale, t } = useI18n();
  const wc = t.widgetConfig;
  const isDevMode = useDeveloperMode(developerMode);
  const schema = useMemo(
    () => (bundle ? resolveWidgetConfigSchema(bundle.package.manifest, resolvedLocale) : undefined),
    [bundle, resolvedLocale],
  );
  const fields = useMemo(
    () => parseConfigSchemaFields(schema, resolvedLocale),
    [schema, resolvedLocale],
  );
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
  const widgetTitle = resolveWidgetName(bundle.package.manifest, resolvedLocale);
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
        [fieldKey]: wc.invalidSecretKey,
      }));
      return null;
    }
    if (!cleanVal.trim()) {
      setErrors((prev) => ({
        ...prev,
        [fieldKey]: wc.emptySecretValue,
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
          ? `${wc.writeSecretFailedSummary}: ${err instanceof Error ? err.message : String(err)}`
          : formatErrorFeedback(wc.writeSecretFailedSummary, err, undefined, resolvedLocale).summary,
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
      locale: resolvedLocale,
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
                {secretExists ? wc.secretExists : secretMissing ? wc.secretMissing : wc.secretUnbound}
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
              <option value="">{t.common.pleaseSelect}</option>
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
              aria-label={wc.colorPickerAria(field.title)}
              value={normalizeHexForColorInput(val)}
              onChange={(e) =>
                setDraft((prev) => ({ ...prev, [field.key]: e.target.value }))
              }
            />
            <input
              id={`cfg-${field.key}`}
              className="config-input config-color-text"
              type="text"
              placeholder={field.placeholder ?? wc.colorPlaceholderDefault}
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
                {t.common.clear}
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
                <option value="">{wc.selectSecretOption}</option>
                {secretKeys.map((k) => (
                  <option key={k} value={k}>
                    {k}
                  </option>
                ))}
                {secretMissing && (
                  <option value={strVal}>
                    {strVal}
                    {wc.missingVaultSecretSuffix}
                  </option>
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
                {inlineSecretOpen ? wc.collapseSecretForm : wc.newSecretBtn}
              </button>
            </div>

            {inlineSecretOpen && (
              <div className="config-secret-create">
                <input
                  type="text"
                  className="config-input"
                  aria-label={wc.newSecretKeyAria(field.title)}
                  placeholder={wc.newSecretKeyPlaceholder}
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
                    aria-label={wc.newSecretValAria(field.title)}
                    placeholder={wc.newSecretValPlaceholder}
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
                    {secretBusyKey === field.key ? wc.writingSecret : wc.encryptAndSaveSecret}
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
        aria-label={wc.dialogAria(widgetTitle)}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="drawer-header">
          <div>
            <strong>{wc.modalTitle(widgetTitle)}</strong>
            <div className="modal-subtitle">
              {fields.length > 0 ? wc.modalSubtitle : t.aiActions.configEmptyFieldsSubtitle}
              {isDevMode && fields.length > 0 && wc.modalSubtitleDevSuffix}
            </div>
          </div>
          <button type="button" className="icon-btn" aria-label={wc.closeAria} onClick={onClose}>
            ✕
          </button>
        </div>

        <form className="config-form" onSubmit={(e) => void handleSubmit(e)}>
          {fields.length === 0 ? (
            <div className="config-empty-fields-note">
              {t.aiActions.configEmptyFieldsNote}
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
                      <span>{wc.appearanceSection}</span>
                      <span className="config-appearance-count">
                        {wc.appearanceCount(appearanceFields.length)}
                      </span>
                      {customizedAppearanceCount > 0 && (
                        <span className="theme-active-pill">
                          {wc.customizedCount(customizedAppearanceCount)}
                        </span>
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
              <span>{t.aiActions.configSecretsHint}</span>
              <InfoTip text={t.aiActions.configSecretsTip} />
            </div>
          )}

          <WidgetContextSharingBox
            widgetName={widgetTitle}
            allowAiRead={localAllowAiRead}
            isDevMode={isDevMode}
            busy={saving || savingAiRead}
            onToggle={(next) => void handleToggleAiSharing(next)}
          />

          {isDevMode && (
            <CollapsibleDetails summary={wc.footerDevSummary}>
              {wc.footerNotePrefix}
              <code>{'{{config:<key>}}'}</code>
              {wc.footerNoteMiddle}
              <code>logic.js</code>
              {wc.footerNoteSuffix}
            </CollapsibleDetails>
          )}

          {(onOpenNotificationsForWidget || (bundle.package.manifest.notificationPresets?.length ?? 0) > 0) && (
            <div className="widget-config-notif-box">
              <div className="setting-row-between">
                <div>
                  <div className="config-field-title">{wc.rulesSectionTitle}</div>
                  <div className="config-field-desc">
                    {isDevMode
                      ? `${wc.subscribedTopicsPrefix}${(bundle.package.manifest.topics?.length ?? 0) > 0 ? (bundle.package.manifest.topics ?? []).join(', ') : wc.noDeclaredTopics}`
                      : wc.rulesSectionDesc}
                  </div>
                </div>
                {onOpenNotificationsForWidget && (
                  <button
                    type="button"
                    data-testid="widget-config-notif-btn"
                    className="ghost-btn"
                    onClick={() => onOpenNotificationsForWidget(bundle)}
                  >
                    {wc.configureWidgetAlertsBtn}
                  </button>
                )}
              </div>

              {(bundle.package.manifest.notificationPresets?.length ?? 0) > 0 && (
                <div className="widget-config-preset-list">
                  {bundle.package.manifest.notificationPresets!.map((rawPreset) => {
                    const preset = resolveWidgetNotificationPreset(
                      bundle.package.manifest,
                      rawPreset,
                      resolvedLocale,
                    );
                    const checkPresetInstalled =
                      isPresetInstalledProp ?? getWidgetNotificationPort()?.isPresetInstalled;
                    const enabled = checkPresetInstalled
                      ? checkPresetInstalled(notificationRules, widgetId, preset)
                      : false;
                    return (
                      <div key={preset.id} className="widget-config-preset-row">
                        <span className="config-field-desc">
                          {wc.recommendedPresetPrefix}
                          <strong>{preset.name}</strong>
                        </span>
                        {onEnableNotificationPreset && (
                          <button
                            type="button"
                            className={enabled ? 'ghost-btn' : 'primary-btn'}
                            disabled={enabled || saving}
                            onClick={() => void onEnableNotificationPreset(widgetId, preset)}
                          >
                            {enabled
                              ? t.notificationsTab.enabledPill
                              : t.notificationsTab.enablePresetBtn}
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
                  {wc.restoreDefaultsBtn}
                </button>
                <div className="btn-row">
                  <button type="button" className="ghost-btn" onClick={onClose} disabled={saving}>
                    {t.common.cancel}
                  </button>
                  <button type="submit" className="primary-btn" disabled={saving}>
                    {saving ? wc.applying : wc.saveAndApply}
                  </button>
                </div>
              </>
            ) : (
              <>
                <span />
                <button type="button" className="primary-btn" onClick={onClose} disabled={savingAiRead}>
                  {t.aiActions.configDoneBtn}
                </button>
              </>
            )}
          </div>
        </form>
      </div>
    </div>
  );
};
