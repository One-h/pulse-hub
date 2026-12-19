import React, { useEffect, useId, useMemo, useState } from 'react';
import type { CascadeArtifactsPolicy } from '@contracts';
import { useI18n } from '@shared/i18n';
import type { ArchivableSessionCandidate } from '../model/batchArchive';
import '@shared/ui/confirm-modal.css';
import './batch-archive-modal.css';

export interface BatchArchiveConfirmOptions {
  sessionIds: string[];
  cascadeArtifacts: Extract<CascadeArtifactsPolicy, 'archive' | 'keep'>;
  rearrangeAfter: boolean;
}

export interface BatchArchiveSessionsModalProps {
  open: boolean;
  canvasName: string;
  candidates: readonly ArchivableSessionCandidate[];
  busy?: boolean;
  onConfirm: (options: BatchArchiveConfirmOptions) => void | Promise<void>;
  onCancel: () => void;
}

export const BatchArchiveSessionsModal: React.FC<BatchArchiveSessionsModalProps> = ({
  open,
  canvasName,
  candidates,
  busy = false,
  onConfirm,
  onCancel,
}) => {
  const { t } = useI18n();
  const copy = t.acpSession.batchArchiveModal;
  const titleId = useId();
  const radioName = useId();

  const [selectedIds, setSelectedIds] = useState<Set<string>>(
    () => new Set(open ? candidates.map((c) => c.sessionId) : []),
  );
  const [policy, setPolicy] = useState<'archive' | 'keep'>('archive');
  const [rearrangeAfter, setRearrangeAfter] = useState(true);

  const candidateIdKey = useMemo(
    () => candidates.map((c) => c.sessionId).join('|'),
    [candidates],
  );

  useEffect(() => {
    if (!open) return;
    setSelectedIds(new Set(candidates.map((c) => c.sessionId)));
    setPolicy('archive');
    setRearrangeAfter(true);
  }, [open, candidateIdKey]);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (!busy) onCancel();
      }
    };
    window.addEventListener('keydown', handleKeyDown, { capture: true });
    return () => window.removeEventListener('keydown', handleKeyDown, { capture: true });
  }, [busy, onCancel, open]);

  if (!open) return null;

  const selectedList = candidates
    .filter((c) => selectedIds.has(c.sessionId))
    .map((c) => c.sessionId);
  const allSelected = candidates.length > 0 && selectedList.length === candidates.length;

  const toggleOne = (sessionId: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(sessionId)) {
        next.delete(sessionId);
      } else {
        next.add(sessionId);
      }
      return next;
    });
  };

  const handleSelectAll = () => {
    setSelectedIds(new Set(candidates.map((c) => c.sessionId)));
  };

  const handleDeselectAll = () => {
    setSelectedIds(new Set());
  };

  const handleConfirm = () => {
    if (busy || selectedList.length === 0) return;
    void onConfirm({
      sessionIds: selectedList,
      cascadeArtifacts: policy,
      rearrangeAfter,
    });
  };

  return (
    <div
      className="modal-backdrop confirm-modal-backdrop"
      data-testid="batch-archive-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !busy) {
          onCancel();
        }
      }}
    >
      <div
        className="modal-card batch-archive-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        data-testid="batch-archive-modal"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="confirm-modal-header">
          <div className="confirm-modal-title-group">
            <span className="confirm-modal-icon tone-accent" aria-hidden="true">
              ✓
            </span>
            <h2 id={titleId} className="confirm-modal-title">
              {copy.title}
            </h2>
          </div>
          <button
            type="button"
            className="icon-btn"
            aria-label={copy.closeAria}
            disabled={busy}
            onClick={onCancel}
          >
            ✕
          </button>
        </div>

        <div className="confirm-modal-body">
          {candidates.length === 0 ? (
            <div className="batch-archive-empty" data-testid="batch-archive-empty">
              <div className="batch-archive-empty-title">{copy.emptyTitle}</div>
              <div className="batch-archive-empty-hint">{copy.emptyHint}</div>
            </div>
          ) : (
            <>
              <div className="confirm-modal-message" data-testid="batch-archive-subtitle">
                {copy.subtitle(canvasName, candidates.length)}
              </div>

              <div className="batch-archive-toolbar">
                <span
                  className="batch-archive-selected-summary"
                  data-testid="batch-archive-selected-summary"
                >
                  {copy.selectedSummary(selectedList.length, candidates.length)}
                </span>
                <div className="batch-archive-toolbar-actions">
                  <button
                    type="button"
                    className="batch-archive-link-btn"
                    data-testid="batch-archive-select-all"
                    disabled={busy || allSelected}
                    onClick={handleSelectAll}
                  >
                    {copy.selectAllBtn}
                  </button>
                  <button
                    type="button"
                    className="batch-archive-link-btn"
                    data-testid="batch-archive-deselect-all"
                    disabled={busy || selectedList.length === 0}
                    onClick={handleDeselectAll}
                  >
                    {copy.deselectAllBtn}
                  </button>
                </div>
              </div>

              <div
                className="batch-archive-list"
                role="list"
                data-testid="batch-archive-session-list"
              >
                {candidates.map((cand) => {
                  const checked = selectedIds.has(cand.sessionId);
                  return (
                    <label
                      key={cand.sessionId}
                      role="listitem"
                      className={`batch-archive-row ${checked ? 'is-selected' : ''}`}
                      data-testid={`batch-archive-row-${cand.sessionId}`}
                    >
                      <input
                        type="checkbox"
                        data-testid={`batch-archive-check-${cand.sessionId}`}
                        checked={checked}
                        disabled={busy}
                        onChange={() => toggleOne(cand.sessionId)}
                      />
                      <span className="batch-archive-row-main">
                        <span className="batch-archive-row-title" title={cand.title}>
                          {cand.title}
                        </span>
                        <span className="batch-archive-row-badges">
                          <span
                            className={`batch-archive-status-pill status-${cand.effectiveStatus}`}
                          >
                            {cand.effectiveStatus === 'done' ? copy.statusDone : copy.statusIdle}
                          </span>
                          <span
                            className={`batch-archive-artifact-chip ${
                              cand.linkedArtifactCount === 0 ? 'is-empty' : ''
                            }`}
                            data-testid={`batch-archive-artifacts-${cand.sessionId}`}
                          >
                            {cand.linkedArtifactCount > 0
                              ? copy.linkedArtifactsCount(cand.linkedArtifactCount)
                              : copy.noLinkedArtifacts}
                          </span>
                        </span>
                      </span>
                    </label>
                  );
                })}
              </div>

              <div className="session-cascade-options" role="radiogroup">
                <label
                  className={`session-cascade-option ${policy === 'archive' ? 'is-selected' : ''}`}
                  data-testid="batch-archive-option-archive"
                >
                  <input
                    type="radio"
                    name={radioName}
                    value="archive"
                    checked={policy === 'archive'}
                    disabled={busy}
                    onChange={() => setPolicy('archive')}
                  />
                  <span className="session-cascade-option-copy">
                    <span className="session-cascade-option-title">{copy.optionArchiveTitle}</span>
                    <span className="session-cascade-option-desc">{copy.optionArchiveDesc}</span>
                  </span>
                </label>

                <label
                  className={`session-cascade-option ${policy === 'keep' ? 'is-selected' : ''}`}
                  data-testid="batch-archive-option-keep"
                >
                  <input
                    type="radio"
                    name={radioName}
                    value="keep"
                    checked={policy === 'keep'}
                    disabled={busy}
                    onChange={() => setPolicy('keep')}
                  />
                  <span className="session-cascade-option-copy">
                    <span className="session-cascade-option-title">{copy.optionKeepTitle}</span>
                    <span className="session-cascade-option-desc">{copy.optionKeepDesc}</span>
                  </span>
                </label>
              </div>

              <label
                className="session-cascade-checkbox-card batch-archive-rearrange-toggle"
                data-testid="batch-archive-rearrange-toggle"
              >
                <input
                  type="checkbox"
                  data-testid="batch-archive-rearrange-checkbox"
                  checked={rearrangeAfter}
                  disabled={busy}
                  onChange={(e) => setRearrangeAfter(e.target.checked)}
                />
                <span className="session-cascade-checkbox-copy">
                  <span className="session-cascade-checkbox-title">
                    {copy.rearrangeAfterLabel}
                  </span>
                  <span className="session-cascade-checkbox-hint">{copy.rearrangeAfterHint}</span>
                </span>
              </label>
            </>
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
              data-testid="batch-archive-cancel"
              disabled={busy}
              onClick={onCancel}
            >
              {copy.cancelBtn}
            </button>
            <button
              type="button"
              className="primary-btn"
              data-testid="batch-archive-confirm"
              disabled={busy || selectedList.length === 0}
              onClick={handleConfirm}
            >
              {busy ? copy.busyBtn : copy.confirmBtn(selectedList.length)}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
