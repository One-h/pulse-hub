import React, { useEffect, useState } from 'react';
import type { AcpSessionCardRecord } from '@contracts';
import { getAcpEngineMeta } from '../../timeline/model/acpSessionTimeline';
import { useI18n } from '@shared/i18n';

export interface ArchivedAcpSessionsSectionProps {
  archivedSessions: readonly AcpSessionCardRecord[];
  linkedArtifactCountBySessionId?: Readonly<Record<string, number>>;
  onRestoreSession: (sessionId: string) => void | Promise<unknown>;
  onDeleteArchivedSession: (sessionId: string) => void | Promise<unknown>;
  onRestored?: () => void;
}

export const ArchivedAcpSessionsSection: React.FC<ArchivedAcpSessionsSectionProps> = ({
  archivedSessions,
  linkedArtifactCountBySessionId,
  onRestoreSession,
  onDeleteArchivedSession,
  onRestored,
}) => {
  const { resolvedLocale, t } = useI18n();
  const s = t.acpSession;
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  useEffect(() => {
    if (confirmDeleteId && !archivedSessions.some((item) => item.sessionId === confirmDeleteId)) {
      setConfirmDeleteId(null);
    }
  }, [archivedSessions, confirmDeleteId]);

  return (
    <section
      className="acp-archived-section"
      aria-label={s.archivedSectionTitle}
      data-testid="acp-archived-section"
    >
      <div className="add-card-col-header">
        <span>{s.archivedSectionTitle}</span>
        <span className="add-card-col-count" data-testid="acp-archived-count">
          {archivedSessions.length}
        </span>
      </div>

      {archivedSessions.length === 0 ? (
        <div className="canvas-popover-empty" data-testid="acp-archived-empty">
          {s.archivedEmpty}
        </div>
      ) : (
        <div className="acp-archived-list" data-testid="acp-archived-list">
          {archivedSessions.map((rec) => {
            const engineMeta = getAcpEngineMeta(rec.engine, resolvedLocale);
            const msgCount = Math.max(rec.totalTimelineCount ?? 0, rec.timeline?.length ?? 0);
            const permMode = rec.permissionMode ?? 'ask';
            const permLabel = s.permissionModes[permMode].shortLabel;
            const linkedCount = linkedArtifactCountBySessionId?.[rec.sessionId] ?? 0;
            const isConfirming = confirmDeleteId === rec.sessionId;
            return (
              <div
                key={rec.sessionId}
                className="acp-archived-row"
                data-testid="acp-archived-item"
                data-session-id={rec.sessionId}
                data-linked-artifact-count={linkedCount}
              >
                <div className="acp-archived-meta">
                  <div className="acp-archived-top">
                    <span className={`acp-engine-badge engine-${engineMeta.toneClass}`}>
                      {engineMeta.shortLabel}
                    </span>
                    <span className="acp-archived-title" title={rec.title}>
                      {rec.title}
                    </span>
                    {linkedCount > 0 && (
                      <span
                        className="acp-archived-linked-pill"
                        data-testid="acp-archived-linked-count"
                      >
                        {s.linkedArtifactsBadge(linkedCount)}
                      </span>
                    )}
                  </div>
                  <div className="acp-archived-sub">
                    <span className="acp-archived-cwd" title={rec.cwd}>
                      {rec.cwd}
                    </span>
                    <span className="acp-archived-sep">·</span>
                    <span>{s.archivedMessagesCount(msgCount)}</span>
                    {rec.modelId && (
                      <>
                        <span className="acp-archived-sep">·</span>
                        <span>{rec.modelId}</span>
                      </>
                    )}
                    <span className="acp-archived-sep">·</span>
                    <span>{permLabel}</span>
                  </div>
                </div>

                <div className="acp-archived-actions">
                  {!isConfirming ? (
                    <>
                      <button
                        type="button"
                        className="mini-btn"
                        data-testid="acp-restore-session-btn"
                        title={s.restoreSessionTitle}
                        onClick={() => {
                          void Promise.resolve(onRestoreSession(rec.sessionId)).then((res) => {
                            if (res !== null) {
                              onRestored?.();
                            }
                          });
                        }}
                      >
                        {s.restoreSessionBtn}
                      </button>
                      <button
                        type="button"
                        className="mini-btn mini-btn-danger"
                        data-testid="acp-delete-archived-btn"
                        onClick={() => {
                          if (linkedCount > 0) {
                            void onDeleteArchivedSession(rec.sessionId);
                          } else {
                            setConfirmDeleteId(rec.sessionId);
                          }
                        }}
                      >
                        {s.deletePermanentBtn}
                      </button>
                    </>
                  ) : (
                    <>
                      <button
                        type="button"
                        className="mini-btn mini-btn-danger is-confirm"
                        data-testid="acp-confirm-delete-archived-btn"
                        onClick={() => {
                          setConfirmDeleteId(null);
                          void onDeleteArchivedSession(rec.sessionId);
                        }}
                      >
                        {s.confirmDeleteBtn}
                      </button>
                      <button
                        type="button"
                        className="mini-btn"
                        data-testid="acp-cancel-delete-archived-btn"
                        onClick={() => setConfirmDeleteId(null)}
                      >
                        {s.cancelDeleteBtn}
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
