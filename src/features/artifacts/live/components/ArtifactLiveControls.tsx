import React from 'react';
import {
  formatArtifactLiveStatusLabel,
  getArtifactLiveStatus,
  hasArtifactLiveProposal,
  isArchivedArtifact,
} from '../../model/artifactDeliverables';
import type { WidgetBundleDto } from '../../../../canvas-runtime/canvasSync'; // TODO(#378)
import { resolveWidgetName, useI18n } from '@shared/i18n';

export interface ArtifactLiveControlsProps {
  bundle: WidgetBundleDto;
  liveBusy?: boolean;
  /** Prefix for `data-testid` attributes (e.g. `'artifact-focus'` or `'acp-focus-artifact'`). */
  testIdPrefix?: string;
  onRequestActivateLive?: (widgetId: string) => void;
  onPauseLive?: (widgetId: string) => void;
  onRefreshLive?: (widgetId: string) => void;
  onPromoteArtifact?: (widgetId: string) => void;
  onAfterPromote?: () => void;
}

/**
 * Shared live-monitoring approval & status controls used by both `ArtifactFocusModal`
 * and `AcpFocusArtifactPane`.
 */
export const ArtifactLiveControls: React.FC<ArtifactLiveControlsProps> = ({
  bundle,
  liveBusy = false,
  testIdPrefix = 'artifact-focus',
  onRequestActivateLive,
  onPauseLive,
  onRefreshLive,
  onPromoteArtifact,
  onAfterPromote,
}) => {
  const { resolvedLocale, t } = useI18n();
  const ac = t.artifactCard;
  const manifest = bundle.package.manifest;
  const artifact = manifest.artifact;
  if (!artifact) return null;

  const widgetId = manifest.id;
  const title = resolveWidgetName(manifest, resolvedLocale);
  const archived = isArchivedArtifact(bundle);
  const liveStatus = getArtifactLiveStatus(artifact);
  const hasLiveProposal = hasArtifactLiveProposal(artifact);
  const liveLabel =
    liveStatus === 'active' ? formatArtifactLiveStatusLabel(manifest, resolvedLocale) : null;
  const hasPullSources = (manifest.sources?.length ?? 0) > 0;

  if (!archived && hasLiveProposal && liveStatus !== 'active' && onRequestActivateLive) {
    return (
      <div className="artifact-live-controls">
        <button
          type="button"
          className="artifact-live-btn artifact-live-btn--enable"
          data-testid={`${testIdPrefix}-live-enable-btn`}
          disabled={liveBusy}
          onClick={() => onRequestActivateLive(widgetId)}
        >
          <span className="artifact-live-spark" aria-hidden="true">
            ●
          </span>
          <span>
            {liveStatus === 'pending_approval' ? ac.live.enableBtn : ac.live.resumeBtn}
          </span>
        </button>
      </div>
    );
  }

  if (liveStatus === 'active') {
    return (
      <div className="artifact-live-controls">
        <span className="artifact-live-status-chip" data-testid={`${testIdPrefix}-live-chip`}>
          <span className="artifact-live-dot" aria-hidden="true" />
          <span>{liveLabel}</span>
        </span>
        {hasPullSources && onRefreshLive && (
          <button
            type="button"
            className="artifact-live-btn artifact-live-btn--icon"
            data-testid={`${testIdPrefix}-live-refresh-btn`}
            disabled={liveBusy}
            title={ac.live.refreshBtnTitle}
            aria-label={ac.live.refreshBtnAria(title)}
            onClick={() => onRefreshLive(widgetId)}
          >
            ↻
          </button>
        )}
        {onPauseLive && (
          <button
            type="button"
            className="artifact-live-btn"
            data-testid={`${testIdPrefix}-live-pause-btn`}
            disabled={liveBusy}
            title={ac.live.pauseBtnTitle}
            onClick={() => onPauseLive(widgetId)}
          >
            {ac.live.pauseBtn}
          </button>
        )}
        {onPromoteArtifact && (
          <button
            type="button"
            className="artifact-live-btn artifact-live-btn--promote"
            data-testid={`${testIdPrefix}-live-promote-btn`}
            disabled={liveBusy}
            title={ac.live.promoteBtnTitle}
            onClick={() => {
              onPromoteArtifact(widgetId);
              onAfterPromote?.();
            }}
          >
            {ac.live.promoteBtn}
          </button>
        )}
      </div>
    );
  }

  return null;
};
