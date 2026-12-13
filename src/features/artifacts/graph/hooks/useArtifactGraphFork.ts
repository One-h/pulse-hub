import { useCallback, useState } from 'react';
import { forkArtifactGraph } from '@platform/api/graph';
import { isTauriRuntime } from '@platform/runtime';
import {
  createPreviewForkBranchInSnapshot,
  extractGraphSnapshotFromState,
  type GraphForkRequestPayload,
} from '../model/artifactGraph';
import type { ArtifactGraphForkSubmitInput } from '../components/ArtifactGraphForkModal';
import type { WidgetBundleDto } from '../../../../canvas-runtime/canvasSync'; // TODO(#378)
import { getDictionary } from '@shared/i18n';
import type { WidgetRuntimeStore } from '../../../../state/widgetRuntimeStore'; // TODO(#378)
import type { CreateAcpSessionCardInput } from '../../../../hooks/useAcpSessions'; // TODO(#378)
import type { ShowToastFn } from '@shared/hooks/useToast';

export interface UseArtifactGraphForkParams {
  activeCanvasId: string;
  defaultEngine: string;
  defaultCwd: string;
  bundlesRef: React.MutableRefObject<WidgetBundleDto[]>;
  widgetRuntimeStore: WidgetRuntimeStore;
  onUpdateWidgetState: (widgetId: string, nextState: Record<string, unknown>) => void;
  onCreateAcpSessionCard: (input: CreateAcpSessionCardInput) => Promise<{ sessionId: string } | null>;
  onSendAcpPrompt: (sessionId: string, text: string) => Promise<void>;
  onReloadWidgets: () => Promise<void>;
  onReloadAcpSessions: () => Promise<void>;
  showToast: ShowToastFn;
}

export function useArtifactGraphFork({
  activeCanvasId,
  defaultEngine,
  defaultCwd,
  bundlesRef,
  widgetRuntimeStore,
  onUpdateWidgetState,
  onCreateAcpSessionCard,
  onSendAcpPrompt,
  onReloadWidgets,
  onReloadAcpSessions,
  showToast,
}: UseArtifactGraphForkParams) {
  const [forkRequest, setForkRequest] = useState<GraphForkRequestPayload | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const openForkModal = useCallback((payload: GraphForkRequestPayload) => {
    setForkRequest(payload);
  }, []);

  const closeForkModal = useCallback(() => {
    setForkRequest(null);
  }, []);

  const submitFork = useCallback(
    async (request: GraphForkRequestPayload, input: ArtifactGraphForkSubmitInput) => {
      const fm = getDictionary().artifactGraph.forkModal;
      setSubmitting(true);
      try {
        if (isTauriRuntime()) {
          const result = await forkArtifactGraph({
            artifactId: request.artifactId,
            fromBranch: request.fromBranch,
            fromSeq: request.fromSeq,
            focusNodeId: request.focusNodeId ?? null,
            title: input.title,
            engine: input.engine ?? null,
            prompt: input.prompt,
          });
          await Promise.all([onReloadWidgets(), onReloadAcpSessions()]);
          setForkRequest(null);
          showToast(fm.forkSuccessToast(result.branch.title), 'success');
          return;
        }

        // Standalone browser preview mode: create fork branch locally + spawn linked preview ACP session
        const rawState =
          widgetRuntimeStore.getState(request.widgetId) ??
          bundlesRef.current.find((b) => b.package.manifest.id === request.widgetId)?.state?.state;
        const currentState =
          rawState && typeof rawState === 'object' && !Array.isArray(rawState)
            ? (rawState as Record<string, unknown>)
            : {};
        const snapshot = extractGraphSnapshotFromState(currentState, request.artifactId);
        if (!snapshot) {
          throw new Error('Graph snapshot unavailable');
        }

        const previewFork = createPreviewForkBranchInSnapshot(snapshot, {
          fromBranch: request.fromBranch,
          fromSeq: request.fromSeq,
          focusNodeId: request.focusNodeId ?? null,
          title: input.title,
          direction: input.prompt,
          sourceSessionId: request.sourceSessionId ?? null,
        });

        const spawned = await onCreateAcpSessionCard({
          engine: input.engine || defaultEngine || 'claude',
          cwd: defaultCwd || '~/workspace/pulse-hub',
          title: `${previewFork.branch.title} · ${previewFork.branch.branchId}`,
          canvasId: activeCanvasId,
          parentSessionId: request.sourceSessionId ?? null,
          systemPrompt: `Forked Living Graph "${request.artifactId}" on branch "${previewFork.branch.branchId}" from ${request.fromBranch} @ Step ${request.fromSeq}.`,
        });

        const linkedSnapshot = spawned
          ? {
              ...previewFork.nextSnapshot,
              branches: (previewFork.nextSnapshot.branches ?? []).map((b) =>
                b.branchId === previewFork.branch.branchId
                  ? { ...b, sourceSessionId: spawned.sessionId }
                  : b,
              ),
            }
          : previewFork.nextSnapshot;

        onUpdateWidgetState(request.widgetId, {
          ...currentState,
          graph: linkedSnapshot,
        });

        if (spawned) {
          void onSendAcpPrompt(spawned.sessionId, previewFork.truncatedContext);
        }

        setForkRequest(null);
        showToast(fm.forkSuccessToast(previewFork.branch.title), 'success');
      } catch (err) {
        showToast(fm.forkFailedSummary, 'error', {
          suggestion: fm.forkFailedSuggestion,
          details: err,
        });
      } finally {
        setSubmitting(false);
      }
    },
    [
      activeCanvasId,
      bundlesRef,
      defaultCwd,
      defaultEngine,
      onCreateAcpSessionCard,
      onReloadAcpSessions,
      onReloadWidgets,
      onSendAcpPrompt,
      onUpdateWidgetState,
      showToast,
      widgetRuntimeStore,
    ],
  );

  return {
    forkRequest,
    submitting,
    openForkModal,
    closeForkModal,
    submitFork,
  };
}
