import React from 'react';
import { globalHtmlSandboxPool } from '../../canvas-runtime/HtmlSandboxPool';
import type { LocalePreference } from '../../generated/protocol';
import { resolveSystemLocale, useI18n } from '../../i18n';
import { useDeveloperMode } from '../../theme/developerMode';
import { THEME_LIST } from '../../theme/tokens';
import { InfoTip } from '../ui/InfoTip';
import type { SettingsTabContext } from './types';

export const AppearanceTab: React.FC<SettingsTabContext> = ({
  activeTheme,
  desktopSettings,
  pulseTopologyEnabled = true,
  developerMode,
  savingDesktop,
  applyDesktopPatch,
  onSelectTheme,
  onTogglePulseTopology,
  onToggleDeveloperMode,
}) => {
  const { localePreference, resolvedLocale, t } = useI18n();
  const ap = t.appearanceTab;
  const isDevMode = useDeveloperMode(developerMode);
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
    <div className="settings-stack">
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
        <div className="token-inspector-title">{ap.floatingSectionTitle}</div>

        <label className="setting-toggle-row">
          <div className="setting-toggle-copy">
            <div className="setting-toggle-title">
              {ap.alwaysOnTopTitle}
              {desktopSettings.alwaysOnTop && (
                <span className="theme-active-pill">{ap.alwaysOnTopPill}</span>
              )}
            </div>
            <div className="setting-toggle-desc">{ap.alwaysOnTopDesc}</div>
          </div>
          <input
            type="checkbox"
            className="setting-switch"
            checked={desktopSettings.alwaysOnTop}
            disabled={savingDesktop}
            onChange={(e) => void applyDesktopPatch({ alwaysOnTop: e.target.checked })}
          />
        </label>

        <label className="setting-toggle-row">
          <div className="setting-toggle-copy">
            <div className="setting-toggle-title">
              {ap.framelessGlassTitle}
              <InfoTip text={ap.framelessGlassTip} />
              {desktopSettings.framelessGlass && (
                <span className="theme-active-pill">{ap.framelessGlassPill}</span>
              )}
            </div>
            <div className="setting-toggle-desc">{ap.framelessGlassDesc}</div>
          </div>
          <input
            type="checkbox"
            className="setting-switch"
            checked={desktopSettings.framelessGlass}
            disabled={savingDesktop}
            onChange={(e) => void applyDesktopPatch({ framelessGlass: e.target.checked })}
          />
        </label>

        <label className="setting-toggle-row">
          <div className="setting-toggle-copy">
            <div className="setting-toggle-title">{ap.closeToTrayTitle}</div>
            <div className="setting-toggle-desc">{ap.closeToTrayDesc}</div>
          </div>
          <input
            type="checkbox"
            className="setting-switch"
            checked={desktopSettings.closeToTray}
            disabled={savingDesktop}
            onChange={(e) => void applyDesktopPatch({ closeToTray: e.target.checked })}
          />
        </label>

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

        <label className="setting-toggle-row">
          <div className="setting-toggle-copy">
            <div className="setting-toggle-title">
              {ap.developerModeTitle}
              <InfoTip text={ap.developerModeTooltip} />
              {isDevMode && <span className="theme-active-pill">{ap.developerModePill}</span>}
            </div>
            <div className="setting-toggle-desc">{ap.developerModeDesc}</div>
          </div>
          <input
            type="checkbox"
            className="setting-switch"
            data-testid="developer-mode-toggle"
            aria-label={ap.developerModeTitle}
            checked={isDevMode}
            onChange={(e) => onToggleDeveloperMode?.(e.target.checked)}
          />
        </label>

        {isDevMode && (
          <div className="setting-toggle-row" data-testid="dev-sandbox-pool-setting">
            <div className="setting-toggle-copy">
              <div className="setting-toggle-title">
                {ap.htmlSandboxLimitTitle}
                <span className="theme-active-pill">
                  {ap.htmlSandboxActiveCount(
                    globalHtmlSandboxPool.activeCount(),
                    desktopSettings.maxActiveHtmlSandboxes,
                  )}
                </span>
              </div>
              <div className="setting-toggle-desc">{ap.htmlSandboxLimitDesc}</div>
            </div>
            <div className="preset-row preset-row-nowrap">
              {[2, 4, 6, 8].map((limit) => (
                <button
                  key={limit}
                  type="button"
                  className={`chip-btn ${
                    desktopSettings.maxActiveHtmlSandboxes === limit ? 'chip-btn-active' : ''
                  }`}
                  disabled={savingDesktop}
                  onClick={() => void applyDesktopPatch({ maxActiveHtmlSandboxes: limit })}
                >
                  {limit}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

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
                  <span className="theme-preview-bar" style={{ background: theme.colors.accent }} />
                  <span className="theme-preview-line" style={{ background: theme.colors.textPrimary }} />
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

      {isDevMode && (
        <div className="token-inspector" data-testid="dev-token-inspector">
          <div className="token-inspector-title">
            {ap.tokensInspectorTitle(activeTheme.name)} · {ap.tokensInspectorSuffix}
          </div>
          <div className="token-chip-grid">
            <span>
              --ph-accent: <code>{activeTheme.colors.accent}</code>
            </span>
            <span>
              --ph-surface: <code>{activeTheme.colors.surface}</code>
            </span>
            <span>
              --ph-space-md: <code>{activeTheme.spacing.md}px</code>
            </span>
            <span>
              --ph-radius-md: <code>{activeTheme.radii.md}px</code>
            </span>
            <span>
              --ph-font-mono: <code>{activeTheme.typography.fontMono.split(',')[0]}</code>
            </span>
          </div>
        </div>
      )}
    </div>
  );
};
