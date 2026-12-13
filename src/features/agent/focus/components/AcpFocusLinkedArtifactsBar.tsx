import React, { useEffect, useRef } from 'react';
import { getArtifactPillLiveBadge } from '../model/acpFocusLinkedArtifacts';
import type { WidgetBundleDto } from '../../../../canvas-runtime/canvasSync'; // TODO(#378)
import { resolveWidgetName, useI18n } from '@shared/i18n';
import './acp-focus-split.css';

export interface AcpFocusLinkedArtifactsBarProps {
  artifacts: readonly WidgetBundleDto[];
  selectedWidgetId: string | null;
  isPreviewActive: boolean;
  newlyDeliveredIds: ReadonlySet<string>;
  onSelectArtifact: (widgetId: string) => void;
  onDeleteArtifact?: (widgetId: string) => void | Promise<void>;
}

export function triggerArtifactPillDelete(
  event: { stopPropagation: () => void },
  widgetId: string,
  onDeleteArtifact?: (widgetId: string) => void | Promise<void>,
): void {
  event.stopPropagation();
  if (onDeleteArtifact) {
    void onDeleteArtifact(widgetId);
  }
}

/**
 * Compact horizontally scrollable pill bar rendered beneath the ACP Focus header/controls
 * whenever the active session has non-archived linked deliverables.
 */
export const AcpFocusLinkedArtifactsBar: React.FC<AcpFocusLinkedArtifactsBarProps> = ({
  artifacts,
  selectedWidgetId,
  isPreviewActive,
  newlyDeliveredIds,
  onSelectArtifact,
  onDeleteArtifact,
}) => {
  const { resolvedLocale, t } = useI18n();
  const fa = t.acpSession.focusArtifacts;
  const ac = t.artifactCard;
  const pillRefs = useRef<Map<string, HTMLDivElement>>(new Map());

  useEffect(() => {
    if (!isPreviewActive || !selectedWidgetId) return;
    const el = pillRefs.current.get(selectedWidgetId);
    if (!el || typeof el.scrollIntoView !== 'function') return;
    const prefersReducedMotion =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    el.scrollIntoView({
      behavior: prefersReducedMotion ? 'auto' : 'smooth',
      block: 'nearest',
      inline: 'nearest',
    });
  }, [isPreviewActive, selectedWidgetId]);

  if (artifacts.length === 0) return null;

  return (
    <div
      className="acp-focus-artifacts-bar"
      data-testid="acp-focus-linked-artifacts-bar"
      role="region"
      aria-label={fa.pillBarAria}
    >
      <span className="acp-focus-artifacts-bar-label">{fa.pillBarLabel}</span>
      <div className="acp-focus-artifacts-scroll" data-testid="acp-focus-linked-artifacts-list">
        {artifacts.map((bundle) => {
          const manifest = bundle.package.manifest;
          const artifact = manifest.artifact;
          if (!artifact) return null;

          const widgetId = manifest.id;
          const title = resolveWidgetName(manifest, resolvedLocale);
          const kindLabel = fa.kindLabels[artifact.kind];
          const versionLabel = ac.versionBadge(artifact.version ?? 1);
          const liveBadge = getArtifactPillLiveBadge(artifact);
          const isSelected = isPreviewActive && selectedWidgetId === widgetId;
          const isNew = newlyDeliveredIds.has(widgetId);

          return (
            <div
              key={widgetId}
              ref={(node) => {
                if (node) {
                  pillRefs.current.set(widgetId, node);
                } else {
                  pillRefs.current.delete(widgetId);
                }
              }}
              className={`acp-focus-artifact-pill ${isSelected ? 'is-selected' : ''} ${
                isNew ? 'is-new-arrival' : ''
              } ${onDeleteArtifact ? 'has-delete-action' : ''}`}
              data-testid="acp-focus-artifact-pill"
              data-widget-id={widgetId}
              data-artifact-kind={artifact.kind}
              data-artifact-version={artifact.version}
              data-selected={isSelected ? 'true' : 'false'}
              data-newly-delivered={isNew ? 'true' : 'false'}
            >
              <button
                type="button"
                className="acp-focus-artifact-pill-main"
                data-testid="acp-focus-artifact-pill-select"
                aria-pressed={isSelected}
                title={fa.pillSelectTitle(title)}
                onClick={() => onSelectArtifact(widgetId)}
              >
                <span
                  className="acp-focus-artifact-pill-kind"
                  data-artifact-badge-kind={artifact.kind}
                >
                  {kindLabel}
                </span>
                <span className="acp-focus-artifact-pill-title">{title}</span>
                <span className="acp-focus-artifact-pill-version">{versionLabel}</span>
                {liveBadge === 'live' && (
                  <span
                    className="acp-focus-artifact-pill-live is-active"
                    data-testid="acp-focus-artifact-pill-live"
                  >
                    <span className="acp-focus-artifact-pill-live-dot" aria-hidden="true" />
                    <span>{fa.liveBadgeActive}</span>
                  </span>
                )}
                {liveBadge === 'pending' && (
                  <span
                    className="acp-focus-artifact-pill-live is-pending"
                    data-testid="acp-focus-artifact-pill-pending"
                  >
                    <span>{fa.liveBadgePending}</span>
                  </span>
                )}
                {isNew && (
                  <span
                    className="acp-focus-artifact-pill-new"
                    data-testid="acp-focus-artifact-pill-new"
                  >
                    {fa.newArrivalBadge}
                  </span>
                )}
              </button>
              {onDeleteArtifact && (
                <button
                  type="button"
                  className="acp-focus-artifact-pill-delete"
                  data-testid="acp-focus-artifact-pill-delete"
                  aria-label={fa.pillDeleteAria(title)}
                  title={fa.pillDeleteTitle(title)}
                  onClick={(e) => triggerArtifactPillDelete(e, widgetId, onDeleteArtifact)}
                >
                  <span aria-hidden="true">×</span>
                </button>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
};
