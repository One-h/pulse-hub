import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  agentHelpers,
  useAcpLineageEffects,
  useAcpRuntimeStore,
  useAcpStatusVersion,
  type AcpCardRuntimeContext,
  type AcpComposerFocusRequest,
  type AcpSessionRuntimeState,
  type ResolvedTimelineArtifact,
  type ResolveTimelineArtifactFn,
  type RunQueuedPromptOptions,
  type TimelineArtifactRef,
} from '@features/agent';
import {
  artifactHelpers,
  type ArtifactFrameExtensionData,
  type ArtifactInlineCommentSubmitHandler,
  type ArtifactSourceUiState,
  type GraphForkRequestPayload,
  type ParentCardResolution,
} from '@features/artifacts';
import {
  CanvasStage,
  canvasGeometry,
  isCanvasPanTarget,
  resolveCardDescriptors,
  type CanvasStageHandle,
  type FocusSelectRequest,
  type PulseSignal,
  type ViewportState,
} from '@features/canvas';
import { useEdgeAdaptedCanvas } from '@features/desktop';
import {
  NOTIFICATION_FRAME_EXTENSION_ID,
  type MonitorFeedbackPillState,
  type NotificationFrameExtensionData,
} from '@features/notifications';
import {
  usePulseFeedStore,
  widgetHelpers,
  type ActionAdoptSignal,
  type ActionExecutionOutcome,
  type PulseFeedItem,
  type TargetWidgetContext,
  type useCardAiActions,
  type WidgetCardFrame,
  type WidgetCardRuntimeContext,
} from '@features/widgets';

type CardAiRunState = ReturnType<typeof useCardAiActions>['runsByWidget'][string];
type WidgetAlertHighlight = NonNullable<React.ComponentProps<typeof WidgetCardFrame>['alertHighlight']>;

type PulseFeedEntry = NonNullable<React.ComponentProps<typeof CanvasStage>['pulseEvents']>[number];
type ZoneCardGeometry = Parameters<
  NonNullable<React.ComponentProps<typeof CanvasStage>['onZoneDragCommit']>
>[1][number];
import {
  WIDGET_ACTION_BAR_HEIGHT,
  WIDGET_FRAME_BORDER_PX,
  WIDGET_HEADER_HEIGHT,
  type AcpPermissionDecision,
  type AcpPermissionMode,
  type AcpPromptAttachment,
  type AcpSessionCardRecord,
  type ActionSpec,
  type CanvasInfo,
  type CanvasLayoutItem,
  type CanvasZone,
  type CanvasZoneColor,
  type EdgeDirection,
  type RenderedBox,
  type WidgetBundle,
} from '@contracts';
import { useI18n } from '@shared/i18n';
import type { DesignTokens } from '@shared/theme/tokens';
import { registerWorkspaceCardKinds } from './registerWorkspaceCardKinds';
import { registerWorkspaceExtensions } from './registerWorkspaceExtensions';

registerWorkspaceCardKinds();
registerWorkspaceExtensions();

export { isCanvasPanTarget };
export type { PulseFeedItem, PulseSignal, WidgetAlertHighlight };

const EMPTY_ACP_SESSIONS: AcpSessionCardRecord[] = [];
const EMPTY_CANVASES: CanvasInfo[] = [];
const EMPTY_ZONES: CanvasZone[] = [];

export interface HybridCanvasProps {
  activeCanvasId: string;
  activeCanvasName?: string;
  canvases?: readonly CanvasInfo[];
  activeEdge?: EdgeDirection | null;
  edgeAutoAdapt?: boolean;
  acpDrawerOpen?: boolean;
  bundles: WidgetBundle[];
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
  onFeedZoneToAgent?: (
    zoneId: string,
    anchorRect: { left: number; top: number; right: number; bottom: number },
  ) => void | Promise<void>;
  onFeedZoneDragStart?: (zoneId: string, e: React.DragEvent<HTMLButtonElement>) => void;
  onToggleZoneCollapse?: (zoneId: string) => void | Promise<void>;
  onDeleteZone?: (zoneId: string) => void | Promise<void>;
  onDiveInZone?: (box: RenderedBox) => void;
  onLayoutChange: (item: CanvasLayoutItem, options?: { persist?: boolean }) => void;
  onBatchLayoutChange?: (items: CanvasLayoutItem[], options?: { persist?: boolean }) => void;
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
  onAcpLayoutChange?: (item: CanvasLayoutItem, options?: { persist?: boolean }) => void;
  onAcpBatchLayoutChange?: (items: CanvasLayoutItem[], options?: { persist?: boolean }) => void;
  onOpenAcpFocus?: (sessionId: string) => void;
  onRenameAcpSession?: (sessionId: string, nextTitle: string) => void | Promise<void>;
  onMarkAcpSessionRead?: (sessionId: string) => void;
  onOpenArtifactFocus?: (widgetId: string) => void;
  onRequestGraphFork?: (payload: GraphForkRequestPayload) => void;
  onSubmitInlineComment?: ArtifactInlineCommentSubmitHandler;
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
  onGatherSessionArtifacts?: (sessionId: string) => void;
  focusSelectRequest?: FocusSelectRequest | null;
  composerFocusRequest?: AcpComposerFocusRequest | null;
  onDeleteAcpSession?: (sessionId: string) => void | Promise<void>;
  onSendAcpPrompt?: (
    sessionId: string,
    text: string,
    attachments?: AcpPromptAttachment[],
    wireText?: string,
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
  configs,
  secretKeySet,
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
  onFeedZoneToAgent,
  onFeedZoneDragStart,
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
  onSubmitInlineComment,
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
  onGatherSessionArtifacts,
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
  const { resolvedLocale } = useI18n();
  const pulseFeedStore = usePulseFeedStore();
  const acpRuntimeStore = useAcpRuntimeStore();
  useAcpStatusVersion(!acpRuntimeById);

  const stageRef = useRef<CanvasStageHandle | null>(null);
  const [hoveredCardId, setHoveredCardId] = useState<string | null>(null);
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(() => new Set());

  useEffect(() => {
    setHoveredCardId(null);
  }, [activeCanvasId]);

  const [viewportSize, setViewportSize] = useState<{ width: number; height: number }>(() =>
    typeof window !== 'undefined'
      ? { width: window.innerWidth, height: window.innerHeight }
      : { width: 1280, height: 800 },
  );

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onResize = () => {
      setViewportSize({ width: window.innerWidth, height: window.innerHeight });
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const rawVisibleBundles = useMemo(
    () =>
      bundles.filter(
        (b): b is WidgetBundle & { layout: CanvasLayoutItem } =>
          !artifactHelpers.isArchivedArtifact(b) && canvasGeometry.isLayoutVisibleOnCanvas(b.layout, activeCanvasId),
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

  const onViewportChangeRef = useRef(onViewportChange);
  onViewportChangeRef.current = onViewportChange;
  const onEdgeAdaptViewportSyncRef = useRef(onEdgeAdaptViewportSync);
  onEdgeAdaptViewportSyncRef.current = onEdgeAdaptViewportSync;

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

  const visibleAcpIdSet = useMemo(
    () => new Set(visibleAcpSessions.map((s) => s.sessionId)),
    [visibleAcpSessions],
  );

  const visibleAcpIdSetRef = useRef(visibleAcpIdSet);
  visibleAcpIdSetRef.current = visibleAcpIdSet;
  const viewportPropRef = useRef(viewportProp);
  viewportPropRef.current = viewportProp;
  const viewportSizeRef = useRef(viewportSize);
  viewportSizeRef.current = viewportSize;

  const knownCardIds = useMemo(() => {
    const ids = new Set<string>();
    for (const bundle of bundles) {
      ids.add(bundle.package.manifest.id);
    }
    for (const session of acpSessions) {
      ids.add(session.sessionId);
    }
    return ids;
  }, [acpSessions, bundles]);

  const handleSelectedIdsChange = useCallback(
    (nextIds: ReadonlySet<string>) => {
      setSelectedIds(nextIds);
      onSelectedIdsChange?.(nextIds);
    },
    [onSelectedIdsChange],
  );

  const handleCombinedLayoutChange = useCallback(
    (item: CanvasLayoutItem, options?: { persist?: boolean }) => {
      if (visibleAcpIdSetRef.current.has(item.widgetId)) {
        onAcpLayoutChange?.(item, options);
      } else {
        onLayoutChange(item, options);
      }
    },
    [onAcpLayoutChange, onLayoutChange],
  );

  const handleCombinedBatchLayoutChange = useCallback(
    (items: CanvasLayoutItem[], options?: { persist?: boolean }) => {
      const acpItems: CanvasLayoutItem[] = [];
      const widgetItems: CanvasLayoutItem[] = [];
      for (const item of items) {
        if (visibleAcpIdSetRef.current.has(item.widgetId)) {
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
    [onAcpBatchLayoutChange, onAcpLayoutChange, onBatchLayoutChange, onLayoutChange],
  );

  const collapsedZones = useMemo(
    () => zones.filter((z) => z.collapsed && (z.canvasId || 'default') === activeCanvasId),
    [activeCanvasId, zones],
  );

  const visibleAcpSessionsForLineage = useMemo(() => {
    if (collapsedZones.length === 0) return visibleAcpSessions;
    return visibleAcpSessions.filter((s) => {
      if (s.pinned) return true;
      const box = { x: s.x, y: s.y, width: s.w, height: Math.max(140, s.h) };
      return !collapsedZones.some((z) => canvasGeometry.isCardCenterInZone(box, z));
    });
  }, [collapsedZones, visibleAcpSessions]);

  const visibleBundlesForLineage = useMemo(() => {
    if (collapsedZones.length === 0) return visibleBundles;
    return visibleBundles.filter((b) => {
      if (b.layout.pinned) return true;
      const box = {
        x: b.layout.x,
        y: b.layout.y,
        width: b.layout.w,
        height: b.layout.h,
      };
      return !collapsedZones.some((z) => canvasGeometry.isCardCenterInZone(box, z));
    });
  }, [collapsedZones, visibleBundles]);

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
    visibleAcpSessions: visibleAcpSessionsForLineage,
    visibleBundles: visibleBundlesForLineage,
    canvases,
    resolvedLocale,
    hoveredCardId,
    selectedIds,
    windowHidden,
  });

  const acpLineageGraphRef = useRef(acpLineageGraph);
  acpLineageGraphRef.current = acpLineageGraph;

  const handleHoverCard = useCallback((cardId: string | null, leftId?: string) => {
    setHoveredCardId((prev) => {
      if (cardId === null) {
        if (leftId && prev !== leftId) return prev;
        return null;
      }
      if (!acpLineageGraphRef.current.familyMembersBySessionId.has(cardId)) {
        return prev === null ? prev : null;
      }
      return cardId;
    });
  }, []);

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

  const handleTogglePinCard = useCallback(
    (cardId: string) => {
      const stage = stageRef.current;
      const effectiveViewport = isEdgeAdaptedRef.current
        ? { offsetX: 0, offsetY: 0, scale: 1 }
        : (stage?.getViewportSnapshot() ??
          viewportPropRef.current ?? { offsetX: 0, offsetY: 0, scale: 1 });
      const currentViewportSize = stage?.getViewportSize() ?? viewportSizeRef.current;
      const currentSafeInsets = stage?.getPinnedSafeInsets() ?? canvasGeometry.PINNED_SAFE_INSETS;

      if (visibleAcpIdSetRef.current.has(cardId)) {
        const target = rawVisibleAcpSessionsRef.current.find((s) => s.sessionId === cardId);
        if (!target) return;
        const targetPinned = !target.pinned;
        const outerSize = stage
          ? stage.resolveCardOuterSize(
              cardId,
              target.w,
              target.h,
              WIDGET_HEADER_HEIGHT + WIDGET_FRAME_BORDER_PX,
            )
          : {
              w: target.w + WIDGET_FRAME_BORDER_PX,
              h: target.h + WIDGET_HEADER_HEIGHT + WIDGET_FRAME_BORDER_PX,
            };
        const converted = canvasGeometry.toggleLayoutPinned(
          agentHelpers.acpRecordToCanvasLayoutItem(target),
          effectiveViewport,
          targetPinned,
          currentViewportSize,
          outerSize,
          currentSafeInsets,
        );
        const nextLayout: CanvasLayoutItem = targetPinned
          ? { ...converted, zIndex: Math.max(converted.zIndex ?? 0, computeMaxPinnedZIndex() + 1) }
          : converted;
        onAcpLayoutChange?.(nextLayout, { persist: true });
        return;
      }

      const target = rawVisibleBundlesRef.current.find((b) => b.package.manifest.id === cardId);
      if (!target) return;
      const targetPinned = !target.layout.pinned;
      const hasActions = widgetHelpers.getVisibleBarActions(target.package.manifest).length > 0;
      const extraChromeH =
        WIDGET_HEADER_HEIGHT +
        (hasActions ? WIDGET_ACTION_BAR_HEIGHT : 0) +
        (target.package.manifest.artifact ? artifactHelpers.ARTIFACT_SOURCE_BAR_HEIGHT : 0) +
        WIDGET_FRAME_BORDER_PX;
      const outerSize = stage
        ? stage.resolveCardOuterSize(cardId, target.layout.w, target.layout.h, extraChromeH)
        : { w: target.layout.w + WIDGET_FRAME_BORDER_PX, h: target.layout.h + extraChromeH };
      const converted = canvasGeometry.toggleLayoutPinned(
        target.layout,
        effectiveViewport,
        targetPinned,
        currentViewportSize,
        outerSize,
        currentSafeInsets,
      );
      const nextLayout: CanvasLayoutItem = targetPinned
        ? { ...converted, zIndex: Math.max(converted.zIndex ?? 0, computeMaxPinnedZIndex() + 1) }
        : converted;
      onLayoutChange(nextLayout, { persist: true });
    },
    [computeMaxPinnedZIndex, onAcpLayoutChange, onLayoutChange],
  );

  const artifactCollapseBySessionId = useMemo(
    () => artifactHelpers.deriveSessionArtifactsCollapseMap(bundles, visibleAcpSessions, activeCanvasId),
    [activeCanvasId, bundles, visibleAcpSessions],
  );

  const handleToggleSessionArtifactsCollapse = useCallback(
    (sessionId: string) => {
      const patch = artifactHelpers.buildSessionArtifactsVisibilityPatch(
        bundlesRef.current,
        sessionId,
        activeCanvasIdRef.current,
      );
      if (patch.items.length === 0) return;
      if (!patch.targetVisible) {
        stageRef.current?.deselectIds(patch.affectedWidgetIds);
      }
      if (onBatchLayoutChange) {
        onBatchLayoutChange(patch.items, { persist: true });
      } else {
        for (const item of patch.items) {
          onLayoutChange(item, { persist: true });
        }
      }
    },
    [onBatchLayoutChange, onLayoutChange],
  );

  const effectiveResolveTimelineArtifact = useMemo<ResolveTimelineArtifactFn | undefined>(() => {
    if (resolveTimelineArtifact) return resolveTimelineArtifact;
    if (!onLocateTimelineArtifact) return undefined;
    return (ref: TimelineArtifactRef) =>
      agentHelpers.resolveTimelineArtifact(ref, {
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

  const statesRef = useRef(states);
  statesRef.current = states;
  const runtimeSnapshotRef = useRef(acpRuntimeById ?? acpRuntimeStore?.getSnapshot());
  runtimeSnapshotRef.current = acpRuntimeById ?? acpRuntimeStore?.getSnapshot();
  const cardDescriptorCacheRef = useRef<{
    ctxKey: string;
    deps: readonly unknown[];
    byItem: WeakMap<object, ReturnType<typeof resolveCardDescriptors>[number]>;
  } | null>(null);

  const cards = useMemo(() => {
    const contextDeps = [
      activeCanvasId,
      aiRunsByWidget,
      composerFocusRequest?.sessionId,
      highlightedLineageSessionIds,
      highlightedWidgets,
      locatedWidgetId,
      originallyPinnedIds,
      resolvedLocale,
    ] as const;
    const prevCache = cardDescriptorCacheRef.current;
    const contextMatches =
      prevCache !== null &&
      prevCache.deps.length === contextDeps.length &&
      prevCache.deps.every((val, idx) => Object.is(val, contextDeps[idx]));
    const byItem = contextMatches ? prevCache.byItem : new WeakMap();
    if (!contextMatches) {
      cardDescriptorCacheRef.current = { ctxKey: activeCanvasId, deps: contextDeps, byItem };
    }

    const items: (WidgetBundle | AcpSessionCardRecord)[] = [...visibleBundles, ...visibleAcpSessions];
    const missing: (WidgetBundle | AcpSessionCardRecord)[] = [];
    for (const item of items) {
      if (!byItem.has(item)) {
        missing.push(item);
      }
    }
    if (missing.length > 0) {
      const resolved = resolveCardDescriptors(missing, {
        canvasId: activeCanvasId,
        locale: resolvedLocale,
        locatedCardId: locatedWidgetId,
        highlightedIds: highlightedWidgets,
        getRuntimeById: () => runtimeSnapshotRef.current,
        getStatesById: () => statesRef.current,
        originallyPinnedIds,
        extras: {
          aiRunsByWidget,
          highlightedLineageSessionIds,
          composerFocusSessionId: composerFocusRequest?.sessionId ?? null,
        },
      });
      const resolvedByRaw = new Map<object, (typeof resolved)[number]>();
      for (const desc of resolved) {
        if (desc.raw && typeof desc.raw === 'object') {
          resolvedByRaw.set(desc.raw as object, desc);
        }
      }
      for (const item of missing) {
        const desc = resolvedByRaw.get(item);
        if (desc) {
          byItem.set(item, desc);
        }
      }
    }
    const out: ReturnType<typeof resolveCardDescriptors> = [];
    for (const item of items) {
      const desc = byItem.get(item);
      if (desc) out.push(desc);
    }
    return out;
  }, [
    activeCanvasId,
    aiRunsByWidget,
    composerFocusRequest?.sessionId,
    highlightedLineageSessionIds,
    highlightedWidgets,
    locatedWidgetId,
    originallyPinnedIds,
    resolvedLocale,
    visibleAcpSessions,
    visibleBundles,
  ]);

  const adaptedPulseEvents = useMemo<readonly PulseFeedEntry[] | undefined>(() => {
    if (!pulseEvents) return undefined;
    return pulseEvents.map((item) => ({
      seq: item.seq,
      event: item.event,
    }));
  }, [pulseEvents]);

  const extensionData = useMemo(
    () => ({
      [artifactHelpers.ARTIFACT_FRAME_EXTENSION_ID]: {
        sourceInfoByWidgetId: artifactSourceInfoByWidgetId,
        liveBusyWidgetId: artifactLiveBusyWidgetId,
        livePulseByWidget: artifactLivePulseByWidget,
        sourceStateByWidget: artifactSourceStateByWidget,
        onFocusSourceSession: onFocusParentAcpSession,
        onOpenArtifactFocus,
        onRequestGraphFork,
        onSubmitInlineComment,
        onOpenWidgetConfig: onOpenConfig,
        onRequestActivateArtifactLive,
        onPauseArtifactLive,
        onRefreshArtifactLive,
        onPromoteArtifact,
        onArchiveArtifact,
        onReloadArtifactSource,
        onRevealArtifactSourceFile,
        onExportArtifactFile,
      } satisfies ArtifactFrameExtensionData,
      [NOTIFICATION_FRAME_EXTENSION_ID]: {
        monitorFeedbackPillByWidgetId,
        busyWidgetId: artifactLiveBusyWidgetId,
        onToggleArtifactFeedback,
        onLocateFeedbackSession,
      } satisfies NotificationFrameExtensionData,
    }),
    [
      artifactLiveBusyWidgetId,
      artifactLivePulseByWidget,
      artifactSourceInfoByWidgetId,
      artifactSourceStateByWidget,
      monitorFeedbackPillByWidgetId,
      onArchiveArtifact,
      onExportArtifactFile,
      onFocusParentAcpSession,
      onLocateFeedbackSession,
      onOpenArtifactFocus,
      onOpenConfig,
      onPauseArtifactLive,
      onPromoteArtifact,
      onRefreshArtifactLive,
      onReloadArtifactSource,
      onRequestActivateArtifactLive,
      onRequestGraphFork,
      onSubmitInlineComment,
      onRevealArtifactSourceFile,
      onToggleArtifactFeedback,
    ],
  );

  const cardContext = useMemo<WidgetCardRuntimeContext & AcpCardRuntimeContext>(
    () => ({
      states,
      configs,
      secretKeySet,
      tokens,
      windowHidden,
      lowPower,
      highlightedWidgets,
      runningActionKey,
      lastActionOutcome,
      aiRunsByWidget,
      lastAdoptedAiAction,
      originallyPinnedIds,
      isEdgeAdapted,
      highlightedLineageSessionIds,
      isLineageSpotlightActive,
      spawningChildSessionIds,
      extensionData,
      onCancelAiAction,
      onCopyAiResult,
      onAdoptAiResult,
      onDismissAiResult,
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
      activeCanvasName,
      acpRuntimeById,
      composerFocusRequest,
      parentInfoBySessionId,
      childCountByParentId,
      artifactCollapseBySessionId,
      canTogglePin: Boolean(onAcpLayoutChange),
      onFocusParentSession: onFocusParentAcpSession,
      onFocusFamily: onFocusAcpFamily,
      onToggleArtifactsCollapse: handleToggleSessionArtifactsCollapse,
      onGatherLinkedArtifacts: onGatherSessionArtifacts,
      onOpenFocus: onOpenAcpFocus,
      onRenameTitle: onRenameAcpSession,
      onMarkRead: onMarkAcpSessionRead,
      onDelete: onDeleteAcpSession,
      onSendPrompt: onSendAcpPrompt,
      onCancelTurn: onCancelAcpTurn,
      onRespondPermission: onRespondAcpPermission,
      onChangeModel: onChangeAcpModel,
      onChangeThoughtLevel: onChangeAcpThoughtLevel,
      onChangePermissionMode: onChangeAcpPermissionMode,
      onToggleAutoDeliverArtifacts: onToggleAcpAutoDeliverArtifacts,
      canvasObserverEnabled,
      onToggleObserverPaused: onToggleAcpObserverPaused,
      onRunQueuedPrompt: onRunAcpQueuedPrompt,
      onRemoveQueuedPrompt: onRemoveAcpQueuedPrompt,
      onLoadEarlierHistory: onLoadEarlierAcpHistory,
      resolveTimelineArtifact: effectiveResolveTimelineArtifact,
      onLocateTimelineArtifact,
    }),
    [
      acpRuntimeById,
      activeCanvasName,
      aiRunsByWidget,
      artifactCollapseBySessionId,
      canvasObserverEnabled,
      childCountByParentId,
      composerFocusRequest,
      configs,
      effectiveResolveTimelineArtifact,
      extensionData,
      handleToggleSessionArtifactsCollapse,
      highlightedLineageSessionIds,
      highlightedWidgets,
      isEdgeAdapted,
      isLineageSpotlightActive,
      lastActionOutcome,
      lastAdoptedAiAction,
      lowPower,
      onAcpLayoutChange,
      onAdoptAiResult,
      onCancelAcpTurn,
      onCancelAiAction,
      onChangeAcpModel,
      onChangeAcpPermissionMode,
      onChangeAcpThoughtLevel,
      onCopyAiResult,
      onDeleteAcpSession,
      onDeleteWidget,
      onDismissAiResult,
      onDismissWidgetHighlight,
      onExportWidget,
      onFocusAcpFamily,
      onFocusParentAcpSession,
      onGatherSessionArtifacts,
      onLoadEarlierAcpHistory,
      onLocateTimelineArtifact,
      onMarkAcpSessionRead,
      onOpenAcpFocus,
      onOpenConfig,
      onOpenWidgetNotifications,
      onRemoveAcpQueuedPrompt,
      onRemoveFromCanvas,
      onRenameAcpSession,
      onRequestUnhide,
      onRespondAcpPermission,
      onRunAcpQueuedPrompt,
      onSandboxStateUpdate,
      onSendAcpPrompt,
      onToggleAcpAutoDeliverArtifacts,
      onToggleAcpObserverPaused,
      onTriggerAction,
      onTriggerActionById,
      onUpdateWidgetState,
      originallyPinnedIds,
      parentInfoBySessionId,
      runningActionKey,
      secretKeySet,
      spawningChildSessionIds,
      states,
      tokens,
      windowHidden,
    ],
  );

  const overlayContext = useMemo(
    () => ({
      acpLineageGraph,
      lineageSpawnedAtByKey,
      acpSessions: visibleAcpSessions,
      acpRuntimeById,
      acpRuntimeStore,
    }),
    [acpLineageGraph, acpRuntimeById, acpRuntimeStore, lineageSpawnedAtByKey, visibleAcpSessions],
  );

  return (
    <CanvasStage
      ref={stageRef}
      activeCanvasId={activeCanvasId}
      activeEdge={activeEdge}
      isEdgeAdapted={isEdgeAdapted}
      edgeRightReservedWidth={edgeRightReservedWidth}
      cards={cards}
      knownCardIds={knownCardIds}
      zones={zones}
      tokens={tokens}
      viewport={viewportProp}
      viewportAnimating={viewportAnimatingProp}
      marqueeMode={marqueeMode}
      spaceHeld={spaceHeld}
      windowHidden={windowHidden}
      pulseSignal={pulseSignal}
      pulseEvents={adaptedPulseEvents}
      pulseFeedStore={pulseFeedStore}
      pulseTopologyEnabled={pulseTopologyEnabled}
      locatedCardId={locatedWidgetId}
      hoveredCardId={hoveredCardId}
      focusSelectRequest={focusSelectRequest}
      overlayContext={overlayContext}
      cardContext={cardContext as unknown as Record<string, unknown>}
      onHoverCard={handleHoverCard}
      onViewportChange={onViewportChange}
      onFastPathViewport={onFastPathViewport}
      onCommitFastPathViewport={onCommitFastPathViewport}
      onDiveInBox={onDiveInBox}
      onChangeMarqueeMode={onChangeMarqueeMode}
      onSpaceHeldChange={onSpaceHeldChange}
      onSelectionCountChange={onSelectionCountChange}
      onSelectedIdsChange={handleSelectedIdsChange}
      onZoneDragCommit={onZoneDragCommit}
      onZoneResizeCommit={onZoneResizeCommit}
      onRenameZone={onRenameZone}
      onSetZoneColor={onSetZoneColor}
      onArrangeZone={onArrangeZone}
      onFeedZoneToAgent={onFeedZoneToAgent}
      onFeedZoneDragStart={onFeedZoneDragStart}
      onToggleZoneCollapse={onToggleZoneCollapse}
      onDeleteZone={onDeleteZone}
      onDiveInZone={onDiveInZone}
      onLayoutChange={handleCombinedLayoutChange}
      onBatchLayoutChange={handleCombinedBatchLayoutChange}
      onTogglePin={handleTogglePinCard}
    />
  );
});
