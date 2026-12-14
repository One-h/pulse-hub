import type { BusEvent } from '@contracts';

export interface AgentBusHandlerDeps {
  loadAcpSessions?: (canvasId?: string) => Promise<void>;
  onAcpAutoResumed?: (sessionIds: string[]) => void;
}

export const agentBusHandlers = {
  'hub.acp.auto_resumed': async (
    event: BusEvent,
    deps: AgentBusHandlerDeps,
  ): Promise<boolean> => {
    const payload = event.payload as { sessionIds?: unknown[] } | undefined;
    const ids = Array.isArray(payload?.sessionIds)
      ? payload.sessionIds.filter((id): id is string => typeof id === 'string')
      : [];
    if (ids.length > 0) {
      deps.onAcpAutoResumed?.(ids);
    }
    await deps.loadAcpSessions?.();
    return true;
  },
  'hub.acp.updated': async (
    _event: BusEvent,
    deps: AgentBusHandlerDeps,
  ): Promise<boolean> => {
    await deps.loadAcpSessions?.();
    return true;
  },
} as const;
