import React from 'react';
import type { ZoneCardGeometry } from '../engine/canvasZones';
import type { SemanticZoomLod } from '../engine/semanticZoom';
import type { ViewportState } from '../engine/Viewport';
import type { CanvasZone, CanvasZoneColor, RenderedBox } from '@contracts';
import { useI18n } from '@shared/i18n';
import { CanvasZoneFrame } from './CanvasZoneFrame';
import './canvas-zones.css';

export interface CanvasZoneLayerProps {
  zones: readonly CanvasZone[];
  cardsByZoneId: ReadonlyMap<string, ZoneCardGeometry[]>;
  zoomLod: SemanticZoomLod;
  spaceHeld: boolean;
  isEdgeAdapted: boolean;
  liveViewportRef: React.RefObject<ViewportState>;
  cardFrameRefs: React.RefObject<Map<string, HTMLDivElement>>;
  onDragCommit: (
    zoneId: string,
    memberCards: readonly ZoneCardGeometry[],
    dx: number,
    dy: number,
  ) => void | Promise<void>;
  onResizeCommit: (
    zone: CanvasZone,
    rect: { x: number; y: number; w: number; h: number },
  ) => void | Promise<void>;
  onRenameZone: (zoneId: string, nextTitle: string) => void | Promise<void>;
  onSetZoneColor: (zoneId: string, color: CanvasZoneColor) => void | Promise<void>;
  onArrangeZone: (zoneId: string) => void | Promise<void>;
  onFeedZoneToAgent?: (
    zoneId: string,
    anchorRect: { left: number; top: number; right: number; bottom: number },
  ) => void | Promise<void>;
  onFeedZoneDragStart?: (zoneId: string, e: React.DragEvent<HTMLButtonElement>) => void;
  onToggleCollapse: (zoneId: string) => void | Promise<void>;
  onDeleteZone: (zoneId: string) => void | Promise<void>;
  onDiveInZone: (box: RenderedBox) => void;
}

const EMPTY_ZONE_CARDS: ZoneCardGeometry[] = [];
const EMPTY_ZONES: CanvasZone[] = [];

export const CanvasZoneLayer: React.FC<CanvasZoneLayerProps> = React.memo(function CanvasZoneLayer({
  zones,
  cardsByZoneId,
  zoomLod,
  spaceHeld,
  isEdgeAdapted,
  liveViewportRef,
  cardFrameRefs,
  onDragCommit,
  onResizeCommit,
  onRenameZone,
  onSetZoneColor,
  onArrangeZone,
  onFeedZoneToAgent,
  onFeedZoneDragStart,
  onToggleCollapse,
  onDeleteZone,
  onDiveInZone,
}) {
  const { t } = useI18n();
  const safeZones = Array.isArray(zones) ? zones : EMPTY_ZONES;
  if (safeZones.length === 0) {
    return null;
  }

  return (
    <div
      className="canvas-zone-layer"
      data-testid="canvas-zone-layer"
      aria-label={t.zones.layerAria}
    >
      {safeZones.map((zone) => (
        <CanvasZoneFrame
          key={zone.id}
          zone={zone}
          memberCards={cardsByZoneId.get(zone.id) ?? EMPTY_ZONE_CARDS}
          zoomLod={zoomLod}
          spaceHeld={spaceHeld}
          isEdgeAdapted={isEdgeAdapted}
          liveViewportRef={liveViewportRef}
          cardFrameRefs={cardFrameRefs}
          onDragCommit={onDragCommit}
          onResizeCommit={onResizeCommit}
          onRenameZone={onRenameZone}
          onSetZoneColor={onSetZoneColor}
          onArrangeZone={onArrangeZone}
          onFeedZoneToAgent={onFeedZoneToAgent}
          onFeedZoneDragStart={onFeedZoneDragStart}
          onToggleCollapse={onToggleCollapse}
          onDeleteZone={onDeleteZone}
          onDiveInZone={onDiveInZone}
        />
      ))}
    </div>
  );
});
