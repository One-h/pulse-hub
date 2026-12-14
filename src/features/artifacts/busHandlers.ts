import type { BusEvent } from '@contracts';

export type BusArtifactSignalKind = 'widget_updated' | 'layout_updated' | 'widget_deleted';

export interface ArtifactsBusHandlerDeps {
  applyGraphPatch?: (widgetId: string, nextState: Record<string, unknown>) => boolean;
  loadWidgets: (canvasId?: string) => Promise<void>;
  loadAcpSessions?: (canvasId?: string) => Promise<void>;
  emitArtifactSignal?: (kind: BusArtifactSignalKind, event: BusEvent) => void;
}

export const artifactsBusHandlers = {
  'hub.graph.patched': async (
    event: BusEvent,
    deps: ArtifactsBusHandlerDeps,
  ): Promise<boolean> => {
    const payload = event.payload as
      | {
          action?: string;
          widgetId?: string;
          state?: Record<string, unknown>;
        }
      | undefined;
    const wid = typeof payload?.widgetId === 'string' ? payload.widgetId : '';
    const nextState =
      payload?.state && typeof payload.state === 'object' && !Array.isArray(payload.state)
        ? payload.state
        : null;
    const appliedInPlace =
      Boolean(wid) && nextState !== null && Boolean(deps.applyGraphPatch?.(wid, nextState));
    if (!appliedInPlace) {
      await deps.loadWidgets();
    }
    if (payload?.action === 'forked') {
      await deps.loadAcpSessions?.();
    }
    return true;
  },
  onWidgetUpdatedSignal: (event: BusEvent, deps: ArtifactsBusHandlerDeps): boolean => {
    deps.emitArtifactSignal?.('widget_updated', event);
    return false;
  },
  onLayoutUpdatedSignal: (event: BusEvent, deps: ArtifactsBusHandlerDeps): boolean => {
    deps.emitArtifactSignal?.('layout_updated', event);
    return false;
  },
  onWidgetDeletedSignal: (event: BusEvent, deps: ArtifactsBusHandlerDeps): boolean => {
    deps.emitArtifactSignal?.('widget_deleted', event);
    return false;
  },
} as const;
