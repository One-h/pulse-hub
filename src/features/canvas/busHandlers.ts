import type { BusEvent } from '@contracts';

export interface CanvasBusHandlerDeps {
  loadCanvases: () => Promise<void>;
  loadWidgets: (canvasId?: string) => Promise<void>;
  loadAcpSessions?: (canvasId?: string) => Promise<void>;
}

export const canvasBusHandlers = {
  'hub.canvas.updated': async (
    _event: BusEvent,
    deps: CanvasBusHandlerDeps,
  ): Promise<boolean> => {
    await deps.loadCanvases();
    await deps.loadWidgets();
    await deps.loadAcpSessions?.();
    return true;
  },
} as const;
