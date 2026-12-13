import type React from 'react';
import type { DragItemSnapshot } from '../../canvas-runtime/canvasInteraction';
import type { PinnedSafeInsets } from '../../canvas-runtime/pinnedLayout';
import type { SemanticZoomLod } from '../../canvas-runtime/semanticZoom';
import type {
  ResizeCorner,
  ViewportState,
  WebKitGestureEvent,
  WebKitGestureState,
} from '../../canvas-runtime/Viewport';
import type { CanvasLayoutItem, EdgeDirection } from '@contracts';
import type { WidgetBundleDto } from '../../canvas-runtime/canvasSync';

export type { WebKitGestureEvent, WebKitGestureState };

export interface PanPointerGesture {
  kind: 'pan';
  pointerId: number;
  captureEl: Element | null;
  startX: number;
  startY: number;
  lastX: number;
  lastY: number;
  pendingDx: number;
  pendingDy: number;
  clearSelectionOnClick: boolean;
  activated: boolean;
}

export interface DragPointerGesture {
  kind: 'drag';
  pointerId: number;
  captureEl: Element | null;
  startX: number;
  startY: number;
  anchorId: string;
  shiftKey: boolean;
  wasSelectedAtDown: boolean;
  pinned: boolean;
  outerW: number;
  outerH: number;
  items: DragItemSnapshot[];
  dx: number;
  dy: number;
  activated: boolean;
}

export interface ResizePointerGesture {
  kind: 'resize';
  pointerId: number;
  captureEl: Element | null;
  startX: number;
  startY: number;
  id: string;
  corner: ResizeCorner;
  origX: number;
  origY: number;
  origW: number;
  origH: number;
  x: number;
  y: number;
  zIndex: number;
  pinned: boolean;
  extraW: number;
  extraH: number;
  w: number;
  h: number;
  activated: boolean;
}

export interface MarqueePointerGesture {
  kind: 'marquee';
  pointerId: number;
  captureEl: Element | null;
  startX: number;
  startY: number;
  curX: number;
  curY: number;
  shiftKey: boolean;
  baseSelectedIds: Set<string>;
  activated: boolean;
}

export type PointerGesture =
  | PanPointerGesture
  | DragPointerGesture
  | ResizePointerGesture
  | MarqueePointerGesture;

export interface DragPreviewState {
  ids: Set<string>;
  dx: number;
  dy: number;
}

export interface ResizingPreviewState {
  id: string;
  corner: ResizeCorner;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface FocusSelectRequest {
  cardId: string;
  seq: number;
}

export interface UseCanvasGesturesParams {
  rootRef: React.RefObject<HTMLDivElement | null>;
  cardFrameRefs: React.RefObject<Map<string, HTMLDivElement>>;
  activeCanvasId: string;
  activeEdge: EdgeDirection | null;
  isEdgeAdapted: boolean;
  visibleBundles: Array<WidgetBundleDto & { layout: CanvasLayoutItem }>;
  extraCardLayouts?: CanvasLayoutItem[];
  visibleIdSet: Set<string>;
  viewport: ViewportState;
  liveViewportRef?: React.RefObject<ViewportState>;
  committedViewportRef?: React.RefObject<ViewportState>;
  committedLodRef?: React.RefObject<SemanticZoomLod>;
  viewportSize: { width: number; height: number };
  rightReservedWidth?: number;
  pinnedSafeInsets?: PinnedSafeInsets;
  marqueeMode: boolean;
  spaceHeld: boolean;
  windowHidden: boolean;
  focusSelectRequest?: FocusSelectRequest | null;
  onViewportChange: React.Dispatch<React.SetStateAction<ViewportState>>;
  onFastPathViewport?: (nextOrUpdater: React.SetStateAction<ViewportState>) => ViewportState;
  onCommitFastPathViewport?: (nextOverride?: ViewportState) => void;
  onFastPathStageActivity?: (active: boolean) => void;
  onChangeMarqueeMode: (enabled: boolean) => void;
  onSpaceHeldChange: (held: boolean) => void;
  onSelectionCountChange?: (count: number) => void;
  onLayoutChange: (item: CanvasLayoutItem, options?: { persist?: boolean }) => void;
  onBatchLayoutChange?: (items: CanvasLayoutItem[], options?: { persist?: boolean }) => void;
}
