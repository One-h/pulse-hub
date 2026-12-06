import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  acpRecordToCanvasLayoutItem,
  createInitialAcpRuntimeState,
  type AcpSessionRuntimeState,
} from '../canvas-runtime/acpSessionTimeline';
import { computeEdgeAdaptedLayout } from '../canvas-runtime/AutoLayout';
import { deriveEffectiveInteractionMode } from '../canvas-runtime/canvasInteraction';
import { isLayoutVisibleOnCanvas } from '../canvas-runtime/canvasSync';
import { toCssTransform, type ViewportState } from '../canvas-runtime/Viewport';
import type {
  AcpPermissionDecision,
  AcpPermissionMode,
  AcpSessionCardRecord,
  ActionExecutionOutcome,
  ActionSpec,
  CanvasLayoutItem,
  EdgeDirection,
  WidgetBundleDto,
} from '../generated/protocol';
import { useCanvasGestures } from '../hooks/useCanvasGestures';
import type { ActionAdoptSignal, CardAiRunState } from '../hooks/useCardAiActions';
import { useI18n } from '../i18n';
import type { TargetWidgetContext } from '../theme/agentConfig';
import type { DesignTokens } from '../theme/tokens';
import { AcpSessionCard } from './AcpSessionCard';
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
const EMPTY_ACP_SESSIONS: AcpSessionCardRecord[] = [];
const EMPTY_ACP_RUNTIMES: Record<string, AcpSessionRuntimeState> = {};

interface HybridCanvasProps {
  activeCanvasId: string;
  activeCanvasName?: string;
  activeEdge?: EdgeDirection | null;
  edgeAutoAdapt?: boolean;
  bundles: WidgetBundleDto[];
  acpSessions?: AcpSessionCardRecord[];
  acpRuntimeById?: Record<string, AcpSessionRuntimeState>;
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
  onAcpLayoutChange?: (item: CanvasLayoutItem, options?: { persist?: boolean }) => void;
  onAcpBatchLayoutChange?: (items: CanvasLayoutItem[], options?: { persist?: boolean }) => void;
  onOpenAcpFocus?: (sessionId: string) => void;
  onDeleteAcpSession?: (sessionId: string) => void | Promise<void>;
  onSendAcpPrompt?: (sessionId: string, text: string) => void | Promise<void>;
  onCancelAcpTurn?: (sessionId: string) => void | Promise<void>;
  onRespondAcpPermission?: (
    sessionId: string,
    requestId: string,
    decision: AcpPermissionDecision,
  ) => void | Promise<void>;
  onChangeAcpModel?: (sessionId: string, modelId: string) => void | Promise<void>;
  onChangeAcpPermissionMode?: (
    sessionId: string,
    mode: AcpPermissionMode,
  ) => void | Promise<void>;
  onRunAcpQueuedPrompt?: (sessionId: string, index: number) => void | Promise<void>;
  onRemoveAcpQueuedPrompt?: (sessionId: string, index: number) => void;
  onRequestUnhide?: () => void;
}

export const HybridCanvas: React.FC<HybridCanvasProps> = ({
  activeCanvasId,
  activeCanvasName,
  activeEdge = null,
  edgeAutoAdapt = false,
  bundles,
  acpSessions = EMPTY_ACP_SESSIONS,
  acpRuntimeById = EMPTY_ACP_RUNTIMES,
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
  onAcpLayoutChange,
  onAcpBatchLayoutChange,
  onOpenAcpFocus,
  onDeleteAcpSession,
  onSendAcpPrompt,
  onCancelAcpTurn,
  onRespondAcpPermission,
  onChangeAcpModel,
  onChangeAcpPermissionMode,
  onRunAcpQueuedPrompt,
  onRemoveAcpQueuedPrompt,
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

  const visibleAcpSessions = useMemo(
    () =>
      acpSessions.filter(
        (s) => s.visible && s.archivedAt == null && s.canvasId === activeCanvasId,
      ),
    [acpSessions, activeCanvasId],
  );

  const visibleAcpLayoutItems = useMemo(
    () => visibleAcpSessions.map(acpRecordToCanvasLayoutItem),
    [visibleAcpSessions],
  );

  const visibleAcpIdSet = useMemo(
    () => new Set(visibleAcpSessions.map((s) => s.sessionId)),
    [visibleAcpSessions],
  );

  const visibleIdSet = useMemo(() => {
    const ids = new Set(visibleBundles.map((b) => b.package.manifest.id));
    for (const s of visibleAcpSessions) {
      ids.add(s.sessionId);
    }
    return ids;
  }, [visibleBundles, visibleAcpSessions]);

  const handleCombinedLayoutChange = useCallback(
    (item: CanvasLayoutItem, options?: { persist?: boolean }) => {
      if (visibleAcpIdSet.has(item.widgetId)) {
        onAcpLayoutChange?.(item, options);
      } else {
        onLayoutChange(item, options);
      }
    },
    [onAcpLayoutChange, onLayoutChange, visibleAcpIdSet],
  );

  const handleCombinedBatchLayoutChange = useCallback(
    (items: CanvasLayoutItem[], options?: { persist?: boolean }) => {
      const acpItems: CanvasLayoutItem[] = [];
      const widgetItems: CanvasLayoutItem[] = [];
      for (const item of items) {
        if (visibleAcpIdSet.has(item.widgetId)) {
          acpItems.push(item);
        } else {
          widgetItems.push(item);
        }
      }
      if (acpItems.length > 0) {
        if (onAcpBatchLayoutChange) {
          onAcpBatchLayoutChange(acpItems, options);
        } else if (onAcpLayoutChange) {
          for (const item of acpItems) onAcpLayoutChange(item, options);
        }
      }
      if (widgetItems.length > 0) {
        if (onBatchLayoutChange) {
          onBatchLayoutChange(widgetItems, options);
        } else {
          for (const item of widgetItems) onLayoutChange(item, options);
        }
      }
    },
    [
      onAcpBatchLayoutChange,
      onAcpLayoutChange,
      onBatchLayoutChange,
      onLayoutChange,
      visibleAcpIdSet,
    ],
  );

  const effectiveMode = deriveEffectiveInteractionMode(marqueeMode, spaceHeld);

  const gestures = useCanvasGestures({
    rootRef,
    cardFrameRefs,
    activeCanvasId,
    activeEdge,
    isEdgeAdapted,
    visibleBundles,
    extraCardLayouts: visibleAcpLayoutItems,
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
    onLayoutChange: handleCombinedLayoutChange,
    onBatchLayoutChange: handleCombinedBatchLayoutChange,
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

  const { t } = useI18n();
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
        {visibleAcpSessions.map((session) => (
          <AcpSessionCard
            key={`${activeCanvasId}:acp:${session.sessionId}`}
            session={session}
            runtime={
              acpRuntimeById[session.sessionId] ??
              createInitialAcpRuntimeState(
                session.status,
                session.lastError ?? null,
                session.timeline ?? [],
              )
            }
            activeCanvasId={activeCanvasId}
            activeCanvasName={activeCanvasName}
            windowHidden={windowHidden}
            isSelected={gestures.selectedIds.has(session.sessionId)}
            dragPreview={gestures.dragPreview}
            resizingPreview={gestures.resizingPreview}
            cardRefCallback={registerFrameRef}
            onShiftSelectPointerDown={gestures.handleCardShiftSelectPointerDown}
            onDragStart={gestures.handleCardDragStart}
            onResizeStart={(rec, e) =>
              gestures.handleCardResizeStart(acpRecordToCanvasLayoutItem(rec), e)
            }
            onOpenFocus={(sid) => onOpenAcpFocus?.(sid)}
            onDelete={(sid) => onDeleteAcpSession?.(sid)}
            onSendPrompt={(sid, text) => onSendAcpPrompt?.(sid, text)}
            onCancelTurn={(sid) => onCancelAcpTurn?.(sid)}
            onRespondPermission={(sid, reqId, decision) =>
              onRespondAcpPermission?.(sid, reqId, decision)
            }
            onChangeModel={(sid, modelId) => onChangeAcpModel?.(sid, modelId)}
            onChangePermissionMode={(sid, mode) => onChangeAcpPermissionMode?.(sid, mode)}
            onRunQueuedPrompt={(sid, idx) => onRunAcpQueuedPrompt?.(sid, idx)}
            onRemoveQueuedPrompt={(sid, idx) => onRemoveAcpQueuedPrompt?.(sid, idx)}
          />
        ))}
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

      {visibleBundles.length === 0 && visibleAcpSessions.length === 0 && (
        <div className="canvas-empty-hint">
          {t.cards.emptyCanvasHintPrefix}
          <strong>{t.cards.emptyCanvasHintStrong}</strong>
          {t.cards.emptyCanvasHintSuffix}
        </div>
      )}
    </div>
  );
};
