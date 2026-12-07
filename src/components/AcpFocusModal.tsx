import React, { useEffect } from 'react';
import type {
  AcpPermissionDecision,
  AcpPermissionMode,
  AcpSessionCardRecord,
} from '../generated/protocol';
import {
  deriveDefaultAcpCardTitle,
  extractCwdName,
  getAcpEngineMeta,
  getAcpStatusMeta,
  getPendingPermissions,
  type AcpSessionRuntimeState,
} from '../canvas-runtime/acpSessionTimeline';
import { useI18n } from '../i18n';
import { AcpCwdBadge } from './AcpCwdBadge';
import { AcpSessionControls } from './AcpSessionControls';
import { useDeveloperMode } from '../theme/developerMode';
import { AcpTimelineView } from './AcpTimelineView';
import '../styles/acp-session-card.css';

export interface AcpFocusModalProps {
  session: AcpSessionCardRecord | null;
  runtime: AcpSessionRuntimeState | null;
  activeCanvasId?: string;
  activeCanvasName?: string;
  onClose: () => void;
  onSendPrompt: (sessionId: string, text: string) => void | Promise<void>;
  onCancelTurn: (sessionId: string) => void | Promise<void>;
  onRespondPermission: (
    sessionId: string,
    requestId: string,
    decision: AcpPermissionDecision,
  ) => void | Promise<void>;
  onChangeModel?: (sessionId: string, modelId: string) => void | Promise<void>;
  onChangePermissionMode?: (sessionId: string, mode: AcpPermissionMode) => void | Promise<void>;
  onRunQueuedPrompt?: (sessionId: string, index: number) => void | Promise<void>;
  onRemoveQueuedPrompt: (sessionId: string, index: number) => void;
}

export const AcpFocusModal: React.FC<AcpFocusModalProps> = ({
  session,
  runtime,
  activeCanvasId,
  activeCanvasName,
  onClose,
  onSendPrompt,
  onCancelTurn,
  onRespondPermission,
  onChangeModel,
  onChangePermissionMode,
  onRunQueuedPrompt,
  onRemoveQueuedPrompt,
}) => {
  const { resolvedLocale, t } = useI18n();
  const isDevMode = useDeveloperMode();
  const s = t.acpSession;

  useEffect(() => {
    if (!session) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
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
  const dirName = extractCwdName(session.cwd);
  const defaultTitle = deriveDefaultAcpCardTitle(session.engine, session.cwd, resolvedLocale);
  const customTitle = session.title && session.title !== defaultTitle ? session.title : null;
  const hasPendingPermission = getPendingPermissions(runtime).length > 0;
  const statusMeta = getAcpStatusMeta(runtime.status, hasPendingPermission, resolvedLocale);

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
        className="modal-card acp-focus-modal"
        role="dialog"
        aria-modal="true"
        aria-label={s.focusModalAria(engineMeta.label)}
      >
        <div className="acp-focus-header">
          <div className="acp-focus-header-top">
            <div className="acp-header-meta">
              <span className={`acp-status-dot status-${runtime.status}`} />
              <span className={`acp-engine-badge engine-${engineMeta.toneClass}`}>
                {engineMeta.label}
              </span>
              <strong>{dirName}</strong>
              {customTitle && (
                <span className="acp-custom-title" title={customTitle}>
                  · {customTitle}
                </span>
              )}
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

        {(onChangeModel || onChangePermissionMode) && (
          <AcpSessionControls
            session={session}
            variant="focus"
            onChangeModel={onChangeModel ?? (() => undefined)}
            onChangePermissionMode={onChangePermissionMode ?? (() => undefined)}
          />
        )}

        <AcpTimelineView
          sessionId={session.sessionId}
          canvasId={session.canvasId}
          activeCanvasId={activeCanvasId ?? session.canvasId}
          activeCanvasName={activeCanvasName}
          engine={session.engine}
          cwd={session.cwd}
          parentSessionId={session.parentSessionId}
          runtime={runtime}
          mode="focus"
          autoFocusInput
          onSendPrompt={onSendPrompt}
          onCancelTurn={onCancelTurn}
          onRespondPermission={onRespondPermission}
          onRunQueuedPrompt={onRunQueuedPrompt}
          onRemoveQueuedPrompt={onRemoveQueuedPrompt}
        />
      </div>
    </div>
  );
};
