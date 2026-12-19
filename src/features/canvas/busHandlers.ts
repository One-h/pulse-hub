import { HUB_TOPICS, type HubBusEvent } from '@contracts';

export interface CanvasBusHandlerDeps {
  loadCanvases: () => Promise<void>;
  loadWidgets: (canvasId?: string) => Promise<void>;
  loadAcpSessions?: (canvasId?: string) => Promise<void>;
  loadZones?: (canvasId?: string) => Promise<void>;
}

export const canvasBusHandlers = {
  [HUB_TOPICS.canvasUpdated]: async (
    _event: HubBusEvent<typeof HUB_TOPICS.canvasUpdated>,
    deps: CanvasBusHandlerDeps,
  ): Promise<boolean> => {
    await deps.loadCanvases();
    await deps.loadWidgets();
    await deps.loadAcpSessions?.();
    await deps.loadZones?.();
    return true;
  },
  [HUB_TOPICS.zonesUpdated]: async (
    _event: HubBusEvent<typeof HUB_TOPICS.zonesUpdated>,
    deps: CanvasBusHandlerDeps,
  ): Promise<boolean> => {
    await deps.loadZones?.();
    return true;
  },
} as const;
