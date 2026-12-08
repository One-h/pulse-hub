import React, { useEffect, useId, useState } from 'react';
import { getArtifactKindBadgeLabel } from '../canvas-runtime/artifactDeliverables';
import type { CascadeArtifactsPolicy } from '../generated/protocol';
import type { SessionCascadeDialogState } from '../hooks/useSessionCascadeDialog';
import { resolveWidgetName, useI18n } from '../i18n';
import '../styles/confirm-modal.css';
import '../styles/artifact-card.css';
import '../styles/archived-artifacts.css';

export interface SessionCascadeModalProps {
  dialog: SessionCascadeDialogState | null;
  busy?: boolean;
  onConfirm: (policy: CascadeArtifactsPolicy) => void | Promise<void>;
  onCancel: () => void;
}

const MAX_PREVIEW_CHIPS = 5;

export const SessionCascadeModal: React.FC<SessionCascadeModalProps> = ({
  dialog,
  busy = false,
  onConfirm,
  onCancel,
}) => {
  const { resolvedLocale, t } = useI18n();
  const cm = t.acpSession.cascadeModal;
  const titleId = useId();
  const radioName = useId();

  const [archiveLinked, setArchiveLinked] = useState(true);
  const [deletePolicy, setDeletePolicy] = useState<CascadeArtifactsPolicy>('archive');

  useEffect(() => {
    if (!dialog) return;
    setArchiveLinked(true);
    setDeletePolicy('archive');
  }, [dialog]);

  useEffect(() => {
    if (!dialog) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (!busy) onCancel();
      }
    };
    window.addEventListener('keydown', handleKeyDown, { capture: true });
    return () => window.removeEventListener('keydown', handleKeyDown, { capture: true });
  }, [busy, dialog, onCancel]);

  if (!dialog) return null;

  const { mode, session, linkedArtifacts } = dialog;
  const count = linkedArtifacts.length;
  const isDeleteMode = mode === 'delete';
  const previewItems = linkedArtifacts.slice(0, MAX_PREVIEW_CHIPS);
  const remainingCount = Math.max(0, count - previewItems.length);
  const activePolicy: CascadeArtifactsPolicy = isDeleteMode
    ? deletePolicy
    : archiveLinked
      ? 'archive'
      : 'keep';

  const handleConfirm = () => {
    if (busy) return;
    void onConfirm(activePolicy);
  };

  return (
    <div
      className="modal-backdrop confirm-modal-backdrop"
      data-testid="session-cascade-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !busy) {
          onCancel();
        }
      }}
    >
      <div
        className="modal-card session-cascade-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        data-testid="session-cascade-modal"
        data-cascade-mode={mode}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="confirm-modal-header">
          <div className="confirm-modal-title-group">
            <span
              className={`confirm-modal-icon ${isDeleteMode ? 'tone-danger' : 'tone-accent'}`}
              aria-hidden="true"
            >
              {isDeleteMode ? '!' : 'i'}
            </span>
            <h2 id={titleId} className="confirm-modal-title">
              {isDeleteMode ? cm.deleteTitle : cm.archiveTitle}
            </h2>
          </div>
          <button
            type="button"
            className="icon-btn"
            aria-label={cm.closeAria}
            disabled={busy}
            onClick={onCancel}
          >
            ✕
          </button>
        </div>

        <div className="confirm-modal-body">
          <div className="confirm-modal-message" data-testid="session-cascade-subtitle">
            {isDeleteMode
              ? cm.deleteSubtitle(session.title, count)
              : cm.archiveSubtitle(session.title, count)}
          </div>

          <div className="session-cascade-linked-box" data-testid="session-cascade-linked-list">
            <div className="session-cascade-linked-heading">{cm.linkedListHeading(count)}</div>
            <div className="session-cascade-chips">
              {previewItems.map((bundle) => {
                const artifact = bundle.package.manifest.artifact;
                if (!artifact) return null;
                const title = resolveWidgetName(bundle.package.manifest, resolvedLocale);
                return (
                  <span
                    key={bundle.package.manifest.id}
                    className="session-cascade-chip"
                    data-testid="session-cascade-artifact-chip"
                  >
                    <span
                      className="artifact-kind-badge"
                      data-artifact-badge-kind={artifact.kind}
                    >
                      {getArtifactKindBadgeLabel(artifact.kind, resolvedLocale)}
                    </span>
                    <span className="session-cascade-chip-title" title={title}>
                      {title}
                    </span>
                  </span>
                );
              })}
              {remainingCount > 0 && (
                <span className="session-cascade-chip-more">
                  {cm.moreArtifactsHint(remainingCount)}
                </span>
              )}
            </div>
          </div>

          {!isDeleteMode ? (
            <label className="session-cascade-checkbox-card" data-testid="cascade-archive-toggle">
              <input
                type="checkbox"
                data-testid="cascade-archive-checkbox"
                checked={archiveLinked}
                disabled={busy}
                onChange={(e) => setArchiveLinked(e.target.checked)}
              />
              <span className="session-cascade-checkbox-copy">
                <span className="session-cascade-checkbox-title">
                  {cm.archiveCheckboxLabel(count)}
                </span>
                <span className="session-cascade-checkbox-hint">{cm.archiveCheckboxHint}</span>
              </span>
            </label>
          ) : (
            <div className="session-cascade-options" role="radiogroup">
              <label
                className={`session-cascade-option ${deletePolicy === 'keep' ? 'is-selected' : ''}`}
                data-testid="cascade-option-keep"
              >
                <input
                  type="radio"
                  name={radioName}
                  value="keep"
                  checked={deletePolicy === 'keep'}
                  disabled={busy}
                  onChange={() => setDeletePolicy('keep')}
                />
                <span className="session-cascade-option-copy">
                  <span className="session-cascade-option-title">{cm.deleteOptionKeepTitle}</span>
                  <span className="session-cascade-option-desc">{cm.deleteOptionKeepDesc}</span>
                </span>
              </label>

              <label
                className={`session-cascade-option ${deletePolicy === 'archive' ? 'is-selected' : ''}`}
                data-testid="cascade-option-archive"
              >
                <input
                  type="radio"
                  name={radioName}
                  value="archive"
                  checked={deletePolicy === 'archive'}
                  disabled={busy}
                  onChange={() => setDeletePolicy('archive')}
                />
                <span className="session-cascade-option-copy">
                  <span className="session-cascade-option-title">
                    {cm.deleteOptionArchiveTitle}
                  </span>
                  <span className="session-cascade-option-desc">
                    {cm.deleteOptionArchiveDesc}
                  </span>
                </span>
              </label>

              <label
                className={`session-cascade-option is-danger ${deletePolicy === 'delete' ? 'is-selected' : ''}`}
                data-testid="cascade-option-delete"
              >
                <input
                  type="radio"
                  name={radioName}
                  value="delete"
                  checked={deletePolicy === 'delete'}
                  disabled={busy}
                  onChange={() => setDeletePolicy('delete')}
                />
                <span className="session-cascade-option-copy">
                  <span className="session-cascade-option-title">
                    {cm.deleteOptionDeleteTitle}
                  </span>
                  <span className="session-cascade-option-desc">{cm.deleteOptionDeleteDesc}</span>
                </span>
              </label>
            </div>
          )}
        </div>

        <div className="confirm-modal-footer">
          <span className="confirm-modal-shortcuts" aria-hidden="true">
            <span className="confirm-modal-shortcut-pill">Esc</span>
          </span>
          <div className="modal-actions">
            <button
              type="button"
              className="ghost-btn"
              data-testid="session-cascade-cancel"
              disabled={busy}
              onClick={onCancel}
            >
              {cm.cancelBtn}
            </button>
            <button
              type="button"
              className={
                isDeleteMode ? 'confirm-modal-danger-btn' : 'primary-btn'
              }
              data-testid="session-cascade-confirm"
              disabled={busy}
              onClick={handleConfirm}
            >
              {busy ? t.common.executing : isDeleteMode ? cm.deleteConfirmBtn : cm.archiveConfirmBtn}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
