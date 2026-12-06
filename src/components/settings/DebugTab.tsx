import React from 'react';
import { useI18n } from '../../i18n';
import { copyMcpConfigToClipboard, type SettingsTabContext } from './types';

export const DebugTab: React.FC<SettingsTabContext> = ({
  runtime,
  onSimulatePush,
  onNotify,
}) => {
  const { t } = useI18n();
  const db = t.debugTab;

  const copyPushUrl = async () => {
    if (!runtime) return;
    await navigator.clipboard.writeText(`${runtime.baseUrl}/api/v1/push/system.pulse`);
    onNotify(db.copiedPushUrlToast);
  };

  return (
    <div className="settings-stack">
      <div className="settings-section-box">
        <div className="token-inspector-title">{db.endpointsTitle}</div>
        {runtime ? (
          <div className="debug-endpoints">
            <div>
              <span>Push API: </span>
              <code>{runtime.baseUrl}/api/v1/push/:topic</code>
            </div>
            <div>
              <span>MCP Server: </span>
              <code>{runtime.mcpUrl}</code>
            </div>
          </div>
        ) : (
          <div className="schema-empty">{db.previewBanner}</div>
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
      </div>
    </div>
  );
};
