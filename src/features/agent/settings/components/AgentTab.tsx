import React, { useState } from 'react';
import type { DefaultAcpPermissionMode } from '@contracts';
import { getRuntimeMode } from '@platform/runtime';
import { useI18n } from '@shared/i18n';
import {
  DEFAULT_MAX_CONCURRENT_ACP_SESSIONS,
  normalizeDefaultAcpPermissionMode,
  normalizeMaxConcurrentAcpSessions,
} from '@shared/config/desktopSettings';
import { useDeveloperMode } from '@shared/lib/developerMode';
import './agent-default-cwd.css';
import { CollapsibleDetails, InfoTip } from '@shared/ui/InfoTip';
import { CanvasObserverSection } from './CanvasObserverSection';
import { clearDefaultCwd, pickAndApplyDefaultCwd } from './defaultCwdPicker';
import {
  copyMcpConfigToClipboard,
  type SettingsTabContext,
} from '@shared/ui/settings-kit';

const DEFAULT_ACP_PERMISSION_OPTIONS: readonly DefaultAcpPermissionMode[] = [
  'ask',
  'auto_allow',
  'plan',
];

export const AgentTab: React.FC<SettingsTabContext> = ({
  runtime,
  desktopSettings,
  agents,
  agentPref,
  savingDesktop,
  onUpdateDesktopSettings,
  developerMode,
  onChangeAgentPref,
  onDisconnectAgent,
  onPickDirectory,
  onRecordRecentCwd,
  onNotify,
}) => {
  const { t } = useI18n();
  const ag = t.agentTab;
  const isDevMode = useDeveloperMode(developerMode);
  const [pickingDir, setPickingDir] = useState(false);
  const tauriAvailable = getRuntimeMode() === 'tauri';
  const canPickNativeDir = tauriAvailable && Boolean(onPickDirectory);
  const currentMaxConcurrent = normalizeMaxConcurrentAcpSessions(
    desktopSettings.maxConcurrentAcpSessions ?? DEFAULT_MAX_CONCURRENT_ACP_SESSIONS,
  );
  const currentDefaultPermission = normalizeDefaultAcpPermissionMode(
    desktopSettings.defaultAcpPermissionMode,
  );
  const autoDeliverEnabled = Boolean(desktopSettings.autoDeliverCanvasArtifacts);
  const autoResumeEnabled = desktopSettings.autoResumeAcpSessionsOnRestart ?? true;

  const handlePickDefaultCwd = async () => {
    if (pickingDir) return;
    if (!tauriAvailable) {
      onNotify(t.toasts.acpBrowsePreviewUnsupported);
      return;
    }
    if (!onPickDirectory) return;
    setPickingDir(true);
    try {
      await pickAndApplyDefaultCwd({
        currentCwd: desktopSettings.defaultCwd,
        onPickDirectory,
        onUpdateDesktopSettings,
        onRecordRecentCwd,
        onNotify,
        tauriRuntime: tauriAvailable,
      });
    } finally {
      setPickingDir(false);
    }
  };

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

      <div className="settings-section-box">
        <div
          className="token-inspector-title"
          style={{ display: 'flex', alignItems: 'center', gap: 6 }}
        >
          <span>
            {isDevMode
              ? t.aiActions.agentDefaultCwdDevTitle
              : t.aiActions.agentDefaultCwdTitle}
          </span>
          <InfoTip
            text={
              isDevMode
                ? t.aiActions.agentDefaultCwdDevTip
                : t.aiActions.agentDefaultCwdTip
            }
          />
        </div>
        <div className="input-row agent-cwd-input-row">
          <input
            data-testid="agent-default-cwd-input"
            aria-label={t.aiActions.agentDefaultCwdAria}
            value={desktopSettings.defaultCwd ?? ''}
            onChange={(e) =>
              void onUpdateDesktopSettings((prev) => ({
                ...prev,
                defaultCwd: e.target.value,
              }))
            }
            placeholder={t.aiActions.agentDefaultCwdPlaceholder}
          />
          <button
            type="button"
            data-testid="agent-default-cwd-pick-btn"
            className="ghost-btn agent-cwd-action-btn"
            title={
              tauriAvailable
                ? t.aiActions.agentDefaultCwdPickTitle
                : t.toasts.acpBrowsePreviewUnsupported
            }
            disabled={pickingDir || !canPickNativeDir}
            onClick={() => void handlePickDefaultCwd()}
          >
            {pickingDir
              ? t.aiActions.agentDefaultCwdPickingBtn
              : t.aiActions.agentDefaultCwdPickBtn}
          </button>
          {Boolean(desktopSettings.defaultCwd?.trim()) && (
            <button
              type="button"
              data-testid="agent-default-cwd-clear-btn"
              className="ghost-btn agent-cwd-action-btn"
              onClick={() => void clearDefaultCwd(onUpdateDesktopSettings)}
            >
              {t.aiActions.clearBtn}
            </button>
          )}
        </div>
        {!tauriAvailable && (
          <div className="agent-cwd-preview-hint" data-testid="agent-default-cwd-preview-hint">
            {t.aiActions.agentDefaultCwdPreviewHint}
          </div>
        )}
      </div>

      <div className="settings-section-box" data-testid="default-acp-permission-setting">
        <div
          className="token-inspector-title"
          style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}
        >
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <span>{isDevMode ? ag.defaultPermissionTitleDev : ag.defaultPermissionTitle}</span>
            <InfoTip text={isDevMode ? ag.defaultPermissionDevTip : ag.defaultPermissionTip} />
          </span>
          <span className="theme-active-pill" data-testid="default-acp-permission-pill">
            {ag.defaultPermissionOptions[currentDefaultPermission].label}
          </span>
        </div>
        <div className="setting-toggle-desc">{ag.defaultPermissionDesc}</div>
        <div
          className="acp-default-perm-grid"
          role="radiogroup"
          aria-label={ag.defaultPermissionAria}
          data-testid="default-acp-permission-radiogroup"
        >
          {DEFAULT_ACP_PERMISSION_OPTIONS.map((mode) => {
            const opt = ag.defaultPermissionOptions[mode];
            const isSelected = currentDefaultPermission === mode;
            return (
              <button
                key={mode}
                type="button"
                role="radio"
                aria-checked={isSelected}
                title={opt.title}
                data-testid={`default-acp-permission-option-${mode}`}
                data-permission-mode={mode}
                data-active={isSelected ? 'true' : 'false'}
                className={`acp-default-perm-card mode-${mode} ${isSelected ? 'is-active' : ''}`}
                onClick={() => {
                  if (!isSelected) {
                    void onUpdateDesktopSettings((prev) => ({
                      ...prev,
                      defaultAcpPermissionMode: mode,
                    }));
                  }
                }}
              >
                <span className="acp-default-perm-card-label">{opt.label}</span>
                <span className="acp-default-perm-card-desc">{opt.desc}</span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="settings-section-box" data-testid="auto-deliver-artifacts-setting">
        <label className="setting-toggle-row" style={{ marginTop: 0 }}>
          <div className="setting-toggle-copy">
            <div className="setting-toggle-title">
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                <span>{isDevMode ? ag.autoDeliverTitleDev : ag.autoDeliverTitle}</span>
                <InfoTip text={isDevMode ? ag.autoDeliverDevTip : ag.autoDeliverTip} />
                <span className="theme-active-pill" data-testid="auto-deliver-artifacts-pill">
                  {autoDeliverEnabled ? ag.autoDeliverOnPill : ag.autoDeliverOffPill}
                </span>
              </span>
            </div>
            <div className="setting-toggle-desc">{ag.autoDeliverDesc}</div>
          </div>
          <input
            type="checkbox"
            className="setting-switch"
            data-testid="auto-deliver-artifacts-toggle"
            aria-label={ag.autoDeliverAria}
            checked={autoDeliverEnabled}
            disabled={savingDesktop}
            onChange={(e) => {
              const checked = e.target.checked;
              void onUpdateDesktopSettings((prev) => ({
                ...prev,
                autoDeliverCanvasArtifacts: checked,
              }));
            }}
          />
        </label>
      </div>

      <CanvasObserverSection
        desktopSettings={desktopSettings}
        agents={agents}
        agentPref={agentPref}
        savingDesktop={savingDesktop}
        isDevMode={isDevMode}
        onUpdateDesktopSettings={onUpdateDesktopSettings}
        onNotify={onNotify}
      />

      <div className="settings-section-box" data-testid="max-concurrent-acp-sessions-setting">
        <div
          className="token-inspector-title"
          style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}
        >
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <span>{isDevMode ? ag.concurrencyTitleDev : ag.concurrencyTitle}</span>
            <InfoTip text={isDevMode ? ag.concurrencyDevTip : ag.concurrencyTip} />
          </span>
          <span className="theme-active-pill" data-testid="max-concurrent-acp-pill">
            {ag.concurrencyPill(currentMaxConcurrent)}
          </span>
        </div>
        <div className="setting-toggle-desc">{ag.concurrencyDesc}</div>
        <div
          className="input-row"
          style={{
            marginTop: 8,
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 8,
          }}
        >
          <div className="preset-row preset-row-nowrap">
            {[1, 2, 4, 6, 8].map((limit) => (
              <button
                key={limit}
                type="button"
                className={`chip-btn ${currentMaxConcurrent === limit ? 'chip-btn-active' : ''}`}
                data-testid={`max-concurrent-acp-chip-${limit}`}
                onClick={() =>
                  void onUpdateDesktopSettings((prev) => ({
                    ...prev,
                    maxConcurrentAcpSessions: limit,
                  }))
                }
              >
                {limit}
              </button>
            ))}
          </div>
          <input
            type="number"
            min={1}
            max={32}
            step={1}
            data-testid="max-concurrent-acp-input"
            aria-label={ag.concurrencyInputAria}
            value={currentMaxConcurrent}
            onChange={(e) => {
              const raw = Number(e.target.value);
              if (!Number.isFinite(raw)) return;
              void onUpdateDesktopSettings((prev) => ({
                ...prev,
                maxConcurrentAcpSessions: normalizeMaxConcurrentAcpSessions(raw),
              }));
            }}
            style={{ width: 72, flex: '0 0 auto' }}
          />
        </div>
      </div>

      <div className="settings-section-box" data-testid="auto-resume-acp-setting">
        <label className="setting-toggle-row" style={{ marginTop: 0 }}>
          <div className="setting-toggle-copy">
            <div className="setting-toggle-title">
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <span>{isDevMode ? ag.autoResumeTitleDev : ag.autoResumeTitle}</span>
                <InfoTip text={isDevMode ? ag.autoResumeDevTip : ag.autoResumeTip} />
                <span className="theme-active-pill" data-testid="auto-resume-acp-pill">
                  {autoResumeEnabled ? ag.autoResumeOnPill : ag.autoResumeOffPill}
                </span>
              </span>
            </div>
            <div className="setting-toggle-desc">{ag.autoResumeDesc}</div>
          </div>
          <input
            type="checkbox"
            className="setting-switch"
            data-testid="auto-resume-acp-toggle"
            aria-label={ag.autoResumeAria}
            checked={autoResumeEnabled}
            disabled={savingDesktop}
            onChange={(e) => {
              const checked = e.target.checked;
              void onUpdateDesktopSettings((prev) => ({
                ...prev,
                autoResumeAcpSessionsOnRestart: checked,
              }));
            }}
          />
        </label>
      </div>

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
