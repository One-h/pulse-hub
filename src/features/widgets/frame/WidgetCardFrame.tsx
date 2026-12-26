import React, { useCallback, useMemo, useRef } from 'react';
import { toPlainRecord } from '@shared/lib/plainRecord';
import {
  actionRequiresConfirm,
  resolveActionKind,
  type ActionExecutionOutcome,
} from '../ai-actions/aiActionRuntime';
import './widget-frame.css';
import '../ai-actions/context-sharing.css';
import {
  canvasGeometry,
  CardResizeHandles,
  PinToggleButton,
  SemanticCardShell,
  type CardRenderProps,
  type ResizeCorner,
  type ResizingPreviewState,
  type SemanticCardSummaryModel,
  type SemanticZoomLod,
} from '@features/canvas';
import { getVisibleBarActions } from '../model/widgetGeometry';
import { extractWidgetSemanticModel } from './widgetSemantic';
import {
  WIDGET_ACTION_BAR_HEIGHT,
  WIDGET_FRAME_BORDER_PX,
  WIDGET_HEADER_HEIGHT,
  type ActionSpec,
  type CanvasLayoutItem,
  type RenderedBox,
  type WidgetBundle,
} from '@contracts';
import {
  evaluateWidgetConfigReadiness,
  hasConfigSchemaFields,
} from '../catalog/configSchema';
import { resolvePackageHtml } from '../sandbox/HtmlSandboxProtocol';
import type { ActionAdoptSignal, CardAiRunState } from '../ai-actions/useCardAiActions';
import {
  resolveWidgetActionLabel,
  resolveWidgetActions,
  resolveWidgetConfigSchema,
  resolveWidgetName,
  useI18n,
} from '@shared/i18n';
import { getWidgetAgentPort, type TargetWidgetContext } from '../model/widgetPorts';
import { useDeveloperMode } from '@shared/lib/developerMode';
import type { DesignTokens } from '@shared/theme/tokens';
import { EMPTY_WIDGET_STATE, useWidgetState } from '../model/widgetRuntimeStore';
import {
  getRegisteredWidgetFrameExtensions,
  normalizeChromeDelta,
  type WidgetFrameExtension,
  type WidgetFrameExtensionContext,
} from './frameExtensions';
import { CanvasCard } from '../renderers/CanvasCard';
import { CardAiResultPanel } from '../ai-actions/CardAiResultPanel';
import { HtmlSandboxCard } from '../renderers/HtmlSandboxCard';
import { SchemaCard } from '../renderers/SchemaCard';
import { SvgCard } from '../renderers/SvgCard';
import { WidgetSetupCard } from '../catalog/WidgetSetupCard';

export interface WidgetAlertHighlight {
  historyId: string;
  ruleId: string;
  ruleName: string;
  title: string;
  body: string;
  firedAt: number;
}

export interface WidgetCardFrameProps {
  bundle: WidgetBundle & { layout: CanvasLayoutItem };
  widgetState?: Record<string, unknown>;
  widgetConfig: Record<string, unknown> | null;
  secretKeySet: Set<string>;
  tokens: DesignTokens;
  windowHidden: boolean;
  lowPower: boolean;
  cardPointerEventsEnabled: boolean;
  isSelected: boolean;
  isCanvasZoomPassThrough?: boolean;
  isLineageHighlighted?: boolean;
  isLineageDimmed?: boolean;
  isLineageSpawning?: boolean;
  alertHighlight?: WidgetAlertHighlight;
  isLocateHighlighted?: boolean;
  dragPreview: { ids: Set<string>; dx: number; dy: number } | null;
  resizingPreview: ResizingPreviewState | null;
  arrivingColor?: string;
  runningActionKey: string | null;
  lastActionOutcome: ActionExecutionOutcome | null;
  aiRun?: CardAiRunState | null;
  lastAdoptedAiAction?: ActionAdoptSignal | null;
  onCancelAiAction?: (widgetId: string) => void;
  onCopyAiResult?: (widgetId: string) => void;
  onAdoptAiResult?: (widgetId: string) => void;
  onDismissAiResult?: (widgetId: string) => void;
  registerFrameRef: (widgetId: string, node: HTMLDivElement | null) => void;
  onHoverWidget: (widgetId: string | null, leftId?: string) => void;
  onShiftSelectPointerDown: (widgetId: string, e: React.PointerEvent<HTMLDivElement>) => void;
  onActivateCard?: (widgetId: string) => void;
  onDragStart: (widgetId: string, e: React.PointerEvent<HTMLDivElement>) => void;
  onResizeStart: (
    layout: CanvasLayoutItem,
    e: React.PointerEvent<HTMLDivElement>,
    corner?: ResizeCorner,
  ) => void;
  onUpdateWidgetState?: (widgetId: string, nextState: Record<string, unknown>) => void;
  onOpenConfig: (bundle: WidgetBundle) => void;
  onOpenWidgetNotifications?: (bundle: WidgetBundle) => void;
  onDismissWidgetHighlight?: (widgetId: string) => void;
  onTriggerAction: (bundle: WidgetBundle, action: ActionSpec) => void;
  onTriggerActionById: (
    widgetId: string,
    actionId: string,
    payload?: Record<string, unknown>,
  ) => { ok: boolean; error?: string };
  onSandboxStateUpdate: (widgetId: string, state: Record<string, unknown>, merge: boolean) => void;
  onRemixWidget: (target: TargetWidgetContext) => void;
  onRemoveFromCanvas: (widgetId: string) => void;
  onExportWidget: (widgetId: string) => void;
  onDeleteWidget: (widgetId: string) => void;
  onTogglePin?: (widgetId: string) => void;
  pinActive?: boolean;
  edgePromotedFromPinned?: boolean;
  pinnedViewportBounds?: CardRenderProps['pinnedViewportBounds'];
  onRequestUnhide?: () => void;
  developerMode?: boolean;
  zoomLod?: SemanticZoomLod;
  offscreenCulled?: boolean;
  zoneCollapsed?: boolean;
  onDiveInCard?: (box: RenderedBox) => void;
  extensionData?: Readonly<Record<string, unknown>>;
  frameExtensions?: readonly WidgetFrameExtension[];
}

function shallowRecordEqual(
  a: Readonly<Record<string, unknown>> | null | undefined,
  b: Readonly<Record<string, unknown>> | null | undefined,
): boolean {
  if (Object.is(a, b)) return true;
  if (!a || !b) return false;
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  for (const key of keysA) {
    if (!Object.prototype.hasOwnProperty.call(b, key) || !Object.is(a[key], b[key])) {
      return false;
    }
  }
  return true;
}

function areExtensionDataEqual(
  a: Readonly<Record<string, unknown>> | undefined,
  b: Readonly<Record<string, unknown>> | undefined,
): boolean {
  if (Object.is(a, b)) return true;
  if (!a || !b) return !a && !b;
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  for (const key of keysA) {
    if (!Object.prototype.hasOwnProperty.call(b, key)) return false;
    const sliceA = a[key];
    const sliceB = b[key];
    if (Object.is(sliceA, sliceB)) continue;
    if (
      sliceA &&
      sliceB &&
      typeof sliceA === 'object' &&
      typeof sliceB === 'object' &&
      !Array.isArray(sliceA) &&
      !Array.isArray(sliceB)
    ) {
      if (
        !shallowRecordEqual(
          sliceA as Readonly<Record<string, unknown>>,
          sliceB as Readonly<Record<string, unknown>>,
        )
      ) {
        return false;
      }
    } else {
      return false;
    }
  }
  return true;
}

function areWidgetCardFramePropsEqual(
  prev: Readonly<WidgetCardFrameProps>,
  next: Readonly<WidgetCardFrameProps>,
): boolean {
  const prevKeys = Object.keys(prev) as Array<keyof WidgetCardFrameProps>;
  const nextKeys = Object.keys(next) as Array<keyof WidgetCardFrameProps>;
  if (prevKeys.length !== nextKeys.length) return false;
  for (const key of prevKeys) {
    if (key === 'extensionData') {
      if (!areExtensionDataEqual(prev.extensionData, next.extensionData)) return false;
      continue;
    }
    if (!Object.is(prev[key], next[key])) return false;
  }
  return true;
}

export const WidgetCardFrame: React.FC<WidgetCardFrameProps> = React.memo(function WidgetCardFrame({
  bundle,
  widgetState: widgetStateProp,
  widgetConfig,
  secretKeySet,
  tokens,
  windowHidden,
  lowPower,
  cardPointerEventsEnabled,
  isSelected,
  isCanvasZoomPassThrough = false,
  isLineageHighlighted = false,
  isLineageDimmed = false,
  isLineageSpawning = false,
  alertHighlight,
  isLocateHighlighted = false,
  dragPreview,
  resizingPreview,
  arrivingColor,
  runningActionKey,
  lastActionOutcome,
  aiRun = null,
  lastAdoptedAiAction = null,
  onCancelAiAction,
  onCopyAiResult,
  onAdoptAiResult,
  onDismissAiResult,
  registerFrameRef,
  onHoverWidget,
  onShiftSelectPointerDown,
  onActivateCard,
  onDragStart,
  onResizeStart,
  onUpdateWidgetState,
  onOpenConfig,
  onOpenWidgetNotifications,
  onDismissWidgetHighlight,
  onTriggerAction,
  onTriggerActionById,
  onSandboxStateUpdate,
  onRemixWidget,
  onRemoveFromCanvas,
  onExportWidget,
  onDeleteWidget,
  onTogglePin,
  pinActive,
  edgePromotedFromPinned = false,
  pinnedViewportBounds,
  onRequestUnhide,
  developerMode,
  zoomLod = 'detail',
  offscreenCulled = false,
  zoneCollapsed = false,
  onDiveInCard,
  extensionData,
  frameExtensions: frameExtensionsProp,
}) {
  const { resolvedLocale, t } = useI18n();
  const wf = t.widgetFrame;
  const isDevMode = useDeveloperMode(developerMode);
  const frameElRef = useRef<HTMLDivElement | null>(null);

  const id = bundle.package.manifest.id;
  const subscribedWidgetState = useWidgetState(widgetStateProp === undefined ? id : null);
  const widgetState =
    widgetStateProp ??
    subscribedWidgetState ??
    (bundle.state?.state !== undefined ? toPlainRecord(bundle.state.state) : EMPTY_WIDGET_STATE);

  const extensions = frameExtensionsProp ?? getRegisteredWidgetFrameExtensions();

  const layout = bundle.layout;
  const widgetTitle = resolveWidgetName(bundle.package.manifest, resolvedLocale);
  const localizedSchema = resolveWidgetConfigSchema(bundle.package.manifest, resolvedLocale);
  const readiness = evaluateWidgetConfigReadiness(
    localizedSchema,
    widgetConfig,
    secretKeySet,
    resolvedLocale,
  );
  const localizedActions = resolveWidgetActions(bundle.package.manifest, resolvedLocale);
  const barActions = getVisibleBarActions({
    ...bundle.package.manifest,
    actions: localizedActions,
  });
  const hasConfig = hasConfigSchemaFields(bundle.package.manifest.configSchema);
  const allowAiRead = bundle.allowAiRead ?? bundle.package.manifest.allowAiRead ?? true;
  const isDraggingThis = Boolean(dragPreview && dragPreview.ids.has(id));
  const isResizingThis = resizingPreview?.id === id;
  const isPinned = Boolean(layout.pinned);
  const showPinActive = pinActive ?? isPinned;

  const extraChrome = useMemo(() => {
    let base = 0;
    let intrinsic = 0;
    let semantic = 0;
    for (const ext of extensions) {
      const delta = normalizeChromeDelta(ext.getExtraChromeHeight?.(bundle, extensionData));
      base += delta.base;
      intrinsic += delta.intrinsic;
      semantic += delta.semantic;
    }
    return { base, intrinsic, semantic };
  }, [bundle, extensionData, extensions]);

  const displayW = isResizingThis && resizingPreview ? resizingPreview.w : layout.w;
  const displayH = isResizingThis && resizingPreview ? resizingPreview.h : layout.h;
  const activeResizeCorner = isResizingThis && resizingPreview ? resizingPreview.corner : null;
  const baseOuterW = layout.w + WIDGET_FRAME_BORDER_PX;
  const baseOuterH =
    layout.h +
    WIDGET_HEADER_HEIGHT +
    extraChrome.base +
    (barActions.length > 0 ? 40 : 0) +
    WIDGET_FRAME_BORDER_PX;
  const clampedOrigin =
    isPinned && pinnedViewportBounds
      ? canvasGeometry.clampPinnedPosition(
          layout.x,
          layout.y,
          baseOuterW,
          baseOuterH,
          pinnedViewportBounds.viewportSize,
          pinnedViewportBounds.insets,
        )
      : { x: layout.x, y: layout.y };
  const displayX =
    isResizingThis && resizingPreview
      ? resizingPreview.x
      : isDraggingThis && dragPreview
        ? clampedOrigin.x + dragPreview.dx
        : clampedOrigin.x;
  const displayY =
    isResizingThis && resizingPreview
      ? resizingPreview.y
      : isDraggingThis && dragPreview
        ? clampedOrigin.y + dragPreview.dy
        : clampedOrigin.y;
  const isPulseArriving = Boolean(arrivingColor);

  const handleFrameRef = useCallback(
    (node: HTMLDivElement | null) => {
      frameElRef.current = node;
      registerFrameRef(id, node);
    },
    [id, registerFrameRef],
  );

  const handleSchemaStateChange = useCallback(
    (nextState: Record<string, unknown>) => {
      onUpdateWidgetState?.(id, nextState);
    },
    [id, onUpdateWidgetState],
  );

  const handleCanvasPointerAction = useCallback(
    (actionId: string) => {
      const action = (bundle.package.manifest.actions ?? []).find((a) => a.id === actionId);
      if (action) {
        onTriggerAction(bundle, action);
      }
    },
    [bundle, onTriggerAction],
  );

  const handleCornerResizeStart = useCallback(
    (corner: ResizeCorner, e: React.PointerEvent<HTMLDivElement>) => {
      onResizeStart(layout, e, corner);
    },
    [layout, onResizeStart],
  );

  const effectiveLod: SemanticZoomLod = isPinned ? 'detail' : zoomLod;
  const effectiveOffscreenCulled = !isPinned && offscreenCulled;
  const intrinsicOuterW = displayW + WIDGET_FRAME_BORDER_PX;
  const intrinsicOuterH =
    displayH +
    WIDGET_HEADER_HEIGHT +
    extraChrome.intrinsic +
    (readiness.ready && barActions.length > 0 ? WIDGET_ACTION_BAR_HEIGHT : 0) +
    WIDGET_FRAME_BORDER_PX;
  const semanticShellHeight =
    displayH +
    WIDGET_HEADER_HEIGHT +
    extraChrome.semantic +
    (readiness.ready && barActions.length > 0 ? WIDGET_ACTION_BAR_HEIGHT : 0);

  const extensionContext: WidgetFrameExtensionContext = {
    bundle,
    widgetId: id,
    widgetTitle,
    widgetState,
    resolvedLocale,
    developerMode: isDevMode,
    windowHidden,
    lowPower,
    isSelected,
    isCanvasZoomPassThrough,
    isLineageHighlighted,
    isLineageDimmed,
    isLineageSpawning,
    readinessReady: readiness.ready,
    onActivateCard,
    onUpdateWidgetState,
    frameElementRef: frameElRef,
    extensionData,
  };

  let semanticModel: SemanticCardSummaryModel | null = null;
  if (effectiveLod !== 'detail') {
    const hasAlert = Boolean(alertHighlight);
    for (const ext of extensions) {
      const candidate = ext.resolveSemanticModel?.({ ...extensionContext, hasAlert });
      if (candidate) {
        semanticModel = candidate;
        break;
      }
    }
    if (!semanticModel) {
      semanticModel = extractWidgetSemanticModel({
        bundle,
        widgetState,
        hasAlert,
        readiness,
        locale: resolvedLocale,
      });
    }
  }

  const extensionClassNames: string[] = [];
  const extensionDataAttrs: Record<string, string | undefined> = {};
  for (const ext of extensions) {
    const attrs = ext.getFrameAttributes?.(extensionContext);
    if (!attrs) continue;
    if (attrs.classNames) {
      for (const cls of attrs.classNames) {
        if (cls) extensionClassNames.push(cls);
      }
    }
    if (attrs.dataAttributes) {
      for (const [attrKey, attrVal] of Object.entries(attrs.dataAttributes)) {
        if (attrVal !== undefined) {
          extensionDataAttrs[attrKey] = attrVal;
        }
      }
    }
  }

  const handleSemanticDragStart = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      onDragStart(id, e);
    },
    [id, onDragStart],
  );

  const handleDiveIn = useCallback(() => {
    onDiveInCard?.({
      x: clampedOrigin.x,
      y: clampedOrigin.y,
      width: displayW + WIDGET_FRAME_BORDER_PX,
      height: semanticShellHeight + WIDGET_FRAME_BORDER_PX,
    });
  }, [clampedOrigin.x, clampedOrigin.y, displayW, onDiveInCard, semanticShellHeight]);

  const renderDefaultBody = (): React.ReactNode =>
    bundle.package.manifest.renderer === 'svg' ? (
      <SvgCard title={widgetTitle} state={widgetState} />
    ) : (
      <SchemaCard
        title={widgetTitle}
        state={widgetState}
        permissions={bundle.package.manifest.permissions}
        onStateChange={onUpdateWidgetState ? handleSchemaStateChange : undefined}
      />
    );

  const renderExtensionBody = (renderDefault: () => React.ReactNode): React.ReactNode | null => {
    for (const ext of extensions) {
      const node = ext.renderContent?.(extensionContext, renderDefault);
      if (node !== null && node !== undefined) {
        return node;
      }
    }
    return null;
  };

  const renderExtensionSlot = (
    pick: (ext: WidgetFrameExtension) => ((ctx: WidgetFrameExtensionContext) => React.ReactNode) | undefined,
  ): React.ReactNode[] => {
    const nodes: React.ReactNode[] = [];
    for (const ext of extensions) {
      const fn = pick(ext);
      if (!fn) continue;
      const node = fn(extensionContext);
      if (node !== null && node !== undefined) {
        nodes.push(<React.Fragment key={ext.id}>{node}</React.Fragment>);
      }
    }
    return nodes;
  };

  const headerBadgeNodes = renderExtensionSlot((ext) => ext.renderHeaderBadges);
  const toolbarActionNodes = renderExtensionSlot((ext) => ext.renderToolbarActions);
  const subHeaderNodes = renderExtensionSlot((ext) => ext.renderSubHeader);
  const footerNodes = renderExtensionSlot((ext) => ext.renderFooter);
  const exportItemNodes = renderExtensionSlot((ext) => ext.renderExportItems);

  return (
    <div
      ref={handleFrameRef}
      data-widget-id={id}
      data-zoom-lod={effectiveLod}
      data-semantic-tone={semanticModel?.tone}
      {...extensionDataAttrs}
      data-selected={isSelected ? 'true' : 'false'}
      data-pinned={isPinned ? 'true' : 'false'}
      data-offscreen-culled={effectiveOffscreenCulled || zoneCollapsed ? 'true' : 'false'}
      data-zone-collapsed={zoneCollapsed ? 'true' : undefined}
      aria-hidden={zoneCollapsed ? true : undefined}
      data-edge-pinned-promoted={edgePromotedFromPinned ? 'true' : undefined}
      data-alert-highlighted={alertHighlight ? 'true' : 'false'}
      data-locate-highlighted={isLocateHighlighted ? 'true' : undefined}
      data-lineage-highlighted={isLineageHighlighted ? 'true' : undefined}
      data-lineage-dimmed={isLineageDimmed ? 'true' : undefined}
      data-lineage-spawning={isLineageSpawning ? 'true' : undefined}
      data-pulse-arrival={isPulseArriving ? 'true' : undefined}
      className={[
        'widget-frame',
        ...extensionClassNames,
        isSelected ? 'widget-frame-selected' : '',
        isPinned ? 'widget-frame-pinned' : '',
        isLineageDimmed ? 'acp-lineage-dimmed' : '',
        alertHighlight ? 'widget-frame-alert' : '',
        isLocateHighlighted ? 'widget-frame-locate-highlight' : '',
        isDraggingThis ? 'dragging' : '',
        isResizingThis ? 'widget-frame-resizing' : '',
        isPulseArriving ? 'widget-frame-pulse-arrival' : '',
        !readiness.ready ? 'widget-frame-needs-setup' : '',
      ]
        .filter(Boolean)
        .join(' ')}
      style={
        {
          left: displayX,
          top: displayY,
          width: intrinsicOuterW,
          '--ph-card-intrinsic-w': `${intrinsicOuterW}px`,
          '--ph-card-intrinsic-h': `${intrinsicOuterH}px`,
          zIndex: (layout.zIndex ?? 0) + (isSelected ? 10 : 0) + (isDraggingThis || isResizingThis ? 20 : 0),
          ...(arrivingColor ? { '--ph-pulse-color': arrivingColor } : {}),
        } as React.CSSProperties
      }
      onMouseEnter={() => onHoverWidget(id)}
      onMouseLeave={() => onHoverWidget(null, id)}
      onPointerDown={(e) => onShiftSelectPointerDown(id, e)}
    >
      {effectiveLod !== 'detail' && semanticModel ? (
        <SemanticCardShell
          cardId={id}
          lod={effectiveLod}
          width={displayW}
          height={semanticShellHeight}
          model={semanticModel}
          onDragStart={handleSemanticDragStart}
          onDiveIn={handleDiveIn}
        />
      ) : (
        <>
          <div
            className="widget-drag-bar"
            onPointerDown={(e) => onDragStart(id, e)}
            onDoubleClick={() => {
              for (const ext of extensions) {
                ext.onHeaderDoubleClick?.(extensionContext);
              }
            }}
          >
            <span
              className="widget-bar-title"
              title={isDevMode ? `${widgetTitle} (${id})` : widgetTitle}
            >
              {widgetTitle}
            </span>
            {headerBadgeNodes}
            <div className="widget-bar-actions" onPointerDown={(e) => e.stopPropagation()}>
              {toolbarActionNodes}
              {alertHighlight && (
                <button
                  type="button"
                  className="widget-alert-pill"
                  title={wf.alertTitle(alertHighlight.title, alertHighlight.body)}
                  onClick={() => onDismissWidgetHighlight?.(id)}
                >
                  {wf.alertBadge}
                </button>
              )}
              {!allowAiRead && (
                <button
                  type="button"
                  className="widget-privacy-tag"
                  aria-label={t.aiActions.privacyTagAria}
                  title={
                    isDevMode
                      ? t.aiActions.privacyTagDevTitle
                      : t.aiActions.privacyTagTitle
                  }
                  onClick={() => onOpenConfig(bundle)}
                >
                  🔒
                </button>
              )}
              {isDevMode && (
                <span className="widget-kind-tag">{bundle.package.manifest.renderer}</span>
              )}
              {onOpenWidgetNotifications && (bundle.package.manifest.topics?.length ?? 0) > 0 && (
                <button
                  type="button"
                  data-widget-notif-btn={id}
                  className="mini-btn"
                  title={wf.configureAlertsTitle}
                  aria-label={wf.configureAlertsAria(widgetTitle)}
                  onClick={() => onOpenWidgetNotifications(bundle)}
                >
                  🔔
                </button>
              )}
              <button
                type="button"
                data-widget-config-btn={id}
                className={`mini-btn mini-btn-config ${!readiness.ready ? 'mini-btn-config-pending' : ''}`}
                title={
                  !readiness.ready
                    ? wf.needsConfigTitle
                    : hasConfig
                      ? t.aiActions.configBtnBothTitle
                      : t.aiActions.configBtnAiOnlyTitle
                }
                aria-label={wf.configureAria(widgetTitle)}
                onClick={() => onOpenConfig(bundle)}
              >
                ⚙
              </button>
              <button
                type="button"
                className="mini-btn mini-btn-agent"
                draggable
                title={wf.editWithAgentTitle(widgetTitle)}
                aria-label={wf.editWithAgentAria(widgetTitle)}
                onDragStart={(e) => {
                  const writer = getWidgetAgentPort()?.writeCardDragData;
                  if (!writer) return;
                  e.stopPropagation();
                  writer(
                    {
                      widgetId: id,
                      name: widgetTitle,
                      renderer: bundle.package.manifest.renderer,
                      topics: bundle.package.manifest.topics,
                    },
                    e.dataTransfer,
                  );
                }}
                onClick={() =>
                  onRemixWidget({
                    widgetId: id,
                    name: widgetTitle,
                    renderer: bundle.package.manifest.renderer,
                    topics: bundle.package.manifest.topics,
                  })
                }
              >
                ✦ AI
              </button>
              {onTogglePin && (
                <PinToggleButton
                  cardId={id}
                  pinned={showPinActive}
                  title={showPinActive ? wf.unpinCardTitle : wf.pinCardTitle}
                  ariaLabel={showPinActive ? wf.unpinCardAria(widgetTitle) : wf.pinCardAria(widgetTitle)}
                  onToggle={onTogglePin}
                />
              )}
              <button
                type="button"
                className="mini-btn"
                title={wf.removeFromCanvasTitle}
                onClick={() => onRemoveFromCanvas(id)}
              >
                −
              </button>
              {exportItemNodes}
              <button
                type="button"
                className="mini-btn"
                title={wf.exportPkgTitle}
                onClick={() => onExportWidget(id)}
              >
                ↗
              </button>
              <button
                type="button"
                className="mini-btn mini-btn-danger"
                data-testid={`widget-delete-btn-${id}`}
                title={wf.deleteWidgetTitle}
                onClick={() => onDeleteWidget(id)}
              >
                ×
              </button>
            </div>
          </div>

          {subHeaderNodes}

          <div className="widget-content" style={{ width: displayW, height: displayH }}>
            {!readiness.ready ? (
              <WidgetSetupCard
                bundle={bundle}
                readiness={readiness}
                developerMode={isDevMode}
                onConfigure={() => onOpenConfig(bundle)}
              />
            ) : bundle.package.manifest.renderer === 'canvas-worker' ? (
              <CanvasCard
                widgetId={id}
                code={bundle.package.viewJs ?? ''}
                width={displayW}
                height={displayH}
                state={widgetState}
                tokens={tokens}
                locale={resolvedLocale}
                windowHidden={windowHidden || zoneCollapsed}
                lowPower={lowPower}
                pointerEventsEnabled={cardPointerEventsEnabled}
                developerMode={isDevMode}
                onRequestUnhide={onRequestUnhide}
                onPointerAction={handleCanvasPointerAction}
              />
            ) : bundle.package.manifest.renderer === 'html-sandbox' ? (
              <HtmlSandboxCard
                widgetId={id}
                title={widgetTitle}
                html={resolvePackageHtml(bundle.package)}
                width={displayW}
                height={displayH}
                state={widgetState}
                tokens={tokens}
                locale={resolvedLocale}
                actions={localizedActions}
                windowHidden={windowHidden || zoneCollapsed}
                lowPower={lowPower}
                lastActionOutcome={lastActionOutcome}
                lastAdoptedAiAction={lastAdoptedAiAction}
                developerMode={isDevMode}
                onStateUpdate={onSandboxStateUpdate}
                onTriggerActionById={onTriggerActionById}
              />
            ) : (
              renderExtensionBody(renderDefaultBody) ?? renderDefaultBody()
            )}
            {readiness.ready && aiRun && (
              <CardAiResultPanel
                run={aiRun}
                windowHidden={windowHidden}
                developerMode={isDevMode}
                onCancel={(wid) => onCancelAiAction?.(wid)}
                onCopy={(wid) => onCopyAiResult?.(wid)}
                onAdopt={(wid) => onAdoptAiResult?.(wid)}
                onDismiss={(wid) => onDismissAiResult?.(wid)}
              />
            )}
          </div>

          {readiness.ready && barActions.length > 0 && (
            <div className="widget-actions-bar" onPointerDown={(e) => e.stopPropagation()}>
              {barActions.map((action) => {
                const actionKey = `${id}:${action.id}`;
                const actionLabel = resolveWidgetActionLabel(
                  bundle.package.manifest,
                  action,
                  resolvedLocale,
                );
                const kind = resolveActionKind(action);
                const isAiPrompt = kind === 'ai_prompt';
                const isAiRunning = isAiPrompt && aiRun?.status === 'running' && aiRun.actionId === action.id;
                const isPending = runningActionKey === actionKey || isAiRunning;
                const needsConfirm = actionRequiresConfirm(action);
                const targetDesc =
                  kind === 'bus_publish'
                    ? `BUS ${action.topic ?? ''}`
                    : isAiPrompt
                      ? `AI · ${action.cwd ?? t.aiActions.actionCwdFallback}`
                      : `${(action.method ?? 'POST').toUpperCase()} ${action.url ?? ''}`;
                const confirmSuffix = needsConfirm ? wf.actionRequiresConfirmSuffix : '';
                const actionTitle = isDevMode
                  ? `${targetDesc}${confirmSuffix}`
                  : `${actionLabel}${confirmSuffix}`;
                return (
                  <React.Fragment key={action.id}>
                    <button
                      type="button"
                      data-testid={`widget-action-${id}-${action.id}`}
                      className={[
                        'widget-action-btn',
                        isAiPrompt ? 'widget-action-btn-ai' : '',
                        isAiRunning ? 'widget-action-btn-loading' : '',
                        needsConfirm ? 'widget-action-confirm' : '',
                      ]
                        .filter(Boolean)
                        .join(' ')}
                      disabled={isPending}
                      title={actionTitle}
                      onClick={() => onTriggerAction(bundle, action)}
                    >
                      {isAiRunning ? (
                        <>
                          {!windowHidden && <span className="widget-action-spinner" aria-hidden="true" />}
                          <span>{t.common.executing}</span>
                        </>
                      ) : isAiPrompt ? (
                        <>
                          <span className="widget-action-ai-glyph" aria-hidden="true">
                            ✦
                          </span>
                          <span>{actionLabel}</span>
                        </>
                      ) : isPending ? (
                        t.common.executing
                      ) : (
                        actionLabel
                      )}
                    </button>
                    {isAiRunning && onCancelAiAction && (
                      <button
                        type="button"
                        className="widget-action-cancel-btn"
                        data-testid={`card-ai-cancel-${id}`}
                        onClick={() => onCancelAiAction(id)}
                      >
                        {t.common.cancel}
                      </button>
                    )}
                  </React.Fragment>
                );
              })}
            </div>
          )}

          {footerNodes}

          <CardResizeHandles
            ariaLabel={wf.resizeAria(widgetTitle)}
            title={wf.resizeTitle}
            activeCorner={activeResizeCorner}
            displayW={displayW}
            displayH={displayH}
            onResizeStart={handleCornerResizeStart}
          />
        </>
      )}
    </div>
  );
}, areWidgetCardFramePropsEqual);
