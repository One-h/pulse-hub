import React from 'react';
import { useI18n } from '../../i18n';
import { useDeveloperMode } from '../../theme/developerMode';
import { CollapsibleDetails, InfoTip } from '../ui/InfoTip';
import { copyMcpConfigToClipboard, type SettingsTabContext } from './types';

export const AgentTab: React.FC<SettingsTabContext> = ({
  runtime,
  agents,
  agentPref,
  developerMode,
  onChangeAgentPref,
  onDisconnectAgent,
  onNotify,
}) => {
  const { t } = useI18n();
  const ag = t.agentTab;
  const isDevMode = useDeveloperMode(developerMode);

  const customCommandSection = (
    <div className="settings-section-box">
      <div className="token-inspector-title">
        {isDevMode ? ag.customCmdTitleDev : ag.customCmdTitle}
      </div>
      <div className="input-row">
        <input
          value={agentPref.customCommand}
          onChange={(e) =>
            onChangeAgentPref({
              ...agentPref,
              selectedId: 'custom',
              customCommand: e.target.value,
            })
          }
          placeholder={ag.cmdPlaceholder}
        />
        <input
          value={agentPref.customArgs}
          onChange={(e) =>
            onChangeAgentPref({
              ...agentPref,
              selectedId: 'custom',
              customArgs: e.target.value,
            })
          }
          placeholder={ag.argsPlaceholder}
          style={{ maxWidth: 150 }}
        />
      </div>
    </div>
  );

  return (
    <div className="settings-stack">
      <p className="modal-hint" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        <span>
          {ag.introBeforeCode}
          <code>⌘K</code>
          {ag.introAfterCode}
        </span>
        <InfoTip text={ag.introTip} />
      </p>

      <div className="agent-option-list">
        {agents.map((a) => {
          const selected = agentPref.selectedId === a.id;
          return (
            <button
              key={a.id}
              type="button"
              className={`agent-option-row ${selected ? 'selected' : ''}`}
              disabled={!a.installed}
              onClick={() => onChangeAgentPref({ ...agentPref, selectedId: a.id })}
            >
              <div>
                <div className="agent-option-name">
                  <span className={`status-dot ${a.installed ? 'online' : 'offline'}`} />
                  <span>{a.label}</span>
                </div>
                {isDevMode && (
                  <div className="agent-option-cmd">
                    {a.command} {a.args.join(' ')}
                  </div>
                )}
              </div>
              <span className="theme-active-pill">
                {selected ? ag.selectedBadge : a.installed ? ag.installedBadge : ag.missingBadge}
              </span>
            </button>
          );
        })}
      </div>

      {isDevMode ? (
        <>
          {customCommandSection}
          <div className="btn-row">
            <button
              type="button"
              className="ghost-btn"
              onClick={() => void copyMcpConfigToClipboard(runtime, onNotify)}
              disabled={!runtime}
            >
              {ag.copyMcpDevBtn}
            </button>
            <button
              type="button"
              className="danger-btn"
              onClick={onDisconnectAgent}
              disabled={!runtime}
            >
              {ag.recycleDevBtn}
            </button>
          </div>
        </>
      ) : (
        <>
          <div className="btn-row">
            <button
              type="button"
              className="danger-btn"
              onClick={onDisconnectAgent}
              disabled={!runtime}
            >
              {ag.recycleBtn}
            </button>
          </div>
          <CollapsibleDetails summary={ag.advancedSummary}>
            <div className="settings-stack" style={{ marginTop: 8 }}>
              {customCommandSection}
              <div className="btn-row">
                <button
                  type="button"
                  className="ghost-btn"
                  onClick={() => void copyMcpConfigToClipboard(runtime, onNotify)}
                  disabled={!runtime}
                >
                  {ag.copyMcpBtn}
                </button>
              </div>
            </div>
          </CollapsibleDetails>
        </>
      )}
    </div>
  );
};
