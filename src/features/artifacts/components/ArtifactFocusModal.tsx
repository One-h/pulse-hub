import React, { useEffect, useRef, useState } from 'react';
import type { ParentCardResolution } from '../model/sessionPort';
import { copyTextToClipboard } from '@shared/lib/clipboard';
import { toPlainRecord } from '@shared/lib/plainRecord';
import {
  extractArtifactCopyText,
  formatArtifactSourceCopy,
  getArtifactKindBadgeLabel,
  getArtifactLiveStatus,
  hasArtifactLiveProposal,
  isArchivedArtifact,
  isSafeArtifactUrl,
} from '../model/artifactDeliverables';
import {
  isFileBackedArtifact,
  type ArtifactSourceUiState,
} from '../source-files/model/artifactSourceFiles';
import type { GraphForkRequestPayload } from '../graph/model/artifactGraph';
import type { ActionExecutionOutcome, ActionAdoptSignal } from '@features/widgets';
import type { WidgetBundle } from '@contracts';
import { resolveWidgetName, useI18n } from '@shared/i18n';
import { useDeveloperMode } from '@shared/lib/developerMode';
import type { DesignTokens } from '@shared/theme/tokens';
import { useWidgetState, widgetStores } from '@features/widgets';
import { ArtifactLiveControls } from '../live/components/ArtifactLiveControls';
import { ArtifactPreviewBody } from './ArtifactPreviewBody';
import {
  useArtifactSeriesCount,
  useArtifactViewMode,
} from '../series/hooks/useArtifactSeries';
import { resolveArtifactSeriesKey } from '../series/model/artifactSeries';
import {
  ArtifactSourceFileControls,
  ArtifactSourceMissingBanner,
} from '../source-files/components/ArtifactSourceFileControls';
import {
  ArtifactVersionControls,
  ArtifactVersionPreviewBanner,
} from '../inline-comment/components/ArtifactVersionControls';
import { useArtifactVersionTrack } from '../inline-comment/hooks/useArtifactVersionTrack';
import type { ArtifactInlineCommentSubmitHandler } from '../inline-comment/model/artifactInlineComment';
import { FocusModalResizeHandles } from '@shared/ui/FocusModalResizeHandles';
import { useResizableFocusModal } from '@shared/hooks/useResizableFocusModal';
import './artifact-card.css';
import '../archive/components/archived-artifacts.css';

export interface ArtifactFocusModalProps {
  bundle: WidgetBundle | null;
  widgetState?: Record<string, unknown>;
  sourceInfo?: ParentCardResolution | null;
  tokens: DesignTokens;
  windowHidden: boolean;
  lowPower: boolean;
  lastActionOutcome: ActionExecutionOutcome | null;
  lastAdoptedAiAction?: ActionAdoptSignal | null;
  developerMode?: boolean;
  liveBusy?: boolean;
  sourceFileState?: ArtifactSourceUiState | null;
  onReloadSourceFile?: (widgetId: string) => void;
  onRevealSourceFile?: (widgetId: string) => void;
  onExportSourceFile?: (widgetId: string) => void;
  onRequestActivateLive?: (widgetId: string) => void;
  onPauseLive?: (widgetId: string) => void;
  onRefreshLive?: (widgetId: string) => void;
  onPromoteArtifact?: (widgetId: string) => void;
  onArchiveArtifact?: (widgetId: string) => void | Promise<unknown>;
  onRestoreArtifact?: (widgetId: string) => void | Promise<unknown>;
  onClose: () => void;
  onFocusSourceSession?: (info: ParentCardResolution) => void;
  onRequestGraphFork?: (payload: GraphForkRequestPayload) => void;
  onSubmitInlineComment?: ArtifactInlineCommentSubmitHandler;
  onOpenWidgetConfig?: (bundle: WidgetBundle) => void;
  onUpdateWidgetState?: (widgetId: string, nextState: Record<string, unknown>) => void;
  onSandboxStateUpdate: (widgetId: string, state: Record<string, unknown>, merge: boolean) => void;
  onTriggerActionById: (
    widgetId: string,
    actionId: string,
    payload?: Record<string, unknown>,
  ) => { ok: boolean; error?: string };
}

const COPY_FEEDBACK_MS = 1800;

export const ArtifactFocusModal: React.FC<ArtifactFocusModalProps> = ({
  bundle,
  widgetState: widgetStateProp,
  sourceInfo = null,
  tokens,
  windowHidden,
  lowPower,
  lastActionOutcome,
  lastAdoptedAiAction = null,
  developerMode,
  liveBusy = false,
  sourceFileState = null,
  onReloadSourceFile,
  onRevealSourceFile,
  onExportSourceFile,
  onRequestActivateLive,
  onPauseLive,
  onRefreshLive,
  onPromoteArtifact,
  onArchiveArtifact,
  onRestoreArtifact,
  onClose,
  onFocusSourceSession,
  onRequestGraphFork,
  onSubmitInlineComment,
  onOpenWidgetConfig,
  onUpdateWidgetState,
  onSandboxStateUpdate,
  onTriggerActionById,
}) => {
  const { resolvedLocale, t } = useI18n();
  const isDevMode = useDeveloperMode(developerMode);
  const ac = t.artifactCard;
  const fm = t.focusModal;
  const subscribedWidgetState = useWidgetState(
    widgetStateProp === undefined ? bundle?.package.manifest.id ?? null : null,
  );
  const widgetState =
    widgetStateProp ??
    subscribedWidgetState ??
    (bundle?.state?.state !== undefined ? toPlainRecord(bundle.state.state) : widgetStores.EMPTY_WIDGET_STATE);

  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    setCopied(false);
  }, [bundle?.package.manifest.id, bundle?.package.manifest.artifact?.version]);

  useEffect(() => {
    if (!bundle) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (document.querySelector('[data-schema-media-lightbox="open"]')) {
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown, { capture: true });
    return () => window.removeEventListener('keydown', handleKeyDown, { capture: true });
  }, [bundle, onClose]);

  const artifact = bundle?.package.manifest.artifact ?? null;
  const resolvedTitle = bundle ? resolveWidgetName(bundle.package.manifest, resolvedLocale) : '';
  const currentVersion = artifact?.version ?? 1;
  const versionTrack = useArtifactVersionTrack({
    artifactId: artifact?.artifactId ?? '',
    version: currentVersion,
    title: resolvedTitle,
    widgetState,
    locale: resolvedLocale,
  });
  const focusSeriesKey = artifact ? resolveArtifactSeriesKey(artifact) : null;
  const focusSeriesCount = useArtifactSeriesCount(focusSeriesKey);
  const [focusViewMode, setFocusViewMode] = useArtifactViewMode(bundle?.package.manifest.id ?? '');
  const showFocusTrendToggle = focusSeriesCount >= 2;
  const isFocusTrendActive = showFocusTrendToggle && focusViewMode === 'trend';
  const {
    modalRef,
    isMaximized,
    isResizing: isResizingModal,
    hasCustomSize,
    activeDirection: activeResizeDirection,
    modalSizeStyle,
    modalClassName: resizeModalClassName,
    toggleMaximize,
    handleResizeStart,
    handleHeaderDoubleClick,
  } = useResizableFocusModal({
    mode: 'artifact',
    isOpen: Boolean(bundle && artifact),
  });

  if (!bundle || !artifact) return null;

  const manifest = bundle.package.manifest;
  const widgetId = manifest.id;
  const title = resolvedTitle;
  const kindLabel = getArtifactKindBadgeLabel(artifact.kind, resolvedLocale);
  const safeSourceUrl = isSafeArtifactUrl(artifact.sourceUrl);
  const sourceCopy = sourceInfo ? formatArtifactSourceCopy(sourceInfo, resolvedLocale) : null;
  const liveStatus = getArtifactLiveStatus(artifact);
  const hasLiveProposal = hasArtifactLiveProposal(artifact);
  const archived = isArchivedArtifact(bundle);

  const handleCopy = async () => {
    const content = extractArtifactCopyText(bundle, widgetState);
    if (!content) return;
    const ok = await copyTextToClipboard(content);
    if (!ok) return;
    setCopied(true);
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = window.setTimeout(() => {
      copyTimerRef.current = null;
      setCopied(false);
    }, COPY_FEEDBACK_MS);
  };

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      data-testid="artifact-focus-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        ref={modalRef}
        className={`modal-card artifact-focus-modal ${resizeModalClassName}`}
        style={modalSizeStyle}
        role="dialog"
        aria-modal="true"
        aria-label={ac.focusModalAria(title)}
        data-testid="artifact-focus-modal"
        data-artifact-kind={artifact.kind}
        data-artifact-version={artifact.version}
        data-maximized={isMaximized ? 'true' : 'false'}
        data-resizing-modal={isResizingModal ? 'true' : 'false'}
        data-custom-size={hasCustomSize ? 'true' : 'false'}
      >
        <div className="artifact-focus-header" onDoubleClick={handleHeaderDoubleClick}>
          <div className="artifact-focus-title-group">
            <span
              className="artifact-kind-badge"
              data-artifact-badge-kind={artifact.kind}
              data-testid="artifact-focus-kind-badge"
            >
              {kindLabel}
            </span>
            <ArtifactVersionControls
              record={versionTrack.record}
              currentVersion={currentVersion}
              viewingVersion={versionTrack.viewingVersion}
              pillTestId="artifact-focus-version-pill"
              onSelectVersion={versionTrack.selectVersion}
              onDismissNotice={versionTrack.dismissNotice}
            />
            {archived && (
              <span
                className="artifact-archived-status-pill"
                data-testid="artifact-focus-archived-badge"
              >
                {ac.archivedBadgeLabel}
              </span>
            )}
            <h2 className="artifact-focus-title" title={title}>
              {title}
            </h2>
            {isDevMode && (
              <code
                className="artifact-focus-dev-meta"
                data-testid="artifact-focus-dev-meta"
                title={artifact.sourcePath ?? widgetId}
              >
                {artifact.artifactId} · {manifest.renderer}
              </code>
            )}
          </div>

          <div className="artifact-focus-actions">
            {showFocusTrendToggle && (
              <button
                type="button"
                className={`ghost-btn artifact-focus-action-btn ${isFocusTrendActive ? 'is-copied' : ''}`}
                data-testid="artifact-focus-trend-toggle-btn"
                aria-pressed={isFocusTrendActive}
                title={
                  isFocusTrendActive
                    ? ac.trend.toggleToLatestTitle
                    : ac.trend.toggleToTrendTitle
                }
                onClick={() => setFocusViewMode(isFocusTrendActive ? 'latest' : 'trend')}
              >
                <span>
                  {isFocusTrendActive
                    ? ac.trend.latestTabLabel
                    : `${ac.trend.trendTabLabel} (${focusSeriesCount})`}
                </span>
              </button>
            )}
            <button
              type="button"
              className={`ghost-btn artifact-focus-action-btn ${copied ? 'is-copied' : ''}`}
              data-testid="artifact-focus-copy-btn"
              data-copied={copied ? 'true' : 'false'}
              title={ac.copyBtnTitle}
              aria-label={ac.copyBtnAria(title)}
              onClick={() => void handleCopy()}
            >
              <span>{copied ? `✓ ${ac.copiedBtnLabel}` : ac.copyBtnLabel}</span>
            </button>

            {safeSourceUrl && (
              <a
                className="ghost-btn artifact-focus-action-btn"
                data-testid="artifact-focus-open-url-btn"
                href={safeSourceUrl}
                target="_blank"
                rel="noopener noreferrer"
                title={ac.openLinkBtnTitle}
                aria-label={ac.openLinkBtnAria(title)}
              >
                <span>{ac.openLinkBtnLabel} ↗</span>
              </a>
            )}

            {archived && onRestoreArtifact && (
              <button
                type="button"
                className="primary-btn artifact-focus-action-btn"
                data-testid="artifact-focus-restore-btn"
                onClick={() => {
                  void Promise.resolve(onRestoreArtifact(widgetId)).then(() => onClose());
                }}
              >
                <span>{ac.restoreToCanvasBtn}</span>
              </button>
            )}

            {!archived && onArchiveArtifact && (
              <button
                type="button"
                className="ghost-btn artifact-focus-action-btn"
                data-testid="artifact-focus-archive-btn"
                title={ac.archiveBtnTitle}
                onClick={() => {
                  void Promise.resolve(onArchiveArtifact(widgetId)).then(() => onClose());
                }}
              >
                <span>{ac.archiveBtnLabel}</span>
              </button>
            )}

            <button
              type="button"
              className={`focus-modal-maximize-btn ${isMaximized ? 'is-active' : ''}`}
              data-testid="artifact-focus-maximize-btn"
              aria-pressed={isMaximized}
              aria-label={isMaximized ? fm.restoreBtnAria : fm.maximizeBtnAria}
              title={isMaximized ? fm.restoreBtnTitle : fm.maximizeBtnTitle}
              onClick={toggleMaximize}
            >
              <span className="focus-modal-maximize-icon" aria-hidden="true">
                {isMaximized ? '⤡' : '⤢'}
              </span>
            </button>

            <button
              type="button"
              className="ghost-btn"
              data-testid="artifact-focus-close-btn"
              onClick={onClose}
            >
              {ac.exitFocusBtn}
            </button>
          </div>
        </div>

        {(sourceCopy || hasLiveProposal || liveStatus === 'active' || isFileBackedArtifact(artifact)) && (
          <div className="artifact-focus-lineage-row" data-testid="artifact-focus-lineage-row">
            {sourceCopy && sourceInfo ? (
              sourceInfo.clickable && onFocusSourceSession ? (
                <button
                  type="button"
                  className="artifact-source-link artifact-source-link--clickable"
                  data-testid="artifact-focus-source-link"
                  data-source-status={sourceInfo.status}
                  title={sourceCopy.tooltip}
                  onClick={() => {
                    onClose();
                    onFocusSourceSession(sourceInfo);
                  }}
                >
                  {sourceCopy.label}
                </button>
              ) : (
                <span
                  className={`artifact-source-link ${
                    sourceInfo.status === 'missing'
                      ? 'artifact-source-link--orphan'
                      : 'artifact-source-link--muted'
                  }`}
                  data-testid="artifact-focus-source-link"
                  data-source-status={sourceInfo.status}
                  title={sourceCopy.tooltip}
                >
                  {sourceCopy.label}
                </span>
              )
            ) : (
              <span />
            )}

            <ArtifactSourceFileControls
              widgetId={widgetId}
              title={title}
              artifact={artifact}
              sourceState={sourceFileState}
              variant="focus"
              developerMode={isDevMode}
              onReloadSource={onReloadSourceFile}
              onRevealSourceFile={onRevealSourceFile}
              onExportFile={onExportSourceFile}
            />

            <ArtifactLiveControls
              bundle={bundle}
              liveBusy={liveBusy}
              testIdPrefix="artifact-focus"
              onRequestActivateLive={onRequestActivateLive}
              onPauseLive={onPauseLive}
              onRefreshLive={onRefreshLive}
              onPromoteArtifact={onPromoteArtifact}
              onAfterPromote={onClose}
            />
          </div>
        )}

        {isFileBackedArtifact(artifact) && sourceFileState?.status === 'missing' && (
          <ArtifactSourceMissingBanner sourcePath={artifact.sourcePath} variant="focus" />
        )}

        {!isFocusTrendActive && versionTrack.isPreviewingHistory && versionTrack.previewSnapshot && (
          <ArtifactVersionPreviewBanner
            viewingVersion={versionTrack.previewSnapshot.version}
            latestVersion={currentVersion}
            onBackToLatest={() => versionTrack.selectVersion(null)}
          />
        )}

        <ArtifactPreviewBody
          bundle={bundle}
          widgetState={
            versionTrack.isPreviewingHistory && versionTrack.previewSnapshot
              ? versionTrack.previewSnapshot.state
              : widgetStateProp
          }
          sourceInfo={sourceInfo}
          isHistoricalVersionPreview={versionTrack.isPreviewingHistory}
          tokens={tokens}
          windowHidden={windowHidden}
          lowPower={lowPower}
          lastActionOutcome={lastActionOutcome}
          lastAdoptedAiAction={lastAdoptedAiAction}
          developerMode={isDevMode}
          variant="focus"
          bodyTestId="artifact-focus-body"
          onRequestGraphFork={onRequestGraphFork}
          onSubmitInlineComment={onSubmitInlineComment}
          onOpenSettings={onOpenWidgetConfig ? () => onOpenWidgetConfig(bundle) : undefined}
          onUpdateWidgetState={onUpdateWidgetState}
          onSandboxStateUpdate={onSandboxStateUpdate}
          onTriggerActionById={onTriggerActionById}
        />

        <FocusModalResizeHandles
          disabled={isMaximized}
          activeDirection={activeResizeDirection}
          onResizeStart={handleResizeStart}
        />
      </div>
    </div>
  );
};
