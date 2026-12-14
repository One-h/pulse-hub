import { useCallback, useState } from 'react';
import { forkArtifactGraph } from '@platform/api/graph';
import { type GraphForkRequestPayload } from '../model/artifactGraph';
import type { ArtifactGraphForkSubmitInput } from '../components/ArtifactGraphForkModal';
import type { WidgetBundle } from '@contracts';
import { getDictionary } from '@shared/i18n';
import type { WidgetRuntimeStore } from '@features/widgets';
import type { CreateArtifactSessionInput } from '../../model/sessionPort';
import type { ShowToastFn } from '@shared/hooks/useToast';

export interface UseArtifactGraphForkParams {
  activeCanvasId: string;
  defaultEngine: string;
  defaultCwd: string;
  bundlesRef: React.MutableRefObject<WidgetBundle[]>;
  widgetRuntimeStore: WidgetRuntimeStore;
  onUpdateWidgetState: (widgetId: string, nextState: Record<string, unknown>) => void;
  onCreateAcpSessionCard: (input: CreateArtifactSessionInput) => Promise<{ sessionId: string } | null>;
  onSendAcpPrompt: (sessionId: string, text: string) => Promise<void>;
  onReloadWidgets: () => Promise<void>;
  onReloadAcpSessions: () => Promise<void>;
  showToast: ShowToastFn;
}

export function useArtifactGraphFork({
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
      } catch (err) {
        showToast(fm.forkFailedSummary, 'error', {
          suggestion: fm.forkFailedSuggestion,
          details: err,
        });
      } finally {
        setSubmitting(false);
      }
    },
    [onReloadAcpSessions, onReloadWidgets, showToast],
  );

  return {
    forkRequest,
    submitting,
    openForkModal,
    closeForkModal,
    submitFork,
  };
}
