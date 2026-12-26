import { HUB_TOPICS, type BusEvent, type HubBusEvent } from '@contracts';
import { updateArtifactSeriesCount } from './series/model/seriesHistory';

export type BusArtifactSignalKind = 'widget_updated' | 'layout_updated' | 'widget_deleted';

export interface ArtifactsBusHandlerDeps {
  applyGraphPatch?: (widgetId: string, nextState: Record<string, unknown>) => boolean;
  loadWidgets: (canvasId?: string) => Promise<void>;
  loadAcpSessions?: (canvasId?: string) => Promise<void>;
  emitArtifactSignal?: (kind: BusArtifactSignalKind, event: BusEvent) => void;
}

export const artifactsBusHandlers = {
  [HUB_TOPICS.graphPatched]: async (
    event: HubBusEvent<typeof HUB_TOPICS.graphPatched>,
    deps: ArtifactsBusHandlerDeps,
  ): Promise<boolean> => {
    const payload = event.payload;
    const wid = typeof payload?.widgetId === 'string' ? payload.widgetId : '';
    const nextState =
      payload?.state && typeof payload.state === 'object' && !Array.isArray(payload.state)
        ? (payload.state as Record<string, unknown>)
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
    const payload = event.payload as Record<string, unknown> | undefined;
    const rawCount = payload?.seriesSnapshotCount;
    const rawSeriesKey =
      typeof payload?.seriesKey === 'string' && payload.seriesKey.trim()
        ? payload.seriesKey.trim()
        : typeof payload?.artifactId === 'string'
          ? payload.artifactId.trim()
          : '';
    if (rawSeriesKey && typeof rawCount === 'number' && Number.isFinite(rawCount)) {
      updateArtifactSeriesCount(rawSeriesKey, rawCount);
    }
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
