import { useCallback, useMemo, useState } from 'react';
import { artifactHelpers } from '@features/artifacts';
import type { AcpSessionCardRecord, CascadeArtifactsPolicy, WidgetBundle } from '@contracts';

export interface SessionCascadeDialogState {
  mode: 'archive' | 'delete';
  session: AcpSessionCardRecord;
  linkedArtifacts: WidgetBundle[];
}

export interface UseSessionCascadeDialogParams {
  sessions: readonly AcpSessionCardRecord[];
  bundles: readonly WidgetBundle[];
  archiveSessionCard: (
    sessionId: string,
    cascadeArtifacts?: CascadeArtifactsPolicy,
  ) => Promise<void>;
  deleteArchivedSession: (
    sessionId: string,
    cascadeArtifacts?: CascadeArtifactsPolicy,
  ) => Promise<void>;
  applyPreviewSessionArtifactCascade: (
    sessionId: string,
    policy: CascadeArtifactsPolicy,
  ) => { count: number; widgetIds: string[] };
  reloadWidgets: () => Promise<void>;
}

export function useSessionCascadeDialog({
  sessions,
  bundles,
  archiveSessionCard,
  deleteArchivedSession,
  reloadWidgets,
}: UseSessionCascadeDialogParams) {
  const [dialog, setDialog] = useState<SessionCascadeDialogState | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const linkedArtifactCountBySessionId = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const bundle of bundles) {
      const sid = bundle.package.manifest.artifact?.sourceSessionId?.trim();
      if (!sid) continue;
      counts[sid] = (counts[sid] ?? 0) + 1;
    }
    return counts;
  }, [bundles]);

  const requestArchiveSession = useCallback(
    async (sessionId: string) => {
      const session = sessions.find((s) => s.sessionId === sessionId);
      if (!session) {
        await archiveSessionCard(sessionId, 'keep');
        return;
      }
      const activeLinked = artifactHelpers.getLinkedArtifactsForSession(bundles, sessionId, {
        includeArchived: false,
      });
      if (activeLinked.length === 0) {
        await archiveSessionCard(sessionId, 'keep');
        return;
      }
      setDialog({
        mode: 'archive',
        session,
        linkedArtifacts: activeLinked,
      });
    },
    [archiveSessionCard, bundles, sessions],
  );

  const requestDeleteSession = useCallback(
    async (sessionId: string) => {
      const session = sessions.find((s) => s.sessionId === sessionId);
      if (!session) {
        await deleteArchivedSession(sessionId, 'keep');
        return;
      }
      const allLinked = artifactHelpers.getLinkedArtifactsForSession(bundles, sessionId, {
        includeArchived: true,
      });
      if (allLinked.length === 0) {
        await deleteArchivedSession(sessionId, 'keep');
        return;
      }
      setDialog({
        mode: 'delete',
        session,
        linkedArtifacts: allLinked,
      });
    },
    [bundles, deleteArchivedSession, sessions],
  );

  const confirmCascade = useCallback(
    async (policy: CascadeArtifactsPolicy) => {
      if (!dialog || submitting) return;
      const { mode, session } = dialog;
      setSubmitting(true);
      try {
        if (mode === 'archive') {
          await archiveSessionCard(session.sessionId, policy === 'archive' ? 'archive' : 'keep');
        } else {
          await deleteArchivedSession(session.sessionId, policy);
        }
        if (policy !== 'keep') {
          await reloadWidgets();
        }
        setDialog(null);
      } finally {
        setSubmitting(false);
      }
    },
    [
      archiveSessionCard,
      deleteArchivedSession,
      dialog,
      reloadWidgets,
      submitting,
    ],
  );

  const cancelCascade = useCallback(() => {
    if (submitting) return;
    setDialog(null);
  }, [submitting]);

  return {
    dialog,
    submitting,
    linkedArtifactCountBySessionId,
    requestArchiveSession,
    requestDeleteSession,
    confirmCascade,
    cancelCascade,
  };
}
