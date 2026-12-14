import React from 'react';
import { createInitialUpdateState } from '../hooks/useAppUpdater';
import { useI18n } from '@shared/i18n';
import './app-update.css';
import { useDeveloperMode } from '@shared/lib/developerMode';
import type { SettingsTabContext } from '@shared/ui/settings-kit';

function formatBytesShort(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  const mb = kb / 1024;
  return `${mb.toFixed(1)} MB`;
}

export const UpdatesTab: React.FC<SettingsTabContext> = ({
  runtime,
  desktopSettings,
  developerMode,
  appUpdateState,
  savingDesktop,
  applyDesktopPatch,
  onCheckAppUpdate,
  onOpenAppUpdateModal,
  onClearSkippedUpdateVersion,
}) => {
  const { t } = useI18n();
  const u = t.updater;
  const isDevMode = useDeveloperMode(developerMode);
  const state = appUpdateState ?? createInitialUpdateState();
  const hasActionableUpdate =
    state.status === 'available' ||
    state.status === 'downloading' ||
    state.status === 'ready_to_restart';

  const statusTone =
    state.status === 'ready_to_restart' || state.status === 'up_to_date'
      ? 'ok'
      : state.status === 'error'
        ? 'warn'
        : 'muted';

  const statusText = (() => {
    switch (state.status) {
      case 'checking':
        return u.settingsStatusChecking;
      case 'available':
        return u.settingsStatusAvailable(state.availableRelease?.version ?? '');
      case 'downloading':
        return u.settingsStatusDownloading(state.progress?.percent ?? null);
      case 'ready_to_restart':
        return u.settingsStatusReady;
      case 'up_to_date':
        return u.settingsStatusUpToDate;
      case 'error':
        return u.settingsStatusError;
      default:
        return runtime ? u.settingsStatusUpToDate : u.settingsStatusPreview;
    }
  })();

  const progressPercent = state.progress?.percent ?? null;
  const progressStats =
    state.progress && state.progress.totalBytes && progressPercent !== null
      ? u.downloadingProgressText(
          formatBytesShort(state.progress.downloadedBytes),
          formatBytesShort(state.progress.totalBytes),
          progressPercent,
        )
      : state.progress
        ? u.downloadingUnknownSize(formatBytesShort(state.progress.downloadedBytes))
        : '';

  return (
    <div className="settings-stack" data-testid="settings-updates-tab">
      <div className="settings-section-box settings-about-card" data-testid="settings-about-card">
        <div className="settings-about-brand">
          <div className="settings-about-mark" aria-hidden="true">
            ◈
          </div>
          <div className="settings-about-copy">
            <div className="settings-about-name-row">
              <span className="settings-about-name">Pulse Hub</span>
              <span className="app-update-version-chip">v{state.currentVersion}</span>
            </div>
            <div className="settings-about-tagline">{u.aboutTagline}</div>
          </div>
        </div>
        <span className={`hotkey-status-pill ${runtime ? 'ok' : 'muted'}`}>
          {runtime ? u.aboutRuntimeDesktop : u.aboutRuntimePreview}
        </span>
      </div>

      <div className="settings-section-box" data-testid="settings-updater-section">
        <div className="settings-updater-header">
          <div className="settings-updater-version-row">
            <div className="token-inspector-title" style={{ marginBottom: 0 }}>
              {u.settingsSectionTitle}
            </div>
            <span
              className="app-update-version-chip"
              data-testid="settings-updater-current-version"
            >
              {u.settingsCurrentVersion(state.currentVersion)}
            </span>
            <span
              className={`hotkey-status-pill ${statusTone}`}
              data-testid="settings-updater-status-pill"
            >
              {statusText}
            </span>
          </div>

          <button
            type="button"
            className={hasActionableUpdate ? 'primary-btn' : 'ghost-btn'}
            data-testid="settings-check-update-btn"
            disabled={state.status === 'checking'}
            onClick={() => {
              if (hasActionableUpdate && onOpenAppUpdateModal) {
                onOpenAppUpdateModal();
              } else {
                void onCheckAppUpdate?.();
              }
            }}
          >
            {hasActionableUpdate ? u.settingsViewUpdateBtn : u.settingsCheckBtn}
          </button>
        </div>

        {state.status === 'available' && state.availableRelease && (
          <div className="app-update-callout" data-testid="settings-updater-available-callout">
            <div className="app-update-callout-title">
              <span>{u.modalTitleAvailable}</span>
              <span className="app-update-version-chip">
                {u.versionTransition(state.currentVersion, state.availableRelease.version)}
              </span>
            </div>
            <div className="app-update-callout-body">
              {state.availableRelease.canInAppInstall
                ? u.notesFallback
                : u.manualDownloadNotice}
            </div>
          </div>
        )}

        {state.status === 'downloading' && (
          <div className="app-update-progress-card" data-testid="settings-updater-progress-card">
            <div className="app-update-progress-top">
              <span className="app-update-progress-label">{u.downloadingLabel}</span>
              {progressStats && (
                <span className="app-update-progress-stats">{progressStats}</span>
              )}
            </div>
            <div className="app-update-progress-track">
              <div
                className={`app-update-progress-fill ${
                  progressPercent === null ? 'is-indeterminate' : ''
                }`}
                style={
                  progressPercent !== null
                    ? { width: `${Math.max(0, Math.min(100, progressPercent))}%` }
                    : undefined
                }
              />
            </div>
            <div className="app-update-progress-hint">{u.downloadingHint}</div>
          </div>
        )}

        {state.status === 'ready_to_restart' && (
          <div
            className="app-update-callout tone-success"
            data-testid="settings-updater-ready-callout"
          >
            <div className="app-update-callout-title">{u.readyBannerTitle}</div>
            <div className="app-update-callout-body">{u.readyBannerDesc}</div>
          </div>
        )}

        <label className="setting-toggle-row">
          <div className="setting-toggle-copy">
            <div className="setting-toggle-title">{u.settingsStartupToggleTitle}</div>
            <div className="setting-toggle-desc">{u.settingsStartupToggleDesc}</div>
          </div>
          <input
            type="checkbox"
            className="setting-switch"
            data-testid="settings-check-updates-toggle"
            aria-label={u.settingsStartupToggleTitle}
            checked={desktopSettings.checkUpdatesOnStartup}
            disabled={savingDesktop}
            onChange={(e) =>
              void applyDesktopPatch({ checkUpdatesOnStartup: e.target.checked })
            }
          />
        </label>

        {desktopSettings.skippedUpdateVersion && (
          <div className="settings-updater-skipped-row" data-testid="settings-updater-skipped-row">
            <span>{u.settingsSkippedNote(desktopSettings.skippedUpdateVersion)}</span>
            {onClearSkippedUpdateVersion && (
              <button
                type="button"
                className="ghost-btn"
                data-testid="settings-clear-skipped-update-btn"
                onClick={() => void onClearSkippedUpdateVersion()}
              >
                {u.settingsClearSkipBtn}
              </button>
            )}
          </div>
        )}

        {!runtime && (
          <p className="modal-hint" data-testid="settings-updater-preview-hint">
            {u.settingsPreviewHint}
          </p>
        )}

        {isDevMode && (
          <div className="app-update-dev-meta" data-testid="settings-updater-dev-meta">
            <div>
              {u.devEndpointLabel}: <code>{state.endpoint}</code>
            </div>
            <div>
              {u.devSignatureStatusLabel}:{' '}
              <code>
                {state.updaterConfigured ? u.devSignatureConfigured : u.devSignatureFallback}
              </code>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
