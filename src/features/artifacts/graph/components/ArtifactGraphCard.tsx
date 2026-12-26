import React, { useEffect, useMemo, useRef, useState } from 'react';
import { copyTextToClipboard } from '@shared/lib/clipboard';
import { isSafeArtifactUrl } from '../../model/artifactDeliverables';
import {
  clampGraphScrollViewport,
  clampGraphZoom,
  computeGraphCausalChain,
  computeGraphFitTransform,
  computeGraphLayout,
  computeGraphReadableScrollTransform,
  DEFAULT_GRAPH_BRANCH_ID,
  estimateEdgeLabelPillWidth,
  extractGraphSnapshotFromState,
  findLatestGraphFocusNode,
  formatCompactFileRef,
  formatGraphStepCaption,
  GRAPH_MAX_ZOOM,
  GRAPH_MIN_ZOOM,
  GRAPH_READABLE_MIN_SCALE,
  GRAPH_READABLE_SCROLL_MIN_NODES,
  projectGraphAtStep,
  resolveGraphLayoutDirection,
  shouldDefaultToReadableGraphMode,
  zoomGraphViewportAt,
  type GraphForkRequestPayload,
  type GraphLayoutDirectionPreference,
  type GraphViewMode,
  type GraphViewModePreference,
  type GraphViewportTransform,
} from '../model/artifactGraph';
import type { GraphVideoSpeed } from '../../video-export/model/graphVideoExport';
import type { GraphNodeStatus, RichBlock, WidgetPermissions } from '@contracts';
import { useGraphLiveMotion } from '../hooks/useGraphLiveMotion';
import { useGraphStageGestures } from '../hooks/useGraphStageGestures';
import { useGraphVideoExport } from '../../video-export/hooks/useGraphVideoExport';
import { useI18n } from '@shared/i18n';
import {
  SchemaBlockList,
  widgetSchemaHelpers,
} from '@features/widgets';
import {
  ArtifactInlineCommentPopover,
  type AnchorViewportRect,
} from '../../inline-comment/components/ArtifactInlineCommentPopover';
import {
  buildGraphNodeInlineAnchor,
  type ArtifactInlineAnchor,
  type ArtifactInlineCommentSubmitHandler,
} from '../../inline-comment/model/artifactInlineComment';
import type { ParentCardResolution } from '../../model/sessionPort';

type SchemaCompactOverflowLabels = NonNullable<
  React.ComponentProps<typeof SchemaBlockList>['compactOverflowLabels']
>;
import './artifact-graph.css';
import './artifact-graph-rich-nodes.css';
import './vertical-scroll-reading.css';

export interface ArtifactGraphCardProps {
  widgetId: string;
  artifactId: string;
  artifactVersion?: number;
  title: string;
  sourceSessionId?: string | null;
  sourceInfo?: ParentCardResolution | null;
  allowAiRead?: boolean;
  widgetState: Record<string, unknown>;
  permissions?: WidgetPermissions;
  mode: 'card' | 'focus';
  windowHidden?: boolean;
  isCardSelected?: boolean;
  isCanvasZoomPassThrough?: boolean;
  onActivateCard?: () => void;
  onRequestFork?: (payload: GraphForkRequestPayload) => void;
  onSubmitInlineComment?: ArtifactInlineCommentSubmitHandler;
  onOpenSettings?: () => void;
  onOpenFocus?: () => void;
}

const STATUS_ICONS: Record<GraphNodeStatus, string> = {
  exploring: '◌',
  active: '●',
  verified: '✓',
  rejected: '✕',
  blocked: '!',
  decided: '★',
};

const PLAYBACK_INTERVAL_MS: Record<GraphVideoSpeed, number> = {
  1: 900,
  1.5: 600,
  2: 450,
};

function nextPlaybackSpeed(current: GraphVideoSpeed): GraphVideoSpeed {
  if (current === 1) return 1.5;
  if (current === 1.5) return 2;
  return 1;
}

const ZOOM_STEP_FACTOR = 1.22;

function isInteractiveStageTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  return Boolean(
    target.closest(
      'button, a, input, select, .artifact-graph-node, .artifact-graph-detail-panel, .artifact-graph-floating-pill, .artifact-graph-zoom-controls, .artifact-graph-scrollbar',
    ),
  );
}

interface StagePanDragState {
  pointerId: number;
  startX: number;
  startY: number;
  originX: number;
  originY: number;
  originScale: number;
  moved: boolean;
}

export const ArtifactGraphCard: React.FC<ArtifactGraphCardProps> = ({
  widgetId,
  artifactId,
  artifactVersion = 1,
  title,
  sourceSessionId = null,
  sourceInfo = null,
  allowAiRead = true,
  widgetState,
  permissions,
  mode,
  windowHidden = false,
  isCardSelected = false,
  isCanvasZoomPassThrough = false,
  onActivateCard,
  onRequestFork,
  onSubmitInlineComment,
  onOpenSettings,
  onOpenFocus,
}) => {
  const { resolvedLocale, t } = useI18n();
  const g = t.artifactGraph;
  const compact = mode === 'card';
  const compactOverflowLabels = useMemo<SchemaCompactOverflowLabels>(
    () => ({
      moreRows: g.nodeMoreRowsHint,
      moreEntries: g.nodeMoreEntriesHint,
    }),
    [g.nodeMoreRowsHint, g.nodeMoreEntriesHint],
  );

  const snapshot = useMemo(
    () => extractGraphSnapshotFromState(widgetState, artifactId),
    [widgetState, artifactId],
  );

  const snapshotActiveBranch = snapshot?.activeBranchId ?? DEFAULT_GRAPH_BRANCH_ID;
  const [selectedBranchId, setSelectedBranchId] = useState<string>(snapshotActiveBranch);
  const prevSnapshotActiveBranchRef = useRef<string>(snapshotActiveBranch);

  // Follow external branch switches (e.g., right after Fork creates a new branch)
  useEffect(() => {
    if (snapshotActiveBranch !== prevSnapshotActiveBranchRef.current) {
      prevSnapshotActiveBranchRef.current = snapshotActiveBranch;
      setSelectedBranchId(snapshotActiveBranch);
      setReplaySeq(null);
      setIsPlaying(false);
      setSelectedNodeId(null);
      setHoveredNodeId(null);
    }
  }, [snapshotActiveBranch]);

  const branches = snapshot?.branches ?? [];
  const effectiveBranchId = useMemo(() => {
    if (branches.some((b) => b.branchId === selectedBranchId)) {
      return selectedBranchId;
    }
    return branches[0]?.branchId ?? DEFAULT_GRAPH_BRANCH_ID;
  }, [branches, selectedBranchId]);

  const activeBranchMeta = useMemo(
    () => branches.find((b) => b.branchId === effectiveBranchId) ?? null,
    [branches, effectiveBranchId],
  );

  // `replaySeq === null` means pinned to the live latest step of the active branch.
  const [replaySeq, setReplaySeq] = useState<number | null>(null);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [playbackSpeed, setPlaybackSpeed] = useState<GraphVideoSpeed>(1);
  const [hideRejected, setHideRejected] = useState<boolean>(false);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);
  const [copiedRef, setCopiedRef] = useState<boolean>(false);
  const [copiedNodeFileId, setCopiedNodeFileId] = useState<string | null>(null);
  const [replayExpanded, setReplayExpanded] = useState<boolean>(mode === 'focus');
  const [directionPref, setDirectionPref] = useState<GraphLayoutDirectionPreference>('auto');
  const [commentPopover, setCommentPopover] = useState<{
    anchor: ArtifactInlineAnchor;
    rect: AnchorViewportRect;
  } | null>(null);

  const copiedTimerRef = useRef<number | null>(null);
  const nodeCopiedTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current);
      if (nodeCopiedTimerRef.current !== null) window.clearTimeout(nodeCopiedTimerRef.current);
    };
  }, []);

  // Live single-shot CSS pulse tracking (0 FPS when idle)
  const latestBranchProjection = useMemo(() => {
    if (!snapshot) return null;
    return projectGraphAtStep(snapshot, effectiveBranchId, null);
  }, [snapshot, effectiveBranchId]);

  const totalSteps = latestBranchProjection?.totalSteps ?? 0;
  const currentStep =
    replaySeq === null ? totalSteps : Math.max(0, Math.min(totalSteps, replaySeq));
  const isHistorical = totalSteps > 0 && currentStep < totalSteps;

  const projection = useMemo(() => {
    if (!snapshot) return null;
    if (replaySeq === null) return latestBranchProjection;
    return projectGraphAtStep(snapshot, effectiveBranchId, currentStep);
  }, [snapshot, effectiveBranchId, replaySeq, currentStep, latestBranchProjection]);

  // Step-to-step motion metadata & strict power/a11y gating (zero rAF, 0 FPS when idle)
  const { motionMeta, motionEpoch, motionDisabled, motionActive } = useGraphLiveMotion(
    projection,
    windowHidden,
  );

  // Stop playback automatically when window is hidden or totalSteps <= 1
  useEffect(() => {
    if (windowHidden || totalSteps <= 1) {
      setIsPlaying(false);
    }
  }, [windowHidden, totalSteps]);

  // Deterministic step-interval timer ONLY while actively playing (zero rAF, 0 FPS when paused)
  useEffect(() => {
    if (!isPlaying || windowHidden || totalSteps <= 1) return;
    const timer = window.setInterval(() => {
      setReplaySeq((prev) => {
        const cur = prev === null ? totalSteps : prev;
        if (cur >= totalSteps) {
          setIsPlaying(false);
          return null;
        }
        const next = cur + 1;
        if (next >= totalSteps) {
          setIsPlaying(false);
          return null;
        }
        return next;
      });
    }, PLAYBACK_INTERVAL_MS[playbackSpeed]);
    return () => window.clearInterval(timer);
  }, [isPlaying, windowHidden, totalSteps, playbackSpeed]);

  // Measure graph stage viewport via ResizeObserver for responsive Auto-Fit
  const stageWrapRef = useRef<HTMLDivElement | null>(null);
  const [stageSize, setStageSize] = useState<{ width: number; height: number }>({
    width: 0,
    height: 0,
  });

  useEffect(() => {
    const el = stageWrapRef.current;
    if (!el) return;

    const measure = () => {
      const rect = el.getBoundingClientRect();
      const nextW = Math.round(el.clientWidth || rect.width);
      const nextH = Math.round(el.clientHeight || rect.height);
      if (nextW > 0 && nextH > 0) {
        setStageSize((prev) =>
          prev.width === nextW && prev.height === nextH ? prev : { width: nextW, height: nextH },
        );
      }
    };

    measure();
    if (typeof ResizeObserver === 'function') {
      const observer = new ResizeObserver(measure);
      observer.observe(el);
      return () => observer.disconnect();
    }
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, []);

  // View mode state (`auto` resolves to `readable` for dense/large graphs or `fit` for compact graphs)
  const [viewModePref, setViewModePref] = useState<GraphViewModePreference>('auto');
  const [readableFocusTarget, setReadableFocusTarget] = useState<'top' | 'latest'>('top');
  const [readableScrollOffset, setReadableScrollOffset] = useState<{ x: number; y: number } | null>(
    null,
  );
  const [manualTransform, setManualTransform] = useState<GraphViewportTransform>({
    scale: 1,
    x: 0,
    y: 0,
  });
  const [isPanning, setIsPanning] = useState<boolean>(false);
  const [isGesturing, setIsGesturing] = useState<boolean>(false);
  const panDragRef = useRef<StagePanDragState | null>(null);

  useEffect(() => {
    setIsGesturing(false);
    setViewModePref('auto');
    setReadableFocusTarget('top');
    setReadableScrollOffset(null);
    setReplayExpanded(mode === 'focus');
    setHoveredNodeId(null);
  }, [mode]);

  const stagePadPx = compact ? 14 : 24;

  const autoFitDirection = useMemo(
    () =>
      resolveGraphLayoutDirection(projection, {
        hideRejected,
        compact,
        defaultGroupTitle: g.defaultGroupTitle,
        containerWidth: stageSize.width,
        containerHeight: stageSize.height,
        preference: directionPref,
      }),
    [
      projection,
      hideRejected,
      compact,
      g.defaultGroupTitle,
      stageSize.width,
      stageSize.height,
      directionPref,
    ],
  );

  const visibleNodeCountEstimate = useMemo(() => {
    const nodes = projection?.nodes ?? [];
    if (!projection) return 0;
    return hideRejected ? nodes.filter((n) => n.status !== 'rejected').length : nodes.length;
  }, [projection, hideRejected]);

  const readableEligible = useMemo(() => {
    if (!projection || stageSize.width <= 0 || stageSize.height <= 0) {
      return false;
    }
    const probeLayout = computeGraphLayout(projection, {
      hideRejected,
      compact,
      defaultGroupTitle: g.defaultGroupTitle,
      direction: autoFitDirection,
    });
    const probeFit = computeGraphFitTransform(
      stageSize.width,
      stageSize.height,
      probeLayout.width,
      probeLayout.height,
      { padding: stagePadPx, maxScale: 1, minScale: GRAPH_MIN_ZOOM },
    );
    return shouldDefaultToReadableGraphMode({
      visibleNodeCount: visibleNodeCountEstimate,
      fitScale: probeFit.scale,
    });
  }, [
    projection,
    hideRejected,
    compact,
    g.defaultGroupTitle,
    autoFitDirection,
    stageSize.width,
    stageSize.height,
    stagePadPx,
    visibleNodeCountEstimate,
  ]);

  const effectiveViewMode: GraphViewMode =
    viewModePref === 'auto' ? (readableEligible ? 'readable' : 'fit') : viewModePref;
  const autoFit = effectiveViewMode === 'fit';

  // In automatic Readable Scroll Mode, prefer top-to-bottom (`TB`) vertical flow unless user overrides direction
  const effectiveDirection =
    directionPref !== 'auto'
      ? directionPref
      : effectiveViewMode === 'readable'
        ? 'TB'
        : autoFitDirection;

  const layout = useMemo(() => {
    if (!projection) return null;
    return computeGraphLayout(projection, {
      hideRejected,
      compact,
      defaultGroupTitle: g.defaultGroupTitle,
      direction: effectiveDirection,
      motionMeta,
    });
  }, [projection, hideRejected, compact, g.defaultGroupTitle, effectiveDirection, motionMeta]);

  const latestFocusNode = useMemo(() => findLatestGraphFocusNode(layout), [layout]);

  const prevVisibleNodeCountRef = useRef<number>(0);
  useEffect(() => {
    if (
      prevVisibleNodeCountRef.current > 0 &&
      visibleNodeCountEstimate > prevVisibleNodeCountRef.current &&
      effectiveViewMode === 'readable'
    ) {
      setReadableScrollOffset(null);
      setReadableFocusTarget('latest');
    }
    prevVisibleNodeCountRef.current = visibleNodeCountEstimate;
  }, [visibleNodeCountEstimate, effectiveViewMode]);

  const fitTransform = useMemo<GraphViewportTransform>(() => {
    if (!layout || stageSize.width <= 0 || stageSize.height <= 0) {
      return { scale: 1, x: 0, y: 0 };
    }
    return computeGraphFitTransform(
      stageSize.width,
      stageSize.height,
      layout.width,
      layout.height,
      {
        padding: stagePadPx,
        maxScale: 1,
        minScale: GRAPH_MIN_ZOOM,
      },
    );
  }, [layout, stageSize.width, stageSize.height, stagePadPx]);

  const readableBaseTransform = useMemo<GraphViewportTransform>(() => {
    if (!layout || stageSize.width <= 0 || stageSize.height <= 0) {
      return { scale: 1, x: 0, y: 0 };
    }
    return computeGraphReadableScrollTransform(
      stageSize.width,
      stageSize.height,
      layout.width,
      layout.height,
      {
        padding: stagePadPx,
        minScale: GRAPH_READABLE_MIN_SCALE,
        maxScale: 1,
        focusTarget: readableFocusTarget,
        targetNode: readableFocusTarget === 'latest' ? latestFocusNode : null,
      },
    );
  }, [
    layout,
    stageSize.width,
    stageSize.height,
    stagePadPx,
    readableFocusTarget,
    latestFocusNode,
  ]);

  const readableTransform = useMemo<GraphViewportTransform>(() => {
    if (!layout || readableScrollOffset === null) {
      return readableBaseTransform;
    }
    return clampGraphScrollViewport(
      {
        scale: readableBaseTransform.scale,
        x: readableScrollOffset.x,
        y: readableScrollOffset.y,
      },
      stageSize.width,
      stageSize.height,
      layout.width,
      layout.height,
      stagePadPx,
    );
  }, [
    layout,
    readableScrollOffset,
    readableBaseTransform,
    stageSize.width,
    stageSize.height,
    stagePadPx,
  ]);

  const viewport =
    effectiveViewMode === 'fit'
      ? fitTransform
      : effectiveViewMode === 'readable'
        ? readableTransform
        : manualTransform;
  const hasContent = Boolean(layout && (layout.nodes.length > 0 || layout.groups.length > 0));

  // Keep synchronous refs for native wheel / WebKit pinch listeners (zero stale closures, 0 FPS idle)
  const viewportRef = useRef<GraphViewportTransform>(viewport);
  viewportRef.current = viewport;
  const stageSizeRef = useRef<{ width: number; height: number }>(stageSize);
  stageSizeRef.current = stageSize;
  const hasContentRef = useRef<boolean>(hasContent);
  hasContentRef.current = hasContent;

  const onGestureViewportUpdateRef = useRef<
    (
      updater: (current: GraphViewportTransform) => GraphViewportTransform,
      meta?: { kind: 'pan' | 'zoom' },
    ) => void
  >(() => {});
  onGestureViewportUpdateRef.current = (updater, meta) => {
    const base = viewportRef.current;
    const next = updater(base);
    if (next === base) return;
    if (meta?.kind !== 'zoom' && effectiveViewMode === 'readable' && layout) {
      const clamped = clampGraphScrollViewport(
        next,
        stageSize.width,
        stageSize.height,
        layout.width,
        layout.height,
        stagePadPx,
      );
      viewportRef.current = clamped;
      setIsGesturing(true);
      setReadableScrollOffset({ x: clamped.x, y: clamped.y });
      return;
    }
    viewportRef.current = next;
    setIsGesturing(true);
    setViewModePref('manual');
    setManualTransform(next);
  };

  const wheelGesturesActive =
    mode === 'focus' || (Boolean(isCardSelected) && !isCanvasZoomPassThrough);
  const wheelGesturesActiveRef = useRef<boolean>(wheelGesturesActive);
  wheelGesturesActiveRef.current = wheelGesturesActive;

  useGraphStageGestures({
    stageWrapRef,
    stageSizeRef,
    hasContentRef,
    gesturesEnabledRef: wheelGesturesActiveRef,
    onGestureViewportUpdateRef,
  });

  const applyManualZoom = (nextScaleRaw: number) => {
    const base = viewport;
    const targetScale = clampGraphZoom(nextScaleRaw);
    const cx = stageSize.width > 0 ? stageSize.width / 2 : 0;
    const cy = stageSize.height > 0 ? stageSize.height / 2 : 0;
    const factor = base.scale > 0 ? targetScale / base.scale : 1;
    const next = zoomGraphViewportAt(base, factor, cx, cy);
    setIsGesturing(false);
    setViewModePref('manual');
    setManualTransform(next === base ? { ...base, scale: targetScale } : next);
  };

  const handleZoom100 = () => {
    setIsGesturing(false);
    if (layout && stageSize.width > 0 && stageSize.height > 0) {
      const x = Math.round((stageSize.width - layout.width) / 2);
      const y =
        layout.height <= stageSize.height
          ? Math.round((stageSize.height - layout.height) / 2)
          : 16;
      setViewModePref('manual');
      setManualTransform({ scale: 1, x, y });
      return;
    }
    applyManualZoom(1);
  };

  const handleFitView = () => {
    setIsGesturing(false);
    setViewModePref('fit');
  };

  const handleReadableView = () => {
    setIsGesturing(false);
    setReadableScrollOffset(null);
    setReadableFocusTarget('top');
    setViewModePref('readable');
  };

  const handleJumpToLatestNode = () => {
    setIsGesturing(false);
    setReadableScrollOffset(null);
    setReadableFocusTarget('latest');
    setViewModePref('readable');
  };

  const handleToggleDirection = () => {
    setIsGesturing(false);
    const nextDir = effectiveDirection === 'LR' ? 'TB' : 'LR';
    setDirectionPref(nextDir);
  };

  // Stage pointer pan handlers (never bubble to main canvas)
  const handleStagePointerDown: React.PointerEventHandler<HTMLDivElement> = (e) => {
    e.stopPropagation();
    if (e.button !== 0 || isInteractiveStageTarget(e.target)) return;
    panDragRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      originX: viewport.x,
      originY: viewport.y,
      originScale: viewport.scale,
      moved: false,
    };
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore synthetic events without active pointer id
    }
  };

  const handleStagePointerMove: React.PointerEventHandler<HTMLDivElement> = (e) => {
    const drag = panDragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    e.stopPropagation();
    const dx = e.clientX - drag.startX;
    const dy = e.clientY - drag.startY;
    if (!drag.moved && Math.hypot(dx, dy) < 3) return;
    drag.moved = true;
    setIsPanning(true);
    setViewModePref('manual');
    setManualTransform({
      scale: drag.originScale,
      x: Math.round(drag.originX + dx),
      y: Math.round(drag.originY + dy),
    });
  };

  const finishStagePan = (e: React.PointerEvent<HTMLDivElement>, allowDeselect: boolean) => {
    const drag = panDragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    e.stopPropagation();
    panDragRef.current = null;
    setIsPanning(false);
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // Ignore synthetic pointer cleanup
    }
    if (allowDeselect && !drag.moved && selectedNodeId) {
      setSelectedNodeId(null);
    }
  };

  const handleStageDoubleClick: React.MouseEventHandler<HTMLDivElement> = (e) => {
    if (isInteractiveStageTarget(e.target)) return;
    e.stopPropagation();
    if (mode === 'card' && onOpenFocus) {
      onOpenFocus();
      return;
    }
    setIsGesturing(false);
    setReadableScrollOffset(null);
    setReadableFocusTarget('top');
    setViewModePref('auto');
  };

  const selectedNode = useMemo(() => {
    if (!selectedNodeId || !projection) return null;
    return (projection.nodes ?? []).find((n) => n.id === selectedNodeId) ?? null;
  }, [selectedNodeId, projection]);

  const causalFocusNodeId = hoveredNodeId ?? selectedNodeId;
  const causalChain = useMemo(() => {
    if (!layout || !causalFocusNodeId) return null;
    return computeGraphCausalChain(
      layout.nodes.map((nl) => nl.node),
      layout.edges.map((el) => el.edge),
      causalFocusNodeId,
    );
  }, [layout, causalFocusNodeId]);

  const stepCaption = useMemo(
    () => formatGraphStepCaption(projection?.lastStep ?? null, resolvedLocale),
    [projection?.lastStep, resolvedLocale],
  );

  const handleTogglePlay = () => {
    if (totalSteps <= 1) return;
    if (isPlaying) {
      setIsPlaying(false);
      return;
    }
    if (currentStep >= totalSteps) {
      setReplaySeq(1);
    }
    setIsPlaying(true);
  };

  const handleStepPrev = () => {
    if (totalSteps <= 0) return;
    setIsPlaying(false);
    setHoveredNodeId(null);
    setReplaySeq((prev) => {
      const cur = prev === null ? totalSteps : prev;
      const next = Math.max(1, cur - 1);
      return next >= totalSteps ? null : next;
    });
  };

  const handleStepNext = () => {
    if (totalSteps <= 0) return;
    setIsPlaying(false);
    setHoveredNodeId(null);
    setReplaySeq((prev) => {
      const cur = prev === null ? totalSteps : prev;
      const next = Math.min(totalSteps, cur + 1);
      return next >= totalSteps ? null : next;
    });
  };

  const handleSliderChange = (nextVal: number) => {
    setIsPlaying(false);
    setHoveredNodeId(null);
    const clamped = Math.max(1, Math.min(totalSteps, nextVal));
    setReplaySeq(clamped >= totalSteps ? null : clamped);
  };

  const handleBranchChange = (nextBranch: string) => {
    setIsPlaying(false);
    setSelectedBranchId(nextBranch);
    setReplaySeq(null);
    setSelectedNodeId(null);
    setHoveredNodeId(null);
  };

  const handleCopyFileRef = async (refText: string) => {
    const ok = await copyTextToClipboard(refText);
    if (!ok) return;
    setCopiedRef(true);
    if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current);
    copiedTimerRef.current = window.setTimeout(() => {
      copiedTimerRef.current = null;
      setCopiedRef(false);
    }, 1500);
  };

  const handleCopyNodeFileRef = async (nodeId: string, refText: string) => {
    const ok = await copyTextToClipboard(refText);
    if (!ok) return;
    setCopiedNodeFileId(nodeId);
    if (nodeCopiedTimerRef.current !== null) window.clearTimeout(nodeCopiedTimerRef.current);
    nodeCopiedTimerRef.current = window.setTimeout(() => {
      nodeCopiedTimerRef.current = null;
      setCopiedNodeFileId((cur) => (cur === nodeId ? null : cur));
    }, 1500);
  };

  const handleTriggerNodeComment = (targetEl: HTMLElement) => {
    if (!onSubmitInlineComment || !selectedNode || !projection) return;
    setIsPlaying(false);
    const domRect = targetEl.getBoundingClientRect();
    const anchor: ArtifactInlineAnchor = allowAiRead
      ? buildGraphNodeInlineAnchor({
          node: selectedNode,
          nodes: projection.nodes ?? [],
          edges: projection.edges ?? [],
          branchId: effectiveBranchId,
          stepSeq: currentStep,
          locale: resolvedLocale,
        })
      : {
          type: 'node',
          anchorId: selectedNode.id,
          label: selectedNode.title,
          excerpt: '',
        };
    setCommentPopover({
      anchor,
      rect: {
        top: domRect.top,
        left: domRect.left,
        bottom: domRect.bottom,
        right: domRect.right,
      },
    });
  };

  const triggerFork = (focusNode?: { id: string; title: string } | null) => {
    if (!onRequestFork || !projection) return;
    setIsPlaying(false);
    onRequestFork({
      widgetId,
      artifactId: snapshot?.artifactId ?? artifactId,
      artifactTitle: title,
      fromBranch: effectiveBranchId,
      fromSeq: currentStep,
      focusNodeId: focusNode?.id ?? selectedNode?.id ?? null,
      focusNodeTitle: focusNode?.title ?? selectedNode?.title ?? null,
      sourceSessionId: activeBranchMeta?.sourceSessionId ?? sourceSessionId,
    });
  };

  const markerId = `graph-arrow-${widgetId.replace(/[^a-zA-Z0-9_-]/g, '_')}-${mode}`;
  const rejectedCount = layout?.rejectedTotalCount ?? 0;
  const visibleNodeCount = layout?.nodes.length ?? 0;
  const canExportVideo = totalSteps >= 1;

  const branchDisplayLabel =
    effectiveBranchId === DEFAULT_GRAPH_BRANCH_ID
      ? `${g.branchMainLabel} (main)`
      : activeBranchMeta?.title
        ? `${activeBranchMeta.title} (${effectiveBranchId})`
        : effectiveBranchId;

  const {
    exportState,
    startExport: handleStartVideoExport,
    cancelExport: handleCancelVideoExport,
    revealSavedFile: handleRevealExportedVideo,
    dismissFeedback: handleDismissExportFeedback,
  } = useGraphVideoExport({
    snapshot,
    branchId: effectiveBranchId,
    branchLabel: branchDisplayLabel,
    title,
    speed: playbackSpeed,
    hideRejected,
    direction: effectiveDirection,
    onBeforeStart: () => setIsPlaying(false),
  });
  const isExportingVideo = exportState.phase === 'exporting';
  const exportProgressLabel =
    exportState.stage === 'finalizing'
      ? g.videoExport.finalizingProgress
      : exportState.totalRenderFrames > 0
        ? g.videoExport.exportingFrameProgress(
            exportState.percent,
            exportState.renderedFrames,
            exportState.totalRenderFrames,
          )
        : g.videoExport.exportingProgress(exportState.currentFrame, exportState.totalFrames);

  const isSingleMainBranch =
    branches.length <= 1 && effectiveBranchId === DEFAULT_GRAPH_BRANCH_ID;
  const showFullToolbar =
    mode === 'focus' || !isSingleMainBranch || rejectedCount > 0 || isHistorical;
  const isReplayExpanded = mode === 'focus' || replayExpanded;

  const nextDirectionLabel =
    effectiveDirection === 'LR' ? g.layoutDirectionTB : g.layoutDirectionLR;
  const currentDirectionLabel =
    effectiveDirection === 'LR' ? g.layoutDirectionLR : g.layoutDirectionTB;
  const progressPercent = totalSteps > 0 ? Math.min(100, Math.round((currentStep / totalSteps) * 100)) : 0;
  const isScale100 = !autoFit && effectiveViewMode === 'manual' && Math.abs(viewport.scale - 1) < 0.01;
  const showReadableControls =
    hasContent &&
    (readableEligible ||
      effectiveViewMode === 'readable' ||
      visibleNodeCountEstimate >= GRAPH_READABLE_SCROLL_MIN_NODES);
  const readableScaledH = layout ? layout.height * viewport.scale : 0;
  const showReadableScrollbar =
    effectiveViewMode === 'readable' &&
    stageSize.height > 0 &&
    readableScaledH > stageSize.height + 4;
  const scrollbarMetrics = (() => {
    if (!showReadableScrollbar) return null;
    const minY = stageSize.height - readableScaledH - stagePadPx;
    const maxY = stagePadPx;
    const range = Math.max(1, maxY - minY);
    const progress = Math.max(0, Math.min(1, (maxY - viewport.y) / range));
    const thumbRatio = Math.max(0.14, Math.min(1, stageSize.height / readableScaledH));
    const thumbTopPct = progress * (1 - thumbRatio) * 100;
    const thumbHeightPct = thumbRatio * 100;
    return { minY, maxY, range, progress, thumbTopPct, thumbHeightPct };
  })();
  const isMilestoneStep = Boolean(layout?.motion.isMilestoneStep);
  const activeMilestone = layout?.motion.activeMilestone ?? null;
  const shouldAnimateMilestone = motionActive && isMilestoneStep;

  return (
    <div
      className={[
        'artifact-graph-root',
        `artifact-graph-root--${mode}`,
        motionDisabled ? 'is-motion-disabled' : '',
      ]
        .filter(Boolean)
        .join(' ')}
      data-testid="artifact-graph-card"
      data-graph-mode={mode}
      data-graph-selected={mode === 'focus' || isCardSelected ? 'true' : 'false'}
      data-graph-wheel-active={wheelGesturesActive ? 'true' : 'false'}
      data-graph-branch={effectiveBranchId}
      data-graph-step={currentStep}
      data-graph-total-steps={totalSteps}
      data-graph-playing={isPlaying ? 'true' : 'false'}
      data-graph-historical={isHistorical ? 'true' : 'false'}
      data-graph-direction={effectiveDirection}
      data-graph-auto-fit={autoFit ? 'true' : 'false'}
      data-graph-view-mode={effectiveViewMode}
      data-graph-readable-scroll={effectiveViewMode === 'readable' ? 'true' : 'false'}
      data-graph-scale={viewport.scale.toFixed(3)}
      data-graph-pan-x={Math.round(viewport.x)}
      data-graph-pan-y={Math.round(viewport.y)}
      data-graph-minimal-chrome={!showFullToolbar ? 'true' : 'false'}
      data-graph-replay-expanded={isReplayExpanded ? 'true' : 'false'}
      data-graph-motion-disabled={motionDisabled ? 'true' : 'false'}
      data-graph-window-hidden={windowHidden ? 'true' : 'false'}
      data-graph-milestone-step={isMilestoneStep ? 'true' : 'false'}
      data-graph-motion-epoch={motionEpoch}
      data-graph-export-state={exportState.phase}
      data-graph-export-stage={isExportingVideo ? exportState.stage : undefined}
      data-graph-export-encoder={exportState.encoder ?? undefined}
      data-graph-export-progress={
        isExportingVideo
          ? exportState.totalRenderFrames > 0
            ? `${exportState.renderedFrames}/${exportState.totalRenderFrames}`
            : `${exportState.currentFrame}/${exportState.totalFrames}`
          : undefined
      }
      onPointerDownCapture={(e) => {
        if (mode === 'card' && e.button === 0 && !e.shiftKey) {
          onActivateCard?.();
        }
      }}
      onPointerDown={(e) => e.stopPropagation()}
    >
      {/* Conditional Top Toolbar: hidden in minimal single-branch card mode */}
      {showFullToolbar && (
        <div className="artifact-graph-toolbar" data-testid="graph-toolbar">
          <div className="artifact-graph-toolbar-left">
            {mode === 'focus' || !isSingleMainBranch ? (
              <div className="artifact-graph-branch-wrap">
                <select
                  className="artifact-graph-branch-select"
                  data-testid="graph-branch-select"
                  aria-label={g.branchSelectLabel}
                  value={effectiveBranchId}
                  onChange={(e) => handleBranchChange(e.target.value)}
                >
                  {branches.length > 0 ? (
                    branches.map((b) => (
                      <option key={b.branchId} value={b.branchId}>
                        {b.branchId === DEFAULT_GRAPH_BRANCH_ID
                          ? `${g.branchMainLabel} (main)`
                          : `${b.title} (${b.branchId})`}
                      </option>
                    ))
                  ) : (
                    <option value={DEFAULT_GRAPH_BRANCH_ID}>{g.branchMainLabel} (main)</option>
                  )}
                </select>

                {activeBranchMeta?.forkedFromBranch &&
                  typeof activeBranchMeta.forkedFromSeq === 'number' && (
                    <span
                      className="artifact-graph-fork-origin-pill"
                      data-testid="graph-fork-origin-pill"
                      title={g.branchForkTag(
                        activeBranchMeta.forkedFromBranch,
                        activeBranchMeta.forkedFromSeq,
                      )}
                    >
                      {g.branchForkTag(
                        activeBranchMeta.forkedFromBranch,
                        activeBranchMeta.forkedFromSeq,
                      )}
                    </span>
                  )}
              </div>
            ) : (
              <div className="artifact-graph-branch-wrap">
                <span className="artifact-graph-summary-pill" data-testid="graph-minimal-badge">
                  {g.minimalSummaryBadge(visibleNodeCount, totalSteps)}
                </span>
                {isHistorical && (
                  <span className="artifact-graph-fork-origin-pill">
                    {g.replayingBadge} · {g.stepCounter(currentStep, totalSteps)}
                  </span>
                )}
              </div>
            )}
          </div>

          <div className="artifact-graph-toolbar-right">
            {rejectedCount > 0 && (
              <button
                type="button"
                className={`artifact-graph-tool-btn ${hideRejected ? 'is-active' : ''}`}
                data-testid="graph-toggle-rejected-btn"
                data-hide-rejected={hideRejected ? 'true' : 'false'}
                onClick={() => setHideRejected((prev) => !prev)}
              >
                {hideRejected
                  ? g.showRejectedLabel(rejectedCount)
                  : g.hideRejectedLabel(rejectedCount)}
              </button>
            )}

            {hasContent && (
              <button
                type="button"
                className="artifact-graph-tool-btn"
                data-testid="graph-direction-btn"
                data-direction={effectiveDirection}
                title={g.toggleDirectionTitle(nextDirectionLabel)}
                onClick={handleToggleDirection}
              >
                {effectiveDirection === 'LR' ? '⇄' : '⇅'} {currentDirectionLabel}
              </button>
            )}

            {mode === 'focus' &&
              (isExportingVideo ? (
                <div
                  className="artifact-graph-export-inline"
                  data-testid="graph-toolbar-export-progress"
                  data-export-stage={exportState.stage}
                >
                  <span className="artifact-graph-export-meter" aria-hidden="true">
                    <span
                      className="artifact-graph-export-meter-fill"
                      style={{ width: `${exportState.percent}%` }}
                    />
                  </span>
                  <span className="artifact-graph-export-progress-text">
                    {exportProgressLabel}
                  </span>
                  <button
                    type="button"
                    className="artifact-graph-export-cancel-btn"
                    data-testid="graph-toolbar-export-cancel-btn"
                    onClick={handleCancelVideoExport}
                  >
                    {g.videoExport.cancelBtn}
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  className="artifact-graph-tool-btn artifact-graph-export-btn"
                  data-testid="graph-toolbar-export-video-btn"
                  title={g.videoExport.exportBtnTitle}
                  disabled={!canExportVideo}
                  onClick={() => void handleStartVideoExport()}
                >
                  <span aria-hidden="true">◉</span> {g.videoExport.exportBtn}
                </button>
              ))}

            {mode === 'card' && onOpenFocus && (
              <button
                type="button"
                className="artifact-graph-tool-btn artifact-graph-icon-btn"
                data-testid="graph-expand-focus-btn"
                title={g.expandFocusAria}
                aria-label={g.expandFocusAria}
                onClick={onOpenFocus}
              >
                ⤢
              </button>
            )}
          </div>
        </div>
      )}

      {/* Main Graph Viewport (Auto-Fit + Drag Pan + Smooth Zoom) */}
      <div
        ref={stageWrapRef}
        className={[
          'artifact-graph-stage-wrap',
          isPanning ? 'is-panning' : '',
          mode === 'card' && wheelGesturesActive ? 'is-wheel-active' : '',
        ]
          .filter(Boolean)
          .join(' ')}
        data-testid="graph-stage"
        data-graph-wheel-active={wheelGesturesActive ? 'true' : 'false'}
        onPointerDown={handleStagePointerDown}
        onPointerMove={handleStagePointerMove}
        onPointerUp={(e) => finishStagePan(e, true)}
        onPointerCancel={(e) => finishStagePan(e, false)}
        onDoubleClick={handleStageDoubleClick}
      >
        {/* Minimal floating top-corner chrome when full top toolbar is hidden */}
        {!showFullToolbar && hasContent && (
          <>
            <div
              className="artifact-graph-floating-pill artifact-graph-floating-pill--tl"
              data-testid="graph-minimal-badge"
            >
              <span>{g.minimalSummaryBadge(visibleNodeCount, totalSteps)}</span>
            </div>

            <div
              className="artifact-graph-floating-pill artifact-graph-floating-pill--tr"
              data-testid="graph-floating-controls"
            >
              <button
                type="button"
                className="artifact-graph-float-btn"
                data-testid="graph-direction-btn"
                data-direction={effectiveDirection}
                title={g.toggleDirectionTitle(nextDirectionLabel)}
                onClick={handleToggleDirection}
              >
                {effectiveDirection === 'LR' ? '⇄' : '⇅'} {currentDirectionLabel}
              </button>
              {onOpenFocus && (
                <button
                  type="button"
                  className="artifact-graph-float-btn artifact-graph-float-btn--icon"
                  data-testid="graph-expand-focus-btn"
                  title={g.expandFocusAria}
                  aria-label={g.expandFocusAria}
                  onClick={onOpenFocus}
                >
                  ⤢
                </button>
              )}
            </div>
          </>
        )}

        {!hasContent || !layout ? (
          <div className="artifact-graph-empty" data-testid="graph-empty-state">
            <div className="artifact-graph-empty-title">{g.emptyTitle}</div>
            <div className="artifact-graph-empty-sub">{g.emptySubtitle}</div>
          </div>
        ) : (
          <div
            className={[
              'artifact-graph-viewport-layer',
              isPanning ? 'is-panning' : '',
              isGesturing ? 'is-gesturing' : '',
            ]
              .filter(Boolean)
              .join(' ')}
            data-testid="graph-viewport-layer"
            style={{
              width: layout.width,
              height: layout.height,
              transform: `translate3d(${viewport.x}px, ${viewport.y}px, 0) scale(${viewport.scale})`,
            }}
          >
            {/* Semantic Group Zones */}
            {layout.groups.map((grp) => {
              const shouldAnimateGroupEnter = motionActive && grp.isAdded;
              const groupMotionKind = grp.isAdded
                ? 'added'
                : grp.isChanged
                  ? 'updated'
                  : 'idle';
              return (
                <div
                  key={grp.id}
                  className={[
                    'artifact-graph-group',
                    grp.isChanged ? 'is-step-changed' : '',
                    shouldAnimateGroupEnter ? 'is-motion-entering' : '',
                  ]
                    .filter(Boolean)
                    .join(' ')}
                  data-testid={`graph-group-${grp.id}`}
                  data-group-tone={grp.tone}
                  data-step-changed={grp.isChanged ? 'true' : 'false'}
                  data-motion-kind={groupMotionKind}
                  style={
                    {
                      '--graph-x': `${grp.x}px`,
                      '--graph-y': `${grp.y}px`,
                      width: grp.w,
                      height: grp.h,
                    } as React.CSSProperties
                  }
                >
                  <div className="artifact-graph-group-header">{grp.title}</div>
                </div>
              );
            })}

            {/* Smooth Cubic Bézier & Rounded Orthogonal SVG Edges with Capsule Labels */}
            <svg
              className="artifact-graph-svg"
              width={layout.width}
              height={layout.height}
              viewBox={`0 0 ${layout.width} ${layout.height}`}
              aria-hidden="true"
            >
              <defs>
                <marker
                  id={markerId}
                  viewBox="0 0 10 10"
                  refX="8.2"
                  refY="5"
                  markerWidth="6"
                  markerHeight="6"
                  orient="auto-start-reverse"
                >
                  <path d="M 1 1.5 L 9 5 L 1 8.5 z" fill="currentColor" />
                </marker>
              </defs>
              {layout.edges.map((edgeLayout) => {
                const { edge } = edgeLayout;
                const labelText = edge.label?.trim() || g.edgeLabels[edge.kind];
                const isCausalHighlighted = Boolean(causalChain?.highlightedEdgeIds.has(edge.id));
                const isCausalDimmed = Boolean(causalChain && !isCausalHighlighted);
                const shouldAnimateEdge =
                  motionActive && (edgeLayout.isAdded || edgeLayout.isChanged);
                const showLabel =
                  !compact || Boolean(edge.label) || edge.kind === 'refutes' || isCausalHighlighted;
                const pillWidth = showLabel ? estimateEdgeLabelPillWidth(labelText) : 0;

                return (
                  <g
                    key={edge.id}
                    className={[
                      'artifact-graph-edge-group',
                      isCausalHighlighted ? 'is-causal-highlighted' : '',
                      isCausalDimmed ? 'is-causal-dimmed' : '',
                    ]
                      .filter(Boolean)
                      .join(' ')}
                    data-testid={`graph-edge-${edge.id}`}
                    data-edge-kind={edge.kind}
                    data-step-changed={edgeLayout.isChanged ? 'true' : 'false'}
                    data-edge-motion={
                      shouldAnimateEdge ? 'growing' : edgeLayout.isAdded ? 'added' : 'idle'
                    }
                    data-causal-state={
                      isCausalHighlighted ? 'highlighted' : isCausalDimmed ? 'dimmed' : 'none'
                    }
                    style={{
                      color:
                        edge.kind === 'supports'
                          ? 'var(--ph-success)'
                          : edge.kind === 'refutes'
                            ? 'var(--ph-danger)'
                            : edge.kind === 'spawns'
                              ? 'var(--ph-warning)'
                              : edge.kind === 'evolves_to'
                                ? '#a78bfa'
                                : 'var(--ph-accent)',
                    }}
                  >
                    <path
                      key={shouldAnimateEdge ? `path-${edge.id}-m${motionEpoch}` : `path-${edge.id}`}
                      d={edgeLayout.path}
                      pathLength={shouldAnimateEdge ? 1 : undefined}
                      className={[
                        'artifact-graph-edge-path',
                        edgeLayout.isChanged ? 'is-step-changed' : '',
                        shouldAnimateEdge ? 'is-edge-growing' : '',
                        isCausalHighlighted ? 'is-causal-highlighted' : '',
                      ]
                        .filter(Boolean)
                        .join(' ')}
                      data-testid={`graph-edge-path-${edge.id}`}
                      data-edge-kind={edge.kind}
                      markerEnd={`url(#${markerId})`}
                    />
                    {shouldAnimateEdge && (
                      <path
                        key={`pulse-${edge.id}-m${motionEpoch}`}
                        d={edgeLayout.path}
                        pathLength={1}
                        className="artifact-graph-edge-pulse"
                        data-testid={`graph-edge-pulse-${edge.id}`}
                        data-edge-kind={edge.kind}
                      />
                    )}
                    {showLabel && (
                      <g
                        key={shouldAnimateEdge ? `pill-${edge.id}-m${motionEpoch}` : `pill-${edge.id}`}
                        className={[
                          'artifact-graph-edge-pill',
                          shouldAnimateEdge ? 'is-edge-growing' : '',
                        ]
                          .filter(Boolean)
                          .join(' ')}
                        data-testid={`graph-edge-label-${edge.id}`}
                      >
                        <rect
                          x={edgeLayout.labelX - pillWidth / 2}
                          y={edgeLayout.labelY - 9}
                          width={pillWidth}
                          height={18}
                          rx={9}
                          className="artifact-graph-edge-label-bg"
                        />
                        <text
                          x={edgeLayout.labelX}
                          y={edgeLayout.labelY}
                          dy="0.34em"
                          textAnchor="middle"
                          className="artifact-graph-edge-label"
                        >
                          {labelText}
                        </text>
                      </g>
                    )}
                  </g>
                );
              })}
            </svg>

            {/* 6-State Interactive Nodes with Left Status Stripe, FileRef Chip & Causal Highlight */}
            {layout.nodes.map((nodeLayout) => {
              const { node } = nodeLayout;
              const isSelected = selectedNodeId === node.id;
              const shouldAnimateEnter = motionActive && nodeLayout.isAdded;
              const shouldAnimateStatusRipple = motionActive && nodeLayout.isStatusChanged;
              const shouldPulse =
                motionActive &&
                !isHistorical &&
                nodeLayout.isChanged &&
                !nodeLayout.isAdded &&
                !nodeLayout.isStatusChanged;
              const nodeMotionKind = nodeLayout.isAdded
                ? 'added'
                : nodeLayout.isStatusChanged
                  ? 'status-changed'
                  : nodeLayout.isChanged
                    ? 'updated'
                    : 'idle';
              const isCausalFocus = causalChain?.focusNodeId === node.id;
              const isCausalUpstream = causalChain?.upstreamNodeIds.has(node.id) ?? false;
              const isCausalDownstream = causalChain?.downstreamNodeIds.has(node.id) ?? false;
              const isCausalHighlighted = Boolean(causalChain?.highlightedNodeIds.has(node.id));
              const isCausalDimmed = Boolean(causalChain && !isCausalHighlighted);
              const causalState = isCausalFocus
                ? 'focus'
                : isCausalUpstream
                  ? 'upstream'
                  : isCausalDownstream
                    ? 'downstream'
                    : isCausalDimmed
                      ? 'dimmed'
                      : 'none';
              const compactFileRef = node.fileRef ? formatCompactFileRef(node.fileRef) : '';
              const isFileCopied = copiedNodeFileId === node.id;
              const nodeBlocks = Array.isArray(node.blocks) ? node.blocks : [];
              const hasRichBlocks = nodeBlocks.length > 0;

              return (
                <div
                  key={node.id}
                  role="button"
                  tabIndex={0}
                  className={[
                    'artifact-graph-node',
                    hasRichBlocks ? 'has-rich-blocks' : '',
                    isSelected ? 'is-selected' : '',
                    nodeLayout.isChanged && isHistorical ? 'is-step-changed' : '',
                    shouldAnimateEnter ? 'is-motion-entering' : '',
                    shouldAnimateStatusRipple ? 'is-status-rippling' : '',
                    shouldPulse ? 'is-live-pulsing' : '',
                    isCausalHighlighted ? 'is-causal-highlighted' : '',
                    isCausalFocus ? 'is-causal-focus' : '',
                    isCausalDimmed ? 'is-causal-dimmed' : '',
                  ]
                    .filter(Boolean)
                    .join(' ')}
                  data-testid={`graph-node-${node.id}`}
                  data-node-id={node.id}
                  data-node-status={node.status}
                  data-has-blocks={hasRichBlocks ? 'true' : 'false'}
                  data-blocks-count={nodeBlocks.length}
                  data-step-changed={nodeLayout.isChanged ? 'true' : 'false'}
                  data-motion-kind={nodeMotionKind}
                  data-causal-state={causalState}
                  style={
                    {
                      '--graph-x': `${nodeLayout.x}px`,
                      '--graph-y': `${nodeLayout.y}px`,
                      width: nodeLayout.w,
                      height: nodeLayout.h,
                    } as React.CSSProperties
                  }
                  onMouseEnter={() => setHoveredNodeId(node.id)}
                  onMouseLeave={() =>
                    setHoveredNodeId((prev) => (prev === node.id ? null : prev))
                  }
                  onClick={(e) => {
                    if (widgetSchemaHelpers.isInteractiveSchemaBlockTarget(e.target)) return;
                    setSelectedNodeId((prev) => (prev === node.id ? null : node.id));
                  }}
                  onKeyDown={(e) => {
                    if (widgetSchemaHelpers.isInteractiveSchemaBlockTarget(e.target)) return;
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      setSelectedNodeId((prev) => (prev === node.id ? null : node.id));
                    }
                  }}
                >
                  {shouldAnimateStatusRipple && (
                    <span
                      key={`ripple-${motionEpoch}`}
                      className="artifact-graph-status-ripple"
                      data-testid={`graph-node-ripple-${node.id}`}
                      data-status={node.status}
                      aria-hidden="true"
                    />
                  )}
                  <div className="artifact-graph-node-head">
                    <span className="artifact-graph-status-pill" data-status={node.status}>
                      <span aria-hidden="true">{STATUS_ICONS[node.status]}</span>
                      <span>{g.statusLabels[node.status]}</span>
                    </span>
                    <span className="artifact-graph-node-seq">#{node.updatedSeq}</span>
                  </div>
                  <div className="artifact-graph-node-title" title={node.title}>
                    {node.title}
                  </div>
                  {node.summary && (
                    <div className="artifact-graph-node-summary">{node.summary}</div>
                  )}
                  {hasRichBlocks && (
                    <div
                      className="artifact-graph-node-blocks"
                      data-testid={`graph-node-blocks-${node.id}`}
                    >
                      <SchemaBlockList
                        blocks={nodeBlocks as RichBlock[]}
                        permissions={permissions}
                        compact
                        isolateInteractions
                        compactOverflowLabels={compactOverflowLabels}
                      />
                    </div>
                  )}
                  {node.fileRef && (
                    <div className="artifact-graph-node-footer">
                      <button
                        type="button"
                        className={`artifact-graph-file-chip ${isFileCopied ? 'is-copied' : ''}`}
                        data-testid={`graph-node-fileref-${node.id}`}
                        data-copied={isFileCopied ? 'true' : 'false'}
                        title={g.copyFileRefTitle(node.fileRef)}
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleCopyNodeFileRef(node.id, node.fileRef!);
                        }}
                      >
                        <span className="artifact-graph-file-chip-icon" aria-hidden="true">
                          {isFileCopied ? '✓' : '⌘'}
                        </span>
                        <span className="artifact-graph-file-chip-text">
                          {isFileCopied ? g.nodeCopiedRefBtn : compactFileRef}
                        </span>
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {/* Vertical scroll indicator for Readable Vertical Scroll Mode */}
        {scrollbarMetrics && (
          <div
            className="artifact-graph-scrollbar"
            data-testid="graph-readable-scrollbar"
            role="scrollbar"
            aria-orientation="vertical"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(scrollbarMetrics.progress * 100)}
            onPointerDown={(e) => {
              e.stopPropagation();
              const rect = e.currentTarget.getBoundingClientRect();
              if (rect.height <= 0) return;
              const ratio = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
              const targetY = Math.round(
                scrollbarMetrics.maxY - ratio * scrollbarMetrics.range,
              );
              setIsGesturing(false);
              setReadableScrollOffset({ x: viewport.x, y: targetY });
            }}
          >
            <div
              className="artifact-graph-scrollbar-thumb"
              style={{
                top: `${scrollbarMetrics.thumbTopPct.toFixed(2)}%`,
                height: `${scrollbarMetrics.thumbHeightPct.toFixed(2)}%`,
              }}
            />
          </div>
        )}

        {/* Compact Floating Zoom Controls (Fit / Readable / Latest / 100% / + / -) */}
        {hasContent && (
          <div className="artifact-graph-zoom-controls" data-testid="graph-zoom-controls">
            <button
              type="button"
              className="artifact-graph-zoom-btn"
              data-testid="graph-zoom-out-btn"
              aria-label={g.zoomOutAria}
              title={g.zoomOutAria}
              disabled={viewport.scale <= GRAPH_MIN_ZOOM + 0.005}
              onClick={() => applyManualZoom(viewport.scale / ZOOM_STEP_FACTOR)}
            >
              −
            </button>
            <button
              type="button"
              className={`artifact-graph-zoom-btn artifact-graph-zoom-btn--pct ${isScale100 ? 'is-active' : ''}`}
              data-testid="graph-zoom-100-btn"
              aria-label={g.zoomResetAria}
              title={g.zoomResetAria}
              onClick={handleZoom100}
            >
              {Math.round(viewport.scale * 100)}%
            </button>
            <button
              type="button"
              className="artifact-graph-zoom-btn"
              data-testid="graph-zoom-in-btn"
              aria-label={g.zoomInAria}
              title={g.zoomInAria}
              disabled={viewport.scale >= GRAPH_MAX_ZOOM - 0.005}
              onClick={() => applyManualZoom(viewport.scale * ZOOM_STEP_FACTOR)}
            >
              +
            </button>
            <span className="artifact-graph-zoom-divider" aria-hidden="true" />
            {showReadableControls && (
              <>
                <button
                  type="button"
                  className={`artifact-graph-zoom-btn artifact-graph-zoom-btn--readable ${
                    effectiveViewMode === 'readable' ? 'is-active' : ''
                  }`}
                  data-testid="graph-readable-btn"
                  data-readable-active={effectiveViewMode === 'readable' ? 'true' : 'false'}
                  title={g.readableViewBtn}
                  onClick={handleReadableView}
                >
                  {g.readableViewShort}
                </button>
                <button
                  type="button"
                  className="artifact-graph-zoom-btn artifact-graph-zoom-btn--latest"
                  data-testid="graph-jump-latest-btn"
                  title={g.jumpToLatestNodeBtn}
                  onClick={handleJumpToLatestNode}
                >
                  {g.jumpToLatestNodeShort}
                </button>
              </>
            )}
            <button
              type="button"
              className={`artifact-graph-zoom-btn artifact-graph-zoom-btn--fit ${autoFit ? 'is-active' : ''}`}
              data-testid="graph-fit-btn"
              data-auto-fit={autoFit ? 'true' : 'false'}
              title={g.fitViewBtn}
              onClick={handleFitView}
            >
              {g.fitViewShort}
            </button>
          </div>
        )}

        {mode === 'card' && wheelGesturesActive && hasContent && !selectedNode && (
          <div
            className="artifact-graph-wheel-active-pill"
            data-testid="graph-wheel-active-pill"
            aria-hidden="true"
          >
            {g.wheelActivePill}
          </div>
        )}

        {/* Slide-over Node Detail Drawer */}
        {selectedNode && (
          <aside
            className={[
              'artifact-graph-detail-panel',
              Array.isArray(selectedNode.blocks) && selectedNode.blocks.length > 0
                ? 'has-rich-blocks'
                : '',
            ]
              .filter(Boolean)
              .join(' ')}
            data-testid="graph-node-detail"
            data-node-id={selectedNode.id}
            data-node-status={selectedNode.status}
            data-has-blocks={
              Array.isArray(selectedNode.blocks) && selectedNode.blocks.length > 0 ? 'true' : 'false'
            }
          >
            <div className="artifact-graph-detail-header">
              <div className="artifact-graph-detail-title-wrap">
                <span className="artifact-graph-status-pill" data-status={selectedNode.status}>
                  <span aria-hidden="true">{STATUS_ICONS[selectedNode.status]}</span>
                  <span>{g.statusLabels[selectedNode.status]}</span>
                </span>
                <h4 className="artifact-graph-detail-title">{selectedNode.title}</h4>
              </div>
              <button
                type="button"
                className="mini-btn"
                data-testid="graph-node-detail-close"
                aria-label={g.nodeDetailCloseAria}
                onClick={() => setSelectedNodeId(null)}
              >
                ×
              </button>
            </div>

            <div className="artifact-graph-detail-body">
              {selectedNode.summary && (
                <div className="artifact-graph-detail-section">
                  <div className="artifact-graph-detail-label">{g.nodeSummaryLabel}</div>
                  <div className="artifact-graph-detail-text">{selectedNode.summary}</div>
                </div>
              )}

              {Array.isArray(selectedNode.blocks) && selectedNode.blocks.length > 0 && (
                <div
                  className="artifact-graph-detail-section"
                  data-testid="graph-node-detail-blocks"
                >
                  <div className="artifact-graph-detail-label">{g.nodeDetailsLabel}</div>
                  <div className="artifact-graph-detail-blocks">
                    <SchemaBlockList
                      blocks={selectedNode.blocks as RichBlock[]}
                      permissions={permissions}
                      compact={false}
                    />
                  </div>
                </div>
              )}

              {selectedNode.evidence && (
                <div className="artifact-graph-detail-section">
                  <div className="artifact-graph-detail-label">{g.nodeEvidenceLabel}</div>
                  <div className="artifact-graph-detail-text">{selectedNode.evidence}</div>
                </div>
              )}

              {selectedNode.fileRef && (
                <div className="artifact-graph-detail-section">
                  <div className="artifact-graph-detail-label">{g.nodeFileRefLabel}</div>
                  <div className="artifact-graph-detail-ref-row">
                    <code className="artifact-graph-detail-code" title={selectedNode.fileRef}>
                      {selectedNode.fileRef}
                    </code>
                    <button
                      type="button"
                      className="artifact-graph-tool-btn"
                      onClick={() => void handleCopyFileRef(selectedNode.fileRef!)}
                    >
                      {copiedRef ? g.nodeCopiedRefBtn : g.nodeCopyRefBtn}
                    </button>
                  </div>
                </div>
              )}

              {isSafeArtifactUrl(selectedNode.url) && (
                <div className="artifact-graph-detail-section">
                  <div className="artifact-graph-detail-label">{g.nodeLinkLabel}</div>
                  <a
                    className="artifact-graph-tool-btn"
                    href={isSafeArtifactUrl(selectedNode.url)!}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    {g.nodeOpenLinkBtn} ↗
                  </a>
                </div>
              )}

              {(selectedNode.history ?? []).length > 0 && (
                <div className="artifact-graph-detail-section">
                  <div className="artifact-graph-detail-label">{g.nodeHistoryLabel}</div>
                  <ul className="artifact-graph-history-list">
                    {(selectedNode.history ?? []).map((entry, idx) => (
                      <li key={`${entry.seq}-${idx}`} className="artifact-graph-history-item">
                        <div className="artifact-graph-history-meta">
                          <span>{g.nodeHistoryStep(entry.seq)}</span>
                          {entry.status && (
                            <span
                              className="artifact-graph-status-pill"
                              data-status={entry.status}
                            >
                              {g.statusLabels[entry.status]}
                            </span>
                          )}
                        </div>
                        {entry.reason && (
                          <div className="artifact-graph-detail-text">
                            {g.nodeReasonPrefix}
                            {entry.reason}
                          </div>
                        )}
                        {entry.note && !entry.reason && (
                          <div className="artifact-graph-detail-text">{entry.note}</div>
                        )}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>

            {(onSubmitInlineComment || onRequestFork) && (
              <div className="artifact-graph-detail-footer">
                {onSubmitInlineComment && (
                  <button
                    type="button"
                    className={`artifact-graph-comment-btn ${!allowAiRead ? 'is-blocked' : ''}`}
                    data-testid="graph-node-detail-comment-btn"
                    data-ai-read-allowed={allowAiRead ? 'true' : 'false'}
                    onClick={(e) => handleTriggerNodeComment(e.currentTarget)}
                  >
                    <span aria-hidden="true">{allowAiRead ? '✎' : '🔒'}</span>
                    <span>{g.askOrReviseNodeBtn}</span>
                  </button>
                )}
                {onRequestFork && (
                  <button
                    type="button"
                    className="artifact-graph-fork-btn"
                    data-testid="graph-node-detail-fork-btn"
                    onClick={() =>
                      triggerFork({ id: selectedNode.id, title: selectedNode.title })
                    }
                  >
                    ⑂ {g.forkFromNodeBtn}
                  </button>
                )}
              </div>
            )}
          </aside>
        )}
      </div>

      {onSubmitInlineComment && (
        <ArtifactInlineCommentPopover
          open={commentPopover !== null}
          anchorRect={commentPopover?.rect ?? null}
          widgetId={widgetId}
          artifactId={snapshot?.artifactId ?? artifactId}
          artifactTitle={title}
          artifactKind="graph"
          version={artifactVersion}
          sourceSessionId={activeBranchMeta?.sourceSessionId ?? sourceSessionId}
          sourceInfo={sourceInfo}
          allowAiRead={allowAiRead}
          anchor={commentPopover?.anchor ?? null}
          onSubmit={onSubmitInlineComment}
          onOpenSettings={onOpenSettings}
          onClose={() => setCommentPopover(null)}
        />
      )}

      {/* Inline Video Export Completion / Error Feedback Banner */}
      {(exportState.phase === 'done' || exportState.phase === 'error') && (
        <div
          className={`artifact-graph-export-banner artifact-graph-export-banner--${exportState.phase}`}
          data-testid="graph-export-feedback"
          data-export-status={exportState.phase}
          role="status"
          aria-live="polite"
        >
          {exportState.phase === 'done' ? (
            <>
              <span className="artifact-graph-export-banner-icon" aria-hidden="true">
                ✓
              </span>
              <span
                className="artifact-graph-export-banner-text"
                title={exportState.savedPath ?? exportState.filename ?? undefined}
              >
                {g.videoExport.doneMessage(exportState.filename ?? '')}
              </span>
              {exportState.savedPath && (
                <button
                  type="button"
                  className="artifact-graph-export-reveal-btn"
                  data-testid="graph-export-reveal-btn"
                  onClick={() => void handleRevealExportedVideo()}
                >
                  {g.videoExport.revealFolderBtn}
                </button>
              )}
            </>
          ) : (
            <>
              <span className="artifact-graph-export-banner-icon" aria-hidden="true">
                !
              </span>
              <span className="artifact-graph-export-banner-text">
                <strong>{exportState.errorSummary}</strong>
                {exportState.errorSuggestion ? ` · ${exportState.errorSuggestion}` : ''}
              </span>
            </>
          )}
          <button
            type="button"
            className="artifact-graph-export-dismiss-btn"
            data-testid="graph-export-dismiss-btn"
            aria-label={g.videoExport.dismissAria}
            onClick={handleDismissExportFeedback}
          >
            ×
          </button>
        </div>
      )}

      {/* Bottom Time-Travel Replay Bar: ultra-slim collapsed bar in card mode, expandable on click */}
      {!isReplayExpanded ? (
        <div
          className={[
            'artifact-graph-replay-collapsed',
            isMilestoneStep ? 'is-milestone-step' : '',
          ]
            .filter(Boolean)
            .join(' ')}
          data-testid="graph-replay-collapsed"
          data-milestone-step={isMilestoneStep ? 'true' : 'false'}
          title={stepCaption || undefined}
        >
          {isMilestoneStep && (
            <span
              key={shouldAnimateMilestone ? `milestone-compact-${motionEpoch}` : 'milestone-compact'}
              className={[
                'artifact-graph-milestone-badge',
                'artifact-graph-milestone-badge--compact',
                shouldAnimateMilestone ? 'is-milestone-entering' : '',
              ]
                .filter(Boolean)
                .join(' ')}
              data-testid="graph-milestone-badge"
              data-milestone-title={activeMilestone?.title ?? undefined}
            >
              <span aria-hidden="true">★</span>
              <span>{g.milestoneBadge}</span>
            </span>
          )}
          <div
            className="artifact-graph-slim-progress"
            role="presentation"
            onClick={() => setReplayExpanded(true)}
          >
            <div
              className="artifact-graph-slim-progress-fill"
              style={{ width: `${progressPercent}%` }}
            />
          </div>

          <span className="artifact-graph-slim-step" data-testid="graph-replay-counter">
            {currentStep}/{totalSteps}
          </span>

          {isExportingVideo ? (
            <div
              className="artifact-graph-export-inline"
              data-testid="graph-export-progress"
              data-export-stage={exportState.stage}
            >
              <span className="artifact-graph-export-meter" aria-hidden="true">
                <span
                  className="artifact-graph-export-meter-fill"
                  style={{ width: `${exportState.percent}%` }}
                />
              </span>
              <span className="artifact-graph-export-progress-text">
                {exportProgressLabel}
              </span>
              <button
                type="button"
                className="artifact-graph-export-cancel-btn"
                data-testid="graph-export-cancel-btn"
                onClick={handleCancelVideoExport}
              >
                {g.videoExport.cancelBtn}
              </button>
            </div>
          ) : (
            <>
              {isHistorical && (
                <button
                  type="button"
                  className="artifact-graph-historical-btn artifact-graph-historical-btn--compact"
                  data-testid="graph-replay-historical-btn"
                  onClick={() => {
                    setIsPlaying(false);
                    setReplaySeq(null);
                  }}
                >
                  {g.jumpToLatestBtn}
                </button>
              )}

              <button
                type="button"
                className="artifact-graph-replay-toggle-btn"
                data-testid="graph-replay-toggle-btn"
                data-expanded="false"
                onClick={() => setReplayExpanded(true)}
              >
                ▶ {g.replayExpandBtn}
              </button>
            </>
          )}
        </div>
      ) : (
        <div className="artifact-graph-replay-bar" data-testid="graph-replay-bar" data-expanded="true">
          <div className="artifact-graph-replay-controls">
            <button
              type="button"
              className={`artifact-graph-replay-btn ${isPlaying ? 'is-playing' : ''}`}
              data-testid="graph-replay-play-btn"
              aria-label={isPlaying ? g.replayPauseAria : g.replayPlayAria}
              disabled={totalSteps <= 1 || isExportingVideo}
              onClick={handleTogglePlay}
            >
              {isPlaying ? '❚❚' : '▶'}
            </button>

            <button
              type="button"
              className="artifact-graph-replay-btn"
              data-testid="graph-replay-speed-btn"
              data-speed={String(playbackSpeed)}
              title={g.replaySpeedTitle(`${playbackSpeed}×`)}
              disabled={totalSteps <= 1 || isExportingVideo}
              onClick={() => setPlaybackSpeed((s) => nextPlaybackSpeed(s))}
            >
              {playbackSpeed}×
            </button>

            <button
              type="button"
              className="artifact-graph-replay-btn"
              data-testid="graph-replay-prev-btn"
              aria-label={g.replayPrevAria}
              disabled={totalSteps <= 1 || currentStep <= 1}
              onClick={handleStepPrev}
            >
              ◀
            </button>

            <input
              type="range"
              className="artifact-graph-replay-slider"
              data-testid="graph-replay-slider"
              aria-label={g.replaySliderAria}
              min={totalSteps > 0 ? 1 : 0}
              max={Math.max(1, totalSteps)}
              step={1}
              value={currentStep}
              disabled={totalSteps <= 1}
              onChange={(e) => handleSliderChange(Number(e.target.value))}
            />

            <button
              type="button"
              className="artifact-graph-replay-btn"
              data-testid="graph-replay-next-btn"
              aria-label={g.replayNextAria}
              disabled={totalSteps <= 1 || currentStep >= totalSteps}
              onClick={handleStepNext}
            >
              ▶
            </button>

            <span className="artifact-graph-replay-counter" data-testid="graph-replay-counter">
              {g.stepCounter(currentStep, totalSteps)}
            </span>

            {isHistorical && (
              <button
                type="button"
                className="artifact-graph-historical-btn"
                data-testid="graph-replay-historical-btn"
                onClick={() => {
                  setIsPlaying(false);
                  setReplaySeq(null);
                }}
              >
                {g.replayingBadge} · {g.jumpToLatestBtn}
              </button>
            )}

            {isExportingVideo ? (
              <div
                className="artifact-graph-export-inline"
                data-testid="graph-export-progress"
                data-export-stage={exportState.stage}
              >
                <span className="artifact-graph-export-meter" aria-hidden="true">
                  <span
                    className="artifact-graph-export-meter-fill"
                    style={{ width: `${exportState.percent}%` }}
                  />
                </span>
                <span className="artifact-graph-export-progress-text">
                  {exportProgressLabel}
                </span>
                <button
                  type="button"
                  className="artifact-graph-export-cancel-btn"
                  data-testid="graph-export-cancel-btn"
                  onClick={handleCancelVideoExport}
                >
                  {g.videoExport.cancelBtn}
                </button>
              </div>
            ) : (
              <button
                type="button"
                className="artifact-graph-tool-btn artifact-graph-export-btn"
                data-testid="graph-export-video-btn"
                title={g.videoExport.exportBtnTitle}
                disabled={!canExportVideo}
                onClick={() => void handleStartVideoExport()}
              >
                <span aria-hidden="true">◉</span> {g.videoExport.exportBtn}
              </button>
            )}

            {onRequestFork && (
              <button
                type="button"
                className="artifact-graph-fork-btn"
                data-testid="graph-fork-btn"
                disabled={totalSteps === 0}
                onClick={() => triggerFork(null)}
              >
                ⑂ {compact ? g.forkFromStepShortBtn : g.forkFromStepBtn(currentStep)}
              </button>
            )}

            {mode === 'card' && (
              <button
                type="button"
                className="artifact-graph-replay-toggle-btn"
                data-testid="graph-replay-toggle-btn"
                data-expanded="true"
                onClick={() => setReplayExpanded(false)}
              >
                {g.replayCollapseBtn}
              </button>
            )}
          </div>

          {(stepCaption || isMilestoneStep || (layout && layout.rejectedHiddenCount > 0)) && (
            <div
              className={[
                'artifact-graph-replay-caption-row',
                isMilestoneStep ? 'is-milestone-step' : '',
              ]
                .filter(Boolean)
                .join(' ')}
              data-milestone-step={isMilestoneStep ? 'true' : 'false'}
            >
              {isMilestoneStep && (
                <span
                  key={shouldAnimateMilestone ? `milestone-badge-${motionEpoch}` : 'milestone-badge'}
                  className={[
                    'artifact-graph-milestone-badge',
                    shouldAnimateMilestone ? 'is-milestone-entering' : '',
                  ]
                    .filter(Boolean)
                    .join(' ')}
                  data-testid="graph-milestone-badge"
                  data-milestone-title={activeMilestone?.title ?? undefined}
                >
                  <span aria-hidden="true">★</span>
                  <span>{g.milestoneBadge}</span>
                </span>
              )}
              <span
                key={shouldAnimateMilestone ? `milestone-caption-${motionEpoch}` : 'replay-caption'}
                className={[
                  'artifact-graph-replay-caption',
                  isMilestoneStep ? 'is-milestone-caption' : '',
                  shouldAnimateMilestone ? 'is-milestone-entering' : '',
                ]
                  .filter(Boolean)
                  .join(' ')}
                data-testid="graph-replay-caption"
                title={stepCaption}
              >
                {stepCaption}
              </span>
              {layout && layout.rejectedHiddenCount > 0 && (
                <span className="artifact-graph-node-seq">
                  {g.rejectedHiddenSummary(layout.rejectedHiddenCount)}
                </span>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
