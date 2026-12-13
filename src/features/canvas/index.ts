/**
 * Public entrypoint for the `canvas` feature.
 * Cross-feature and app-level consumers MUST import from `@features/canvas`
 * rather than reaching into internal subpaths (`components/`, `hooks/`, `model/`).
 */
import './components/canvas.css';
import './components/pinned-cards.css';
import './components/canvas-offscreen-perf.css';

// Engine
export * from './engine/Viewport';
export * from './engine/PointerInteraction';
export {
  computeAutoLayout,
  computeEdgeAdaptedLayout,
  computeUnifiedAutoLayout,
  isEligibleAcpAutoLayoutCard,
  type AutoLayoutCanvasOutcome,
  type AutoLayoutStrategy,
  type EdgeAdaptedLayoutOptions,
} from './engine/AutoLayout';
export {
  blurStaleEditableFocus,
  canElementConsumeWheel,
  clientPointToCanvas,
  clientRectToCanvasRect,
  computeGroupDragLayouts,
  deriveEffectiveInteractionMode,
  DRAG_THRESHOLD_PX,
  exceedsDragThreshold,
  findIntersectingWidgetIds,
  hasOpenPopupOrModal,
  isBlockedUiOverlayTarget,
  isCanvasAcpEditableControl,
  isEditableEventTarget,
  mergeMarqueeSelection,
  normalizeRect,
  OPEN_POPUP_OR_MODAL_SELECTOR,
  rectsIntersect,
  resolveCanvasShortcut,
  resolveEmptySpacePointerGesture,
  shouldBlurCanvasAcpControlOnEscape,
  shouldInterceptCardPointerForPan,
  toggleWidgetSelection,
  type CanvasInteractionMode,
  type CanvasShortcutAction,
  type DragItemSnapshot,
  type EditableTargetLike,
  type EmptySpaceGestureDecision,
  type EmptySpaceGestureKind,
  type FocusableEditableElementLike,
  type Point,
  type Rect,
  type ScrollableElementLike,
  type ShortcutEventLike,
  type ShortcutTargetLike,
  type WidgetBounds,
} from './engine/canvasInteraction';
export * from './engine/canvasShortcuts';
export * from './engine/canvasSync';
export * from './engine/canvasZones';
export * from './engine/cardGeometry';
export {
  MINIMAP_COLLAPSED_STORAGE_KEY,
  MINIMAP_HEIGHT,
  MINIMAP_MIN_CARD_HEIGHT_PX,
  MINIMAP_MIN_CARD_WIDTH_PX,
  MINIMAP_MIN_VIEWPORT_SIZE_PX,
  MINIMAP_PADDING_PX,
  MINIMAP_VISIBLE_STORAGE_KEY,
  MINIMAP_WIDTH,
  MINIMAP_WORLD_MARGIN_MAX_PX,
  MINIMAP_WORLD_MARGIN_MIN_PX,
  MINIMAP_WORLD_MARGIN_RATIO,
  collectMinimapCards,
  collectMinimapZones,
  computeMinimapProjection,
  computeMinimapWorldBounds,
  computeOffscreenMinimapSummary,
  computeViewportCenteredAtMinimapPoint,
  computeViewportFromMinimapDragDelta,
  isPointInsideMinimapRect,
  loadMinimapPreferences,
  minimapPointToWorld,
  pickNextOffscreenCard,
  projectWorldRectToMinimap,
  saveMinimapCollapsed,
  saveMinimapVisible,
  type CollectMinimapCardsParams,
  type ComputeMinimapProjectionParams,
  type MinimapCardItem,
  type MinimapCardKind,
  type MinimapCardTone,
  type MinimapOffscreenCategory,
  type MinimapPoint,
  type MinimapPreferences,
  type MinimapProjection,
  type MinimapProjectionBasis,
  type MinimapRect,
  type MinimapZoneItem,
  type OffscreenMinimapSummary,
  type ProjectedMinimapCard,
  type ProjectedMinimapZone,
} from './engine/minimapGeometry';
export * from './engine/pinnedLayout';
export * from './engine/semanticZoom';
export {
  DEFAULT_MIN_CULL_BUFFER_WORLD_PX,
  DEFAULT_VIEWPORT_CULL_BUFFER_RATIO,
  collectOffscreenCulledIds,
  computeBufferedViewportWorldRect,
  doesWorldBoxIntersectRect,
  isCardCullingExempt,
  shouldCullOffscreenCard,
  type ViewportCullingOptions,
  type ViewportCullingTarget,
  type ViewportWorldBounds,
} from './engine/viewportCulling';
export * from './engine/viewportPlacement';
export * from './engine/viewportVisibilityGuard';
export * from './engine/wheelGestureLock';

// Effects
export * from './effects/pulseBeam';
export {
  collectVisibleAcpNodes,
  collectVisibleWidgetNodes,
  derivePulseEdges,
  deriveStaticHoverEdges,
  easeInOutCubic,
  enqueueBoundedPulses,
  evaluateCubicBezier,
  extractSourceWidgetId,
  loadPulseTopologyEnabled,
  MAX_CONCURRENT_ARRIVALS_PER_CARD,
  MAX_CONCURRENT_PULSES,
  PULSE_COALESCE_WINDOW_MS,
  PULSE_DURATION_MS,
  PULSE_TOPOLOGY_PREF_KEY,
  PulseBurstCoalescer,
  REDUCED_MOTION_PULSE_DURATION_MS,
  renderPulseTopologyCanvas,
  resolveLineageEdgeStyle,
  resolvePulseColor,
  savePulseTopologyEnabled,
  coalesceCardArrivalPulses,
  computeBoxEdgeAnchor,
  computePulseBezierGeometry,
  projectRenderedBoxToScreen,
  type ActivePulseAnimation,
  type CubicBezierGeometry,
  type DerivedPulseEdge,
  type LayoutOverride,
  type Point2D,
  type PulseEdgeKind,
  type RenderPulseCanvasParams,
  type ResolvedLineageEdgeStyle,
  type StaticLineageEdge,
  type StaticTopologyEdge,
  type VisibleWidgetNode,
} from './effects/pulseTopology';
export * from './effects/PulseOverlayCanvas';

// Gestures
export * from './gestures/useCanvasGestures';

// Components
export * from './components/BottomDock';
export * from './components/CanvasMinimap';
export * from './components/CanvasSwitcher';
export * from './components/CanvasWorkspace';
export * from './components/CanvasZoneFrame';
export * from './components/CanvasZoneLayer';
export * from './components/CardResizeHandles';
export { HybridCanvas } from './components/HybridCanvas';
export * from './components/PinToggleButton';
export * from './components/SemanticCardShell';

// Hooks & Model
export * from './hooks/useCanvasState';
export * from './hooks/useCanvasMinimap';
export * from './hooks/useCanvasCrud';
export * from './hooks/useCanvasViewport';
export * from './hooks/useCanvasZones';
export * from './hooks/useViewportVisibilityGuard';
export * from './hooks/useWidgetLayouts';
export * from './model/ViewportContext';
export * from './model/viewportStore';
export * from './model/canvasCoordinatorPort';
export * from './model/canvasWorkspaceContext';
