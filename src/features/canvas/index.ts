/**
 * Public entrypoint for the `canvas` feature (L0).
 * Cross-feature and app-level consumers MUST import from the canvas barrel entrypoint
 * rather than reaching into internal subpaths (`components/`, `hooks/`, `model/`).
 * Keep named exports strictly <= 40 symbols.
 */
import './components/canvas.css';
import './components/pinned-cards.css';
import './components/viewport-fit.css';
import './components/canvas-offscreen-perf.css';
import './components/canvas-zones.css';
import './components/canvas-minimap.css';
import './components/canvas-semantic-zoom.css';

import {
  computeEdgeAdaptedDescriptorLayout,
  type AutoLayoutStrategy,
} from './engine/AutoLayout';
import {
  getCmdOrCtrlNShortcutHint,
  isCmdOrCtrlNShortcut,
  isFitToViewShortcut,
  parseCanvasShortcut,
  parseViewportZoomShortcut,
  resolveCanvasFromShortcut,
  shouldTriggerCanvasSwitchShortcut,
} from './engine/canvasShortcuts';
import {
  blurStaleEditableFocus,
  isBlockedUiOverlayTarget,
  shouldBlurCanvasCardControlOnEscape,
} from './engine/canvasInteraction';
import {
  isCardCenterInZone,
  isTaskZoneId,
  reconcileAutoTaskZones,
} from './engine/canvasZones';
import {
  CanvasSyncCoordinator,
  cleanupDeletedCanvasSettings,
  isLayoutVisibleOnCanvas,
} from './engine/canvasSync';
import { totalChromeHeight } from './engine/cardGeometry';
import {
  clampPinnedPosition,
  PINNED_SAFE_INSETS,
  toggleLayoutPinned,
} from './engine/pinnedLayout';
import {
  snapToGrid,
  zoomViewportAt,
  type ResizeCorner,
  type ViewportState,
} from './engine/Viewport';
import {
  findViewportFirstSlot,
  isValidViewportWorldRect,
} from './engine/viewportPlacement';
import {
  isBoxFullyInViewport,
  isBoxVisibleInViewport,
} from './engine/viewportVisibilityGuard';
import { measureViewportSafeMetrics } from './hooks/useCanvasViewport';
import {
  loadPulseTopologyEnabled,
  savePulseTopologyEnabled,
} from './effects/pulseTopology';
import { parseColorToRgb } from './effects/pulseBeam';
import { createViewportStore } from './model/viewportStore';

// 1-9: Card Kind Registry & Generic Descriptor API
export {
  registerCardKind,
  findCardKind,
  resolveCardDescriptors,
  type CardKindDefinition,
  type CardDescriptor,
  type CardRenderProps,
  type CanvasOverlayDefinition,
  type PulseTopicResolver,
} from './model/cardRegistry';

// 10-19: Generic Stage & Building-Block Components
export { CanvasStage, type CanvasStageHandle } from './components/CanvasStage';
export { isCanvasPanTarget } from './gestures/useCanvasGestures';
export { CanvasMinimap } from './components/CanvasMinimap';
export { CanvasSwitcher } from './components/CanvasSwitcher';
export { CardResizeHandles } from './components/CardResizeHandles';
export { PinToggleButton } from './components/PinToggleButton';
export { SemanticCardShell } from './components/SemanticCardShell';
export type { SemanticCardSummaryModel, SemanticZoomLod } from './engine/semanticZoom';
export type { PulseSignal } from './effects/PulseOverlayCanvas';

// 20-34: Viewport Store, Types & Generic Canvas Hooks
export {
  ViewportStoreContext,
  useViewportZoomPercent,
} from './model/ViewportContext';
export { createViewportStore };
export type { ViewportStore } from './model/viewportStore';
export type { ViewportState, ResizeCorner };
export type {
  DragPreviewState,
  FocusSelectRequest,
  ResizingPreviewState,
} from './gestures/useCanvasGestures';
export { useCanvasViewport } from './hooks/useCanvasViewport';
export { useCanvasCrud } from './hooks/useCanvasCrud';
export { useCanvasZones } from './hooks/useCanvasZones';
export { useCanvasMinimap } from './hooks/useCanvasMinimap';
export { useViewportVisibilityGuard } from './hooks/useViewportVisibilityGuard';
export { useCanvasCoordinatorEvent } from './model/canvasCoordinatorPort';

// 35-39: Grouped Helpers, Sync Coordinator & Layout Strategy Type
export { CanvasSyncCoordinator };
export type { AutoLayoutStrategy };

export const canvasGeometry = {
  PINNED_SAFE_INSETS,
  snapToGrid,
  zoomViewportAt,
  totalChromeHeight,
  clampPinnedPosition,
  toggleLayoutPinned,
  findViewportFirstSlot,
  isValidViewportWorldRect,
  isBoxVisibleInViewport,
  isBoxFullyInViewport,
  isLayoutVisibleOnCanvas,
  cleanupDeletedCanvasSettings,
  computeEdgeAdaptedDescriptorLayout,
  measureViewportSafeMetrics,
  parseColorToRgb,
  isCardCenterInZone,
  isTaskZoneId,
  reconcileAutoTaskZones,
} as const;

export const canvasShortcuts = {
  isBlockedUiOverlayTarget,
  isFitToViewShortcut,
  parseCanvasShortcut,
  parseViewportZoomShortcut,
  resolveCanvasFromShortcut,
  shouldTriggerCanvasSwitchShortcut,
  isCmdOrCtrlNShortcut,
  getCmdOrCtrlNShortcutHint,
  blurStaleEditableFocus,
  shouldBlurCanvasCardControlOnEscape,
} as const;

export const pulseTopologyPrefs = {
  load: loadPulseTopologyEnabled,
  save: savePulseTopologyEnabled,
} as const;

export { canvasBusHandlers } from './busHandlers';
