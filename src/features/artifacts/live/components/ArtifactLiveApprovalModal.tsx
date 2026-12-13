import React, { useEffect, useState } from 'react';
import {
  describeArtifactLiveProposal,
  getArtifactKindBadgeLabel,
} from '../../model/artifactDeliverables';
import { describeArtifactFeedbackProposal } from '../../../../canvas-runtime/monitorFeedback'; // TODO(#378)
import type { AcpSessionCardRecord, SharedResolverSummary } from '@contracts';
import type { WidgetBundleDto } from '../../../../canvas-runtime/canvasSync'; // TODO(#378)
import { resolveWidgetName, useI18n } from '@shared/i18n';
import { useDeveloperMode } from '@shared/lib/developerMode';
import { CollapsibleDetails } from '@shared/ui/InfoTip';
import '../../components/artifact-card.css';
import './artifact-resolvers-approval.css';
import '../../../../styles/monitor-feedback.css'; // TODO(#378)

export interface ArtifactLiveApprovalModalProps {
  bundle: WidgetBundleDto | null;
  acpSessions?: readonly AcpSessionCardRecord[];
  sharedResolvers?: readonly SharedResolverSummary[];
  busy: boolean;
  developerMode?: boolean;
  onConfirm: (widgetId: string, options?: { enableFeedback?: boolean }) => Promise<void> | void;
  onCancel: () => void;
}

export const ArtifactLiveApprovalModal: React.FC<ArtifactLiveApprovalModalProps> = ({
  bundle,
  acpSessions = [],
  sharedResolvers = [],
  busy,
  developerMode,
  onConfirm,
  onCancel,
}) => {
  const { resolvedLocale, t } = useI18n();
  const isDevMode = useDeveloperMode(developerMode);
  const artifact = bundle?.package.manifest.artifact ?? null;
  const proposal = artifact?.liveProposal ?? null;
  const [enableFeedback, setEnableFeedback] = useState(true);
  const currentWidgetId = bundle?.package.manifest.id ?? null;

  useEffect(() => {
    setEnableFeedback(true);
  }, [currentWidgetId]);

  useEffect(() => {
    if (!bundle || !proposal) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) {
        e.preventDefault();
        e.stopPropagation();
        onCancel();
      }
    };
    window.addEventListener('keydown', handleKeyDown, { capture: true });
    return () => window.removeEventListener('keydown', handleKeyDown, { capture: true });
  }, [bundle, proposal, busy, onCancel]);

  if (!bundle || !artifact || !proposal) return null;

  const manifest = bundle.package.manifest;
  const widgetId = manifest.id;
  const widgetTitle = resolveWidgetName(manifest, resolvedLocale);
  const liveCopy = t.artifactCard.live;
  const summary = describeArtifactLiveProposal(proposal, resolvedLocale, sharedResolvers);
  const feedbackItems = describeArtifactFeedbackProposal(manifest, acpSessions, resolvedLocale);

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      data-testid="artifact-live-approval-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !busy) {
          onCancel();
        }
      }}
    >
      <div
        className="modal-card artifact-live-approval-modal"
        role="alertdialog"
        aria-modal="true"
        aria-label={liveCopy.approvalDialogAria(widgetTitle)}
        data-testid="artifact-live-approval-modal"
        data-widget-id={widgetId}
      >
        <div className="drawer-header">
          <div className="artifact-live-approval-heading">
            <div className="artifact-live-approval-title-row">
              <span
                className="artifact-kind-badge"
                data-artifact-badge-kind={artifact.kind}
              >
                {getArtifactKindBadgeLabel(artifact.kind, resolvedLocale)}
              </span>
              <strong>{liveCopy.approvalTitle}</strong>
            </div>
            <div className="modal-subtitle">{liveCopy.approvalSubtitle(widgetTitle)}</div>
          </div>
          <button
            type="button"
            className="icon-btn"
            aria-label={liveCopy.approvalCloseAria}
            disabled={busy}
            onClick={onCancel}
          >
            ✕
          </button>
        </div>

        {proposal.summary && proposal.summary.trim().length > 0 && (
          <div
            className="artifact-live-approval-summary"
            data-testid="artifact-live-approval-summary"
          >
            {proposal.summary.trim()}
          </div>
        )}

        <div className="artifact-live-approval-sections">
          {summary.sharedResolvers.length > 0 && (
            <section
              className="artifact-live-approval-section artifact-live-approval-resolvers"
              data-testid="artifact-live-approval-shared-resolvers"
            >
              <div className="artifact-live-approval-section-title">
                {liveCopy.approvalSharedResolversHeading}
              </div>
              <ul className="artifact-live-approval-list">
                {summary.sharedResolvers.map((item) => (
                  <li
                    key={item.id}
                    className="artifact-live-approval-item"
                    data-testid="artifact-live-approval-shared-resolver-item"
                    data-shared-resolver-id={item.id}
                  >
                    <span className="artifact-live-approval-bullet" aria-hidden="true">
                      🔗
                    </span>
                    <span className="artifact-live-approval-text">{item.text}</span>
                    {item.missing && (
                      <span
                        className="artifact-live-approval-tag"
                        data-testid="artifact-live-approval-shared-resolver-missing"
                      >
                        {liveCopy.approvalSharedResolverMissingBadge}
                      </span>
                    )}
                    {isDevMode && (
                      <code className="artifact-live-approval-resolver-dev-id">{item.id}</code>
                    )}
                  </li>
                ))}
              </ul>
              {summary.sharedResolvers.some((item) => item.hasSensitiveVars) && (
                <div
                  className="artifact-live-approval-resolver-sensitive"
                  data-testid="artifact-live-approval-shared-resolver-sensitive-note"
                >
                  🔒 {liveCopy.approvalSharedResolverSensitiveNote}
                </div>
              )}
            </section>
          )}

          {summary.resolvers.length > 0 && (
            <section
              className="artifact-live-approval-section artifact-live-approval-resolvers"
              data-testid="artifact-live-approval-resolvers"
            >
              <div className="artifact-live-approval-section-title">
                {liveCopy.approvalResolversHeading}
              </div>
              {summary.resolvers.map((resolver) => (
                <div
                  key={resolver.id}
                  className="artifact-live-approval-resolver-group"
                  data-testid="artifact-live-approval-resolver-item"
                  data-resolver-id={resolver.id}
                >
                  <div className="artifact-live-approval-resolver-header">
                    <span className="artifact-live-approval-resolver-title">{resolver.title}</span>
                    {isDevMode && (
                      <code className="artifact-live-approval-resolver-dev-id">{resolver.id}</code>
                    )}
                  </div>
                  <ol className="artifact-live-approval-resolver-steps">
                    {resolver.steps.map((step, stepIdx) => (
                      <li
                        key={step.id}
                        className="artifact-live-approval-resolver-step"
                        data-resolver-step-kind={step.kind}
                      >
                        <span className="artifact-live-approval-step-index" aria-hidden="true">
                          {stepIdx + 1}
                        </span>
                        {step.kind === 'http' && step.method && (
                          <span
                            className={`artifact-live-method-pill ${
                              step.method === 'GET' ? 'artifact-live-method-pill--subtle' : ''
                            }`}
                            data-testid="artifact-live-approval-resolver-method"
                            data-http-method={step.method}
                          >
                            {step.method}
                          </span>
                        )}
                        <span className="artifact-live-approval-text">{step.text}</span>
                      </li>
                    ))}
                  </ol>
                  {resolver.hasSensitiveExtract && (
                    <div
                      className="artifact-live-approval-resolver-sensitive"
                      data-testid="artifact-live-approval-resolver-sensitive-note"
                    >
                      🔒 {liveCopy.approvalResolverSensitiveNote}
                    </div>
                  )}
                </div>
              ))}
            </section>
          )}

          {summary.sources.length > 0 && (
            <section
              className="artifact-live-approval-section"
              data-testid="artifact-live-approval-sources"
            >
              <div className="artifact-live-approval-section-title">
                {liveCopy.approvalSourcesHeading}
              </div>
              <ul className="artifact-live-approval-list">
                {summary.sources.map((item) => (
                  <li
                    key={item.id}
                    className="artifact-live-approval-item"
                    data-source-kind={item.kind}
                    data-http-method={item.httpMethod ?? undefined}
                  >
                    <span className="artifact-live-approval-bullet" aria-hidden="true">
                      {item.kind === 'command' ? '⌘' : item.kind === 'http' ? '↗' : '●'}
                    </span>
                    {item.isNonGet && item.httpMethod && (
                      <span
                        className="artifact-live-method-pill"
                        data-testid="artifact-live-approval-http-method"
                        data-http-method={item.httpMethod}
                      >
                        {item.httpMethod}
                      </span>
                    )}
                    <span className="artifact-live-approval-text">{item.text}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {summary.actions.length > 0 && (
            <section
              className="artifact-live-approval-section"
              data-testid="artifact-live-approval-actions"
            >
              <div className="artifact-live-approval-section-title">
                {liveCopy.approvalActionsHeading}
              </div>
              <ul className="artifact-live-approval-list">
                {summary.actions.map((action) => (
                  <li key={action.id} className="artifact-live-approval-item">
                    <span className="artifact-live-approval-bullet" aria-hidden="true">
                      ⚡
                    </span>
                    <span className="artifact-live-approval-text">{action.label}</span>
                    {action.requiresConfirm && (
                      <span className="artifact-live-approval-tag">
                        {liveCopy.approvalActionConfirmTag}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          )}

          {feedbackItems.length > 0 && (
            <section
              className="artifact-live-approval-section artifact-live-approval-feedback"
              data-testid="artifact-live-approval-feedback"
            >
              <div className="artifact-live-approval-feedback-header">
                <div className="artifact-live-approval-section-title">
                  {liveCopy.approvalFeedbackHeading}
                </div>
                <label className="artifact-live-approval-feedback-toggle">
                  <input
                    type="checkbox"
                    data-testid="artifact-live-approval-feedback-toggle"
                    checked={enableFeedback}
                    disabled={busy}
                    onChange={(e) => setEnableFeedback(e.target.checked)}
                  />
                  <span>{liveCopy.approvalFeedbackEnableLabel}</span>
                </label>
              </div>
              {!enableFeedback && (
                <div
                  className="artifact-live-approval-feedback-hint"
                  data-testid="artifact-live-approval-feedback-readonly-hint"
                >
                  {liveCopy.approvalFeedbackReadOnlyHint}
                </div>
              )}
              <ul className="artifact-live-approval-list">
                {feedbackItems.map((fb) => (
                  <li
                    key={fb.index}
                    className={`artifact-live-approval-feedback-item ${
                      enableFeedback ? '' : 'is-disabled'
                    }`}
                    data-testid="artifact-live-approval-feedback-item"
                  >
                    <div className="artifact-live-approval-feedback-meta">
                      <span
                        className="artifact-live-approval-target-chip"
                        data-testid="artifact-live-approval-feedback-target"
                      >
                        {liveCopy.approvalFeedbackTargetPrefix} · {fb.targetSessionTitle}
                      </span>
                      <span
                        className="artifact-live-approval-cooldown-chip"
                        data-testid="artifact-live-approval-feedback-cooldown"
                      >
                        {fb.cooldownLabel}
                      </span>
                    </div>
                    <span className="artifact-live-approval-text">{fb.triggerSummary}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}

          <section
            className={`artifact-live-approval-section artifact-live-approval-perms ${
              summary.permissions.isZeroPermission ? 'is-zero-perm' : ''
            }`}
            data-testid="artifact-live-approval-permissions"
            data-zero-permission={summary.permissions.isZeroPermission ? 'true' : 'false'}
          >
            <div className="artifact-live-approval-section-title">
              {liveCopy.approvalPermissionsHeading}
            </div>
            <ul className="artifact-live-approval-list">
              {summary.permissions.lines.map((line, idx) => (
                <li key={idx} className="artifact-live-approval-item">
                  <span className="artifact-live-approval-bullet" aria-hidden="true">
                    {summary.permissions.isZeroPermission ? '✓' : '•'}
                  </span>
                  <span className="artifact-live-approval-text">{line}</span>
                </li>
              ))}
            </ul>
          </section>
        </div>

        <div className="modal-hint">{liveCopy.approvalWindowHiddenHint}</div>

        <CollapsibleDetails summary={t.common.detailsSummary} defaultOpen={isDevMode}>
          <div className="artifact-live-approval-dev-details">
            {summary.sharedResolvers.map((sr) => (
              <div key={`shared-${sr.id}`}>
                <code>{sr.devMeta}</code>
              </div>
            ))}
            {summary.resolvers.flatMap((res) =>
              res.steps.map((step) => (
                <div key={`res-${res.id}-${step.id}`}>
                  <code>{step.devMeta}</code>
                </div>
              )),
            )}
            {summary.sources.map((src) => (
              <div key={src.id}>
                <code>{src.devMeta}</code>
              </div>
            ))}
            {summary.actions.map((act) => (
              <div key={act.id}>
                <code>{act.devMeta}</code>
              </div>
            ))}
            {feedbackItems.map((fb) => (
              <div key={`fb-${fb.index}`}>
                <code>{fb.devMeta}</code>
              </div>
            ))}
          </div>
        </CollapsibleDetails>

        <div className="modal-footer-actions">
          <span />
          <div className="btn-row">
            <button
              type="button"
              className="ghost-btn"
              data-testid="artifact-live-approval-cancel"
              disabled={busy}
              onClick={onCancel}
            >
              {t.common.cancel}
            </button>
            <button
              type="button"
              className="primary-btn"
              data-testid="artifact-live-approval-confirm"
              disabled={busy}
              onClick={() =>
                void onConfirm(
                  widgetId,
                  feedbackItems.length > 0 ? { enableFeedback } : undefined,
                )
              }
            >
              {busy ? liveCopy.approvalEnablingBtn : liveCopy.approvalConfirmBtn}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
