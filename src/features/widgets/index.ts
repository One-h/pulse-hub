/**
 * Public entrypoint for the `widgets` feature (L1).
 * Cross-feature and app-level consumers MUST import from `@features/widgets`
 * rather than reaching into internal subpaths (`components/`, `hooks/`, `model/`).
 * Keep named exports strictly <= 40 symbols.
 */
import './frame/widget-frame.css';
import './renderers/schema-card.css';
import './catalog/widget-catalog-groups.css';

import {
  EMPTY_WIDGET_STATE,
  WidgetRuntimeStoreContext,
  createWidgetRuntimeStore,
} from './model/widgetRuntimeStore';
import {
  PulseFeedStoreContext,
  createPulseFeedStore,
} from './model/pulseFeedStore';
import {
  registerPackageApprovalDescriber,
  registerStandaloneSketchVideoExporter,
  registerWidgetAgentPort,
  registerWidgetNotificationPort,
} from './model/widgetPorts';
import { registerWidgetFrameExtension } from './frame/frameExtensions';
import { globalCanvasWorkerPool } from './sandbox/CanvasWorkerPool';
import { globalHtmlSandboxPool } from './sandbox/HtmlSandboxPool';
import { runLogicInSandbox, runToContextInSandbox } from './sandbox/WorkerHost';
import { verifyWidgetInSandbox } from './sandbox/SandboxVerifier';
import { isInteractiveSchemaBlockTarget } from './renderers/SchemaBlockList';
import {
  coerceRichBlocks,
  computeBarChartMetrics,
  resolveMediaCompareView,
  resolveRichInkStyle,
  resolveRichSurfaceMode,
  resolveSemanticTone,
  resolveTableCellValue,
  timelineStatusDefaultTone,
  unescapeDoubleEscapedNewlines,
} from './renderers/schemaBlocks';
import {
  buildSketchRenderScene,
  layoutSketchBlock,
  resolveConnectorPoints,
  resolveShapeBox,
} from './renderers/schema-blocks/sketchLayout';
import { buildFlowRoughScene, computeFlowLayout } from './renderers/schema-blocks/flowLayout';
import { findFirstMarkdownOrCallout, findFirstSchemaMetric } from './frame/widgetSemantic';
import {
  actionRequiresConfirm,
  collectSecretFieldKeys,
  resolveActionKind,
  sanitizeValueForPrompt,
} from './ai-actions/aiActionRuntime';
import { clearStaleCanvasLayouts } from './model/widgetHelpers';
import { computeRenderedBox, getVisibleBarActions } from './model/widgetGeometry';
import {
  getBuiltinWidgetCatalog,
  groupCatalogByCategory,
} from './catalog/builtinCatalog';
import { resolveWidgetConfig } from './catalog/configSchema';
import { resolvePackageHtml } from './sandbox/HtmlSandboxProtocol';
import { refreshWidgetsForLocale, replayLatestEventsForWidgets } from './busHandlers';
import {
  createWidgetCardKindDefinition,
  isWidgetBundleItem,
} from './registerWidgetsCardKinds';

// 1-8: Components
export { ActionConfirmModal } from './frame/ActionConfirmModal';
export { ExtensionsTab } from './catalog/ExtensionsTab';
export { HtmlSandboxCard } from './renderers/HtmlSandboxCard';
export { SchemaBlockList } from './renderers/SchemaBlockList';
export { SchemaCard } from './renderers/SchemaCard';
export { WidgetCardFrame } from './frame/WidgetCardFrame';
export { WidgetConfigModal } from './catalog/WidgetConfigModal';
export { WidgetGallery } from './catalog/WidgetGallery';

// 9-14: Hooks
export { useCardAiActions } from './ai-actions/useCardAiActions';
export { usePulseFeedStore } from './model/pulseFeedStore';
export { useSharedResolvers } from './resolvers/useSharedResolvers';
export { useWidgetActions } from './frame/useWidgetActions';
export { useWidgetState } from './model/widgetRuntimeStore';
export { useWidgetStore } from './hooks/useWidgetStore';

// 15-16: Registration & Bus
export { registerWidgetsCardKinds } from './registerWidgetsCardKinds';
export { widgetsBusHandlers } from './busHandlers';

// 17-21: Grouped Namespaces
export const widgetStores = {
  EMPTY_WIDGET_STATE,
  PulseFeedStoreContext,
  WidgetRuntimeStoreContext,
  createPulseFeedStore,
  createWidgetRuntimeStore,
} as const;

export const widgetPorts = {
  registerWidgetAgentPort,
  registerWidgetNotificationPort,
  registerPackageApprovalDescriber,
  registerStandaloneSketchVideoExporter,
  registerWidgetFrameExtension,
} as const;

export const widgetSandbox = {
  globalCanvasWorkerPool,
  globalHtmlSandboxPool,
  runLogicInSandbox,
  runToContextInSandbox,
  verifyWidgetInSandbox,
} as const;

export const widgetSchemaHelpers = {
  buildFlowRoughScene,
  buildSketchRenderScene,
  coerceRichBlocks,
  computeBarChartMetrics,
  computeFlowLayout,
  findFirstMarkdownOrCallout,
  findFirstSchemaMetric,
  isInteractiveSchemaBlockTarget,
  layoutSketchBlock,
  resolveConnectorPoints,
  resolveMediaCompareView,
  resolveRichInkStyle,
  resolveRichSurfaceMode,
  resolveSemanticTone,
  resolveShapeBox,
  resolveTableCellValue,
  timelineStatusDefaultTone,
  unescapeDoubleEscapedNewlines,
} as const;

export const widgetHelpers = {
  actionRequiresConfirm,
  clearStaleCanvasLayouts,
  collectSecretFieldKeys,
  computeRenderedBox,
  createWidgetCardKindDefinition,
  getBuiltinWidgetCatalog,
  getVisibleBarActions,
  groupCatalogByCategory,
  isWidgetBundleItem,
  refreshWidgetsForLocale,
  replayLatestEventsForWidgets,
  resolveActionKind,
  resolvePackageHtml,
  resolveWidgetConfig,
  sanitizeValueForPrompt,
} as const;

// 22-29: Public Types
export type { ActionAdoptSignal } from './ai-actions/useCardAiActions';
export type { ActionExecutionOutcome } from './ai-actions/aiActionRuntime';
export type { PulseFeedItem } from './model/pulseFeedStore';
export type {
  FlowLayoutEdge,
  FlowLayoutGroup,
  FlowLayoutNode,
  FlowLayoutResult,
} from './renderers/schema-blocks/flowLayout';
export type { NormalizedSketchBlock, ShapeBox } from './renderers/schema-blocks/sketchLayout';
export type { TargetWidgetContext } from './model/widgetPorts';
export type { WidgetCardRuntimeContext } from './registerWidgetsCardKinds';
export type {
  WidgetFrameExtension,
  WidgetFrameExtensionContext,
} from './frame/frameExtensions';
export type { WidgetRuntimeStore } from './model/widgetRuntimeStore';
