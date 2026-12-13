import React, { useEffect, useMemo, useState } from 'react';
import {
  formatArchivedRelativeTime,
  getArtifactKindBadgeLabel,
} from '../../model/artifactDeliverables';
import type { CanvasInfo } from '@contracts';
import type { WidgetBundleDto } from '../../../../canvas-runtime/canvasSync'; // TODO(#378)
import { resolveCanvasDisplayName, resolveWidgetName, useI18n } from '@shared/i18n';
import '../../components/artifact-card.css';
import './archived-artifacts.css';

export interface ArchivedArtifactsSectionProps {
  archivedArtifacts: readonly WidgetBundleDto[];
  canvases: readonly CanvasInfo[];
  onPreviewArtifact: (widgetId: string) => void;
  onRestoreArtifact: (widgetId: string) => void | Promise<unknown>;
  onDeleteArchivedArtifact: (widgetId: string) => void | Promise<unknown>;
  onClearArchivedArtifacts: () => void | Promise<unknown>;
  onRestored?: () => void;
}

export const ArchivedArtifactsSection: React.FC<ArchivedArtifactsSectionProps> = ({
  archivedArtifacts,
  canvases,
  onPreviewArtifact,
  onRestoreArtifact,
  onDeleteArchivedArtifact,
  onClearArchivedArtifacts,
  onRestored,
}) => {
  const { resolvedLocale, t } = useI18n();
  const copy = t.artifactCard.archivedDrawer;
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  useEffect(() => {
    if (
      confirmDeleteId &&
      !archivedArtifacts.some((b) => b.package.manifest.id === confirmDeleteId)
    ) {
      setConfirmDeleteId(null);
    }
  }, [archivedArtifacts, confirmDeleteId]);

  const canvasNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const c of canvases) {
      map.set(c.id, resolveCanvasDisplayName(c, resolvedLocale));
    }
    return map;
  }, [canvases, resolvedLocale]);

  return (
    <section
      className="archived-artifacts-section"
      aria-label={copy.sectionTitle}
      data-testid="archived-artifacts-section"
    >
      <div className="add-card-col-header">
        <span>{copy.sectionTitle}</span>
        <div className="archived-artifacts-header-right">
          {archivedArtifacts.length > 0 && (
            <button
              type="button"
              className="archived-artifacts-clear-btn"
              data-testid="archived-artifacts-clear-all-btn"
              title={copy.clearAllTitle}
              onClick={() => void onClearArchivedArtifacts()}
            >
              {copy.clearAllBtn}
            </button>
          )}
          <span className="add-card-col-count" data-testid="archived-artifacts-count">
            {archivedArtifacts.length}
          </span>
        </div>
      </div>

      {archivedArtifacts.length === 0 ? (
        <div className="canvas-popover-empty" data-testid="archived-artifacts-empty">
          {copy.empty}
        </div>
      ) : (
        <div className="archived-artifacts-list" data-testid="archived-artifacts-list">
          {archivedArtifacts.map((bundle) => {
            const manifest = bundle.package.manifest;
            const widgetId = manifest.id;
            const artifact = manifest.artifact;
            if (!artifact) return null;
            const title = resolveWidgetName(manifest, resolvedLocale);
            const kindLabel = getArtifactKindBadgeLabel(artifact.kind, resolvedLocale);
            const originCanvasId = artifact.archivedFromCanvasId?.trim() || 'default';
            const originCanvasName =
              canvasNameById.get(originCanvasId) ?? t.canvasSwitcher.defaultCanvasName;
            const archivedTimeText = formatArchivedRelativeTime(
              artifact.archivedAt,
              Date.now(),
              resolvedLocale,
            );
            const isConfirming = confirmDeleteId === widgetId;

            return (
              <div
                key={widgetId}
                className="archived-artifact-row"
                data-testid="archived-artifact-item"
                data-widget-id={widgetId}
                data-artifact-kind={artifact.kind}
              >
                <div className="archived-artifact-meta">
                  <div className="archived-artifact-top">
                    <span
                      className="artifact-kind-badge"
                      data-artifact-badge-kind={artifact.kind}
                    >
                      {kindLabel}
                    </span>
                    <span className="archived-artifact-title" title={title}>
                      {title}
                    </span>
                  </div>
                  <div className="archived-artifact-sub">
                    <span className="archived-artifact-canvas" title={originCanvasName}>
                      {copy.originalCanvasLabel(originCanvasName)}
                    </span>
                    <span className="archived-artifact-sep">·</span>
                    <span>{archivedTimeText}</span>
                  </div>
                </div>

                <div className="archived-artifact-actions">
                  {!isConfirming ? (
                    <>
                      <button
                        type="button"
                        className="mini-btn"
                        data-testid="archived-artifact-preview-btn"
                        title={copy.previewTitle}
                        onClick={() => {
                          onPreviewArtifact(widgetId);
                          onRestored?.();
                        }}
                      >
                        {copy.previewBtn}
                      </button>
                      <button
                        type="button"
                        className="mini-btn"
                        data-testid="archived-artifact-restore-btn"
                        title={copy.restoreTitle}
                        onClick={() => {
                          void Promise.resolve(onRestoreArtifact(widgetId)).then((res) => {
                            if (res) {
                              onRestored?.();
                            }
                          });
                        }}
                      >
                        {copy.restoreBtn}
                      </button>
                      <button
                        type="button"
                        className="mini-btn mini-btn-danger"
                        data-testid="archived-artifact-delete-btn"
                        onClick={() => setConfirmDeleteId(widgetId)}
                      >
                        {copy.deleteBtn}
                      </button>
                    </>
                  ) : (
                    <>
                      <button
                        type="button"
                        className="mini-btn mini-btn-danger is-confirm"
                        data-testid="archived-artifact-confirm-delete-btn"
                        onClick={() => {
                          setConfirmDeleteId(null);
                          void onDeleteArchivedArtifact(widgetId);
                        }}
                      >
                        {copy.confirmDeleteBtn}
                      </button>
                      <button
                        type="button"
                        className="mini-btn"
                        data-testid="archived-artifact-cancel-delete-btn"
                        onClick={() => setConfirmDeleteId(null)}
                      >
                        {copy.cancelDeleteBtn}
                      </button>
                    </>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
};
