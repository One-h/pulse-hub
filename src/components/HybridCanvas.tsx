import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { computeEdgeAdaptedLayout } from '../canvas-runtime/AutoLayout';
import { deriveEffectiveInteractionMode } from '../canvas-runtime/canvasInteraction';
import { isLayoutVisibleOnCanvas } from '../canvas-runtime/canvasSync';
import { toCssTransform, type ViewportState } from '../canvas-runtime/Viewport';
import type {
  ActionExecutionOutcome,
  ActionSpec,
  CanvasLayoutItem,
  EdgeDirection,
  WidgetBundleDto,
} from '../generated/protocol';
import { useCanvasGestures } from '../hooks/useCanvasGestures';
import type { ActionAdoptSignal, CardAiRunState } from '../hooks/useCardAiActions';
import type { TargetWidgetContext } from '../theme/agentConfig';
import type { DesignTokens } from '../theme/tokens';
import {
  PulseOverlayCanvas,
  type PulseFeedItem,
  type PulseOverlayCanvasHandle,
  type PulseSignal,
} from './PulseOverlayCanvas';
import { WidgetCardFrame, type WidgetAlertHighlight } from './WidgetCardFrame';

export { isCanvasPanTarget } from '../hooks/useCanvasGestures';
export type { PulseFeedItem, PulseSignal } from './PulseOverlayCanvas';
export type { WidgetAlertHighlight } from './WidgetCardFrame';

const EMPTY_STATE: Record<string, unknown> = {};
const EMPTY_PULSE_FEED: readonly PulseFeedItem[] = [];
const EMPTY_CONFIGS: Record<string, Record<string, unknown>> = {};
const EMPTY_SECRET_KEYS = new Set<string>();

interface HybridCanvasProps {
  activeCanvasId: string;
  activeEdge?: EdgeDirection | null;
  edgeAutoAdapt?: boolean;
  bundles: WidgetBundleDto[];
  states: Record<string, Record<string, unknown>>;
  configs?: Record<string, Record<string, unknown>>;
  secretKeySet?: Set<string>;
  tokens: DesignTokens;
  viewport: ViewportState;
  marqueeMode?: boolean;
  spaceHeld: boolean;
  windowHidden: boolean;
  lowPower: boolean;
  pulseSignal?: PulseSignal | null;
  highlightedWidgets?: Record<string, WidgetAlertHighlight>;
  pulseEvents?: readonly PulseFeedItem[];
  pulseTopologyEnabled?: boolean;
  runningActionKey: string | null;
  lastActionOutcome: ActionExecutionOutcome | null;
  aiRunsByWidget?: Record<string, CardAiRunState>;
  lastAdoptedAiAction?: ActionAdoptSignal | null;
  onCancelAiAction?: (widgetId: string) => void;
  onCopyAiResult?: (widgetId: string) => void;
  onAdoptAiResult?: (widgetId: string) => void;
  onDismissAiResult?: (widgetId: string) => void;
  onViewportChange: React.Dispatch<React.SetStateAction<ViewportState>>;
  onChangeMarqueeMode: (enabled: boolean) => void;
  onSpaceHeldChange: (held: boolean) => void;
  onSelectionCountChange?: (count: number) => void;
  onLayoutChange: (item: CanvasLayoutItem, options?: { persist?: boolean }) => void;
  onBatchLayoutChange?: (items: CanvasLayoutItem[], options?: { persist?: boolean }) => void;
  onUpdateWidgetState?: (widgetId: string, nextState: Record<string, unknown>) => void;
  onOpenConfig: (bundle: WidgetBundleDto) => void;
  onOpenWidgetNotifications?: (bundle: WidgetBundleDto) => void;
  onDismissWidgetHighlight?: (widgetId: string) => void;
  onTriggerAction: (bundle: WidgetBundleDto, action: ActionSpec) => void;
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
  onRequestUnhide?: () => void;
}

export const HybridCanvas: React.FC<HybridCanvasProps> = ({
  activeCanvasId,
  activeEdge = null,
  edgeAutoAdapt = false,
  bundles,
  states,
  configs = EMPTY_CONFIGS,
  secretKeySet = EMPTY_SECRET_KEYS,
  tokens,
  viewport,
  marqueeMode = false,
  spaceHeld,
  windowHidden,
  lowPower,
  pulseSignal = null,
  highlightedWidgets,
  pulseEvents = EMPTY_PULSE_FEED,
  pulseTopologyEnabled = true,
  runningActionKey,
  lastActionOutcome,
  aiRunsByWidget,
  lastAdoptedAiAction = null,
  onCancelAiAction,
  onCopyAiResult,
  onAdoptAiResult,
  onDismissAiResult,
  onViewportChange,
  onChangeMarqueeMode,
  onSpaceHeldChange,
  onSelectionCountChange,
  onLayoutChange,
  onBatchLayoutChange,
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
  onRequestUnhide,
}) => {
  const [viewportSize, setViewportSize] = useState<{ width: number; height: number }>(() =>
    typeof window !== 'undefined'
      ? { width: window.innerWidth, height: window.innerHeight }
      : { width: 1280, height: 800 },
  );
  const [arrivingWidgets, setArrivingWidgets] = useState<ReadonlyMap<string, string>>(
    () => new Map(),
  );

  const rootRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const cardFrameRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const pulseOverlayRef = useRef<PulseOverlayCanvasHandle | null>(null);

  const onViewportChangeRef = useRef(onViewportChange);
  onViewportChangeRef.current = onViewportChange;

  useEffect(() => {
    const onResize = () => {
      setViewportSize({ width: window.innerWidth, height: window.innerHeight });
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  useEffect(() => {
    onViewportChangeRef.current({ offsetX: 0, offsetY: 0, scale: 1 });
  }, [activeEdge, edgeAutoAdapt]);

  const rawVisibleBundles = useMemo(
    () =>
      bundles.filter(
        (b): b is WidgetBundleDto & { layout: CanvasLayoutItem } =>
          isLayoutVisibleOnCanvas(b.layout, activeCanvasId),
      ),
    [bundles, activeCanvasId],
  );

  const isEdgeAdapted = Boolean(activeEdge && edgeAutoAdapt);
  const visibleBundles = useMemo(() => {
    if (!activeEdge || !edgeAutoAdapt) {
      return rawVisibleBundles;
    }
    const adapted = computeEdgeAdaptedLayout(
      rawVisibleBundles,
      activeEdge,
      viewportSize.width,
      viewportSize.height,
      activeCanvasId,
    );
    const byId = new Map(adapted.map((item) => [item.widgetId, item]));
    return rawVisibleBundles.map((b) => ({
      ...b,
      layout: byId.get(b.package.manifest.id) ?? b.layout,
    }));
  }, [
    rawVisibleBundles,
    activeEdge,
    edgeAutoAdapt,
    viewportSize.width,
    viewportSize.height,
    activeCanvasId,
  ]);

  const visibleIdSet = useMemo(
    () => new Set(visibleBundles.map((b) => b.package.manifest.id)),
    [visibleBundles],
  );

  const effectiveMode = deriveEffectiveInteractionMode(marqueeMode, spaceHeld);

  const gestures = useCanvasGestures({
    rootRef,
    cardFrameRefs,
    activeCanvasId,
    activeEdge,
    isEdgeAdapted,
    visibleBundles,
    visibleIdSet,
    viewport,
    viewportSize,
    marqueeMode,
    spaceHeld,
    windowHidden,
    onViewportChange,
    onChangeMarqueeMode,
    onSpaceHeldChange,
    onSelectionCountChange,
    onLayoutChange,
    onBatchLayoutChange,
  });

  const registerFrameRef = useCallback((widgetId: string, node: HTMLDivElement | null) => {
    if (node) {
      cardFrameRefs.current.set(widgetId, node);
    } else {
      cardFrameRefs.current.delete(widgetId);
    }
  }, []);

  const handleHoverWidget = useCallback((widgetId: string | null) => {
    pulseOverlayRef.current?.setHoveredWidgetId(widgetId);
  }, []);

  const rootClassNames = [
    'hybrid-canvas-root',
    effectiveMode === 'space-pan'
      ? 'mode-space-pan is-space-pan'
      : effectiveMode === 'marquee'
        ? 'mode-marquee'
        : 'mode-default',
    gestures.isPanning ? 'is-panning' : '',
    gestures.isMarquee ? 'is-marquee' : '',
    gestures.isInteracting ? 'canvas-interacting' : '',
  ]
    .filter(Boolean)
    .join(' ');

  const cardPointerEventsEnabled = !spaceHeld && !gestures.isInteracting;

  return (
    <div
      ref={rootRef}
      className={rootClassNames}
      data-canvas-mode={effectiveMode}
      onWheel={gestures.handleWheel}
      onPointerDown={gestures.handleRootPointerDown}
      onLostPointerCapture={gestures.handleLostPointerCapture}
    >
      <PulseOverlayCanvas
        ref={pulseOverlayRef}
        rootRef={rootRef}
        cardFrameRefs={cardFrameRefs}
        activeCanvasId={activeCanvasId}
        bundles={bundles}
        visibleBundles={visibleBundles}
        viewport={viewport}
        viewportSize={viewportSize}
        tokens={tokens}
        windowHidden={windowHidden}
        pulseTopologyEnabled={pulseTopologyEnabled}
        pulseSignal={pulseSignal}
        pulseEvents={pulseEvents}
        dragPreview={gestures.dragPreview}
        resizingPreview={gestures.resizingPreview}
        onArrivingWidgetsChange={setArrivingWidgets}
      />

      <div
        ref={stageRef}
        className="hybrid-canvas-stage"
        style={{ transform: toCssTransform(viewport) }}
        onPointerDownCapture={gestures.handleStagePointerDownCapture}
        onClickCapture={gestures.handleStageClickCapture}
      >
        {visibleBundles.map((bundle) => {
          const id = bundle.package.manifest.id;
          return (
            <WidgetCardFrame
              key={`${activeCanvasId}:${id}`}
              bundle={bundle}
              widgetState={states[id] ?? bundle.state?.state ?? EMPTY_STATE}
              widgetConfig={configs[id] ?? bundle.config?.config ?? null}
              secretKeySet={secretKeySet}
              tokens={tokens}
              windowHidden={windowHidden}
              lowPower={lowPower}
              cardPointerEventsEnabled={cardPointerEventsEnabled}
              isSelected={gestures.selectedIds.has(id)}
              alertHighlight={highlightedWidgets?.[id]}
              dragPreview={gestures.dragPreview}
              resizingPreview={gestures.resizingPreview}
              arrivingColor={pulseTopologyEnabled ? arrivingWidgets.get(id) : undefined}
              runningActionKey={runningActionKey}
              lastActionOutcome={lastActionOutcome}
              aiRun={aiRunsByWidget?.[id] ?? null}
              lastAdoptedAiAction={lastAdoptedAiAction}
              onCancelAiAction={onCancelAiAction}
              onCopyAiResult={onCopyAiResult}
              onAdoptAiResult={onAdoptAiResult}
              onDismissAiResult={onDismissAiResult}
              registerFrameRef={registerFrameRef}
              onHoverWidget={handleHoverWidget}
              onShiftSelectPointerDown={gestures.handleCardShiftSelectPointerDown}
              onDragStart={gestures.handleCardDragStart}
              onResizeStart={gestures.handleCardResizeStart}
              onUpdateWidgetState={onUpdateWidgetState}
              onOpenConfig={onOpenConfig}
              onOpenWidgetNotifications={onOpenWidgetNotifications}
              onDismissWidgetHighlight={onDismissWidgetHighlight}
              onTriggerAction={onTriggerAction}
              onTriggerActionById={onTriggerActionById}
              onSandboxStateUpdate={onSandboxStateUpdate}
              onRemixWidget={onRemixWidget}
              onRemoveFromCanvas={onRemoveFromCanvas}
              onExportWidget={onExportWidget}
              onDeleteWidget={onDeleteWidget}
              onRequestUnhide={onRequestUnhide}
            />
          );
        })}
      </div>

      {gestures.marqueeBox && (
        <div
          className="canvas-marquee-box"
          aria-hidden="true"
          style={{
            left: gestures.marqueeBox.x,
            top: gestures.marqueeBox.y,
            width: gestures.marqueeBox.w,
            height: gestures.marqueeBox.h,
          }}
        />
      )}

      {visibleBundles.length === 0 && (
        <div className="canvas-empty-hint">
          当前画布暂无卡片，点击右下角 <strong>+ 添加卡片</strong> 放置或安装卡片
        </div>
      )}
    </div>
  );
};
