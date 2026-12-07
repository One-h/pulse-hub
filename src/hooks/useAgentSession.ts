import { useCallback, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import type { RuntimeInfo } from '../generated/protocol';
import {
  loadAgentPreference,
  saveAgentPreference,
  type AgentPreference,
  type DetectedAcpAgent,
  type TargetWidgetContext,
} from '../theme/agentConfig';
import { getDictionary } from '../i18n';
import type { AppCoordinator } from '../state/appCoordinator';
import type { ToastOptions } from './useToast';

export type ToastTone = 'info' | 'success' | 'error';

export interface UseAgentSessionParams {
  runtime?: RuntimeInfo | null;
  coordinator?: AppCoordinator;
  showToast: (message: string, tone?: ToastTone, options?: ToastOptions) => void;
}

export function useAgentSession({ runtime, coordinator, showToast }: UseAgentSessionParams) {
  const [agents, setAgents] = useState<DetectedAcpAgent[]>([]);
  const [agentPref, setAgentPref] = useState<AgentPreference>(() => loadAgentPreference());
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
    await invoke<boolean>('acp_disconnect_session', { sessionId: 'acp-drawer' });
    showToast(getDictionary().toasts.agentRecycled);
  }, [coordinator, runtime, showToast]);

  return {
    agents,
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
