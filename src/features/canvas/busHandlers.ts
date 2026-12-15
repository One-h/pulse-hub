import { HUB_TOPICS, type HubBusEvent } from '@contracts';

export interface CanvasBusHandlerDeps {
  loadCanvases: () => Promise<void>;
  loadWidgets: (canvasId?: string) => Promise<void>;
  loadAcpSessions?: (canvasId?: string) => Promise<void>;
}

export const canvasBusHandlers = {
  [HUB_TOPICS.canvasUpdated]: async (
    _event: HubBusEvent<typeof HUB_TOPICS.canvasUpdated>,
    deps: CanvasBusHandlerDeps,
  ): Promise<boolean> => {
    await deps.loadCanvases();
    await deps.loadWidgets();
    await deps.loadAcpSessions?.();
    return true;
  },
} as const;
