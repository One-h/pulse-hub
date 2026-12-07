import React, { useEffect } from 'react';
import {
  describeArtifactLiveProposal,
  getArtifactKindBadgeLabel,
} from '../canvas-runtime/artifactDeliverables';
import type { WidgetBundleDto } from '../generated/protocol';
import { resolveWidgetName, useI18n } from '../i18n';
import { useDeveloperMode } from '../theme/developerMode';
import { CollapsibleDetails } from './ui/InfoTip';
import '../styles/artifact-card.css';

export interface ArtifactLiveApprovalModalProps {
  bundle: WidgetBundleDto | null;
  busy: boolean;
  developerMode?: boolean;
  onConfirm: (widgetId: string) => Promise<void> | void;
  onCancel: () => void;
}

export const ArtifactLiveApprovalModal: React.FC<ArtifactLiveApprovalModalProps> = ({
  bundle,
  busy,
  developerMode,
  onConfirm,
  onCancel,
}) => {
  const { resolvedLocale, t } = useI18n();
  const isDevMode = useDeveloperMode(developerMode);
  const artifact = bundle?.package.manifest.artifact ?? null;
  const proposal = artifact?.liveProposal ?? null;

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
  const summary = describeArtifactLiveProposal(proposal, resolvedLocale);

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
                  >
                    <span className="artifact-live-approval-bullet" aria-hidden="true">
                      {item.kind === 'command' ? '⌘' : item.kind === 'http' ? '↗' : '●'}
                    </span>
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
              onClick={() => void onConfirm(widgetId)}
            >
              {busy ? liveCopy.approvalEnablingBtn : liveCopy.approvalConfirmBtn}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
