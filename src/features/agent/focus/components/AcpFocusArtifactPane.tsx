import React from 'react';
import {
  ArtifactLiveControls,
  ArtifactPreviewBody,
  ArtifactSourceFileControls,
  ArtifactSourceMissingBanner,
  artifactHelpers,
  type ArtifactInlineCommentSubmitHandler,
  type ArtifactSourceUiState,
  type GraphForkRequestPayload,
  type ParentCardResolution,
} from '@features/artifacts';
import type { ActionAdoptSignal, ActionExecutionOutcome } from '@features/widgets';
import type { WidgetBundle } from '@contracts';
import { resolveWidgetName, useI18n } from '@shared/i18n';
import { useDeveloperMode } from '@shared/lib/developerMode';
import type { DesignTokens } from '@shared/theme/tokens';
import './acp-focus-split.css';

export interface AcpFocusArtifactPaneProps {
  bundle: WidgetBundle;
  tokens: DesignTokens;
  windowHidden: boolean;
  lowPower: boolean;
  lastActionOutcome: ActionExecutionOutcome | null;
  lastAdoptedAiAction?: ActionAdoptSignal | null;
  developerMode?: boolean;
  liveBusy?: boolean;
  sourceFileState?: ArtifactSourceUiState | null;
  sourceInfo?: ParentCardResolution | null;
  onReloadSourceFile?: (widgetId: string) => void;
  onRevealSourceFile?: (widgetId: string) => void;
  onExportSourceFile?: (widgetId: string) => void;
  onLocateOnCanvas?: (bundle: WidgetBundle) => void | Promise<void>;
  onOpenFullscreen?: (widgetId: string) => void;
  onDeleteArtifact?: (widgetId: string) => void | Promise<void>;
  onCollapseSplit: () => void;
  onRequestActivateLive?: (widgetId: string) => void;
  onPauseLive?: (widgetId: string) => void;
  onRefreshLive?: (widgetId: string) => void;
  onPromoteArtifact?: (widgetId: string) => void;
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

/**
 * Right-hand (or narrow-tab) artifact preview pane inside `AcpFocusModal`.
 * Shares `ArtifactPreviewBody` and `ArtifactLiveControls` with `ArtifactFocusModal`.
 */
export const AcpFocusArtifactPane: React.FC<AcpFocusArtifactPaneProps> = ({
  bundle,
  tokens,
  windowHidden,
  lowPower,
  lastActionOutcome,
  lastAdoptedAiAction = null,
  developerMode,
  liveBusy = false,
  sourceFileState = null,
  sourceInfo = null,
  onReloadSourceFile,
  onRevealSourceFile,
  onExportSourceFile,
  onLocateOnCanvas,
  onOpenFullscreen,
  onDeleteArtifact,
  onCollapseSplit,
  onRequestActivateLive,
  onPauseLive,
  onRefreshLive,
  onPromoteArtifact,
  onRequestGraphFork,
  onSubmitInlineComment,
  onOpenWidgetConfig,
  onUpdateWidgetState,
  onSandboxStateUpdate,
  onTriggerActionById,
}) => {
  const { resolvedLocale, t } = useI18n();
  const isDevMode = useDeveloperMode(developerMode);
  const fa = t.acpSession.focusArtifacts;
  const ac = t.artifactCard;

  const manifest = bundle.package.manifest;
  const artifact = manifest.artifact;
  if (!artifact) return null;

  const widgetId = manifest.id;
  const title = resolveWidgetName(manifest, resolvedLocale);
  const kindLabel = fa.kindLabels[artifact.kind];
  const versionLabel = ac.versionBadge(artifact.version ?? 1);
  const liveStatus = artifactHelpers.getArtifactLiveStatus(artifact);
  const hasLiveProposal = artifactHelpers.hasArtifactLiveProposal(artifact);
  const archived = artifactHelpers.isArchivedArtifact(bundle);
  const showLiveRow =
    (!archived && hasLiveProposal && liveStatus !== 'active' && Boolean(onRequestActivateLive)) ||
    liveStatus === 'active' ||
    artifactHelpers.isFileBackedArtifact(artifact);

  return (
    <section
      className="acp-focus-artifact-pane"
      data-testid="acp-focus-artifact-pane"
      data-widget-id={widgetId}
      data-artifact-kind={artifact.kind}
      data-artifact-version={artifact.version}
      aria-label={fa.previewRegionAria(title)}
    >
      <div className="acp-focus-artifact-pane-header">
        <div className="acp-focus-artifact-pane-title-group">
          <span
            className="artifact-kind-badge"
            data-artifact-badge-kind={artifact.kind}
            data-testid="acp-focus-artifact-kind-badge"
          >
            {kindLabel}
          </span>
          <span
            className="artifact-version-pill"
            data-testid="acp-focus-artifact-version-pill"
          >
            {versionLabel}
          </span>
          <h3 className="acp-focus-artifact-pane-title" title={title}>
            {title}
          </h3>
          {isDevMode && (
            <code
              className="artifact-focus-dev-meta"
              data-testid="acp-focus-artifact-dev-meta"
              title={artifact.sourcePath ?? widgetId}
            >
              {artifact.artifactId} · {manifest.renderer}
            </code>
          )}
        </div>

        <div className="acp-focus-artifact-pane-actions">
          {onLocateOnCanvas && (
            <button
              type="button"
              className="ghost-btn acp-focus-pane-btn"
              data-testid="acp-focus-artifact-locate-btn"
              title={fa.locateOnCanvasTitle}
              onClick={() => void onLocateOnCanvas(bundle)}
            >
              {fa.locateOnCanvasBtn}
            </button>
          )}
          {onOpenFullscreen && (
            <button
              type="button"
              className="ghost-btn acp-focus-pane-btn"
              data-testid="acp-focus-artifact-fullscreen-btn"
              title={fa.openFullscreenTitle}
              onClick={() => onOpenFullscreen(widgetId)}
            >
              {fa.openFullscreenBtn}
            </button>
          )}
          {onDeleteArtifact && (
            <button
              type="button"
              className="ghost-btn acp-focus-pane-btn acp-focus-pane-btn-danger"
              data-testid="acp-focus-artifact-delete-btn"
              title={fa.deleteArtifactTitle}
              aria-label={fa.deleteArtifactAria(title)}
              onClick={() => void onDeleteArtifact(widgetId)}
            >
              {fa.deleteArtifactBtn}
            </button>
          )}
          <button
            type="button"
            className="ghost-btn acp-focus-pane-btn"
            data-testid="acp-focus-artifact-collapse-btn"
            title={fa.collapseSplitTitle}
            onClick={onCollapseSplit}
          >
            {fa.collapseSplitBtn}
          </button>
        </div>
      </div>

      {showLiveRow && (
        <div
          className="acp-focus-artifact-live-row"
          data-testid="acp-focus-artifact-live-row"
        >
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
            testIdPrefix="acp-focus-artifact"
            onRequestActivateLive={onRequestActivateLive}
            onPauseLive={onPauseLive}
            onRefreshLive={onRefreshLive}
            onPromoteArtifact={onPromoteArtifact}
          />
        </div>
      )}

      {artifactHelpers.isFileBackedArtifact(artifact) && sourceFileState?.status === 'missing' && (
        <ArtifactSourceMissingBanner sourcePath={artifact.sourcePath} variant="focus" />
      )}

      <ArtifactPreviewBody
        bundle={bundle}
        sourceInfo={sourceInfo}
        tokens={tokens}
        windowHidden={windowHidden}
        lowPower={lowPower}
        lastActionOutcome={lastActionOutcome}
        lastAdoptedAiAction={lastAdoptedAiAction}
        developerMode={isDevMode}
        variant="split"
        bodyTestId="acp-focus-artifact-body"
        onRequestGraphFork={onRequestGraphFork}
        onSubmitInlineComment={onSubmitInlineComment}
        onOpenSettings={onOpenWidgetConfig ? () => onOpenWidgetConfig(bundle) : undefined}
        onUpdateWidgetState={onUpdateWidgetState}
        onSandboxStateUpdate={onSandboxStateUpdate}
        onTriggerActionById={onTriggerActionById}
      />
    </section>
  );
};
