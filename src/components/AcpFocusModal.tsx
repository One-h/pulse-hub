import React, { useEffect } from 'react';
import type {
  AcpPermissionDecision,
  AcpPermissionMode,
  AcpPromptAttachment,
  AcpSessionCardRecord,
} from '../generated/protocol';
import {
  deriveDefaultAcpCardTitle,
  getAcpEngineMeta,
  getAcpStatusMeta,
  getPendingPermissions,
  type AcpSessionRuntimeState,
} from '../canvas-runtime/acpSessionTimeline';
import { useI18n } from '../i18n';
import type { RunQueuedPromptOptions } from '../hooks/acp/acpTypes';
import { useAcpSessionRuntime } from '../state/acpRuntimeStore';
import {
  formatParentLineageBadgeCopy,
  type ParentCardResolution,
} from '../canvas-runtime/acpLineage';
import type {
  ResolvedTimelineArtifact,
  ResolveTimelineArtifactFn,
} from '../canvas-runtime/acpTimelineArtifactLink';
import { AcpCwdBadge } from './AcpCwdBadge';
import { AcpInlineTitle } from './AcpInlineTitle';
import { AcpSessionControls } from './AcpSessionControls';
import { useDeveloperMode } from '../theme/developerMode';
import { AcpTimelineView } from './AcpTimelineView';
import '../styles/acp-session-card.css';
import '../styles/acp-lineage.css';

export interface AcpFocusModalProps {
  session: AcpSessionCardRecord | null;
  runtime?: AcpSessionRuntimeState | null;
  activeCanvasId?: string;
  activeCanvasName?: string;
  parentInfo?: ParentCardResolution | null;
  childCount?: number;
  onFocusParentSession?: (parentInfo: ParentCardResolution) => void;
  onRenameTitle?: (sessionId: string, nextTitle: string) => void | Promise<void>;
  onClose: () => void;
  onSendPrompt: (
    sessionId: string,
    text: string,
    attachments?: AcpPromptAttachment[],
  ) => void | Promise<void>;
  onCancelTurn: (sessionId: string) => void | Promise<void>;
  onRespondPermission: (
    sessionId: string,
    requestId: string,
    decision: AcpPermissionDecision,
  ) => void | Promise<void>;
  onChangeModel?: (sessionId: string, modelId: string) => void | Promise<void>;
  onChangeThoughtLevel?: (sessionId: string, thoughtLevel: string) => void | Promise<void>;
  onChangePermissionMode?: (sessionId: string, mode: AcpPermissionMode) => void | Promise<void>;
  onToggleAutoDeliverArtifacts?: (sessionId: string, enabled: boolean) => void | Promise<void>;
  onRunQueuedPrompt?: (
    sessionId: string,
    index: number,
    options?: RunQueuedPromptOptions,
  ) => void | Promise<void>;
  onRemoveQueuedPrompt: (sessionId: string, index: number) => void;
  onLoadEarlierHistory?: (sessionId: string) => void | Promise<void>;
  resolveTimelineArtifact?: ResolveTimelineArtifactFn;
  onLocateTimelineArtifact?: (resolved: ResolvedTimelineArtifact) => void | Promise<void>;
}

export const AcpFocusModal: React.FC<AcpFocusModalProps> = ({
  session,
  runtime: runtimeProp,
  activeCanvasId,
  activeCanvasName,
  parentInfo = null,
  childCount = 0,
  onFocusParentSession,
  onRenameTitle,
  onClose,
  onSendPrompt,
  onCancelTurn,
  onRespondPermission,
  onChangeModel,
  onChangeThoughtLevel,
  onChangePermissionMode,
  onToggleAutoDeliverArtifacts,
  onRunQueuedPrompt,
  onRemoveQueuedPrompt,
  onLoadEarlierHistory,
  resolveTimelineArtifact,
  onLocateTimelineArtifact,
}) => {
  const { resolvedLocale, t } = useI18n();
  const isDevMode = useDeveloperMode();
  const s = t.acpSession;
  const subscribedRuntime = useAcpSessionRuntime(
    runtimeProp === undefined ? session?.sessionId ?? null : null,
  );
  const runtime = runtimeProp !== undefined ? runtimeProp : subscribedRuntime ?? null;

  useEffect(() => {
    if (!session) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (
          document.querySelector('[data-testid="acp-image-lightbox"]') ||
          document.querySelector('[data-testid="acp-title-input"]')
        ) {
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown, { capture: true });
    return () => window.removeEventListener('keydown', handleKeyDown, { capture: true });
  }, [onClose, session]);

  if (!session || !runtime) return null;

  const engineMeta = getAcpEngineMeta(session.engine, resolvedLocale);
  const defaultTitle = deriveDefaultAcpCardTitle(session.engine, session.cwd, resolvedLocale);
  const displayTitle = session.title?.trim() || defaultTitle;
  const hasPendingPermission = getPendingPermissions(runtime).length > 0;
  const statusMeta = getAcpStatusMeta(runtime.status, hasPendingPermission, resolvedLocale, false);
  const parentBadge = parentInfo ? formatParentLineageBadgeCopy(parentInfo, resolvedLocale) : null;
  const hasLineageRow = Boolean(parentBadge) || childCount > 0;

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        className={`modal-card acp-focus-modal acp-status-${runtime.status}`}
        role="dialog"
        aria-modal="true"
        aria-label={s.focusModalAria(engineMeta.label)}
      >
        <div className={`acp-focus-header acp-status-${runtime.status}`}>
          <div className={`acp-status-bar status-${runtime.status}`} aria-hidden="true" />
          <div className="acp-focus-header-top">
            <div className="acp-header-meta">
              <span className={`acp-status-dot status-${runtime.status}`} />
              <span className={`acp-engine-badge engine-${engineMeta.toneClass}`}>
                {engineMeta.label}
              </span>
              <AcpInlineTitle
                sessionId={session.sessionId}
                title={displayTitle}
                variant="focus"
                onRenameTitle={onRenameTitle}
              />
              {isDevMode && (
                <code className="acp-focus-coord-pill" data-testid="acp-focus-dev-coords">
                  canvasId: {session.canvasId} · sessionId: {session.sessionId}
                </code>
              )}
            </div>

            <div className="widget-bar-actions">
              <span className={`acp-status-pill status-${runtime.status}`}>
                {runtime.status === 'done' ? `✓ ${statusMeta.label}` : statusMeta.label}
              </span>
              <button
                type="button"
                className="ghost-btn"
                onClick={onClose}
              >
                {s.exitFocusBtn}
              </button>
            </div>
          </div>

          <div className="acp-focus-cwd-row" data-testid="acp-focus-cwd-row">
            <AcpCwdBadge cwd={session.cwd} variant="focus" />
          </div>
        </div>

        {hasLineageRow && (
          <div className="acp-focus-lineage-row">
            {parentBadge &&
              parentInfo &&
              (parentInfo.clickable && onFocusParentSession ? (
                <button
                  type="button"
                  className="acp-lineage-parent-link acp-lineage-parent-link--clickable"
                  data-testid="acp-focus-parent-link"
                  title={parentBadge.tooltip}
                  onClick={() => onFocusParentSession(parentInfo)}
                >
                  {parentBadge.label}
                </button>
              ) : (
                <span
                  className="acp-lineage-parent-link acp-lineage-parent-link--muted"
                  data-testid="acp-focus-parent-link"
                  title={parentBadge.tooltip}
                >
                  {parentBadge.label}
                </span>
              ))}
            {childCount > 0 && (
              <span className="acp-lineage-children-badge" data-child-count={childCount}>
                {s.childSessionsCount(childCount)}
              </span>
            )}
          </div>
        )}

        {(onChangeModel ||
          onChangeThoughtLevel ||
          onChangePermissionMode ||
          onToggleAutoDeliverArtifacts) && (
          <AcpSessionControls
            session={session}
            variant="focus"
            autoDeliverTestId="focus-acp-auto-deliver-toggle"
            onChangeModel={onChangeModel ?? (() => undefined)}
            onChangeThoughtLevel={onChangeThoughtLevel}
            onChangePermissionMode={onChangePermissionMode ?? (() => undefined)}
            onToggleAutoDeliverArtifacts={onToggleAutoDeliverArtifacts}
          />
        )}

        <AcpTimelineView
          sessionId={session.sessionId}
          canvasId={session.canvasId}
          activeCanvasId={activeCanvasId ?? session.canvasId}
          activeCanvasName={activeCanvasName}
          engine={session.engine}
          cwd={session.cwd}
          promptCapabilities={session.promptCapabilities}
          parentSessionId={session.parentSessionId}
          runtime={runtime}
          mode="focus"
          autoFocusInput
          onSendPrompt={onSendPrompt}
          onCancelTurn={onCancelTurn}
          onRespondPermission={onRespondPermission}
          onRunQueuedPrompt={onRunQueuedPrompt}
          onRemoveQueuedPrompt={onRemoveQueuedPrompt}
          onLoadEarlierHistory={onLoadEarlierHistory}
          resolveTimelineArtifact={resolveTimelineArtifact}
          onLocateTimelineArtifact={onLocateTimelineArtifact}
        />
      </div>
    </div>
  );
};
