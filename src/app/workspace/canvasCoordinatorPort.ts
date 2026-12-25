import type { AcpSessionCardRecord, CanvasLayoutItem } from '@contracts';
import type { ArtifactLiveCoordinator } from '@features/artifacts';
import {
  useCanvasCoordinatorEvent,
  useCanvasCrud,
  useCanvasZones,
  useViewportVisibilityGuard,
} from '@features/canvas';
import {
  useWidgetActions,
  useWidgetStore,
} from '@features/widgets';

type WidgetActionsCoordinatorPort = Parameters<typeof useWidgetActions>[0]['coordinator'];
type WidgetStoreCoordinatorPort = Parameters<typeof useWidgetStore>[0]['coordinator'];

type CanvasCrudBaseCoordinatorPort = Parameters<typeof useCanvasCrud>[0]['coordinator'];
type CanvasZonesBaseCoordinatorPort = Parameters<typeof useCanvasZones>[0]['coordinator'];
type ViewportVisibilityGuardBaseCoordinatorPort = Parameters<
  typeof useViewportVisibilityGuard
>[0]['coordinator'];
type CanvasCoordinatorEventName = Parameters<typeof useCanvasCoordinatorEvent>[1];

export { useCanvasCoordinatorEvent };

export interface CanvasViewportCoordinatorPort {
  getAcpSessions(): readonly AcpSessionCardRecord[];
}

export interface WorkspaceViewportVisibilityGuardCoordinatorPort
  extends ViewportVisibilityGuardBaseCoordinatorPort {
  getAcpSessions(): readonly AcpSessionCardRecord[];
}

export interface WidgetLayoutsCoordinatorPort {
  getAcpSessions(): readonly AcpSessionCardRecord[];
  applyAcpLayouts(items: readonly CanvasLayoutItem[], persist: boolean): void;
  dispatchEventsToWidgets: WidgetStoreCoordinatorPort['dispatchEventsToWidgets'];
  setLastWidgetEvent: WidgetStoreCoordinatorPort['setLastWidgetEvent'];
  setRecentTopicEvent: WidgetStoreCoordinatorPort['setRecentTopicEvent'];
}

export interface CanvasCoordinatorPort
  extends WidgetStoreCoordinatorPort,
    WidgetActionsCoordinatorPort,
    ArtifactLiveCoordinator,
    CanvasCrudBaseCoordinatorPort,
    CanvasViewportCoordinatorPort,
    CanvasZonesBaseCoordinatorPort,
    WorkspaceViewportVisibilityGuardCoordinatorPort,
    WidgetLayoutsCoordinatorPort {
  loadAcpSessions(canvasId?: string): Promise<void>;
  on: CanvasZonesBaseCoordinatorPort['on'];
  emit: CanvasCrudBaseCoordinatorPort['emit'] &
    ((event: 'widgetsLoaded', payload: { canvasId: string }) => void);
}

export type { CanvasCoordinatorEventName };
