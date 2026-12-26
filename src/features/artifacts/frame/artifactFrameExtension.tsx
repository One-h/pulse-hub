import React, { useEffect, useRef, useState } from 'react';
import type { WidgetArtifactMeta, WidgetBundle } from '@contracts';
import { SchemaCard, type WidgetFrameExtension, type WidgetFrameExtensionContext } from '@features/widgets';
import { ArtifactInlineCommentSurface } from '../inline-comment/components/ArtifactInlineCommentSurface';
import {
  ArtifactVersionControls,
  ArtifactVersionPreviewBanner,
} from '../inline-comment/components/ArtifactVersionControls';
import { useArtifactVersionTrack } from '../inline-comment/hooks/useArtifactVersionTrack';
import type { ArtifactInlineCommentSubmitHandler } from '../inline-comment/model/artifactInlineComment';
import { useI18n } from '@shared/i18n';
import { copyTextToClipboard } from '@shared/lib/clipboard';
import { ArtifactGraphCard } from '../graph/components/ArtifactGraphCard';
import type { GraphForkRequestPayload } from '../graph/model/artifactGraph';
import {
  ARTIFACT_SOURCE_BAR_HEIGHT,
  extractArtifactCopyText,
  formatArtifactLiveStatusLabel,
  formatArtifactSourceCopy,
  getArtifactKindBadgeLabel,
  getArtifactLiveStatus,
  hasArtifactLiveProposal,
  isSafeArtifactUrl,
} from '../model/artifactDeliverables';
import { extractArtifactSemanticModel } from '../model/artifactSemantic';
import type { ParentCardResolution } from '../model/sessionPort';
import { RichArtifactView } from '../rich/components/RichArtifactView';
import { ArtifactSeriesTrendPanel } from '../series/components/ArtifactSeriesTrendPanel';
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
  isFileBackedArtifact,
  type ArtifactSourceUiState,
} from '../source-files/model/artifactSourceFiles';

export const ARTIFACT_FRAME_EXTENSION_ID = 'artifacts';

export interface ArtifactFrameExtensionData {
  sourceInfoByWidgetId?: ReadonlyMap<string, ParentCardResolution>;
  liveBusyWidgetId?: string | null;
  livePulseByWidget?: Readonly<Record<string, number>>;
  sourceStateByWidget?: Readonly<Record<string, ArtifactSourceUiState>>;
  onFocusSourceSession?: (info: ParentCardResolution) => void;
  onOpenArtifactFocus?: (widgetId: string) => void;
  onRequestGraphFork?: (payload: GraphForkRequestPayload) => void;
  onSubmitInlineComment?: ArtifactInlineCommentSubmitHandler;
  onOpenWidgetConfig?: (bundle: WidgetBundle) => void;
  onRequestActivateArtifactLive?: (widgetId: string) => void;
  onPauseArtifactLive?: (widgetId: string) => void;
  onRefreshArtifactLive?: (widgetId: string) => void;
  onPromoteArtifact?: (widgetId: string) => void;
  onArchiveArtifact?: (widgetId: string) => void;
  onReloadArtifactSource?: (widgetId: string) => void;
  onRevealArtifactSourceFile?: (widgetId: string) => void;
  onExportArtifactFile?: (widgetId: string) => void;
}

export interface ArtifactFrameCardSlice extends Record<string, unknown> {
  sourceInfo?: ParentCardResolution | null;
  liveBusy?: boolean;
  livePulseSeq?: number;
  sourceState?: ArtifactSourceUiState | null;
  onFocusSourceSession?: (info: ParentCardResolution) => void;
  onOpenArtifactFocus?: (widgetId: string) => void;
  onRequestGraphFork?: (payload: GraphForkRequestPayload) => void;
  onSubmitInlineComment?: ArtifactInlineCommentSubmitHandler;
  onOpenWidgetConfig?: (bundle: WidgetBundle) => void;
  onRequestActivateArtifactLive?: (widgetId: string) => void;
  onPauseArtifactLive?: (widgetId: string) => void;
  onRefreshArtifactLive?: (widgetId: string) => void;
  onPromoteArtifact?: (widgetId: string) => void;
  onArchiveArtifact?: (widgetId: string) => void;
  onReloadArtifactSource?: (widgetId: string) => void;
  onRevealArtifactSourceFile?: (widgetId: string) => void;
  onExportArtifactFile?: (widgetId: string) => void;
}

function resolveArtifactSlice(
  ctx: Pick<WidgetFrameExtensionContext, 'widgetId' | 'extensionData'>,
): ArtifactFrameCardSlice | null {
  const raw = ctx.extensionData?.[ARTIFACT_FRAME_EXTENSION_ID];
  if (!raw || typeof raw !== 'object') return null;
  const candidate = raw as ArtifactFrameExtensionData & ArtifactFrameCardSlice;
  if (
    candidate.sourceInfoByWidgetId !== undefined ||
    candidate.liveBusyWidgetId !== undefined ||
    candidate.livePulseByWidget !== undefined ||
    candidate.sourceStateByWidget !== undefined
  ) {
    return {
      sourceInfo: candidate.sourceInfoByWidgetId?.get(ctx.widgetId) ?? null,
      liveBusy: candidate.liveBusyWidgetId === ctx.widgetId,
      livePulseSeq: candidate.livePulseByWidget?.[ctx.widgetId] ?? 0,
      sourceState: candidate.sourceStateByWidget?.[ctx.widgetId] ?? null,
      onFocusSourceSession: candidate.onFocusSourceSession,
      onOpenArtifactFocus: candidate.onOpenArtifactFocus,
      onRequestGraphFork: candidate.onRequestGraphFork,
      onSubmitInlineComment: candidate.onSubmitInlineComment,
      onOpenWidgetConfig: candidate.onOpenWidgetConfig,
      onRequestActivateArtifactLive: candidate.onRequestActivateArtifactLive,
      onPauseArtifactLive: candidate.onPauseArtifactLive,
      onRefreshArtifactLive: candidate.onRefreshArtifactLive,
      onPromoteArtifact: candidate.onPromoteArtifact,
      onArchiveArtifact: candidate.onArchiveArtifact,
      onReloadArtifactSource: candidate.onReloadArtifactSource,
      onRevealArtifactSourceFile: candidate.onRevealArtifactSourceFile,
      onExportArtifactFile: candidate.onExportArtifactFile,
    };
  }
  return candidate;
}

const ArtifactFrameToolbarActions: React.FC<{
  bundle: WidgetBundle;
  widgetId: string;
  widgetTitle: string;
  widgetState: Record<string, unknown>;
  artifact: WidgetArtifactMeta;
  onOpenArtifactFocus?: (widgetId: string) => void;
  onArchiveArtifact?: (widgetId: string) => void;
}> = ({
  bundle,
  widgetId,
  widgetTitle,
  widgetState,
  artifact,
  onOpenArtifactFocus,
  onArchiveArtifact,
}) => {
  const { t } = useI18n();
  const ac = t.artifactCard;
  const [artifactCopied, setArtifactCopied] = useState(false);
  const artifactCopyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (artifactCopyTimerRef.current !== null) {
        window.clearTimeout(artifactCopyTimerRef.current);
      }
    };
  }, []);

  const safeArtifactUrl = isSafeArtifactUrl(artifact.sourceUrl);

  const handleCopyArtifactContent = async () => {
    const content = extractArtifactCopyText(bundle, widgetState);
    if (!content) return;
    const ok = await copyTextToClipboard(content);
    if (!ok) return;
    setArtifactCopied(true);
    if (artifactCopyTimerRef.current !== null) {
      window.clearTimeout(artifactCopyTimerRef.current);
    }
    artifactCopyTimerRef.current = window.setTimeout(() => {
      artifactCopyTimerRef.current = null;
      setArtifactCopied(false);
    }, 1800);
  };

  return (
    <>
      {onOpenArtifactFocus && (
        <button
          type="button"
          className="mini-btn artifact-mini-action-btn"
          data-testid="artifact-focus-btn"
          title={ac.focusBtnTitle}
          aria-label={ac.focusBtnAria(widgetTitle)}
          onClick={() => onOpenArtifactFocus(widgetId)}
        >
          <svg width="11" height="11" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <path
              d="M9.5 2.5h4v4M6.5 13.5h-4v-4M13.5 2.5 9 7M2.5 13.5 7 9"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </button>
      )}
      <button
        type="button"
        className={`mini-btn artifact-mini-action-btn ${artifactCopied ? 'is-copied' : ''}`}
        data-testid="artifact-copy-btn"
        data-copied={artifactCopied ? 'true' : 'false'}
        title={artifactCopied ? ac.copiedBtnLabel : ac.copyBtnTitle}
        aria-label={ac.copyBtnAria(widgetTitle)}
        onClick={() => void handleCopyArtifactContent()}
      >
        {artifactCopied ? (
          <svg width="11" height="11" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <path
              d="M3.25 8.5 6.5 11.75 12.75 4.5"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        ) : (
          <svg width="11" height="11" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <rect
              x="5.5"
              y="5.5"
              width="8"
              height="8"
              rx="1.25"
              stroke="currentColor"
              strokeWidth="1.35"
            />
            <path
              d="M3.5 10.5H3A1.25 1.25 0 0 1 1.75 9.25v-6A1.25 1.25 0 0 1 3 2h6A1.25 1.25 0 0 1 10.25 3.25v.5"
              stroke="currentColor"
              strokeWidth="1.35"
              strokeLinecap="round"
            />
          </svg>
        )}
      </button>
      {onArchiveArtifact && (
        <button
          type="button"
          className="mini-btn artifact-mini-action-btn"
          data-testid="artifact-archive-btn"
          title={ac.archiveBtnTitle}
          aria-label={ac.archiveBtnAria(widgetTitle)}
          onClick={() => onArchiveArtifact(widgetId)}
        >
          <svg width="11" height="11" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <rect
              x="2"
              y="2.5"
              width="12"
              height="3"
              rx="0.8"
              stroke="currentColor"
              strokeWidth="1.35"
            />
            <path
              d="M3.2 5.5V12.5C3.2 13.05 3.65 13.5 4.2 13.5H11.8C12.35 13.5 12.8 13.05 12.8 12.5V5.5M6.3 8.5H9.7"
              stroke="currentColor"
              strokeWidth="1.35"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </button>
      )}
      {safeArtifactUrl && (
        <a
          className="mini-btn artifact-mini-action-btn"
          data-testid="artifact-open-url-btn"
          href={safeArtifactUrl}
          target="_blank"
          rel="noopener noreferrer"
          title={ac.openLinkBtnTitle}
          aria-label={ac.openLinkBtnAria(widgetTitle)}
          onClick={(e) => e.stopPropagation()}
        >
          <svg width="11" height="11" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <path
              d="M6.5 3.5H3.75A1.25 1.25 0 0 0 2.5 4.75v7.5A1.25 1.25 0 0 0 3.75 13.5h7.5a1.25 1.25 0 0 0 1.25-1.25V9.5M9.5 2.5h4v4M13.5 2.5 7.5 8.5"
              stroke="currentColor"
              strokeWidth="1.4"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </a>
      )}
    </>
  );
};

const ArtifactFrameSubHeader: React.FC<{
  bundle: WidgetBundle;
  widgetId: string;
  widgetTitle: string;
  widgetState: Record<string, unknown>;
  artifact: WidgetArtifactMeta;
  windowHidden: boolean;
  developerMode: boolean;
  frameElementRef?: React.RefObject<HTMLDivElement | null>;
  slice: ArtifactFrameCardSlice | null;
}> = ({
  bundle,
  widgetId,
  widgetTitle,
  widgetState,
  artifact,
  windowHidden,
  developerMode,
  frameElementRef,
  slice,
}) => {
  const { resolvedLocale, t } = useI18n();
  const ac = t.artifactCard;
  const [isLivePulsing, setIsLivePulsing] = useState(false);
  const livePulseTimerRef = useRef<number | null>(null);
  const lastLivePulseSignalRef = useRef<string | null>(null);

  const artifactLiveStatus = getArtifactLiveStatus(artifact);
  const artifactHasLiveProposal = hasArtifactLiveProposal(artifact);
  const artifactLiveLabel =
    artifactLiveStatus === 'active'
      ? formatArtifactLiveStatusLabel(bundle.package.manifest, resolvedLocale)
      : null;
  const hasPullSources = (bundle.package.manifest.sources?.length ?? 0) > 0;
  const livePulseSeq = slice?.livePulseSeq ?? 0;
  const livePulseTs = typeof widgetState.livePulseTs === 'number' ? widgetState.livePulseTs : 0;
  const livePulseSignal = `${livePulseSeq}:${livePulseTs}`;

  useEffect(() => {
    return () => {
      if (livePulseTimerRef.current !== null) {
        window.clearTimeout(livePulseTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    const el = frameElementRef?.current;
    if (!el) return;
    if (isLivePulsing) {
      el.setAttribute('data-artifact-live-pulsing', 'true');
    } else {
      el.removeAttribute('data-artifact-live-pulsing');
    }
  }, [frameElementRef, isLivePulsing]);

  useEffect(() => {
    if (lastLivePulseSignalRef.current === null) {
      lastLivePulseSignalRef.current = livePulseSignal;
      return;
    }
    if (lastLivePulseSignalRef.current === livePulseSignal) {
      return;
    }
    lastLivePulseSignalRef.current = livePulseSignal;
    if (artifactLiveStatus !== 'active' || windowHidden) {
      return;
    }
    setIsLivePulsing(true);
    if (livePulseTimerRef.current !== null) {
      window.clearTimeout(livePulseTimerRef.current);
    }
    livePulseTimerRef.current = window.setTimeout(() => {
      livePulseTimerRef.current = null;
      setIsLivePulsing(false);
    }, 650);
  }, [artifactLiveStatus, livePulseSignal, windowHidden]);

  const artifactSourceInfo = slice?.sourceInfo ?? null;
  const artifactSourceCopy = artifactSourceInfo
    ? formatArtifactSourceCopy(artifactSourceInfo, resolvedLocale)
    : null;
  const artifactLiveBusy = Boolean(slice?.liveBusy);
  const artifactSourceState = slice?.sourceState ?? null;
  const seriesKey = resolveArtifactSeriesKey(artifact);
  const seriesCount = useArtifactSeriesCount(seriesKey);
  const [viewMode, setViewMode] = useArtifactViewMode(widgetId);
  const showTrendToggle = seriesCount >= 2;
  const isTrendActive = showTrendToggle && viewMode === 'trend';
  const currentVersion = artifact.version ?? 1;
  const versionTrack = useArtifactVersionTrack({
    artifactId: artifact.artifactId,
    version: currentVersion,
    title: widgetTitle,
    widgetState,
    locale: resolvedLocale,
  });

  return (
    <>
      <div
        className="artifact-source-bar"
        data-testid="artifact-source-bar"
        onPointerDown={(e) => e.stopPropagation()}
      >
        <span
          className="artifact-kind-badge"
          data-artifact-badge-kind={artifact.kind}
          data-testid="artifact-kind-badge"
        >
          {getArtifactKindBadgeLabel(artifact.kind, resolvedLocale)}
        </span>
        <ArtifactVersionControls
          record={versionTrack.record}
          currentVersion={currentVersion}
          viewingVersion={versionTrack.viewingVersion}
          pillTestId="artifact-version-pill"
          titleTooltip={developerMode ? `${artifact.artifactId} · v${currentVersion}` : undefined}
          onSelectVersion={versionTrack.selectVersion}
          onDismissNotice={versionTrack.dismissNotice}
        />
        {artifactSourceCopy &&
          artifactSourceInfo &&
          (artifactSourceInfo.clickable && slice?.onFocusSourceSession ? (
            <button
              type="button"
              className="artifact-source-link artifact-source-link--clickable"
              data-testid="artifact-source-session-link"
              data-source-status={artifactSourceInfo.status}
              title={artifactSourceCopy.tooltip}
              onClick={() => slice.onFocusSourceSession?.(artifactSourceInfo)}
            >
              {artifactSourceCopy.label}
            </button>
          ) : (
            <span
              className={`artifact-source-link ${
                artifactSourceInfo.status === 'missing'
                  ? 'artifact-source-link--orphan'
                  : 'artifact-source-link--muted'
              }`}
              data-testid="artifact-source-session-link"
              data-source-status={artifactSourceInfo.status}
              title={artifactSourceCopy.tooltip}
            >
              {artifactSourceCopy.label}
            </span>
          ))}
        {artifactHasLiveProposal &&
          artifactLiveStatus !== 'active' &&
          slice?.onRequestActivateArtifactLive && (
            <div className="artifact-live-controls">
              <button
                type="button"
                className="artifact-live-btn artifact-live-btn--enable"
                data-testid="artifact-live-enable-btn"
                data-live-status={artifactLiveStatus}
                disabled={artifactLiveBusy}
                title={
                  artifactLiveStatus === 'pending_approval'
                    ? ac.live.enableBtnTitle
                    : ac.live.resumeBtnTitle
                }
                onClick={() => slice.onRequestActivateArtifactLive?.(widgetId)}
              >
                <span className="artifact-live-spark" aria-hidden="true">
                  ●
                </span>
                <span>
                  {artifactLiveStatus === 'pending_approval'
                    ? ac.live.enableBtn
                    : ac.live.resumeBtn}
                </span>
              </button>
            </div>
          )}
        {artifactLiveStatus === 'active' && (
          <div className="artifact-live-controls" data-testid="artifact-live-controls">
            <span
              className="artifact-live-status-chip"
              data-testid="artifact-live-status-chip"
              data-pulsing={isLivePulsing && !windowHidden ? 'true' : 'false'}
            >
              <span
                className={`artifact-live-dot ${isLivePulsing && !windowHidden ? 'is-pulsing' : ''}`}
                aria-hidden="true"
              />
              <span>{artifactLiveLabel}</span>
            </span>
            {hasPullSources && slice?.onRefreshArtifactLive && (
              <button
                type="button"
                className="artifact-live-btn artifact-live-btn--icon"
                data-testid="artifact-live-refresh-btn"
                disabled={artifactLiveBusy}
                title={ac.live.refreshBtnTitle}
                aria-label={ac.live.refreshBtnAria(widgetTitle)}
                onClick={() => slice.onRefreshArtifactLive?.(widgetId)}
              >
                ↻
              </button>
            )}
            {slice?.onPauseArtifactLive && (
              <button
                type="button"
                className="artifact-live-btn"
                data-testid="artifact-live-pause-btn"
                disabled={artifactLiveBusy}
                title={ac.live.pauseBtnTitle}
                onClick={() => slice.onPauseArtifactLive?.(widgetId)}
              >
                {ac.live.pauseBtn}
              </button>
            )}
            {slice?.onPromoteArtifact && (
              <button
                type="button"
                className="artifact-live-btn artifact-live-btn--promote"
                data-testid="artifact-live-promote-btn"
                disabled={artifactLiveBusy}
                title={ac.live.promoteBtnTitle}
                onClick={() => slice.onPromoteArtifact?.(widgetId)}
              >
                {ac.live.promoteBtn}
              </button>
            )}
          </div>
        )}
        {isFileBackedArtifact(artifact) && (
          <ArtifactSourceFileControls
            widgetId={widgetId}
            title={widgetTitle}
            artifact={artifact}
            sourceState={artifactSourceState}
            variant="card"
            developerMode={developerMode}
            onReloadSource={slice?.onReloadArtifactSource}
            onRevealSourceFile={slice?.onRevealArtifactSourceFile}
            onExportFile={slice?.onExportArtifactFile}
          />
        )}
        {showTrendToggle && (
          <button
            type="button"
            className={`artifact-trend-toggle-btn ${isTrendActive ? 'is-active' : ''}`}
            data-testid="artifact-trend-toggle-btn"
            data-trend-active={isTrendActive ? 'true' : 'false'}
            aria-pressed={isTrendActive}
            title={isTrendActive ? ac.trend.toggleToLatestTitle : ac.trend.toggleToTrendTitle}
            onClick={() => setViewMode(isTrendActive ? 'latest' : 'trend')}
          >
            <span>{isTrendActive ? ac.trend.latestTabLabel : ac.trend.trendTabLabel}</span>
            <span className="artifact-trend-count-pill">{seriesCount}</span>
          </button>
        )}
      </div>

      {isFileBackedArtifact(artifact) && artifactSourceState?.status === 'missing' && (
        <ArtifactSourceMissingBanner sourcePath={artifact.sourcePath} variant="card" />
      )}

      {!isTrendActive && versionTrack.isPreviewingHistory && versionTrack.previewSnapshot && (
        <ArtifactVersionPreviewBanner
          viewingVersion={versionTrack.previewSnapshot.version}
          latestVersion={currentVersion}
          onBackToLatest={() => versionTrack.selectVersion(null)}
        />
      )}
    </>
  );
};

const ArtifactFrameContentSlot: React.FC<{
  artifact: WidgetArtifactMeta;
  ctx: WidgetFrameExtensionContext;
  slice: ArtifactFrameCardSlice | null;
  renderDefaultContent?: () => React.ReactNode;
}> = ({ artifact, ctx, slice, renderDefaultContent }) => {
  const seriesKey = resolveArtifactSeriesKey(artifact);
  const seriesCount = useArtifactSeriesCount(seriesKey);
  const [viewMode] = useArtifactViewMode(ctx.widgetId);
  if (seriesCount >= 2 && viewMode === 'trend') {
    return (
      <ArtifactSeriesTrendPanel
        artifactId={artifact.artifactId}
        seriesKey={artifact.seriesKey ?? null}
        artifactVersion={artifact.version ?? 1}
        mode="card"
      />
    );
  }
  const allowAiRead = ctx.bundle.allowAiRead ?? ctx.bundle.package.manifest.allowAiRead ?? true;
  const artifactVersion = artifact.version ?? 1;
  const openSettings = slice?.onOpenWidgetConfig
    ? () => slice.onOpenWidgetConfig?.(ctx.bundle)
    : undefined;
  if (artifact.kind === 'graph') {
    return (
      <ArtifactGraphCard
        widgetId={ctx.widgetId}
        artifactId={artifact.artifactId}
        artifactVersion={artifactVersion}
        title={ctx.widgetTitle}
        sourceSessionId={artifact.sourceSessionId ?? null}
        sourceInfo={slice?.sourceInfo ?? null}
        allowAiRead={allowAiRead}
        widgetState={ctx.widgetState}
        permissions={ctx.bundle.package.manifest.permissions}
        mode="card"
        windowHidden={ctx.windowHidden}
        isCardSelected={ctx.isSelected}
        isCanvasZoomPassThrough={ctx.isCanvasZoomPassThrough}
        onActivateCard={
          ctx.onActivateCard ? () => ctx.onActivateCard?.(ctx.widgetId) : undefined
        }
        onRequestFork={slice?.onRequestGraphFork}
        onSubmitInlineComment={slice?.onSubmitInlineComment}
        onOpenSettings={openSettings}
        onOpenFocus={
          slice?.onOpenArtifactFocus
            ? () => slice.onOpenArtifactFocus?.(ctx.widgetId)
            : undefined
        }
      />
    );
  }
  if (ctx.bundle.package.manifest.renderer === 'svg') {
    return renderDefaultContent?.() ?? null;
  }
  if (artifact.kind === 'rich') {
    return (
      <ArtifactVersionedRichContent
        ctx={ctx}
        artifact={artifact}
        allowAiRead={allowAiRead}
        slice={slice}
        openSettings={openSettings}
      />
    );
  }
  if (artifact.kind === 'markdown' || artifact.kind === 'pr') {
    return (
      <ArtifactVersionedSchemaContent
        ctx={ctx}
        artifact={artifact}
        allowAiRead={allowAiRead}
        slice={slice}
        openSettings={openSettings}
      />
    );
  }
  return renderDefaultContent?.() ?? null;
};

export function createArtifactFrameExtension(): WidgetFrameExtension {
  return {
    id: ARTIFACT_FRAME_EXTENSION_ID,
    priority: 10,
    selectCardData: (widgetId, bundle, extensionData) => {
      if (!bundle.package.manifest.artifact) return null;
      return resolveArtifactSlice({ widgetId, extensionData });
    },
    getExtraChromeHeight: (bundle) => {
      if (!bundle.package.manifest.artifact) return null;
      return {
        base: ARTIFACT_SOURCE_BAR_HEIGHT,
        intrinsic: ARTIFACT_SOURCE_BAR_HEIGHT,
        semantic: ARTIFACT_SOURCE_BAR_HEIGHT,
      };
    },
    getFrameAttributes: (ctx) => {
      const artifact = ctx.bundle.package.manifest.artifact;
      if (!artifact) return null;
      const classNames = ['widget-frame-artifact'];
      if (ctx.isLineageHighlighted) classNames.push('artifact-lineage-highlighted');
      if (ctx.isLineageSpawning) classNames.push('artifact-lineage-spawning');
      return {
        classNames,
        dataAttributes: {
          'data-artifact-card': 'true',
          'data-artifact-kind': artifact.kind,
          'data-artifact-version':
            artifact.version !== undefined ? String(artifact.version) : undefined,
          'data-artifact-live-status': getArtifactLiveStatus(artifact),
        },
      };
    },
    resolveSemanticModel: (ctx) => {
      if (!ctx.bundle.package.manifest.artifact) return null;
      return extractArtifactSemanticModel({
        bundle: ctx.bundle,
        widgetState: ctx.widgetState,
        hasAlert: ctx.hasAlert,
        locale: ctx.resolvedLocale,
      });
    },
    onHeaderDoubleClick: (ctx) => {
      if (!ctx.bundle.package.manifest.artifact) return;
      const slice = resolveArtifactSlice(ctx);
      slice?.onOpenArtifactFocus?.(ctx.widgetId);
    },
    renderToolbarActions: (ctx) => {
      const artifact = ctx.bundle.package.manifest.artifact;
      if (!artifact) return null;
      const slice = resolveArtifactSlice(ctx);
      return (
        <ArtifactFrameToolbarActions
          bundle={ctx.bundle}
          widgetId={ctx.widgetId}
          widgetTitle={ctx.widgetTitle}
          widgetState={ctx.widgetState}
          artifact={artifact}
          onOpenArtifactFocus={slice?.onOpenArtifactFocus}
          onArchiveArtifact={slice?.onArchiveArtifact}
        />
      );
    },
    renderSubHeader: (ctx) => {
      const artifact = ctx.bundle.package.manifest.artifact;
      if (!artifact) return null;
      const slice = resolveArtifactSlice(ctx);
      return (
        <ArtifactFrameSubHeader
          bundle={ctx.bundle}
          widgetId={ctx.widgetId}
          widgetTitle={ctx.widgetTitle}
          widgetState={ctx.widgetState}
          artifact={artifact}
          windowHidden={ctx.windowHidden}
          developerMode={ctx.developerMode}
          frameElementRef={ctx.frameElementRef}
          slice={slice}
        />
      );
    },
    renderContent: (ctx, renderDefaultContent) => {
      const artifact = ctx.bundle.package.manifest.artifact;
      if (!artifact) return null;
      const slice = resolveArtifactSlice(ctx);
      return (
        <ArtifactFrameContentSlot
          artifact={artifact}
          ctx={ctx}
          slice={slice}
          renderDefaultContent={renderDefaultContent}
        />
      );
    },
  };
}

const ArtifactVersionedRichContent: React.FC<{
  ctx: WidgetFrameExtensionContext;
  artifact: WidgetArtifactMeta;
  allowAiRead: boolean;
  slice: ArtifactFrameCardSlice | null;
  openSettings?: () => void;
}> = ({ ctx, artifact, allowAiRead, slice, openSettings }) => {
  const versionTrack = useArtifactVersionTrack({
    artifactId: artifact.artifactId,
    version: artifact.version ?? 1,
    title: ctx.widgetTitle,
    widgetState: ctx.widgetState,
    locale: ctx.resolvedLocale,
  });
  const effectiveState =
    versionTrack.isPreviewingHistory && versionTrack.previewSnapshot
      ? versionTrack.previewSnapshot.state
      : ctx.widgetState;
  return (
    <RichArtifactView
      widgetId={ctx.widgetId}
      artifactId={artifact.artifactId}
      artifactVersion={artifact.version ?? 1}
      title={ctx.widgetTitle}
      sourceSessionId={artifact.sourceSessionId ?? null}
      sourceInfo={slice?.sourceInfo ?? null}
      allowAiRead={allowAiRead}
      isHistoricalVersionPreview={versionTrack.isPreviewingHistory}
      widgetState={effectiveState}
      permissions={ctx.bundle.package.manifest.permissions}
      mode="card"
      windowHidden={ctx.windowHidden}
      onSubmitInlineComment={versionTrack.isPreviewingHistory ? undefined : slice?.onSubmitInlineComment}
      onOpenSettings={openSettings}
      onStateChange={
        !versionTrack.isPreviewingHistory && ctx.onUpdateWidgetState
          ? (nextState) => ctx.onUpdateWidgetState?.(ctx.widgetId, nextState)
          : undefined
      }
    />
  );
};

const ArtifactVersionedSchemaContent: React.FC<{
  ctx: WidgetFrameExtensionContext;
  artifact: WidgetArtifactMeta;
  allowAiRead: boolean;
  slice: ArtifactFrameCardSlice | null;
  openSettings?: () => void;
}> = ({ ctx, artifact, allowAiRead, slice, openSettings }) => {
  const currentVersion = artifact.version ?? 1;
  const versionTrack = useArtifactVersionTrack({
    artifactId: artifact.artifactId,
    version: currentVersion,
    title: ctx.widgetTitle,
    widgetState: ctx.widgetState,
    locale: ctx.resolvedLocale,
  });
  const effectiveState =
    versionTrack.isPreviewingHistory && versionTrack.previewSnapshot
      ? versionTrack.previewSnapshot.state
      : ctx.widgetState;
  return (
    <ArtifactInlineCommentSurface
      widgetId={ctx.widgetId}
      artifactId={artifact.artifactId}
      artifactTitle={ctx.widgetTitle}
      artifactKind={artifact.kind}
      version={currentVersion}
      sourceSessionId={artifact.sourceSessionId ?? null}
      sourceInfo={slice?.sourceInfo ?? null}
      allowAiRead={allowAiRead}
      enabled={Boolean(slice?.onSubmitInlineComment) && !versionTrack.isPreviewingHistory}
      enableTextSelection
      enableBlockComments={artifact.kind === 'pr'}
      onSubmitInlineComment={slice?.onSubmitInlineComment}
      onOpenSettings={openSettings}
    >
      {({ onRequestBlockComment, blockCommentLabel }) => (
        <SchemaCard
          title={ctx.widgetTitle}
          state={effectiveState}
          permissions={ctx.bundle.package.manifest.permissions}
          onRequestBlockComment={onRequestBlockComment}
          blockCommentLabel={blockCommentLabel}
          onStateChange={
            !versionTrack.isPreviewingHistory && ctx.onUpdateWidgetState
              ? (nextState) => ctx.onUpdateWidgetState?.(ctx.widgetId, nextState)
              : undefined
          }
        />
      )}
    </ArtifactInlineCommentSurface>
  );
};
