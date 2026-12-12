// Synced with schemas/*.schema.json exported from crates/widget-pkg

import type { WidgetArtifactKind } from './widget';

export interface CanvasInfo {
  id: string;
  name: string;
  sortOrder: number;
}

export interface CanvasLayoutItem {
  canvasId: string;
  widgetId: string;
  x: number;
  y: number;
  w: number;
  h: number;
  visible: boolean;
  zIndex: number;
  pinned?: boolean;
}

export interface CanvasViewport {
  offsetX: number;
  offsetY: number;
  scale: number;
}

export type CanvasZoneColor = 'blue' | 'teal' | 'green' | 'orange' | 'violet' | 'gray';

export interface CanvasZone {
  id: string;
  canvasId: string;
  title: string;
  color: CanvasZoneColor;
  x: number;
  y: number;
  w: number;
  h: number;
  zIndex: number;
  collapsed: boolean;
  updatedAt: number;
}

export interface CardChromeMetrics {
  headerHeight: number;
  actionBarHeight: number;
  borderPx: number;
}

export interface RenderedBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface CanvasGeometry {
  safeOriginX: number;
  safeOriginY: number;
  recommendedGap: number;
  gridSnap: number;
  headerHeight: number;
  defaultActionBarHeight: number;
  frameBorderPx: number;
}

export interface RenderedLayoutEntry {
  canvasId: string;
  widgetId: string;
  visible: boolean;
  zIndex: number;
  pinned?: boolean;
  renderedBox: RenderedBox;
  chrome: CardChromeMetrics;
}

export interface AutoLayoutCanvasResult {
  widgets: CanvasLayoutItem[];
  acpSessions: CanvasLayoutItem[];
}

export type WorkspaceSearchHitKind = 'artifact' | 'session';

export interface WorkspaceSearchMatchRange {
  start: number;
  end: number;
}

export interface WorkspaceSearchQuery {
  query: string;
  canvasId?: string | null;
  limit?: number | null;
}

export interface WorkspaceSearchHit {
  kind: WorkspaceSearchHitKind;
  targetId: string;
  canvasId: string;
  canvasName: string;
  title: string;
  artifactKind?: WidgetArtifactKind | null;
  snippet: string;
  matchRanges: WorkspaceSearchMatchRange[];
  updatedAt: number;
  messageSeq?: number | null;
}
