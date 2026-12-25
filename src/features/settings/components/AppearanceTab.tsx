import React from 'react';
import type { LocalePreference } from '@contracts';
import { resolveSystemLocale, useI18n } from '@shared/i18n';
import { THEME_LIST } from '@shared/theme/tokens';
import { InfoTip } from '@shared/ui/InfoTip';
import type { SettingsTabContext } from '@shared/ui/settings-kit';
import { StorageSection } from './StorageSection';

export const AppearanceTab: React.FC<SettingsTabContext> = ({
  activeTheme,
  pulseTopologyEnabled = true,
  developerMode,
  savingDesktop,
  applyDesktopPatch,
  onSelectTheme,
  onTogglePulseTopology,
  onNotify,
}) => {
  const { localePreference, resolvedLocale, t } = useI18n();
  const ap = t.appearanceTab;
  const sysLocale = resolveSystemLocale();
  const sysLabel =
    resolvedLocale === 'zh-CN'
      ? sysLocale === 'zh-CN'
        ? '简体中文'
        : 'English'
      : sysLocale === 'zh-CN'
        ? 'Simplified Chinese'
        : 'English';
  const resolvedLabel = t.meta.nativeName;
  const localeOptions: Array<{ id: LocalePreference; label: string }> = [
    { id: 'system', label: ap.localeOptionSystem(sysLabel) },
    { id: 'zh-CN', label: ap.localeOptionZhCn },
    { id: 'en-US', label: ap.localeOptionEnUs },
  ];

  return (
    <div className="settings-stack" data-testid="settings-appearance-tab">
      <div className="settings-section-box">
        <div className="token-inspector-title">{ap.localeSectionTitle}</div>
        <div className="setting-toggle-row">
          <div className="setting-toggle-copy">
            <div className="setting-toggle-title">
              {ap.localeTitle}
              <span className="theme-active-pill">{ap.localeActivePill(resolvedLabel)}</span>
            </div>
            <div className="setting-toggle-desc">{ap.localeDescription}</div>
          </div>
          <div className="preset-row preset-row-nowrap" role="group" aria-label={ap.localeTitle}>
            {localeOptions.map((opt) => (
              <button
                key={opt.id}
                type="button"
                data-testid={`locale-option-${opt.id}`}
                aria-pressed={localePreference === opt.id}
                className={`chip-btn ${localePreference === opt.id ? 'chip-btn-active' : ''}`}
                disabled={savingDesktop}
                onClick={() => void applyDesktopPatch({ locale: opt.id })}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="settings-section-box">
        <div className="token-inspector-title">{ap.themeSectionTitle}</div>
        <div className="theme-grid">
          {THEME_LIST.map((theme) => {
            const isSelected = theme.id === activeTheme.id;
            const localizedTheme = t.themes[theme.id];
            return (
              <button
                key={theme.id}
                type="button"
                className={`theme-option ${isSelected ? 'selected' : ''}`}
                onClick={() => onSelectTheme(theme.id)}
              >
                <div
                  className="theme-preview-box"
                  style={{
                    background: theme.colors.canvasBg,
                    borderColor: theme.colors.borderStrong,
                  }}
                >
                  <div
                    className="theme-preview-card"
                    style={{
                      background: theme.colors.surface,
                      borderColor: theme.colors.border,
                    }}
                  >
                    <span
                      className="theme-preview-bar"
                      style={{ background: theme.colors.accent }}
                    />
                    <span
                      className="theme-preview-line"
                      style={{ background: theme.colors.textPrimary }}
                    />
                    <span
                      className="theme-preview-line short"
                      style={{ background: theme.colors.textMuted }}
                    />
                  </div>
                </div>
                <div className="theme-option-meta">
                  <div className="theme-option-title">
                    <span>{theme.name}</span>
                    {isSelected && <span className="theme-active-pill">{ap.themeCurrentPill}</span>}
                  </div>
                  <div className="theme-option-desc">{localizedTheme.description}</div>
                  <div className="swatch-row">
                    {[
                      theme.colors.surface,
                      theme.colors.accent,
                      theme.colors.success,
                      theme.colors.warning,
                      theme.colors.danger,
                    ].map((c, idx) => (
                      <span key={idx} className="swatch-dot" style={{ background: c }} />
                    ))}
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      </div>

      <div className="settings-section-box">
        <div className="token-inspector-title">{ap.visualsSectionTitle}</div>
        <label className="setting-toggle-row">
          <div className="setting-toggle-copy">
            <div className="setting-toggle-title">
              {ap.pulseTopologyTitle}
              <InfoTip text={ap.pulseTopologyTip} />
              {pulseTopologyEnabled && (
                <span className="theme-active-pill">{ap.pulseTopologyPill}</span>
              )}
            </div>
            <div className="setting-toggle-desc">{ap.pulseTopologyDesc}</div>
          </div>
          <input
            type="checkbox"
            className="setting-switch"
            aria-label={ap.pulseTopologyAria}
            checked={pulseTopologyEnabled}
            onChange={(e) => onTogglePulseTopology?.(e.target.checked)}
          />
        </label>
      </div>

      <StorageSection developerMode={developerMode} onNotify={onNotify} />
    </div>
  );
};
