import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ParentCardResolution } from '../canvas-runtime/acpLineage';
import {
  resolveTimelineArtifact as resolveTimelineArtifactDefault,
  type ResolvedTimelineArtifact,
  type ResolveTimelineArtifactFn,
  type TimelineArtifactRef,
} from '../canvas-runtime/acpTimelineArtifactLink';
import {
  ARTIFACT_SOURCE_BAR_HEIGHT,
  buildSessionArtifactsVisibilityPatch,
  deriveSessionArtifactsCollapseMap,
  isArchivedArtifact,
} from '../canvas-runtime/artifactDeliverables';
import type { GraphForkRequestPayload } from '../canvas-runtime/artifactGraph';
import type { ArtifactSourceUiState } from '../canvas-runtime/artifactSourceFiles';
import {
  acpRecordToCanvasLayoutItem,
  createInitialAcpRuntimeState,
  type AcpSessionRuntimeState,
} from '../canvas-runtime/acpSessionTimeline';
import {
  ACP_CARD_MIN_CONTENT_HEIGHT,
  getVisibleBarActions,
  WIDGET_ACTION_BAR_HEIGHT,
  WIDGET_FRAME_BORDER_PX,
  WIDGET_HEADER_HEIGHT,
} from '../canvas-runtime/cardGeometry';
import {
  collectZoneCardGeometries,
  computeZoneDiveInBox,
  computeZoneMemberships,
  ZONE_COLLAPSED_HEIGHT,
  type ZoneCardGeometry,
} from '../canvas-runtime/canvasZones';
import { deriveEffectiveInteractionMode } from '../canvas-runtime/canvasInteraction';
import { isLayoutVisibleOnCanvas } from '../canvas-runtime/canvasSync';
import {
  PINNED_SAFE_INSETS,
  toggleLayoutPinned,
  type PinnedSafeInsets,
} from '../canvas-runtime/pinnedLayout';
import {
  computeDiveInViewport,
  resolveSemanticZoomLod,
  type SemanticZoomLod,
} from '../canvas-runtime/semanticZoom';
import { toCssTransform, type ResizeCorner, type ViewportState } from '../canvas-runtime/Viewport';
import {
  collectOffscreenCulledIds,
  type ViewportCullingTarget,
} from '../canvas-runtime/viewportCulling';
import { CANVAS_ZOOM_PASS_THROUGH_SCALE } from '../canvas-runtime/wheelGestureLock';
import type { MonitorFeedbackPillState } from '../canvas-runtime/monitorFeedback';
import type {
  AcpPermissionDecision,
  AcpPermissionMode,
  AcpPromptAttachment,
  AcpSessionCardRecord,
  ActionSpec,
  CanvasInfo,
  CanvasLayoutItem,
  CanvasZone,
  CanvasZoneColor,
  EdgeDirection,
  RenderedBox,
} from '@contracts';
import type { ActionExecutionOutcome } from '../canvas-runtime/aiActionRuntime';
import type { WidgetBundleDto } from '../canvas-runtime/canvasSync';
import type { RunQueuedPromptOptions } from '../hooks/acp/acpTypes';
import type { AcpComposerFocusRequest } from '../hooks/acp/useAcpFocusNavigation';
import { useAcpLineageEffects } from '../hooks/useAcpLineageEffects';
import { useCanvasGestures, type FocusSelectRequest } from '../hooks/useCanvasGestures';
import type { ActionAdoptSignal, CardAiRunState } from '../hooks/useCardAiActions';
import { useEdgeAdaptedCanvas } from '../hooks/useEdgeAdaptedCanvas';
import { useI18n } from '@shared/i18n';
import { useAcpRuntimeStore, useAcpStatusVersion } from '../state/acpRuntimeStore';
import {
  useCommittedViewport,
  useOptionalViewportStore,
  useViewportAnimating,
} from '../state/ViewportContext';
import type { TargetWidgetContext } from '@features/agent';
import type { DesignTokens } from '@shared/theme/tokens';
import { AcpSessionCard } from './AcpSessionCard';
import { CanvasZoneLayer } from './CanvasZoneLayer';
import {
  PulseOverlayCanvas,
  type PulseFeedItem,
  type PulseOverlayCanvasHandle,
  type PulseSignal,
} from './PulseOverlayCanvas';
import { WidgetCardFrame, type WidgetAlertHighlight } from './WidgetCardFrame';
import '../styles/acp-lineage.css';
import '../styles/pinned-cards.css';
import '../styles/viewport-fit.css';
import '../styles/canvas-offscreen-perf.css';

export { isCanvasPanTarget } from '../hooks/useCanvasGestures';
export type { PulseFeedItem, PulseSignal } from './PulseOverlayCanvas';
export type { WidgetAlertHighlight } from './WidgetCardFrame';

const EMPTY_STATE: Record<string, unknown> = {};
const EMPTY_CONFIGS: Record<string, Record<string, unknown>> = {};
const EMPTY_SECRET_KEYS = new Set<string>();
const EMPTY_ACP_SESSIONS: AcpSessionCardRecord[] = [];
const EMPTY_CANVASES: CanvasInfo[] = [];
const EMPTY_ZONES: CanvasZone[] = [];
const NOOP_ACP_SESSION_ID = () => {};
const NOOP_ACP_SEND_PROMPT = () => {};
const NOOP_ACP_RESPOND_PERMISSION = () => {};
const NOOP_ACP_REMOVE_QUEUED = () => {};

const fallbackAcpRuntimeCache = new WeakMap<AcpSessionCardRecord, AcpSessionRuntimeState>();

function getFallbackAcpRuntime(session: AcpSessionCardRecord): AcpSessionRuntimeState {
  let cached = fallbackAcpRuntimeCache.get(session);
  if (!cached) {
    cached = createInitialAcpRuntimeState(
      session.status,
      session.lastError ?? null,
      session.timeline ?? [],
    );
    fallbackAcpRuntimeCache.set(session, cached);
  }
  return cached;
}

interface HybridCanvasProps {
  activeCanvasId: string;
  activeCanvasName?: string;
  canvases?: readonly CanvasInfo[];
  activeEdge?: EdgeDirection | null;
  edgeAutoAdapt?: boolean;
  acpDrawerOpen?: boolean;
  bundles: WidgetBundleDto[];
  acpSessions?: AcpSessionCardRecord[];
  zones?: readonly CanvasZone[];
  acpRuntimeById?: Record<string, AcpSessionRuntimeState>;
  states?: Record<string, Record<string, unknown>>;
  configs?: Record<string, Record<string, unknown>>;
  secretKeySet?: Set<string>;
  tokens: DesignTokens;
  viewport?: ViewportState;
  viewportAnimating?: boolean;
  marqueeMode?: boolean;
  spaceHeld: boolean;
  windowHidden: boolean;
  lowPower: boolean;
  pulseSignal?: PulseSignal | null;
  highlightedWidgets?: Record<string, WidgetAlertHighlight>;
  locatedWidgetId?: string | null;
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
  onFastPathViewport?: (nextOrUpdater: React.SetStateAction<ViewportState>) => ViewportState;
  onCommitFastPathViewport?: (nextOverride?: ViewportState) => void;
  onDiveInBox?: (box: RenderedBox) => void;
  onEdgeAdaptViewportSync?: (isEdgeAdapted: boolean) => void;
  onChangeMarqueeMode: (enabled: boolean) => void;
  onSpaceHeldChange: (held: boolean) => void;
  onSelectionCountChange?: (count: number) => void;
  onSelectedIdsChange?: (ids: ReadonlySet<string>) => void;
  onZoneDragCommit?: (
    zoneId: string,
    memberCards: readonly ZoneCardGeometry[],
    dx: number,
    dy: number,
  ) => void | Promise<void>;
  onZoneResizeCommit?: (
    zone: CanvasZone,
    rect: { x: number; y: number; w: number; h: number },
  ) => void | Promise<void>;
  onRenameZone?: (zoneId: string, nextTitle: string) => void | Promise<void>;
  onSetZoneColor?: (zoneId: string, color: CanvasZoneColor) => void | Promise<void>;
  onArrangeZone?: (zoneId: string) => void | Promise<void>;
  onToggleZoneCollapse?: (zoneId: string) => void | Promise<void>;
  onDeleteZone?: (zoneId: string) => void | Promise<void>;
  onDiveInZone?: (box: RenderedBox) => void;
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
  onRenameAcpSession?: (sessionId: string, nextTitle: string) => void | Promise<void>;
  onMarkAcpSessionRead?: (sessionId: string) => void;
  onOpenArtifactFocus?: (widgetId: string) => void;
  onRequestGraphFork?: (payload: GraphForkRequestPayload) => void;
  artifactLiveBusyWidgetId?: string | null;
  artifactLivePulseByWidget?: Record<string, number>;
  monitorFeedbackPillByWidgetId?: ReadonlyMap<string, MonitorFeedbackPillState>;
  onRequestActivateArtifactLive?: (widgetId: string) => void;
  onToggleArtifactFeedback?: (widgetId: string, enabled: boolean) => void;
  onLocateFeedbackSession?: (session: AcpSessionCardRecord) => void;
  onPauseArtifactLive?: (widgetId: string) => void;
  onRefreshArtifactLive?: (widgetId: string) => void;
  onPromoteArtifact?: (widgetId: string) => void;
  onArchiveArtifact?: (widgetId: string) => void;
  artifactSourceStateByWidget?: Record<string, ArtifactSourceUiState>;
  onReloadArtifactSource?: (widgetId: string) => void;
  onRevealArtifactSourceFile?: (widgetId: string) => void;
  onExportArtifactFile?: (widgetId: string) => void;
  onFocusParentAcpSession?: (parentInfo: ParentCardResolution) => void;
  onFocusAcpFamily?: (sessionId: string) => void;
  focusSelectRequest?: FocusSelectRequest | null;
  composerFocusRequest?: AcpComposerFocusRequest | null;
  onDeleteAcpSession?: (sessionId: string) => void | Promise<void>;
  onSendAcpPrompt?: (
    sessionId: string,
    text: string,
    attachments?: AcpPromptAttachment[],
  ) => void | Promise<void>;
  onCancelAcpTurn?: (sessionId: string) => void | Promise<void>;
  onRespondAcpPermission?: (
    sessionId: string,
    requestId: string,
    decision: AcpPermissionDecision,
  ) => void | Promise<void>;
  onChangeAcpModel?: (sessionId: string, modelId: string) => void | Promise<void>;
  onChangeAcpThoughtLevel?: (sessionId: string, thoughtLevel: string) => void | Promise<void>;
  onChangeAcpPermissionMode?: (
    sessionId: string,
    mode: AcpPermissionMode,
  ) => void | Promise<void>;
  onToggleAcpAutoDeliverArtifacts?: (
    sessionId: string,
    enabled: boolean,
  ) => void | Promise<void>;
  canvasObserverEnabled?: boolean;
  onToggleAcpObserverPaused?: (sessionId: string, paused: boolean) => void | Promise<void>;
  onRunAcpQueuedPrompt?: (
    sessionId: string,
    index: number,
    options?: RunQueuedPromptOptions,
  ) => void | Promise<void>;
  onRemoveAcpQueuedPrompt?: (sessionId: string, index: number) => void;
  onLoadEarlierAcpHistory?: (sessionId: string) => void | Promise<void>;
  resolveTimelineArtifact?: ResolveTimelineArtifactFn;
  onLocateTimelineArtifact?: (resolved: ResolvedTimelineArtifact) => void | Promise<void>;
  onRequestUnhide?: () => void;
}

export const HybridCanvas: React.FC<HybridCanvasProps> = React.memo(function HybridCanvas({
  activeCanvasId,
  activeCanvasName,
  canvases = EMPTY_CANVASES,
  activeEdge = null,
  edgeAutoAdapt = false,
  acpDrawerOpen = false,
  bundles,
  acpSessions = EMPTY_ACP_SESSIONS,
  zones = EMPTY_ZONES,
  acpRuntimeById,
  states,
  configs = EMPTY_CONFIGS,
  secretKeySet = EMPTY_SECRET_KEYS,
  tokens,
  viewport: viewportProp,
  viewportAnimating: viewportAnimatingProp,
  marqueeMode = false,
  spaceHeld,
  windowHidden,
  lowPower,
  pulseSignal = null,
  highlightedWidgets,
  locatedWidgetId = null,
  pulseEvents,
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
  onFastPathViewport,
  onCommitFastPathViewport,
  onDiveInBox,
  onEdgeAdaptViewportSync,
  onChangeMarqueeMode,
  onSpaceHeldChange,
  onSelectionCountChange,
  onSelectedIdsChange,
  onZoneDragCommit,
  onZoneResizeCommit,
  onRenameZone,
  onSetZoneColor,
  onArrangeZone,
  onToggleZoneCollapse,
  onDeleteZone,
  onDiveInZone,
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
  onRenameAcpSession,
  onMarkAcpSessionRead,
  onOpenArtifactFocus,
  onRequestGraphFork,
  artifactLiveBusyWidgetId = null,
  artifactLivePulseByWidget,
  monitorFeedbackPillByWidgetId,
  onRequestActivateArtifactLive,
  onToggleArtifactFeedback,
  onLocateFeedbackSession,
  onPauseArtifactLive,
  onRefreshArtifactLive,
  onPromoteArtifact,
  onArchiveArtifact,
  artifactSourceStateByWidget,
  onReloadArtifactSource,
  onRevealArtifactSourceFile,
  onExportArtifactFile,
  onFocusParentAcpSession,
  onFocusAcpFamily,
  focusSelectRequest = null,
  composerFocusRequest = null,
  onDeleteAcpSession,
  onSendAcpPrompt,
  onCancelAcpTurn,
  onRespondAcpPermission,
  onChangeAcpModel,
  onChangeAcpThoughtLevel,
  onChangeAcpPermissionMode,
  onToggleAcpAutoDeliverArtifacts,
  canvasObserverEnabled = false,
  onToggleAcpObserverPaused,
  onRunAcpQueuedPrompt,
  onRemoveAcpQueuedPrompt,
  onLoadEarlierAcpHistory,
  resolveTimelineArtifact,
  onLocateTimelineArtifact,
  onRequestUnhide,
}) {
  const viewportStore = useOptionalViewportStore();
  const viewport = useCommittedViewport(viewportProp);
  const viewportAnimating = useViewportAnimating(viewportAnimatingProp);
  const [viewportSize, setViewportSize] = useState<{ width: number; height: number }>(() =>
    typeof window !== 'undefined'
      ? { width: window.innerWidth, height: window.innerHeight }
      : { width: 1280, height: 800 },
  );
  const { resolvedLocale } = useI18n();
  const [safePinnedInsets, setSafePinnedInsets] = useState<PinnedSafeInsets>(PINNED_SAFE_INSETS);
  const [arrivingWidgets, setArrivingWidgets] = useState<ReadonlyMap<string, string>>(
    () => new Map(),
  );
  const [hoveredCardId, setHoveredCardId] = useState<string | null>(null);

  useEffect(() => {
    setHoveredCardId(null);
  }, [activeCanvasId]);

  const rootRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const cardFrameRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const pulseOverlayRef = useRef<PulseOverlayCanvasHandle | null>(null);
  const stageInteractingRef = useRef<boolean>(false);
  const stageInteractingTimerRef = useRef<number | null>(null);

  const onViewportChangeRef = useRef(onViewportChange);
  onViewportChangeRef.current = onViewportChange;
  const onEdgeAdaptViewportSyncRef = useRef(onEdgeAdaptViewportSync);
  onEdgeAdaptViewportSyncRef.current = onEdgeAdaptViewportSync;

  const handleFastPathStageActivity = useCallback((active: boolean) => {
    const stageEl = stageRef.current;
    if (stageInteractingTimerRef.current !== null && typeof window !== 'undefined') {
      window.clearTimeout(stageInteractingTimerRef.current);
      stageInteractingTimerRef.current = null;
    }
    if (active) {
      stageInteractingRef.current = true;
      stageEl?.classList.add('is-stage-interacting');
      return;
    }
    if (typeof window === 'undefined') {
      stageInteractingRef.current = false;
      stageEl?.classList.remove('is-stage-interacting');
      return;
    }
    stageInteractingTimerRef.current = window.setTimeout(() => {
      stageInteractingTimerRef.current = null;
      stageInteractingRef.current = false;
      stageRef.current?.classList.remove('is-stage-interacting');
    }, 200);
  }, []);

  useEffect(() => {
    return () => {
      if (stageInteractingTimerRef.current !== null && typeof window !== 'undefined') {
        window.clearTimeout(stageInteractingTimerRef.current);
        stageInteractingTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    const onResize = () => {
      setViewportSize({ width: window.innerWidth, height: window.innerHeight });
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const hudRect = document.querySelector('.hud-dock')?.getBoundingClientRect();
    const bottomRect = document.querySelector('.bottom-dock')?.getBoundingClientRect();
    const nextTop =
      hudRect && hudRect.height > 0
        ? Math.max(PINNED_SAFE_INSETS.top, Math.ceil(hudRect.bottom + 8))
        : PINNED_SAFE_INSETS.top;
    const nextBottom =
      bottomRect && bottomRect.height > 0
        ? Math.max(PINNED_SAFE_INSETS.bottom, Math.ceil(viewportSize.height - bottomRect.top + 8))
        : PINNED_SAFE_INSETS.bottom;
    setSafePinnedInsets((prev) =>
      prev.top === nextTop && prev.bottom === nextBottom
        ? prev
        : { ...prev, top: nextTop, bottom: nextBottom },
    );
  }, [viewportSize.height, viewportSize.width, activeCanvasId]);

  const rawVisibleBundles = useMemo(
    () =>
      bundles.filter(
        (b): b is WidgetBundleDto & { layout: CanvasLayoutItem } =>
          !isArchivedArtifact(b) && isLayoutVisibleOnCanvas(b.layout, activeCanvasId),
      ),
    [bundles, activeCanvasId],
  );

  const rawVisibleAcpSessions = useMemo(
    () =>
      acpSessions.filter(
        (s) => s.visible && s.archivedAt == null && s.canvasId === activeCanvasId,
      ),
    [acpSessions, activeCanvasId],
  );

  const {
    isEdgeAdapted,
    edgeRightReservedWidth,
    visibleBundles,
    visibleAcpSessions,
    originallyPinnedIds,
  } = useEdgeAdaptedCanvas({
    activeEdge,
    edgeAutoAdapt,
    acpDrawerOpen,
    activeCanvasId,
    viewportSize,
    rawVisibleBundles,
    rawVisibleAcpSessions,
  });

  const wasEdgeAdaptedRef = useRef(isEdgeAdapted);
  useEffect(() => {
    const wasAdapted = wasEdgeAdaptedRef.current;
    wasEdgeAdaptedRef.current = isEdgeAdapted;
    if (!wasAdapted && !isEdgeAdapted) {
      return;
    }
    if (onEdgeAdaptViewportSyncRef.current) {
      onEdgeAdaptViewportSyncRef.current(isEdgeAdapted);
      return;
    }
    if (isEdgeAdapted) {
      onViewportChangeRef.current({ offsetX: 0, offsetY: 0, scale: 1 });
    }
  }, [activeEdge, isEdgeAdapted]);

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
  const acpRuntimeStore = useAcpRuntimeStore();
  const acpStatusVersion = useAcpStatusVersion(!acpRuntimeById);

  const committedViewportRef = useRef(viewport);
  committedViewportRef.current = viewport;
  const liveViewportRef = useRef(
    viewportProp === undefined && viewportStore ? viewportStore.getLiveViewport() : viewport,
  );
  if (viewportProp !== undefined) {
    liveViewportRef.current = viewport;
  }

  const effectiveStageScale = isEdgeAdapted ? 1 : viewport.scale;
  const prevStageLodRef = useRef<SemanticZoomLod>(resolveSemanticZoomLod(effectiveStageScale));
  const stageZoomLod: SemanticZoomLod = isEdgeAdapted
    ? 'detail'
    : resolveSemanticZoomLod(effectiveStageScale, prevStageLodRef.current);
  prevStageLodRef.current = stageZoomLod;
  const committedLodRef = useRef<SemanticZoomLod>(stageZoomLod);
  committedLodRef.current = stageZoomLod;

  const isEdgeAdaptedLiveRef = useRef(isEdgeAdapted);
  isEdgeAdaptedLiveRef.current = isEdgeAdapted;

  useEffect(() => {
    if (viewportProp !== undefined || !viewportStore) {
      return;
    }
    const syncStageFromViewport = (live: ViewportState) => {
      liveViewportRef.current = live;
      const stageEl = stageRef.current;
      if (stageEl) {
        stageEl.style.transform = toCssTransform(live);
        stageEl.style.setProperty('--ph-stage-scale', String(isEdgeAdaptedLiveRef.current ? 1 : live.scale));
      }
      pulseOverlayRef.current?.syncViewport(live);
    };
    syncStageFromViewport(viewportStore.getLiveViewport());
    return viewportStore.subscribeLive(syncStageFromViewport);
  }, [viewportProp, viewportStore]);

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
    liveViewportRef,
    committedViewportRef,
    committedLodRef,
    viewportSize,
    rightReservedWidth: isEdgeAdapted ? edgeRightReservedWidth : 0,
    pinnedSafeInsets: safePinnedInsets,
    marqueeMode,
    spaceHeld,
    windowHidden,
    focusSelectRequest,
    onViewportChange,
    onFastPathViewport,
    onCommitFastPathViewport,
    onFastPathStageActivity: handleFastPathStageActivity,
    onChangeMarqueeMode,
    onSpaceHeldChange,
    onSelectionCountChange,
    onLayoutChange: handleCombinedLayoutChange,
    onBatchLayoutChange: handleCombinedBatchLayoutChange,
  });

  const onSelectedIdsChangeRef = useRef(onSelectedIdsChange);
  onSelectedIdsChangeRef.current = onSelectedIdsChange;

  useEffect(() => {
    onSelectedIdsChangeRef.current?.(gestures.selectedIds);
  }, [gestures.selectedIds]);

  const activeZones = useMemo(() => {
    const safeZones = Array.isArray(zones) ? zones : EMPTY_ZONES;
    if (isEdgeAdapted || safeZones.length === 0) {
      return EMPTY_ZONES;
    }
    return safeZones
      .filter((z) => z && z.canvasId === activeCanvasId && z.w > 0 && z.h > 0)
      .sort((a, b) => a.zIndex - b.zIndex || a.updatedAt - b.updatedAt || a.id.localeCompare(b.id));
  }, [activeCanvasId, isEdgeAdapted, zones]);

  const zoneMemberships = useMemo(() => {
    if (activeZones.length === 0) {
      return {
        cardToZoneId: new Map<string, string>(),
        cardsByZoneId: new Map<string, ZoneCardGeometry[]>(),
        collapsedCardIds: new Set<string>(),
      };
    }
    const cards = collectZoneCardGeometries({
      canvasId: activeCanvasId,
      bundles,
      acpSessions,
    });
    return computeZoneMemberships(activeZones, cards);
  }, [acpSessions, activeCanvasId, activeZones, bundles]);

  const registerFrameRef = useCallback((widgetId: string, node: HTMLDivElement | null) => {
    if (node) {
      cardFrameRefs.current.set(widgetId, node);
    } else {
      cardFrameRefs.current.delete(widgetId);
    }
  }, []);

  const {
    acpLineageGraph,
    childCountByParentId,
    parentInfoBySessionId,
    artifactSourceInfoByWidgetId,
    highlightedLineageSessionIds,
    isLineageSpotlightActive,
    spawningChildSessionIds,
    lineageSpawnedAtByKey,
  } = useAcpLineageEffects({
    activeCanvasId,
    acpSessions,
    visibleAcpSessions,
    visibleBundles,
    canvases,
    resolvedLocale,
    hoveredCardId,
    selectedIds: gestures.selectedIds,
    windowHidden,
  });

  const acpLineageGraphRef = useRef(acpLineageGraph);
  acpLineageGraphRef.current = acpLineageGraph;

  const handleHoverWidget = useCallback((widgetId: string | null, leftId?: string) => {
    pulseOverlayRef.current?.setHoveredWidgetId(widgetId);
    setHoveredCardId((prev) => {
      if (widgetId === null) {
        if (leftId && prev !== leftId) return prev;
        return null;
      }
      if (!acpLineageGraphRef.current.familyMembersBySessionId.has(widgetId)) {
        return prev === null ? prev : null;
      }
      return widgetId;
    });
  }, []);

  const resolveCardOuterSize = useCallback(
    (cardId: string, w: number, h: number, hasActions: boolean) => {
      const el = cardFrameRefs.current.get(cardId);
      if (el && el.offsetWidth > 0 && el.offsetHeight > 0) {
        return { w: el.offsetWidth, h: el.offsetHeight };
      }
      return {
        w: w + WIDGET_FRAME_BORDER_PX,
        h:
          h +
          WIDGET_HEADER_HEIGHT +
          (hasActions ? WIDGET_ACTION_BAR_HEIGHT : 0) +
          WIDGET_FRAME_BORDER_PX,
      };
    },
    [],
  );

  const bundlesRef = useRef(bundles);
  bundlesRef.current = bundles;
  const activeCanvasIdRef = useRef(activeCanvasId);
  activeCanvasIdRef.current = activeCanvasId;
  const rawVisibleBundlesRef = useRef(rawVisibleBundles);
  rawVisibleBundlesRef.current = rawVisibleBundles;
  const rawVisibleAcpSessionsRef = useRef(rawVisibleAcpSessions);
  rawVisibleAcpSessionsRef.current = rawVisibleAcpSessions;
  const isEdgeAdaptedRef = useRef(isEdgeAdapted);
  isEdgeAdaptedRef.current = isEdgeAdapted;
  const viewportRef = useRef(viewport);
  viewportRef.current = viewport;
  const viewportSizeRef = useRef(viewportSize);
  viewportSizeRef.current = viewportSize;
  const safePinnedInsetsRef = useRef(safePinnedInsets);
  safePinnedInsetsRef.current = safePinnedInsets;

  const computeMaxPinnedZIndex = useCallback(() => {
    const widgetMax = rawVisibleBundlesRef.current.reduce(
      (max, b) => (b.layout.pinned ? Math.max(max, b.layout.zIndex ?? 0) : max),
      0,
    );
    return rawVisibleAcpSessionsRef.current.reduce(
      (max, s) => (s.pinned ? Math.max(max, s.zIndex ?? 0) : max),
      widgetMax,
    );
  }, []);

  const handleTogglePinWidget = useCallback(
    (widgetId: string) => {
      const target = rawVisibleBundlesRef.current.find((b) => b.package.manifest.id === widgetId);
      if (!target) return;
      const targetPinned = !target.layout.pinned;
      const hasActions = getVisibleBarActions(target.package.manifest).length > 0;
      const outerSize = resolveCardOuterSize(
        widgetId,
        target.layout.w,
        target.layout.h,
        hasActions,
      );
      const effectiveViewport = isEdgeAdaptedRef.current
        ? { offsetX: 0, offsetY: 0, scale: 1 }
        : viewportRef.current;
      const converted = toggleLayoutPinned(
        target.layout,
        effectiveViewport,
        targetPinned,
        viewportSizeRef.current,
        outerSize,
        safePinnedInsetsRef.current,
      );
      const nextLayout: CanvasLayoutItem = targetPinned
        ? { ...converted, zIndex: Math.max(converted.zIndex ?? 0, computeMaxPinnedZIndex() + 1) }
        : converted;
      onLayoutChange(nextLayout, { persist: true });
    },
    [computeMaxPinnedZIndex, onLayoutChange, resolveCardOuterSize],
  );

  const handleTogglePinAcpSession = useCallback(
    (sessionId: string) => {
      const target = rawVisibleAcpSessionsRef.current.find((s) => s.sessionId === sessionId);
      if (!target) return;
      const targetPinned = !target.pinned;
      const outerSize = resolveCardOuterSize(sessionId, target.w, target.h, false);
      const effectiveViewport = isEdgeAdaptedRef.current
        ? { offsetX: 0, offsetY: 0, scale: 1 }
        : viewportRef.current;
      const converted = toggleLayoutPinned(
        acpRecordToCanvasLayoutItem(target),
        effectiveViewport,
        targetPinned,
        viewportSizeRef.current,
        outerSize,
        safePinnedInsetsRef.current,
      );
      const nextLayout: CanvasLayoutItem = targetPinned
        ? { ...converted, zIndex: Math.max(converted.zIndex ?? 0, computeMaxPinnedZIndex() + 1) }
        : converted;
      onAcpLayoutChange?.(nextLayout, { persist: true });
    },
    [computeMaxPinnedZIndex, onAcpLayoutChange, resolveCardOuterSize],
  );

  const artifactCollapseBySessionId = useMemo(
    () => deriveSessionArtifactsCollapseMap(bundles, visibleAcpSessions, activeCanvasId),
    [activeCanvasId, bundles, visibleAcpSessions],
  );

  const handleToggleSessionArtifactsCollapse = useCallback(
    (sessionId: string) => {
      const patch = buildSessionArtifactsVisibilityPatch(
        bundlesRef.current,
        sessionId,
        activeCanvasIdRef.current,
      );
      if (patch.items.length === 0) return;
      if (!patch.targetVisible) {
        gestures.deselectIds(patch.affectedWidgetIds);
      }
      if (onBatchLayoutChange) {
        onBatchLayoutChange(patch.items, { persist: true });
      } else {
        for (const item of patch.items) {
          onLayoutChange(item, { persist: true });
        }
      }
    },
    [gestures.deselectIds, onBatchLayoutChange, onLayoutChange],
  );

  const handleAcpResizeStart = useCallback(
    (
      rec: AcpSessionCardRecord,
      e: React.PointerEvent<HTMLDivElement>,
      corner: ResizeCorner = 'se',
    ) => {
      gestures.handleCardResizeStart(acpRecordToCanvasLayoutItem(rec), e, corner);
    },
    [gestures.handleCardResizeStart],
  );

  const stageBundles = useMemo(
    () => visibleBundles.filter((b) => !b.layout.pinned),
    [visibleBundles],
  );
  const pinnedBundles = useMemo(
    () => visibleBundles.filter((b) => Boolean(b.layout.pinned)),
    [visibleBundles],
  );
  const stageAcpSessions = useMemo(
    () => visibleAcpSessions.filter((s) => !s.pinned),
    [visibleAcpSessions],
  );
  const pinnedAcpSessions = useMemo(
    () => visibleAcpSessions.filter((s) => Boolean(s.pinned)),
    [visibleAcpSessions],
  );

  const pinnedViewportBounds = useMemo(
    () => ({ viewportSize, insets: safePinnedInsets }),
    [viewportSize, safePinnedInsets],
  );

  const isPanningNow = gestures.isPanningRef.current;
  const rootClassNames = [
    'hybrid-canvas-root',
    effectiveMode === 'space-pan'
      ? 'mode-space-pan is-space-pan'
      : effectiveMode === 'marquee'
        ? 'mode-marquee'
        : 'mode-default',
    isPanningNow ? 'is-panning' : '',
    gestures.isMarquee ? 'is-marquee' : '',
    isPanningNow || gestures.isInteracting ? 'canvas-interacting' : '',
  ]
    .filter(Boolean)
    .join(' ');

  useEffect(() => {
    if (typeof document === 'undefined') return;
    document.body.classList.toggle('ph-canvas-space-pan', effectiveMode === 'space-pan');
  }, [effectiveMode]);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    return () => {
      document.body.classList.remove('ph-canvas-panning', 'ph-canvas-space-pan');
    };
  }, []);

  const culledCardIds = useMemo(() => {
    void acpStatusVersion;
    const runtimeSnapshot = acpRuntimeById ?? acpRuntimeStore?.getSnapshot();
    const targets: ViewportCullingTarget[] = [];
    for (const bundle of stageBundles) {
      const id = bundle.package.manifest.id;
      const hasActions = getVisibleBarActions(bundle.package.manifest).length > 0;
      const hasArtifact = Boolean(bundle.package.manifest.artifact);
      targets.push({
        id,
        canvasId: bundle.layout.canvasId,
        x: bundle.layout.x,
        y: bundle.layout.y,
        width: bundle.layout.w + WIDGET_FRAME_BORDER_PX,
        height:
          bundle.layout.h +
          WIDGET_HEADER_HEIGHT +
          (hasArtifact ? ARTIFACT_SOURCE_BAR_HEIGHT : 0) +
          (hasActions ? WIDGET_ACTION_BAR_HEIGHT : 0) +
          WIDGET_FRAME_BORDER_PX,
        pinned: Boolean(bundle.layout.pinned),
        isDragging: Boolean(gestures.dragPreview?.ids.has(id)),
        isResizing: gestures.resizingPreview?.id === id,
        isSelected: gestures.selectedIds.has(id),
        isActive:
          locatedWidgetId === id ||
          hoveredCardId === id ||
          Boolean(highlightedWidgets?.[id]) ||
          highlightedLineageSessionIds.has(id) ||
          aiRunsByWidget?.[id]?.status === 'running',
      });
    }
    for (const session of stageAcpSessions) {
      const sid = session.sessionId;
      const status = runtimeSnapshot?.[sid]?.status ?? session.status;
      targets.push({
        id: sid,
        canvasId: session.canvasId,
        x: session.x,
        y: session.y,
        width: session.w + WIDGET_FRAME_BORDER_PX,
        height:
          Math.max(ACP_CARD_MIN_CONTENT_HEIGHT, session.h) +
          WIDGET_HEADER_HEIGHT +
          WIDGET_FRAME_BORDER_PX,
        pinned: Boolean(session.pinned),
        isDragging: Boolean(gestures.dragPreview?.ids.has(sid)),
        isResizing: gestures.resizingPreview?.id === sid,
        isSelected: gestures.selectedIds.has(sid),
        isActive:
          locatedWidgetId === sid ||
          hoveredCardId === sid ||
          highlightedLineageSessionIds.has(sid) ||
          composerFocusRequest?.sessionId === sid ||
          status === 'waiting',
      });
    }
    return collectOffscreenCulledIds(targets, viewport, viewportSize, {
      activeCanvasId,
    });
  }, [
    acpRuntimeById,
    acpRuntimeStore,
    acpStatusVersion,
    activeCanvasId,
    aiRunsByWidget,
    composerFocusRequest?.sessionId,
    gestures.dragPreview,
    gestures.resizingPreview,
    gestures.selectedIds,
    highlightedLineageSessionIds,
    highlightedWidgets,
    hoveredCardId,
    locatedWidgetId,
    stageAcpSessions,
    stageBundles,
    viewport,
    viewportSize,
  ]);

  const { t } = useI18n();
  const cardPointerEventsEnabled = !spaceHeld && !gestures.isInteracting;
  const isCanvasZoomPassThrough = viewport.scale < CANVAS_ZOOM_PASS_THROUGH_SCALE;

  const stageTransformSource =
    viewportProp !== undefined
      ? viewportProp
      : viewportStore
        ? viewportStore.getLiveViewport()
        : viewport;
  const liveStageScale = isEdgeAdapted ? 1 : stageTransformSource.scale;
  const stageClassNames = [
    'hybrid-canvas-stage',
    viewportAnimating ? 'is-viewport-animating' : '',
    stageInteractingRef.current ? 'is-stage-interacting' : '',
  ]
    .filter(Boolean)
    .join(' ');

  const onDiveInBoxRef = useRef(onDiveInBox);
  onDiveInBoxRef.current = onDiveInBox;
  const onDiveInZoneRef = useRef(onDiveInZone);
  onDiveInZoneRef.current = onDiveInZone;

  const handleDiveInBox = useCallback((box: RenderedBox) => {
    if (onDiveInBoxRef.current) {
      onDiveInBoxRef.current(box);
      return;
    }
    const next = computeDiveInViewport(box, viewportSizeRef.current, {
      topInset: safePinnedInsetsRef.current.top,
      bottomInset: safePinnedInsetsRef.current.bottom,
    });
    onViewportChangeRef.current(next);
  }, []);

  const handleDiveInZone = useCallback(
    (box: RenderedBox) => {
      if (onDiveInZoneRef.current) {
        onDiveInZoneRef.current(box);
        return;
      }
      handleDiveInBox(box);
    },
    [handleDiveInBox],
  );

  const activeZonesRef = useRef(activeZones);
  activeZonesRef.current = activeZones;
  const stageZoomLodRef = useRef(stageZoomLod);
  stageZoomLodRef.current = stageZoomLod;

  const handleRootDoubleClick = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      if (stageZoomLodRef.current === 'detail') return;
      if (e.target !== rootRef.current && !(e.target instanceof Element && e.target.classList.contains('canvas-zone-layer'))) {
        return;
      }
      const rootEl = rootRef.current;
      if (!rootEl || activeZonesRef.current.length === 0) return;
      const rect = rootEl.getBoundingClientRect();
      const vp = liveViewportRef.current;
      const scale = vp.scale > 0 ? vp.scale : 1;
      const worldX = (e.clientX - rect.left - vp.offsetX) / scale;
      const worldY = (e.clientY - rect.top - vp.offsetY) / scale;
      const ordered = [...activeZonesRef.current].sort((a, b) => b.zIndex - a.zIndex);
      const hit = ordered.find((z) => {
        const h = z.collapsed ? ZONE_COLLAPSED_HEIGHT : z.h;
        return worldX >= z.x && worldX <= z.x + z.w && worldY >= z.y && worldY <= z.y + h;
      });
      if (hit) {
        e.preventDefault();
        e.stopPropagation();
        handleDiveInZone(computeZoneDiveInBox(hit));
      }
    },
    [handleDiveInZone],
  );

  const renderWidgetCard = (
    bundle: WidgetBundleDto & { layout: CanvasLayoutItem },
    zoomLod: SemanticZoomLod,
    offscreenCulled: boolean,
    zoneCollapsed = false,
  ) => {
    const id = bundle.package.manifest.id;
    return (
      <WidgetCardFrame
        key={`${activeCanvasId}:${id}`}
        bundle={bundle}
        zoomLod={zoomLod}
        offscreenCulled={offscreenCulled}
        zoneCollapsed={zoneCollapsed}
        onDiveInCard={handleDiveInBox}
        widgetState={states ? (states[id] ?? bundle.state?.state ?? EMPTY_STATE) : undefined}
        widgetConfig={configs[id] ?? bundle.config?.config ?? null}
        secretKeySet={secretKeySet}
        tokens={tokens}
        windowHidden={windowHidden}
        lowPower={lowPower}
        cardPointerEventsEnabled={cardPointerEventsEnabled}
        isSelected={gestures.selectedIds.has(id)}
        isCanvasZoomPassThrough={isCanvasZoomPassThrough}
        isLineageHighlighted={highlightedLineageSessionIds.has(id)}
        isLineageDimmed={
          isLineageSpotlightActive &&
          !highlightedLineageSessionIds.has(id) &&
          !gestures.selectedIds.has(id)
        }
        isLineageSpawning={spawningChildSessionIds.has(id)}
        artifactSourceInfo={artifactSourceInfoByWidgetId.get(id) ?? null}
        alertHighlight={highlightedWidgets?.[id]}
        isLocateHighlighted={locatedWidgetId === id}
        dragPreview={gestures.dragPreview?.ids.has(id) ? gestures.dragPreview : null}
        resizingPreview={gestures.resizingPreview?.id === id ? gestures.resizingPreview : null}
        arrivingColor={pulseTopologyEnabled ? arrivingWidgets.get(id) : undefined}
        runningActionKey={runningActionKey?.startsWith(`${id}:`) ? runningActionKey : null}
        lastActionOutcome={lastActionOutcome?.widgetId === id ? lastActionOutcome : null}
        aiRun={aiRunsByWidget?.[id] ?? null}
        lastAdoptedAiAction={lastAdoptedAiAction?.widgetId === id ? lastAdoptedAiAction : null}
        onCancelAiAction={onCancelAiAction}
        onCopyAiResult={onCopyAiResult}
        onAdoptAiResult={onAdoptAiResult}
        onDismissAiResult={onDismissAiResult}
        registerFrameRef={registerFrameRef}
        onHoverWidget={handleHoverWidget}
        onFocusSourceSession={onFocusParentAcpSession}
        onOpenArtifactFocus={onOpenArtifactFocus}
        onRequestGraphFork={onRequestGraphFork}
        artifactLiveBusy={artifactLiveBusyWidgetId === id}
        artifactLivePulseSeq={artifactLivePulseByWidget?.[id] ?? 0}
        monitorFeedbackPill={monitorFeedbackPillByWidgetId?.get(id) ?? null}
        onRequestActivateArtifactLive={onRequestActivateArtifactLive}
        onToggleArtifactFeedback={onToggleArtifactFeedback}
        onLocateFeedbackSession={onLocateFeedbackSession}
        onPauseArtifactLive={onPauseArtifactLive}
        onRefreshArtifactLive={onRefreshArtifactLive}
        onPromoteArtifact={onPromoteArtifact}
        onArchiveArtifact={onArchiveArtifact}
        artifactSourceState={artifactSourceStateByWidget?.[id] ?? null}
        onReloadArtifactSource={onReloadArtifactSource}
        onRevealArtifactSourceFile={onRevealArtifactSourceFile}
        onExportArtifactFile={onExportArtifactFile}
        onShiftSelectPointerDown={gestures.handleCardShiftSelectPointerDown}
        onActivateCard={gestures.activateCardSelection}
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
        onTogglePin={handleTogglePinWidget}
        pinActive={originallyPinnedIds.has(id) || Boolean(bundle.layout.pinned)}
        edgePromotedFromPinned={isEdgeAdapted && originallyPinnedIds.has(id)}
        pinnedViewportBounds={pinnedViewportBounds}
        onRequestUnhide={onRequestUnhide}
      />
    );
  };

  const effectiveResolveTimelineArtifact = useMemo<ResolveTimelineArtifactFn | undefined>(() => {
    if (resolveTimelineArtifact) return resolveTimelineArtifact;
    if (!onLocateTimelineArtifact) return undefined;
    return (ref: TimelineArtifactRef) =>
      resolveTimelineArtifactDefault(ref, {
        bundles,
        canvases,
        activeCanvasId,
        locale: resolvedLocale,
      });
  }, [
    activeCanvasId,
    bundles,
    canvases,
    onLocateTimelineArtifact,
    resolveTimelineArtifact,
    resolvedLocale,
  ]);

  const renderAcpCard = (
    session: AcpSessionCardRecord,
    zoomLod: SemanticZoomLod,
    offscreenCulled: boolean,
    zoneCollapsed = false,
  ) => {
    const sid = session.sessionId;
    const artifactCollapse = artifactCollapseBySessionId.get(sid);
    return (
      <AcpSessionCard
        key={`${activeCanvasId}:acp:${sid}`}
        session={session}
        zoomLod={zoomLod}
        offscreenCulled={offscreenCulled}
        zoneCollapsed={zoneCollapsed}
        onDiveInCard={handleDiveInBox}
        runtime={acpRuntimeById ? (acpRuntimeById[sid] ?? getFallbackAcpRuntime(session)) : undefined}
        activeCanvasId={activeCanvasId}
        activeCanvasName={activeCanvasName}
        windowHidden={windowHidden}
        isSelected={gestures.selectedIds.has(sid)}
        isLocateHighlighted={locatedWidgetId === sid}
        focusInputNonce={
          composerFocusRequest?.sessionId === sid ? composerFocusRequest.seq : 0
        }
        isLineageHighlighted={highlightedLineageSessionIds.has(sid)}
        isLineageDimmed={
          isLineageSpotlightActive &&
          !highlightedLineageSessionIds.has(sid) &&
          !gestures.selectedIds.has(sid)
        }
        isLineageSpawning={spawningChildSessionIds.has(sid)}
        parentInfo={parentInfoBySessionId.get(sid) ?? null}
        childCount={childCountByParentId.get(sid) ?? 0}
        linkedArtifactsTotal={artifactCollapse?.totalCount ?? 0}
        linkedArtifactsVisible={artifactCollapse?.visibleCount ?? 0}
        arrivingColor={pulseTopologyEnabled ? arrivingWidgets.get(sid) : undefined}
        dragPreview={gestures.dragPreview?.ids.has(sid) ? gestures.dragPreview : null}
        resizingPreview={gestures.resizingPreview?.id === sid ? gestures.resizingPreview : null}
        cardRefCallback={registerFrameRef}
        onHoverCard={handleHoverWidget}
        onFocusParentSession={onFocusParentAcpSession}
        onFocusFamily={onFocusAcpFamily}
        onToggleArtifactsCollapse={handleToggleSessionArtifactsCollapse}
        onShiftSelectPointerDown={gestures.handleCardShiftSelectPointerDown}
        onDragStart={gestures.handleCardDragStart}
        onResizeStart={handleAcpResizeStart}
        onTogglePin={onAcpLayoutChange ? handleTogglePinAcpSession : undefined}
        pinActive={originallyPinnedIds.has(sid) || Boolean(session.pinned)}
        edgePromotedFromPinned={isEdgeAdapted && originallyPinnedIds.has(sid)}
        pinnedViewportBounds={pinnedViewportBounds}
        onOpenFocus={onOpenAcpFocus ?? NOOP_ACP_SESSION_ID}
        onRenameTitle={onRenameAcpSession}
        onMarkRead={onMarkAcpSessionRead}
        onDelete={onDeleteAcpSession ?? NOOP_ACP_SESSION_ID}
        onSendPrompt={onSendAcpPrompt ?? NOOP_ACP_SEND_PROMPT}
        onCancelTurn={onCancelAcpTurn ?? NOOP_ACP_SESSION_ID}
        onRespondPermission={onRespondAcpPermission ?? NOOP_ACP_RESPOND_PERMISSION}
        onChangeModel={onChangeAcpModel}
        onChangeThoughtLevel={onChangeAcpThoughtLevel}
        onChangePermissionMode={onChangeAcpPermissionMode}
        onToggleAutoDeliverArtifacts={onToggleAcpAutoDeliverArtifacts}
        canvasObserverEnabled={canvasObserverEnabled}
        onToggleObserverPaused={onToggleAcpObserverPaused}
        onRunQueuedPrompt={onRunAcpQueuedPrompt}
        onRemoveQueuedPrompt={onRemoveAcpQueuedPrompt ?? NOOP_ACP_REMOVE_QUEUED}
        onLoadEarlierHistory={onLoadEarlierAcpHistory}
        resolveTimelineArtifact={effectiveResolveTimelineArtifact}
        onLocateTimelineArtifact={onLocateTimelineArtifact}
      />
    );
  };

  return (
    <div
      ref={rootRef}
      className={rootClassNames}
      data-canvas-mode={effectiveMode}
      data-zoom-lod={stageZoomLod}
      data-edge-adapted={isEdgeAdapted ? 'true' : 'false'}
      data-edge-right-reserve={isEdgeAdapted ? edgeRightReservedWidth : 0}
      onPointerDown={gestures.handleRootPointerDown}
      onDoubleClick={handleRootDoubleClick}
      onLostPointerCapture={gestures.handleLostPointerCapture}
    >
      <PulseOverlayCanvas
        ref={pulseOverlayRef}
        rootRef={rootRef}
        cardFrameRefs={cardFrameRefs}
        activeCanvasId={activeCanvasId}
        bundles={bundles}
        visibleBundles={visibleBundles}
        visibleAcpSessions={visibleAcpSessions}
        acpRuntimeById={acpRuntimeById}
        lineageSpawnedAtByKey={lineageSpawnedAtByKey}
        selectedCardIds={gestures.selectedIds}
        viewport={viewportProp}
        viewportAnimating={viewportAnimating}
        viewportSize={viewportSize}
        zoomLod={stageZoomLod}
        pinnedSafeInsets={safePinnedInsets}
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
        className={stageClassNames}
        style={
          {
            transform: toCssTransform(stageTransformSource),
            '--ph-stage-scale': String(liveStageScale),
          } as React.CSSProperties
        }
        onPointerDownCapture={gestures.handleStagePointerDownCapture}
        onClickCapture={gestures.handleStageClickCapture}
      >
        {onZoneDragCommit &&
          onZoneResizeCommit &&
          onRenameZone &&
          onSetZoneColor &&
          onArrangeZone &&
          onToggleZoneCollapse &&
          onDeleteZone && (
            <CanvasZoneLayer
              zones={activeZones}
              cardsByZoneId={zoneMemberships.cardsByZoneId}
              zoomLod={stageZoomLod}
              spaceHeld={spaceHeld}
              isEdgeAdapted={isEdgeAdapted}
              liveViewportRef={liveViewportRef}
              cardFrameRefs={cardFrameRefs}
              onDragCommit={onZoneDragCommit}
              onResizeCommit={onZoneResizeCommit}
              onRenameZone={onRenameZone}
              onSetZoneColor={onSetZoneColor}
              onArrangeZone={onArrangeZone}
              onToggleCollapse={onToggleZoneCollapse}
              onDeleteZone={onDeleteZone}
              onDiveInZone={handleDiveInZone}
            />
          )}
        {stageBundles.map((b) =>
          renderWidgetCard(
            b,
            stageZoomLod,
            culledCardIds.has(b.package.manifest.id),
            zoneMemberships.collapsedCardIds.has(b.package.manifest.id),
          ),
        )}
        {stageAcpSessions.map((s) =>
          renderAcpCard(
            s,
            stageZoomLod,
            culledCardIds.has(s.sessionId),
            zoneMemberships.collapsedCardIds.has(s.sessionId),
          ),
        )}
      </div>

      <div
        className="pinned-cards-layer"
        onPointerDownCapture={gestures.handleStagePointerDownCapture}
        onClickCapture={gestures.handleStageClickCapture}
      >
        {pinnedBundles.map((b) => renderWidgetCard(b, 'detail', false))}
        {pinnedAcpSessions.map((s) => renderAcpCard(s, 'detail', false))}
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

      {visibleBundles.length === 0 && visibleAcpSessions.length === 0 && activeZones.length === 0 && (
        <div className="canvas-empty-hint">
          {t.cards.emptyCanvasHintPrefix}
          <strong>{t.cards.emptyCanvasHintStrong}</strong>
          {t.cards.emptyCanvasHintSuffix}
        </div>
      )}
    </div>
  );
});
