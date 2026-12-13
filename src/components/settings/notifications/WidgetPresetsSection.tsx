import React from 'react';
import {
  formatConditionSummary,
  isPresetInstalled,
} from '../../../canvas-runtime/notificationRules';
import type { NotificationRule } from '@contracts';
import { useI18n } from '../../../i18n';
import type {
  WidgetNotificationPreset,
  WidgetNotificationPresetEntry,
} from './ruleDraft';

export interface WidgetPresetsSectionProps {
  widgetPresets: readonly WidgetNotificationPresetEntry[];
  localizedRules: NotificationRule[];
  isDevMode: boolean;
  busy: boolean;
  onEnablePreset: (widgetId: string, preset: WidgetNotificationPreset) => Promise<void>;
}

export const WidgetPresetsSection: React.FC<WidgetPresetsSectionProps> = ({
  widgetPresets,
  localizedRules,
  isDevMode,
  busy,
  onEnablePreset,
}) => {
  const { resolvedLocale, t } = useI18n();
  const nt = t.notificationsTab;

  if (widgetPresets.length === 0) return null;

  return (
    <div className="settings-section-box" data-testid="notif-presets-box">
      <div className="setting-row-between">
        <div className="token-inspector-title">
          {isDevMode ? nt.presetsTitleDev : nt.presetsTitle}
        </div>
      </div>
      <div className="notif-preset-list">
        {widgetPresets.map(({ widgetId, widgetName, preset }) => {
          const installed = isPresetInstalled(localizedRules, widgetId, preset);
          return (
            <div key={`${widgetId}:${preset.id}`} className="notif-preset-row">
              <div className="notif-preset-copy">
                <div className="notif-rule-title-row">
                  <strong>{preset.name}</strong>
                  {isDevMode && <code className="canvas-row-id">{preset.topic}</code>}
                  <span className="gallery-meta-chip">{widgetName}</span>
                </div>
                <div className="notif-rule-meta">
                  {preset.description ||
                    formatConditionSummary(
                      preset.conditions ?? [],
                      preset.matchMode ?? 'all',
                      resolvedLocale,
                    )}
                  {(preset.forSec ?? 0) > 0 ? nt.durationSuffix(preset.forSec ?? 0) : ''}
                  {(preset.cooldownSec ?? 0) > 0 ? nt.cooldownSuffix(preset.cooldownSec ?? 0) : ''}
                </div>
              </div>
              <button
                type="button"
                className={installed ? 'ghost-btn' : 'primary-btn'}
                disabled={busy || installed}
                onClick={() => void onEnablePreset(widgetId, preset)}
              >
                {installed ? nt.enabledPill : nt.enablePresetBtn}
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
};
