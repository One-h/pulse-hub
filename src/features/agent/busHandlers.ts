import { HUB_TOPICS, type HubBusEvent } from '@contracts';

export interface AgentBusHandlerDeps {
  loadAcpSessions?: (canvasId?: string) => Promise<void>;
  onAcpAutoResumed?: (sessionIds: string[]) => void;
}

export const agentBusHandlers = {
  [HUB_TOPICS.acpAutoResumed]: async (
    event: HubBusEvent<typeof HUB_TOPICS.acpAutoResumed>,
    deps: AgentBusHandlerDeps,
  ): Promise<boolean> => {
    const ids = Array.isArray(event.payload?.sessionIds)
      ? event.payload.sessionIds.filter((id): id is string => typeof id === 'string')
      : [];
    if (ids.length > 0) {
      deps.onAcpAutoResumed?.(ids);
    }
    await deps.loadAcpSessions?.();
    return true;
  },
  [HUB_TOPICS.acpUpdated]: async (
    _event: HubBusEvent<typeof HUB_TOPICS.acpUpdated>,
    deps: AgentBusHandlerDeps,
  ): Promise<boolean> => {
    await deps.loadAcpSessions?.();
    return true;
  },
} as const;
