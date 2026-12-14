import React from 'react';
import type { CanvasLayoutItem, RenderedBox, WidgetBundle } from '@contracts';
import {
  canvasGeometry,
  registerCardKind,
  type CardKindDefinition,
  type CardRenderProps,
} from '@features/canvas';
import { getCurrentLocale, resolveWidgetName } from '@shared/i18n';
import { THEMES } from '@shared/theme/tokens';
import { computeCardChrome, computeRenderedBox } from './model/widgetGeometry';
import {
  WidgetCardFrame,
  type WidgetAlertHighlight,
} from './frame/WidgetCardFrame';
import { extractWidgetSemanticModel } from './frame/widgetSemantic';
import type { ActionExecutionOutcome } from './ai-actions/aiActionRuntime';
import type { ActionAdoptSignal, CardAiRunState } from './ai-actions/useCardAiActions';
// TODO(#407): replace upward runtime context types with port-injected render context when cross-feature deps are inverted
import type { ParentCardResolution } from '@features/agent';
import type { ArtifactSourceUiState, GraphForkRequestPayload } from '@features/artifacts';
import type { MonitorFeedbackPillState } from '@features/notifications';

export const WIDGET_CARD_KIND = 'widget';

const EMPTY_STATE: Record<string, unknown> = {};
const EMPTY_SECRET_KEYS = new Set<string>();
const FALLBACK_TOKENS = THEMES.obsidian;
const NOOP = () => {};
const NOOP_ACTION_BY_ID = () => ({ ok: true });

type WidgetCardLookupContext = Parameters<CardKindDefinition<WidgetBundle>['getLayout']>[1];
type WidgetCardMeasureContext = Parameters<CardKindDefinition<WidgetBundle>['measure']>[1];
type WidgetCardMinimapMeta = ReturnType<CardKindDefinition<WidgetBundle>['minimap']>;
type WidgetCardSemanticMeta = ReturnType<CardKindDefinition<WidgetBundle>['semantic']>;

export interface WidgetCardRuntimeContext {
  states?: Record<string, Record<string, unknown>>;
  configs?: Record<string, Record<string, unknown>>;
  secretKeySet?: Set<string>;
  tokens?: typeof FALLBACK_TOKENS;
  windowHidden?: boolean;
  lowPower?: boolean;
  highlightedWidgets?: Record<string, WidgetAlertHighlight>;
  runningActionKey?: string | null;
  lastActionOutcome?: ActionExecutionOutcome | null;
  aiRunsByWidget?: Record<string, CardAiRunState>;
  lastAdoptedAiAction?: ActionAdoptSignal | null;
  originallyPinnedIds?: ReadonlySet<string>;
  isEdgeAdapted?: boolean;
  highlightedLineageSessionIds?: ReadonlySet<string>;
  isLineageSpotlightActive?: boolean;
  spawningChildSessionIds?: ReadonlySet<string>;
  artifactSourceInfoByWidgetId?: ReadonlyMap<string, ParentCardResolution>;
  artifactLiveBusyWidgetId?: string | null;
  artifactLivePulseByWidget?: Record<string, number>;
  monitorFeedbackPillByWidgetId?: ReadonlyMap<string, MonitorFeedbackPillState>;
  artifactSourceStateByWidget?: Record<string, ArtifactSourceUiState>;
  onCancelAiAction?: (widgetId: string) => void;
  onCopyAiResult?: (widgetId: string) => void;
  onAdoptAiResult?: (widgetId: string) => void;
  onDismissAiResult?: (widgetId: string) => void;
  onFocusSourceSession?: (info: ParentCardResolution) => void;
  onOpenArtifactFocus?: (widgetId: string) => void;
  onRequestGraphFork?: (payload: GraphForkRequestPayload) => void;
  onRequestActivateArtifactLive?: (widgetId: string) => void;
  onToggleArtifactFeedback?: (widgetId: string, enabled: boolean) => void;
  onLocateFeedbackSession?: React.ComponentProps<typeof WidgetCardFrame>['onLocateFeedbackSession'];
  onPauseArtifactLive?: (widgetId: string) => void;
  onRefreshArtifactLive?: (widgetId: string) => void;
  onPromoteArtifact?: (widgetId: string) => void;
  onArchiveArtifact?: (widgetId: string) => void;
  onReloadArtifactSource?: (widgetId: string) => void;
  onRevealArtifactSourceFile?: (widgetId: string) => void;
  onExportArtifactFile?: (widgetId: string) => void;
  onUpdateWidgetState?: (widgetId: string, nextState: Record<string, unknown>) => void;
  onOpenConfig?: (bundle: WidgetBundle) => void;
  onOpenWidgetNotifications?: (bundle: WidgetBundle) => void;
  onDismissWidgetHighlight?: (widgetId: string) => void;
  onTriggerAction?: (
    bundle: WidgetBundle,
    action: Parameters<React.ComponentProps<typeof WidgetCardFrame>['onTriggerAction']>[1],
  ) => void;
  onTriggerActionById?: (
    widgetId: string,
    actionId: string,
    payload?: Record<string, unknown>,
  ) => { ok: boolean; error?: string };
  onSandboxStateUpdate?: (widgetId: string, state: Record<string, unknown>, merge: boolean) => void;
  onRemixWidget?: React.ComponentProps<typeof WidgetCardFrame>['onRemixWidget'];
  onRemoveFromCanvas?: (widgetId: string) => void;
  onExportWidget?: (widgetId: string) => void;
  onDeleteWidget?: (widgetId: string) => void;
  onRequestUnhide?: () => void;
  developerMode?: boolean;
}

export function isWidgetBundleItem(item: unknown): item is WidgetBundle {
  if (!item || typeof item !== 'object') return false;
  const candidate = item as { package?: { manifest?: { id?: unknown } } };
  return (
    Boolean(candidate.package) &&
    Boolean(candidate.package?.manifest) &&
    typeof candidate.package?.manifest?.id === 'string'
  );
}

function getWidgetBundleLayout(
  bundle: WidgetBundle,
  context?: WidgetCardLookupContext,
): CanvasLayoutItem | null {
  if (bundle.layout) return bundle.layout;
  if (!context?.includeUnplaced) return null;
  const size = bundle.package.manifest.defaultSize;
  return {
    canvasId: context.canvasId ?? 'default',
    widgetId: bundle.package.manifest.id,
    x: 0,
    y: 0,
    w: size.w,
    h: size.h,
    visible: true,
    zIndex: 0,
  };
}

function isWidgetHighlighted(id: string, context?: WidgetCardLookupContext): boolean {
  const highlights = context?.highlightedIds;
  if (!highlights) return false;
  if (highlights instanceof Set) return highlights.has(id);
  return Boolean((highlights as Readonly<Record<string, unknown>>)[id]);
}

export function resolveWidgetMeasureBox(
  bundle: WidgetBundle,
  context?: WidgetCardMeasureContext,
): RenderedBox {
  const baseLayout = getWidgetBundleLayout(bundle, {
    ...context,
    includeUnplaced: true,
  });
  const override = context?.layoutOverride;
  const layout: CanvasLayoutItem = {
    canvasId: baseLayout?.canvasId ?? context?.canvasId ?? 'default',
    widgetId: bundle.package.manifest.id,
    x: (override?.x ?? baseLayout?.x ?? 0) + (override?.dx ?? 0),
    y: (override?.y ?? baseLayout?.y ?? 0) + (override?.dy ?? 0),
    w: override?.w ?? baseLayout?.w ?? bundle.package.manifest.defaultSize.w,
    h: override?.h ?? baseLayout?.h ?? bundle.package.manifest.defaultSize.h,
    visible: baseLayout?.visible ?? true,
    zIndex: baseLayout?.zIndex ?? 0,
    pinned: baseLayout?.pinned,
  };
  return computeRenderedBox(layout, bundle.package);
}

export function renderRegisteredWidgetBundle(props: CardRenderProps<WidgetBundle>): React.ReactNode {
  const bundle = props.descriptor.raw;
  const layout = props.descriptor.layout;
  const bundleWithLayout = bundle.layout === layout ? bundle : { ...bundle, layout };
  const id = bundle.package.manifest.id;
  const ctx = (props.runtimeContext ?? {}) as WidgetCardRuntimeContext;
  const states = ctx.states;
  const configs = ctx.configs ?? {};
  const originallyPinned = Boolean(ctx.originallyPinnedIds?.has(id));

  return (
    <WidgetCardFrame
      key={`${props.activeCanvasId}:${id}`}
      bundle={bundleWithLayout as WidgetBundle & { layout: CanvasLayoutItem }}
      zoomLod={props.zoomLod}
      offscreenCulled={props.offscreenCulled}
      zoneCollapsed={props.zoneCollapsed}
      onDiveInCard={props.onDiveInCard}
      widgetState={states ? (states[id] ?? bundle.state?.state ?? EMPTY_STATE) : undefined}
      widgetConfig={configs[id] ?? bundle.config?.config ?? null}
      secretKeySet={ctx.secretKeySet ?? EMPTY_SECRET_KEYS}
      tokens={ctx.tokens ?? FALLBACK_TOKENS}
      windowHidden={Boolean(ctx.windowHidden)}
      lowPower={Boolean(ctx.lowPower)}
      cardPointerEventsEnabled={props.cardPointerEventsEnabled}
      isSelected={props.isSelected}
      isCanvasZoomPassThrough={props.isCanvasZoomPassThrough}
      isLineageHighlighted={Boolean(ctx.highlightedLineageSessionIds?.has(id))}
      isLineageDimmed={
        Boolean(ctx.isLineageSpotlightActive) &&
        !ctx.highlightedLineageSessionIds?.has(id) &&
        !props.isSelected
      }
      isLineageSpawning={Boolean(ctx.spawningChildSessionIds?.has(id))}
      artifactSourceInfo={ctx.artifactSourceInfoByWidgetId?.get(id) ?? null}
      alertHighlight={ctx.highlightedWidgets?.[id]}
      isLocateHighlighted={props.isLocateHighlighted}
      dragPreview={props.dragPreview}
      resizingPreview={props.resizingPreview}
      arrivingColor={props.arrivingColor}
      runningActionKey={ctx.runningActionKey?.startsWith(`${id}:`) ? ctx.runningActionKey : null}
      lastActionOutcome={
        ctx.lastActionOutcome?.widgetId === id ? ctx.lastActionOutcome : null
      }
      aiRun={ctx.aiRunsByWidget?.[id] ?? null}
      lastAdoptedAiAction={
        ctx.lastAdoptedAiAction?.widgetId === id ? ctx.lastAdoptedAiAction : null
      }
      onCancelAiAction={ctx.onCancelAiAction}
      onCopyAiResult={ctx.onCopyAiResult}
      onAdoptAiResult={ctx.onAdoptAiResult}
      onDismissAiResult={ctx.onDismissAiResult}
      registerFrameRef={props.registerFrameRef}
      onHoverWidget={props.onHoverCard}
      onFocusSourceSession={ctx.onFocusSourceSession}
      onOpenArtifactFocus={ctx.onOpenArtifactFocus}
      onRequestGraphFork={ctx.onRequestGraphFork}
      artifactLiveBusy={ctx.artifactLiveBusyWidgetId === id}
      artifactLivePulseSeq={ctx.artifactLivePulseByWidget?.[id] ?? 0}
      monitorFeedbackPill={ctx.monitorFeedbackPillByWidgetId?.get(id) ?? null}
      onRequestActivateArtifactLive={ctx.onRequestActivateArtifactLive}
      onToggleArtifactFeedback={ctx.onToggleArtifactFeedback}
      onLocateFeedbackSession={ctx.onLocateFeedbackSession}
      onPauseArtifactLive={ctx.onPauseArtifactLive}
      onRefreshArtifactLive={ctx.onRefreshArtifactLive}
      onPromoteArtifact={ctx.onPromoteArtifact}
      onArchiveArtifact={ctx.onArchiveArtifact}
      artifactSourceState={ctx.artifactSourceStateByWidget?.[id] ?? null}
      onReloadArtifactSource={ctx.onReloadArtifactSource}
      onRevealArtifactSourceFile={ctx.onRevealArtifactSourceFile}
      onExportArtifactFile={ctx.onExportArtifactFile}
      onShiftSelectPointerDown={props.onShiftSelectPointerDown}
      onActivateCard={props.onActivateCard}
      onDragStart={props.onDragStart}
      onResizeStart={props.onResizeStart}
      onUpdateWidgetState={ctx.onUpdateWidgetState}
      onOpenConfig={ctx.onOpenConfig ?? NOOP}
      onOpenWidgetNotifications={ctx.onOpenWidgetNotifications}
      onDismissWidgetHighlight={ctx.onDismissWidgetHighlight}
      onTriggerAction={ctx.onTriggerAction ?? NOOP}
      onTriggerActionById={ctx.onTriggerActionById ?? NOOP_ACTION_BY_ID}
      onSandboxStateUpdate={ctx.onSandboxStateUpdate ?? NOOP}
      onRemixWidget={ctx.onRemixWidget ?? NOOP}
      onRemoveFromCanvas={ctx.onRemoveFromCanvas ?? NOOP}
      onExportWidget={ctx.onExportWidget ?? NOOP}
      onDeleteWidget={ctx.onDeleteWidget ?? NOOP}
      onTogglePin={props.onTogglePin}
      pinActive={originallyPinned || Boolean(layout.pinned)}
      edgePromotedFromPinned={Boolean(ctx.isEdgeAdapted) && originallyPinned}
      pinnedViewportBounds={props.pinnedViewportBounds}
      onRequestUnhide={ctx.onRequestUnhide}
      developerMode={ctx.developerMode}
    />
  );
}

export function createWidgetCardKindDefinition(): CardKindDefinition<WidgetBundle> {
  return {
    kind: WIDGET_CARD_KIND,
    priority: 10,
    focusPriority: 0,
    matches: isWidgetBundleItem,
    getId: (bundle) => bundle.package.manifest.id,
    getLayout: getWidgetBundleLayout,
    isVisibleOnCanvas: (bundle, canvasId) =>
      canvasGeometry.isLayoutVisibleOnCanvas(bundle.layout, canvasId),
    isAutoLayoutEligible: (bundle, canvasId, context) => {
      const layout = getWidgetBundleLayout(bundle, context);
      return canvasGeometry.isLayoutVisibleOnCanvas(layout, canvasId) && !layout?.pinned;
    },
    getPreferredSize: (bundle) => ({
      w: bundle.package.manifest.defaultSize.w,
      h: bundle.package.manifest.defaultSize.h,
    }),
    getChrome: (bundle) => computeCardChrome(bundle.package),
    measure: resolveWidgetMeasureBox,
    zoneBox: (bundle) => resolveWidgetMeasureBox(bundle),
    minimap: (bundle, context): WidgetCardMinimapMeta => {
      const id = bundle.package.manifest.id;
      const hasAlert = isWidgetHighlighted(id, context);
      return {
        title: resolveWidgetName(bundle.package.manifest, context?.locale ?? getCurrentLocale()),
        tone: hasAlert ? 'danger' : 'neutral',
        offscreenCategory: hasAlert ? 'attention' : null,
        attentionRank: hasAlert ? 3 : 0,
      };
    },
    semantic: (bundle, _zoomLevel, context): WidgetCardSemanticMeta => {
      const id = bundle.package.manifest.id;
      const hasAlert = isWidgetHighlighted(id, context);
      const model = extractWidgetSemanticModel({
        bundle,
        widgetState: (context?.getStatesById?.()?.[id] ??
          context?.statesById?.[id] ??
          bundle.state?.state ??
          EMPTY_STATE) as Record<string, unknown>,
        hasAlert,
        locale: context?.locale,
      });
      return {
        title: model.title,
        badge: model.badgeLabel ?? null,
        tone: model.tone,
        summaryModel: model,
      };
    },
    render: renderRegisteredWidgetBundle,
    getPulseMetadata: (bundle) => ({
      topics: bundle.package.manifest.topics ?? [],
      sourceTopics: (bundle.package.manifest.sources ?? []).map((src) => src.topic),
    }),
    isActiveForCulling: (bundle, context) => {
      const id = bundle.package.manifest.id;
      const aiRuns = context?.extras?.aiRunsByWidget as
        | Readonly<Record<string, { status?: string }>>
        | undefined;
      return (
        context?.locatedCardId === id ||
        isWidgetHighlighted(id, context) ||
        aiRuns?.[id]?.status === 'running'
      );
    },
  };
}

let registered = false;

export function registerWidgetsCardKinds(): void {
  if (registered) return;
  registered = true;
  registerCardKind(createWidgetCardKindDefinition());
}
