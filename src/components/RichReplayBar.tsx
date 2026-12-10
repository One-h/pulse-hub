import React from 'react';
import type { RichReplaySpeed } from '../canvas-runtime/richReplay';
import type { RichStepMeta } from '../generated/protocol';
import type { RichVideoExportState } from '../hooks/useRichVideoExport';
import { useI18n } from '../i18n';
import '../styles/rich-replay.css';

export interface RichReplayBarProps {
  mode: 'card' | 'focus';
  totalSteps: number;
  currentStepNumber: number;
  activeStep: RichStepMeta | null;
  isHistorical: boolean;
  isPlaying: boolean;
  speed: RichReplaySpeed;
  expanded: boolean;
  onToggleExpanded: () => void;
  onTogglePlay: () => void;
  onStepPrev: () => void;
  onStepNext: () => void;
  onScrub: (stepNumber: number) => void;
  onJumpToLatest: () => void;
  onCycleSpeed: () => void;
  exportState: RichVideoExportState;
  onStartVideoExport: () => void;
  onCancelVideoExport: () => void;
  onRevealSavedVideo: () => void;
  onDismissExportFeedback: () => void;
}

export const RichReplayBar: React.FC<RichReplayBarProps> = ({
  mode,
  totalSteps,
  currentStepNumber,
  activeStep,
  isHistorical,
  isPlaying,
  speed,
  expanded,
  onToggleExpanded,
  onTogglePlay,
  onStepPrev,
  onStepNext,
  onScrub,
  onJumpToLatest,
  onCycleSpeed,
  exportState,
  onStartVideoExport,
  onCancelVideoExport,
  onRevealSavedVideo,
  onDismissExportFeedback,
}) => {
  const { t } = useI18n();
  const rr = t.richReplay;
  const isExporting = exportState.phase === 'exporting';
  const hasHistory = totalSteps >= 2;

  if (!hasHistory && exportState.phase === 'idle') {
    return null;
  }

  const exportProgressLabel =
    exportState.stage === 'finalizing'
      ? rr.videoExport.finalizingProgress
      : exportState.totalRenderFrames > 0
        ? rr.videoExport.exportingFrameProgress(
            exportState.percent,
            exportState.renderedFrames,
            exportState.totalRenderFrames,
          )
        : rr.videoExport.exportingProgress(exportState.currentFrame, exportState.totalFrames);

  const progressPercent =
    totalSteps > 0 ? Math.min(100, Math.round((currentStepNumber / totalSteps) * 100)) : 0;
  const stepSeq = activeStep?.seq ?? currentStepNumber;
  const stepNote = activeStep?.note?.trim() || (stepSeq > 0 ? rr.defaultStepNote(stepSeq) : '');
  const isExpanded = mode === 'focus' || expanded;

  const renderExportControl = () =>
    isExporting ? (
      <div
        className="rich-export-inline"
        data-testid="rich-export-progress"
        data-export-stage={exportState.stage}
      >
        <span className="rich-export-meter" aria-hidden="true">
          <span
            className="rich-export-meter-fill"
            style={{ width: `${exportState.percent}%` }}
          />
        </span>
        <span className="rich-export-progress-text">{exportProgressLabel}</span>
        <button
          type="button"
          className="rich-export-cancel-btn"
          data-testid="rich-export-cancel-btn"
          onClick={onCancelVideoExport}
        >
          {rr.videoExport.cancelBtn}
        </button>
      </div>
    ) : (
      <button
        type="button"
        className="rich-export-btn"
        data-testid="rich-export-video-btn"
        title={rr.videoExport.exportBtnTitle}
        onClick={onStartVideoExport}
      >
        <span aria-hidden="true">◉</span>
        <span>{rr.videoExport.exportBtn}</span>
      </button>
    );

  return (
    <>
      {(exportState.phase === 'done' || exportState.phase === 'error') && (
        <div
          className={`rich-export-banner rich-export-banner--${exportState.phase}`}
          data-testid="rich-export-feedback"
          data-export-status={exportState.phase}
          role="status"
          aria-live="polite"
        >
          {exportState.phase === 'done' ? (
            <>
              <span className="rich-export-banner-icon" aria-hidden="true">
                ✓
              </span>
              <span
                className="rich-export-banner-text"
                title={exportState.savedPath ?? exportState.filename ?? undefined}
              >
                {rr.videoExport.doneMessage(exportState.filename ?? '')}
              </span>
              {exportState.savedPath && (
                <button
                  type="button"
                  className="rich-export-reveal-btn"
                  data-testid="rich-export-reveal-btn"
                  onClick={onRevealSavedVideo}
                >
                  {rr.videoExport.revealFolderBtn}
                </button>
              )}
            </>
          ) : (
            <>
              <span className="rich-export-banner-icon" aria-hidden="true">
                !
              </span>
              <span className="rich-export-banner-text">
                <strong>{exportState.errorSummary}</strong>
                {exportState.errorSuggestion ? ` · ${exportState.errorSuggestion}` : ''}
              </span>
            </>
          )}
          <button
            type="button"
            className="rich-export-dismiss-btn"
            data-testid="rich-export-dismiss-btn"
            aria-label={rr.videoExport.dismissAria}
            onClick={onDismissExportFeedback}
          >
            ×
          </button>
        </div>
      )}

      {!hasHistory && isExporting && (
        <div className="rich-replay-collapsed" data-testid="rich-export-bar-only">
          {renderExportControl()}
        </div>
      )}

      {hasHistory && !isExpanded && (
        <div
          className="rich-replay-collapsed"
          data-testid="rich-replay-collapsed"
          title={stepNote || undefined}
          onPointerDown={(e) => e.stopPropagation()}
        >
          <div
            className="rich-replay-slim-progress"
            role="presentation"
            onClick={onToggleExpanded}
          >
            <div
              className="rich-replay-slim-progress-fill"
              style={{ width: `${progressPercent}%` }}
            />
          </div>

          <span className="rich-replay-slim-step" data-testid="rich-replay-counter">
            {currentStepNumber}/{totalSteps}
          </span>

          {isExporting ? (
            renderExportControl()
          ) : (
            <>
              {isHistorical && (
                <button
                  type="button"
                  className="rich-replay-historical-btn rich-replay-historical-btn--compact"
                  data-testid="rich-replay-latest-btn"
                  onClick={onJumpToLatest}
                >
                  {rr.jumpToLatestBtn}
                </button>
              )}
              <button
                type="button"
                className="rich-replay-toggle-btn"
                data-testid="rich-replay-toggle-btn"
                data-expanded="false"
                onClick={onToggleExpanded}
              >
                ▶ {rr.replayExpandBtn}
              </button>
            </>
          )}
        </div>
      )}

      {hasHistory && isExpanded && (
        <div
          className="rich-replay-bar"
          data-testid="rich-replay-bar"
          data-expanded="true"
          onPointerDown={(e) => e.stopPropagation()}
        >
          <div className="rich-replay-controls">
            <button
              type="button"
              className={`rich-replay-btn ${isPlaying ? 'is-playing' : ''}`}
              data-testid="rich-replay-play-btn"
              aria-label={isPlaying ? rr.replayPauseAria : rr.replayPlayAria}
              disabled={isExporting}
              onClick={onTogglePlay}
            >
              {isPlaying ? '❚❚' : '▶'}
            </button>

            <button
              type="button"
              className="rich-replay-btn"
              data-testid="rich-replay-speed-btn"
              data-speed={String(speed)}
              title={rr.replaySpeedTitle(`${speed}×`)}
              disabled={isExporting}
              onClick={onCycleSpeed}
            >
              {speed}×
            </button>

            <button
              type="button"
              className="rich-replay-btn"
              data-testid="rich-replay-prev-btn"
              aria-label={rr.replayPrevAria}
              disabled={currentStepNumber <= 1}
              onClick={onStepPrev}
            >
              ◀
            </button>

            <input
              type="range"
              className="rich-replay-slider"
              data-testid="rich-replay-slider"
              aria-label={rr.replaySliderAria}
              min={1}
              max={totalSteps}
              step={1}
              value={currentStepNumber}
              onChange={(e) => onScrub(Number(e.target.value))}
            />

            <button
              type="button"
              className="rich-replay-btn"
              data-testid="rich-replay-next-btn"
              aria-label={rr.replayNextAria}
              disabled={currentStepNumber >= totalSteps}
              onClick={onStepNext}
            >
              ▶
            </button>

            <span className="rich-replay-counter" data-testid="rich-replay-counter">
              {rr.stepCounter(currentStepNumber, totalSteps)}
            </span>

            {isHistorical && (
              <button
                type="button"
                className="rich-replay-historical-btn"
                data-testid="rich-replay-latest-btn"
                onClick={onJumpToLatest}
              >
                {rr.replayingBadge} · {rr.jumpToLatestBtn}
              </button>
            )}

            {renderExportControl()}

            {mode === 'card' && (
              <button
                type="button"
                className="rich-replay-toggle-btn"
                data-testid="rich-replay-toggle-btn"
                data-expanded="true"
                onClick={onToggleExpanded}
              >
                {rr.replayCollapseBtn}
              </button>
            )}
          </div>

          {stepNote && (
            <div className="rich-replay-note-row">
              <span className="rich-replay-step-badge">{rr.stepPrefix(stepSeq)}</span>
              <span className="rich-replay-note" data-testid="rich-replay-note" title={stepNote}>
                {stepNote}
              </span>
            </div>
          )}
        </div>
      )}
    </>
  );
};
