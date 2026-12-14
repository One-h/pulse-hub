/**
 * Public entrypoint for the `widgets` feature.
 * Cross-feature and app-level consumers MUST import from `@features/widgets`
 * rather than reaching into internal subpaths (`components/`, `hooks/`, `model/`).
 */
import './frame/widget-frame.css';
import './renderers/schema-card.css';
import './catalog/widget-catalog-groups.css';

// Model / Stores & Hooks
export * from './model/widgetRuntimeStore';
export * from './model/pulseFeedStore';
export * from './model/widgetHelpers';
export * from './model/widgetGeometry';
export * from './model/widgetPorts';
export * from './hooks/useWidgetStore';
export * from './busHandlers';

// Frame & Actions
export * from './frame/frameExtensions';
export * from './frame/WidgetCardFrame';
export * from './frame/widgetSemantic';
export * from './frame/ActionConfirmModal';
export * from './frame/useWidgetActions';
export * from './registerWidgetsCardKinds';

// Renderers & Schema Blocks
export * from './renderers/SchemaCard';
export {
  collectAvailableTabs,
  isInteractiveSchemaBlockTarget,
  type SchemaBlockListProps,
  type SchemaCompactOverflowLabels,
} from './renderers/SchemaBlockList';
export * from './renderers/schemaBlocks';
export * from './renderers/SvgCard';
export * from './renderers/HtmlSandboxCard';
export * from './renderers/CanvasCard';
export {
  BarChartBlockView,
  buildFlowRoughScene,
  computeFlowLayout,
  FlowBlockView,
  MediaCompareBlockView,
  resolveFlowNodePort,
  SketchBlockView,
  TimelineBlockView,
  type FlowLayoutEdge,
  type FlowLayoutGroup,
  type FlowLayoutNode,
  type FlowLayoutResult,
  type FlowRenderScene,
  type RenderedFlowEdge,
  type RenderedFlowGroup,
  type RenderedFlowNode,
} from './renderers/schema-blocks';
export {
  DEFAULT_SKETCH_HEIGHT,
  DEFAULT_SKETCH_WIDTH,
  ELLIPSE_SAFE_TEXT_WIDTH_FACTOR,
  estimateSketchCharWidth,
  MAX_SKETCH_FONT_SIZE,
  MAX_SKETCH_POINTS_PER_SHAPE,
  MAX_SKETCH_WIDTH,
  MIN_SKETCH_COORD,
  MIN_SKETCH_FONT_SIZE,
  MIN_SKETCH_HEIGHT,
  MIN_SKETCH_WIDTH,
  normalizeSketchAlign,
  resolveConnectorPoints,
  resolveShapeBox,
  roundedRectSvgPath,
  SKETCH_RECT_RADIUS,
  type ShapeBox,
  type SketchFillMode,
  type SketchLabelLayout,
  type SketchMidpointBadgeLayout,
  type SketchTextLayout,
} from './renderers/schema-blocks/sketchLayout';

// Catalog & Configuration
export * from './catalog/WidgetGallery';
export * from './catalog/WidgetSetupCard';
export * from './catalog/WidgetConfigModal';
export * from './catalog/ExtensionsTab';
export * from './catalog/builtinCatalog';
export * from './catalog/configSchema';

// AI Actions
export * from './ai-actions/CardAiResultPanel';
export * from './ai-actions/WidgetContextSharingBox';
export * from './ai-actions/aiActionRuntime';
export * from './ai-actions/useCardAiActions';

// Shared Resolvers
export * from './resolvers/SharedResolversSection';
export * from './resolvers/useSharedResolvers';

// Sandbox Runtime
export * from './sandbox/WorkerHost';
export {
  CanvasWorkerPool,
  globalCanvasWorkerPool,
  type PooledWorkerHandle,
} from './sandbox/CanvasWorkerPool';
export * from './sandbox/FrameBudgetController';
export * from './sandbox/HtmlSandboxPool';
export * from './sandbox/HtmlSandboxProtocol';
export * from './sandbox/LruSandboxPool';
export * from './sandbox/SandboxVerifier';
export * from './sandbox/canvasViewCompiler';
export * from './sandbox/canvasWorkerLifecycle';
export * from './sandbox/logicCompiler';
