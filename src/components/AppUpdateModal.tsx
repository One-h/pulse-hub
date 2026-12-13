import React, { useEffect, useId, useRef, useState } from 'react';
import type { AppUpdateState } from '@contracts';
import {
  DEFAULT_GITHUB_RELEASES_URL,
  formatByteSize,
  formatReleasePubDate,
  type ActiveAcpSessionsSummary,
} from '../hooks/useAppUpdater';
import { useI18n } from '@shared/i18n';
import { useDeveloperMode } from '@shared/lib/developerMode';
import { formatErrorFeedback } from '@shared/lib/errorFeedback';
import { SafeMarkdownView } from '@shared/ui/MarkdownContent';
import '../styles/app-update.css';

export interface AppUpdateModalProps {
  open: boolean;
  state: AppUpdateState;
  activeAcpSummary: ActiveAcpSessionsSummary;
  restarting?: boolean;
  developerMode?: boolean;
  onCheckAgain: () => Promise<unknown> | void;
  onUpdateNow: () => Promise<void> | void;
  onRestartNow: () => Promise<void> | void;
  onRemindLater: () => void;
  onSkipVersion: (version: string) => Promise<void> | void;
  onOpenReleasePage: (url?: string | null) => void;
  onClose: () => void;
}

export const AppUpdateModal: React.FC<AppUpdateModalProps> = ({
  open,
  state,
  activeAcpSummary,
  restarting = false,
  developerMode,
  onCheckAgain,
  onUpdateNow,
  onRestartNow,
  onRemindLater,
  onSkipVersion,
  onOpenReleasePage,
  onClose,
}) => {
  const { resolvedLocale, t } = useI18n();
  const u = t.updater;
  const isDevMode = useDeveloperMode(developerMode);
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const [confirmingActiveRestart, setConfirmingActiveRestart] = useState(false);
  const [copiedDetails, setCopiedDetails] = useState(false);

  useEffect(() => {
    if (!open) {
      setConfirmingActiveRestart(false);
      setCopiedDetails(false);
      return;
    }
    if (typeof document !== 'undefined') {
      dialogRef.current?.focus({ preventScroll: true });
    }
  }, [open, state.status]);

  useEffect(() => {
    if (!open || typeof window === 'undefined') return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !restarting) {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose, open, restarting]);

  if (!open) return null;

  const release = state.availableRelease ?? null;
  const releaseUrl = release?.releaseUrl || DEFAULT_GITHUB_RELEASES_URL;
  const pubDateLabel = formatReleasePubDate(release?.pubDate, resolvedLocale);
  const hasActiveSessions = activeAcpSummary.count > 0;

  const modalTitle = (() => {
    switch (state.status) {
      case 'available':
        return u.modalTitleAvailable;
      case 'downloading':
        return u.modalTitleDownloading;
      case 'ready_to_restart':
        return u.modalTitleReady;
      case 'up_to_date':
        return u.modalTitleUpToDate;
      case 'checking':
        return u.modalTitleChecking;
      case 'error':
        return u.modalTitleError;
      default:
        return u.settingsSectionTitle;
    }
  })();

  const iconTone =
    state.status === 'ready_to_restart' || state.status === 'up_to_date'
      ? 'tone-success'
      : state.status === 'error'
        ? 'tone-danger'
        : '';

  const iconGlyph =
    state.status === 'ready_to_restart' || state.status === 'up_to_date'
      ? '✓'
      : state.status === 'error'
        ? '!'
        : '↑';

  const progress = state.progress ?? null;
  const progressPercent =
    progress?.percent !== undefined && progress?.percent !== null
      ? Math.min(100, Math.max(0, progress.percent))
      : null;

  const errorFeedback =
    state.status === 'error'
      ? formatErrorFeedback(
          release ? u.errorDownloadSummary : u.errorCheckSummary,
          state.error ?? undefined,
          u.errorFallbackSuggestion,
          resolvedLocale,
        )
      : null;

  const handleCopyError = async () => {
    if (!errorFeedback?.technicalDetails || !navigator.clipboard?.writeText) return;
    try {
      await navigator.clipboard.writeText(errorFeedback.technicalDetails);
      setCopiedDetails(true);
      window.setTimeout(() => setCopiedDetails(false), 1800);
    } catch {
      // Ignore clipboard failures in restricted webviews
    }
  };

  const handlePrimaryRestartClick = () => {
    if (hasActiveSessions && !confirmingActiveRestart) {
      setConfirmingActiveRestart(true);
      return;
    }
    void onRestartNow();
  };

  return (
    <div
      className="modal-backdrop app-update-backdrop"
      data-testid="app-update-modal-backdrop"
      role="presentation"
      onMouseDown={(e) => {
        if (!restarting && e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        className="modal-card app-update-modal"
        data-testid="app-update-modal"
        data-update-status={state.status}
        data-can-in-app-install={release ? String(release.canInAppInstall) : undefined}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="app-update-header">
          <div className="app-update-title-group">
            <span className={`app-update-badge-icon ${iconTone}`} aria-hidden="true">
              {iconGlyph}
            </span>
            <div>
              <h3 id={titleId} className="app-update-title" data-testid="app-update-modal-title">
                {modalTitle}
              </h3>
              <div className="app-update-meta-row">
                <span className="app-update-version-chip" data-testid="app-update-version-chip">
                  {release
                    ? u.versionTransition(state.currentVersion, release.version)
                    : u.currentVersionLabel(state.currentVersion)}
                </span>
                {pubDateLabel && <span>{u.publishedAtLabel(pubDateLabel)}</span>}
              </div>
            </div>
          </div>
          <button
            type="button"
            className="icon-btn"
            data-testid="app-update-modal-close"
            aria-label={u.modalCloseAria}
            disabled={restarting}
            onClick={onClose}
          >
            ✕
          </button>
        </div>

        <div className="app-update-body">
          {state.status === 'checking' && (
            <div className="app-update-callout" data-testid="app-update-checking-box">
              <div className="app-update-callout-body">{u.checkingMessage}</div>
            </div>
          )}

          {state.status === 'up_to_date' && (
            <div className="app-update-callout tone-success" data-testid="app-update-uptodate-box">
              <div className="app-update-callout-body">
                {u.upToDateMessage(state.currentVersion)}
              </div>
            </div>
          )}

          {state.status === 'downloading' && (
            <div className="app-update-progress-card" data-testid="app-update-progress-card">
              <div className="app-update-progress-top">
                <span className="app-update-progress-label">{u.downloadingLabel}</span>
                <span className="app-update-progress-stats" data-testid="app-update-progress-stats">
                  {progress && progress.totalBytes && progressPercent !== null
                    ? u.downloadingProgressText(
                        formatByteSize(progress.downloadedBytes),
                        formatByteSize(progress.totalBytes),
                        progressPercent,
                      )
                    : u.downloadingUnknownSize(formatByteSize(progress?.downloadedBytes ?? 0))}
                </span>
              </div>
              <div
                className="app-update-progress-track"
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={progressPercent !== null ? Math.round(progressPercent) : undefined}
              >
                <div
                  className={`app-update-progress-fill ${
                    progressPercent === null ? 'is-indeterminate' : ''
                  }`}
                  style={progressPercent !== null ? { width: `${progressPercent}%` } : undefined}
                />
              </div>
              <div className="app-update-progress-hint">{u.downloadingHint}</div>
            </div>
          )}

          {state.status === 'ready_to_restart' && (
            <>
              <div className="app-update-callout tone-success" data-testid="app-update-ready-box">
                <div className="app-update-callout-title">
                  <span aria-hidden="true">✓</span>
                  <span>{u.readyBannerTitle}</span>
                </div>
                <div className="app-update-callout-body">{u.readyBannerDesc}</div>
              </div>

              {hasActiveSessions && (
                <div
                  className="app-update-callout tone-warning"
                  data-testid="update-active-acp-warning"
                  role="alert"
                >
                  <div className="app-update-callout-title">
                    <span aria-hidden="true">⚠</span>
                    <span>{u.activeSessionsWarningTitle}</span>
                  </div>
                  <div className="app-update-callout-body">
                    {u.activeSessionsWarningBody(activeAcpSummary.count)}
                  </div>
                  {activeAcpSummary.titles.length > 0 && (
                    <div className="app-update-session-chips">
                      {activeAcpSummary.titles.slice(0, 4).map((title, idx) => (
                        <span key={`${title}-${idx}`} className="app-update-session-chip">
                          {title}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {hasActiveSessions && confirmingActiveRestart && (
                <div
                  className="app-update-confirm-box"
                  data-testid="update-restart-confirm-box"
                  role="alertdialog"
                >
                  <div className="app-update-confirm-text">
                    {u.activeSessionsConfirmPrompt(activeAcpSummary.count)}
                  </div>
                </div>
              )}
            </>
          )}

          {state.status === 'available' && release && !release.canInAppInstall && (
            <div className="app-update-callout tone-warning" data-testid="app-update-manual-notice">
              <div className="app-update-callout-body">{u.manualDownloadNotice}</div>
            </div>
          )}

          {state.status === 'error' && errorFeedback && (
            <div className="app-update-callout tone-danger" data-testid="app-update-error-box">
              <div className="app-update-callout-title">{errorFeedback.summary}</div>
              <div className="app-update-callout-body">{errorFeedback.suggestion}</div>
              {errorFeedback.technicalDetails && (
                <details className="app-update-details" open={isDevMode}>
                  <summary>{u.technicalDetailsSummary}</summary>
                  <pre className="app-update-details-pre" data-testid="app-update-error-details">
                    {errorFeedback.technicalDetails}
                  </pre>
                  <div className="app-update-details-actions">
                    <button
                      type="button"
                      className="ghost-btn"
                      onClick={() => void handleCopyError()}
                    >
                      {copiedDetails ? u.copiedDetailsBtn : u.copyDetailsBtn}
                    </button>
                  </div>
                </details>
              )}
            </div>
          )}

          {release && (
            <div className="app-update-notes-box" data-testid="app-update-release-notes">
              <div className="app-update-notes-heading">{u.notesSectionTitle}</div>
              <SafeMarkdownView
                content={release.notes.trim() || u.notesFallback}
                variant="acp"
                className="app-update-notes-markdown"
              />
            </div>
          )}

          {isDevMode && (
            <div className="app-update-dev-meta" data-testid="app-update-dev-meta">
              <div>
                {u.devEndpointLabel}: <code>{state.endpoint}</code>
              </div>
              <div>
                {u.devSignatureStatusLabel}:{' '}
                <code>
                  {state.updaterConfigured
                    ? release && !release.canInAppInstall
                      ? u.devSignatureReleaseFallback
                      : u.devSignatureConfigured
                    : u.devSignatureFallback}
                </code>
              </div>
            </div>
          )}
        </div>

        <div className="app-update-footer">
          <div className="app-update-footer-left">
            {state.status === 'available' && release && (
              <>
                <button
                  type="button"
                  className="ghost-btn"
                  data-testid="app-update-skip-btn"
                  onClick={() => void onSkipVersion(release.version)}
                >
                  {u.skipVersionBtn}
                </button>
                {release.canInAppInstall && (
                  <button
                    type="button"
                    className="app-update-link-btn"
                    data-testid="app-update-github-link"
                    onClick={() => onOpenReleasePage(releaseUrl)}
                  >
                    {u.downloadOnGithubBtn}
                  </button>
                )}
              </>
            )}

            {state.status === 'error' && (
              <button
                type="button"
                className="app-update-link-btn"
                data-testid="app-update-github-link"
                onClick={() => onOpenReleasePage(releaseUrl)}
              >
                {u.downloadOnGithubBtn}
              </button>
            )}
          </div>

          <div className="app-update-footer-right">
            {state.status === 'available' && release && (
              <>
                <button
                  type="button"
                  className="ghost-btn"
                  data-testid="app-update-remind-later-btn"
                  onClick={onRemindLater}
                >
                  {u.remindLaterBtn}
                </button>
                {release.canInAppInstall ? (
                  <button
                    type="button"
                    className="primary-btn"
                    data-testid="app-update-now-btn"
                    onClick={() => void onUpdateNow()}
                  >
                    {u.updateNowBtn}
                  </button>
                ) : (
                  <button
                    type="button"
                    className="primary-btn"
                    data-testid="app-update-manual-download-btn"
                    onClick={() => onOpenReleasePage(releaseUrl)}
                  >
                    {u.downloadOnGithubBtn}
                  </button>
                )}
              </>
            )}

            {state.status === 'downloading' && (
              <button
                type="button"
                className="ghost-btn"
                data-testid="app-update-hide-downloading-btn"
                onClick={onClose}
              >
                {u.hideWhileDownloadingBtn}
              </button>
            )}

            {state.status === 'ready_to_restart' && (
              <>
                <button
                  type="button"
                  className="ghost-btn"
                  data-testid="update-restart-later-btn"
                  disabled={restarting}
                  onClick={() => {
                    setConfirmingActiveRestart(false);
                    onClose();
                  }}
                >
                  {u.restartLaterBtn}
                </button>
                {hasActiveSessions && confirmingActiveRestart ? (
                  <button
                    type="button"
                    className="primary-btn"
                    data-testid="update-confirm-restart-btn"
                    disabled={restarting}
                    onClick={() => void onRestartNow()}
                  >
                    {u.confirmRestartBtn}
                  </button>
                ) : (
                  <button
                    type="button"
                    className="primary-btn"
                    data-testid="update-restart-now-btn"
                    disabled={restarting}
                    onClick={handlePrimaryRestartClick}
                  >
                    {u.restartNowBtn}
                  </button>
                )}
              </>
            )}

            {state.status === 'error' && (
              <>
                <button type="button" className="ghost-btn" onClick={onClose}>
                  {t.common.close}
                </button>
                <button
                  type="button"
                  className="primary-btn"
                  data-testid="app-update-retry-btn"
                  onClick={() => void onCheckAgain()}
                >
                  {u.retryCheckBtn}
                </button>
              </>
            )}

            {(state.status === 'up_to_date' || state.status === 'idle') && (
              <>
                <button type="button" className="ghost-btn" onClick={onClose}>
                  {t.common.close}
                </button>
                <button
                  type="button"
                  className="primary-btn"
                  data-testid="app-update-recheck-btn"
                  onClick={() => void onCheckAgain()}
                >
                  {u.recheckBtn}
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
