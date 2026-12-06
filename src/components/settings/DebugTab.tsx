import React from 'react';
import { useI18n } from '../../i18n';
import { useDeveloperMode } from '../../theme/developerMode';
import { CollapsibleDetails, InfoTip } from '../ui/InfoTip';
import { copyMcpConfigToClipboard, type SettingsTabContext } from './types';

export const DebugTab: React.FC<SettingsTabContext> = ({
  runtime,
  developerMode,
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
    <div className="settings-stack">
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

        <label className="setting-toggle-row">
          <div className="setting-toggle-copy">
            <div className="setting-toggle-title">
              {ap.developerModeTitle}
              {isDevMode && <span className="theme-active-pill">{ap.developerModePill}</span>}
            </div>
            <div className="setting-toggle-desc">{ap.developerModeDesc}</div>
          </div>
          <input
            type="checkbox"
            className="setting-switch"
            aria-label={db.developerModeToggleAria}
            checked={isDevMode}
            onChange={(e) => onToggleDeveloperMode?.(e.target.checked)}
          />
        </label>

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
      </div>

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
  );
};
