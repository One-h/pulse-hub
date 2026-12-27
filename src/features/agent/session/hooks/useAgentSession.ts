import { useCallback, useMemo, useState } from 'react';
import { shutdownAllAcpHosts } from '@platform/api/acp';
import type { DetectedAcpAgent } from '@contracts';
import {
  loadAgentPreference,
  saveAgentPreference,
  resolveActiveAgentSpec,
  type TargetWidgetContext,
} from '../../model/agentConfig';
import type { AgentPreference } from '@shared/config/desktopSettings';
import { getDictionary } from '@shared/i18n';
import type { ToastOptions, ToastTone } from '@shared/ui/HudToast';

export interface AgentRuntimeInfo {
  baseUrl: string;
  wsUrl: string;
  mcpUrl: string;
  token: string;
}

export interface AgentSessionCoordinator {
  getRuntimeInfo: () => AgentRuntimeInfo | null;
}

export interface UseAgentSessionParams {
  runtime?: AgentRuntimeInfo | null;
  coordinator?: AgentSessionCoordinator;
  showToast: (message: string, tone?: ToastTone, options?: ToastOptions) => void;
}

export function useAgentSession({ runtime, coordinator, showToast }: UseAgentSessionParams) {
  const [agents, setAgents] = useState<DetectedAcpAgent[]>([]);
  const [agentPref, setAgentPref] = useState<AgentPreference>(() => loadAgentPreference());
  // A configured command is selectable without claiming it passed local detection.
  const sessionAgents = useMemo(() => {
    const custom = resolveActiveAgentSpec([], { ...agentPref, selectedId: 'custom' });
    return custom ? [...agents, { ...custom, installed: false }] : agents;
  }, [agents, agentPref]);
  const [acpOpen, setAcpOpen] = useState(false);
  const [targetWidget, setTargetWidget] = useState<TargetWidgetContext | null>(null);

  const toggleAcpDrawer = useCallback(() => {
    setAcpOpen((prev) => {
      if (prev) {
        setTargetWidget(null);
      }
      return !prev;
    });
  }, []);

  const handleRemixWidget = useCallback((target: TargetWidgetContext) => {
    setTargetWidget(target);
    setAcpOpen(true);
  }, []);

  const handleUpdateAgentPref = useCallback((next: AgentPreference) => {
    setAgentPref(next);
    saveAgentPreference(next);
  }, []);

  const applyDetectedAgents = useCallback(
    (detected: DetectedAcpAgent[]) => {
      setAgents(detected);
      if (!loadAgentPreference().selectedId) {
        const first = detected.find((a) => a.installed);
        if (first) {
          handleUpdateAgentPref({ ...loadAgentPreference(), selectedId: first.id });
        }
      }
    },
    [handleUpdateAgentPref],
  );

  const handleDisconnectAgent = useCallback(async () => {
    const activeRuntime = runtime ?? coordinator?.getRuntimeInfo() ?? null;
    if (!activeRuntime) return;
    await shutdownAllAcpHosts();
    showToast(getDictionary().toasts.agentRecycled);
  }, [coordinator, runtime, showToast]);

  return {
    agents,
    sessionAgents,
    agentPref,
    acpOpen,
    setAcpOpen,
    targetWidget,
    setTargetWidget,
    toggleAcpDrawer,
    handleRemixWidget,
    handleUpdateAgentPref,
    applyDetectedAgents,
    handleDisconnectAgent,
  };
}
