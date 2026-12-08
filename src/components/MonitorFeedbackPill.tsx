import React from 'react';
import {
  formatFeedbackLastTime,
  type MonitorFeedbackPillState,
} from '../canvas-runtime/monitorFeedback';
import type { AcpSessionCardRecord } from '../generated/protocol';
import { useI18n } from '../i18n';
import '../styles/monitor-feedback.css';

export interface MonitorFeedbackPillProps {
  widgetId: string;
  pill: MonitorFeedbackPillState;
  busy?: boolean;
  developerMode?: boolean;
  onToggleFeedback?: (widgetId: string, enabled: boolean) => void;
  onLocateSession?: (session: AcpSessionCardRecord) => void;
}

export const MonitorFeedbackPill: React.FC<MonitorFeedbackPillProps> = React.memo(
  function MonitorFeedbackPill({
    widgetId,
    pill,
    busy = false,
    developerMode = false,
    onToggleFeedback,
    onLocateSession,
  }) {
    const { resolvedLocale, t } = useI18n();
    const liveCopy = t.artifactCard.live;

    const statusLabel =
      pill.status === 'global_paused'
        ? liveCopy.feedbackPillGlobalPaused(pill.targetSessionTitle)
        : pill.status === 'paused'
          ? liveCopy.feedbackPillPaused(pill.targetSessionTitle)
          : liveCopy.feedbackPillActive(pill.targetSessionTitle);

    const lastTimeText =
      pill.lastRoutedAt !== null
        ? formatFeedbackLastTime(pill.lastRoutedAt, resolvedLocale)
        : null;

    const stateClass =
      pill.status === 'global_paused'
        ? 'artifact-feedback-bar--global-paused'
        : pill.status === 'paused'
          ? 'artifact-feedback-bar--paused'
          : 'artifact-feedback-bar--active';

    const canLocate = Boolean(pill.targetSession && onLocateSession);
    const toggleDisabled = busy || pill.status === 'global_paused';
    const toggleTitle =
      pill.status === 'global_paused'
        ? liveCopy.feedbackPillGlobalPausedTitle
        : pill.enabled
          ? liveCopy.feedbackPillPauseTitle
          : liveCopy.feedbackPillResumeTitle;

    return (
      <div
        className={`artifact-feedback-bar ${stateClass}`}
        data-testid="artifact-feedback-pill"
        data-feedback-state={pill.status}
        data-target-session-id={pill.targetSessionId}
        title={developerMode ? pill.devMeta : undefined}
        onPointerDown={(e) => e.stopPropagation()}
      >
        <div className="artifact-feedback-pill-main">
          <span className="artifact-feedback-dot" aria-hidden="true" />
          {canLocate && pill.targetSession ? (
            <button
              type="button"
              className="artifact-feedback-target-btn"
              data-testid="artifact-feedback-locate-btn"
              title={liveCopy.feedbackPillLocateTitle(pill.targetSessionTitle)}
              onClick={() => onLocateSession?.(pill.targetSession!)}
            >
              <span>{statusLabel}</span>
            </button>
          ) : (
            <span
              className="artifact-feedback-target-text"
              data-testid="artifact-feedback-status-text"
            >
              {statusLabel}
            </span>
          )}
        </div>

        <div className="artifact-feedback-actions">
          {lastTimeText && (
            <span
              className="artifact-feedback-last-time"
              data-testid="artifact-feedback-last-time"
            >
              {lastTimeText}
            </span>
          )}
          {onToggleFeedback && (
            <button
              type="button"
              className="artifact-feedback-toggle-btn"
              data-testid="artifact-feedback-toggle-btn"
              disabled={toggleDisabled}
              title={toggleTitle}
              onClick={() => onToggleFeedback(widgetId, !pill.enabled)}
            >
              {pill.enabled ? liveCopy.feedbackPillPauseBtn : liveCopy.feedbackPillResumeBtn}
            </button>
          )}
        </div>
      </div>
    );
  },
);
