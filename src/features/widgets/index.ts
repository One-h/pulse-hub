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
  normalizeBarChartBlock,
  normalizeCalloutBlock,
  normalizeChecklistItems,
  normalizeFlowBlock,
  normalizeKpiBlock,
  normalizeTableColumns,
  normalizeTone,
  resolveRichInkStyle,
  resolveRichSurfaceMode,
  resolveTableCellValue,
  unescapeDoubleEscapedNewlines,
} from './renderers/schemaBlocks';
import {
  buildSketchRenderScene,
  normalizeSketchBlock,
  resolveConnectorPoints,
  resolveShapeBox,
} from './renderers/schema-blocks/sketchLayout';
import { buildFlowRoughScene, computeFlowLayout } from './renderers/schema-blocks/flowLayout';
import { findFirstMarkdownOrCallout, findFirstSchemaMetric } from './frame/widgetSemantic';
import { actionRequiresConfirm, resolveActionKind } from './ai-actions/aiActionRuntime';
import { clearStaleCanvasLayouts } from './model/widgetHelpers';
import { computeRenderedBox, getVisibleBarActions } from './model/widgetGeometry';
import {
  computeNextWidgetLayout,
  getBuiltinWidgetCatalog,
  groupCatalogByCategory,
} from './catalog/builtinCatalog';
import { resolveWidgetConfig } from './catalog/configSchema';
import { resolvePackageHtml } from './sandbox/HtmlSandboxProtocol';
import { refreshWidgetsForLocale } from './busHandlers';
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
  computeFlowLayout,
  findFirstMarkdownOrCallout,
  findFirstSchemaMetric,
  isInteractiveSchemaBlockTarget,
  normalizeBarChartBlock,
  normalizeCalloutBlock,
  normalizeChecklistItems,
  normalizeFlowBlock,
  normalizeKpiBlock,
  normalizeSketchBlock,
  normalizeTableColumns,
  normalizeTone,
  resolveConnectorPoints,
  resolveRichInkStyle,
  resolveRichSurfaceMode,
  resolveShapeBox,
  resolveTableCellValue,
  unescapeDoubleEscapedNewlines,
} as const;

export const widgetHelpers = {
  actionRequiresConfirm,
  clearStaleCanvasLayouts,
  computeNextWidgetLayout,
  computeRenderedBox,
  createWidgetCardKindDefinition,
  getBuiltinWidgetCatalog,
  getVisibleBarActions,
  groupCatalogByCategory,
  isWidgetBundleItem,
  refreshWidgetsForLocale,
  resolveActionKind,
  resolvePackageHtml,
  resolveWidgetConfig,
} as const;

// 22-36: Public Types
export type { ActionAdoptSignal } from './ai-actions/useCardAiActions';
export type { ActionExecutionOutcome } from './ai-actions/aiActionRuntime';
export type { PulseFeedItem } from './model/pulseFeedStore';
export type {
  FlowBlock,
  SchemaBlock,
  SchemaTone,
} from './renderers/schemaBlocks';
export type {
  SketchBlock,
  SketchColor,
  SketchStyle,
} from './renderers/schema-blocks/sketchTypes';
export type { ShapeBox } from './renderers/schema-blocks/sketchLayout';
export type { TargetWidgetContext } from './model/widgetPorts';
export type { WidgetCardRuntimeContext } from './registerWidgetsCardKinds';
export type {
  WidgetFrameExtension,
  WidgetFrameExtensionContext,
} from './frame/frameExtensions';
export type { WidgetRuntimeStore } from './model/widgetRuntimeStore';
