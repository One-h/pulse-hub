import React, { useEffect, useState } from 'react';
import type { GraphForkRequestPayload } from '../canvas-runtime/artifactGraph';
import { useI18n } from '../i18n';
import type { DetectedAcpAgent } from '../theme/agentConfig';
import '../styles/artifact-graph.css';

export interface ArtifactGraphForkSubmitInput {
  title: string;
  prompt: string;
  engine?: string;
}

export interface ArtifactGraphForkModalProps {
  request: GraphForkRequestPayload | null;
  agents: readonly DetectedAcpAgent[];
  submitting: boolean;
  onSubmit: (request: GraphForkRequestPayload, input: ArtifactGraphForkSubmitInput) => Promise<void>;
  onClose: () => void;
}

const FALLBACK_ENGINES: Array<{ id: string; label: string }> = [
  { id: 'claude', label: 'Claude Code' },
  { id: 'codex', label: 'Codex' },
  { id: 'agy', label: 'Antigravity' },
  { id: 'opencode', label: 'OpenCode' },
  { id: 'dsh', label: 'DSH' },
];

export const ArtifactGraphForkModal: React.FC<ArtifactGraphForkModalProps> = ({
  request,
  agents,
  submitting,
  onSubmit,
  onClose,
}) => {
  const { t } = useI18n();
  const fm = t.artifactGraph.forkModal;

  const [branchTitle, setBranchTitle] = useState('');
  const [direction, setDirection] = useState('');
  const [engine, setEngine] = useState('');
  const [validationError, setValidationError] = useState<string | null>(null);

  useEffect(() => {
    if (!request) return;
    setBranchTitle('');
    setDirection('');
    setEngine('');
    setValidationError(null);
  }, [request]);

  useEffect(() => {
    if (!request) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !submitting) {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKey, { capture: true });
    return () => window.removeEventListener('keydown', handleKey, { capture: true });
  }, [request, submitting, onClose]);

  if (!request) return null;

  const engineOptions =
    agents.length > 0
      ? agents.map((a) => ({ id: a.id, label: a.label || a.id }))
      : FALLBACK_ENGINES;

  const handleFormSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanTitle = branchTitle.trim();
    const cleanPrompt = direction.trim();
    if (!cleanTitle) {
      setValidationError(fm.titleRequiredError);
      return;
    }
    if (!cleanPrompt) {
      setValidationError(fm.directionRequiredError);
      return;
    }
    setValidationError(null);
    await onSubmit(request, {
      title: cleanTitle,
      prompt: cleanPrompt,
      engine: engine.trim() || undefined,
    });
  };

  const branchLabel =
    request.fromBranch === 'main'
      ? `${t.artifactGraph.branchMainLabel} (main)`
      : request.fromBranch;

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      data-testid="graph-fork-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !submitting) {
          onClose();
        }
      }}
    >
      <div
        className="modal-card artifact-graph-fork-modal"
        role="dialog"
        aria-modal="true"
        aria-label={fm.dialogAria}
        data-testid="graph-fork-modal"
        data-from-branch={request.fromBranch}
        data-from-seq={request.fromSeq}
      >
        <div className="artifact-graph-fork-modal-header">
          <h3 className="artifact-graph-fork-modal-title">{fm.title}</h3>
          <div className="artifact-graph-fork-modal-sub">
            <span>{fm.subtitle(branchLabel, request.fromSeq)}</span>
            {request.focusNodeTitle && (
              <span className="artifact-graph-fork-origin-pill">
                {fm.focusNodeBadge(request.focusNodeTitle)}
              </span>
            )}
          </div>
        </div>

        <form onSubmit={(e) => void handleFormSubmit(e)}>
          <div className="artifact-graph-fork-modal-body">
            <p className="artifact-graph-fork-hint" data-testid="graph-fork-isolation-hint">
              {fm.isolationHint}
            </p>

            <div className="artifact-graph-fork-field">
              <label htmlFor="graph-fork-title-input">{fm.branchTitleLabel}</label>
              <input
                id="graph-fork-title-input"
                data-testid="graph-fork-title-input"
                type="text"
                maxLength={120}
                placeholder={fm.branchTitlePlaceholder}
                value={branchTitle}
                disabled={submitting}
                autoFocus
                onChange={(e) => setBranchTitle(e.target.value)}
              />
            </div>

            <div className="artifact-graph-fork-field">
              <label htmlFor="graph-fork-prompt-input">{fm.directionLabel}</label>
              <textarea
                id="graph-fork-prompt-input"
                data-testid="graph-fork-prompt-input"
                placeholder={fm.directionPlaceholder}
                value={direction}
                disabled={submitting}
                onChange={(e) => setDirection(e.target.value)}
              />
            </div>

            <div className="artifact-graph-fork-field">
              <label htmlFor="graph-fork-engine-select">{fm.engineLabel}</label>
              <select
                id="graph-fork-engine-select"
                data-testid="graph-fork-engine-select"
                value={engine}
                disabled={submitting}
                onChange={(e) => setEngine(e.target.value)}
              >
                <option value="">{fm.engineAutoOption}</option>
                {engineOptions.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            {validationError && (
              <p className="artifact-graph-fork-error" role="alert">
                {validationError}
              </p>
            )}
          </div>

          <div className="artifact-graph-fork-modal-footer">
            <button
              type="button"
              className="ghost-btn"
              data-testid="graph-fork-cancel-btn"
              disabled={submitting}
              onClick={onClose}
            >
              {fm.cancelBtn}
            </button>
            <button
              type="submit"
              className="primary-btn"
              data-testid="graph-fork-submit-btn"
              disabled={submitting}
            >
              {submitting ? fm.submittingBtn : fm.submitBtn}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
