import React from 'react';
import { globalHtmlSandboxPool } from '../../../canvas-runtime/HtmlSandboxPool'; // TODO(#378)
import { useI18n } from '@shared/i18n';
import { useDeveloperMode } from '@shared/lib/developerMode';
import { CollapsibleDetails, InfoTip } from '@shared/ui/InfoTip';
import { copyMcpConfigToClipboard, type SettingsTabContext } from './types';

export const DebugTab: React.FC<SettingsTabContext> = ({
  runtime,
  activeTheme,
  desktopSettings,
  developerMode,
  savingDesktop,
  applyDesktopPatch,
  onToggleDeveloperMode,
  onSimulatePush,
  onNotify,
}) => {
  const { t } = useI18n();
  const db = t.debugTab;
  const ap = t.appearanceTab;
  const isDevMode = useDeveloperMode(developerMode);

  const copyPushUrl = async () => {
    if (!runtime) return;
    await navigator.clipboard.writeText(`${runtime.baseUrl}/api/v1/push/system.pulse`);
    onNotify(db.copiedPushUrlToast);
  };

  return (
    <div className="settings-stack" data-testid="settings-debug-tab">
      <div className="settings-section-box" data-testid="debug-developer-section">
        <div className="token-inspector-title">{db.devSectionTitle}</div>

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
                    desktopSettings.maxActiveHtmlSandboxes ?? 5,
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

      <div className="settings-section-box">
        <div className="setting-row-between">
          <div className="token-inspector-title">{db.sectionTitle}</div>
          <span className={`hotkey-status-pill ${runtime ? 'ok' : 'muted'}`}>
            {runtime ? db.statusConnected : db.statusPreview}
          </span>
        </div>

        <p className="modal-hint" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <span>{runtime ? db.statusDescConnected : db.statusDescPreview}</span>
          <InfoTip text={db.statusTip} />
        </p>

        {runtime && (
          <CollapsibleDetails summary={db.endpointsDetailsSummary} defaultOpen={isDevMode}>
            <div className="debug-endpoints" style={{ marginTop: 6 }}>
              <div>
                <span>{db.listenScopeLabel}</span>
                <code>127.0.0.1 + Bearer Token</code>
              </div>
              <div>
                <span>Push API: </span>
                <code>{runtime.baseUrl}/api/v1/push/:topic</code>
              </div>
              <div>
                <span>MCP Server: </span>
                <code>{runtime.mcpUrl}</code>
              </div>
            </div>
          </CollapsibleDetails>
        )}

        <div className="btn-row">
          <button
            type="button"
            data-testid="debug-simulate-push-btn"
            className="primary-btn"
            onClick={onSimulatePush}
          >
            {db.sendTestPushBtn}
          </button>
          {isDevMode && (
            <>
              <button
                type="button"
                className="ghost-btn"
                onClick={() => void copyPushUrl()}
                disabled={!runtime}
              >
                {db.copyPushUrlBtn}
              </button>
              <button
                type="button"
                className="ghost-btn"
                onClick={() => void copyMcpConfigToClipboard(runtime, onNotify)}
                disabled={!runtime}
              >
                {db.copyMcpBtn}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
