import React, { useCallback, useEffect, useRef, useState } from 'react';
import { copyTextToClipboard } from '../canvas-runtime/acpSessionTimeline';
import {
  actionRequiresConfirm,
  resolveActionKind,
} from '../canvas-runtime/aiActionRuntime';
import {
  ARTIFACT_SOURCE_BAR_HEIGHT,
  extractArtifactCopyText,
  formatArtifactLiveStatusLabel,
  formatArtifactSourceCopy,
  getArtifactKindBadgeLabel,
  getArtifactLiveStatus,
  hasArtifactLiveProposal,
  isSafeArtifactUrl,
} from '../canvas-runtime/artifactDeliverables';
import {
  isFileBackedArtifact,
  type ArtifactSourceUiState,
} from '../canvas-runtime/artifactSourceFiles';
import type { ParentCardResolution } from '../canvas-runtime/acpLineage';
import type { GraphForkRequestPayload } from '../canvas-runtime/artifactGraph';
import '../styles/artifact-card.css';
import '../styles/archived-artifacts.css';
import '../styles/artifact-locate-highlight.css';
import '../styles/context-sharing.css';
import '../styles/pinned-cards.css';
import '../styles/canvas-offscreen-perf.css';
import { getVisibleBarActions } from '../canvas-runtime/AutoLayout';
import {
  WIDGET_ACTION_BAR_HEIGHT,
  WIDGET_FRAME_BORDER_PX,
  WIDGET_HEADER_HEIGHT,
} from '../canvas-runtime/canvasInteraction';
import {
  extractArtifactSemanticModel,
  extractWidgetSemanticModel,
  type SemanticZoomLod,
} from '../canvas-runtime/semanticZoom';
import {
  clampPinnedPosition,
  type PinnedSafeInsets,
  type ViewportDimensions,
} from '../canvas-runtime/pinnedLayout';
import {
  evaluateWidgetConfigReadiness,
  hasConfigSchemaFields,
} from '../canvas-runtime/configSchema';
import { resolvePackageHtml } from '../canvas-runtime/HtmlSandboxProtocol';
import type { AcpSessionCardRecord, ActionSpec, CanvasLayoutItem, RenderedBox } from '@contracts';
import type { ActionExecutionOutcome } from '../canvas-runtime/aiActionRuntime';
import { toPlainRecord, type WidgetBundleDto } from '../canvas-runtime/canvasSync';
import type { ResizeCorner } from '../canvas-runtime/Viewport';
import type { ResizingPreviewState } from '../hooks/useCanvasGestures';
import type { ActionAdoptSignal, CardAiRunState } from '../hooks/useCardAiActions';
import {
  resolveWidgetActionLabel,
  resolveWidgetActions,
  resolveWidgetConfigSchema,
  resolveWidgetName,
  useI18n,
} from '@shared/i18n';
import type { TargetWidgetContext } from '@features/agent';
import { useDeveloperMode } from '@shared/lib/developerMode';
import type { DesignTokens } from '@shared/theme/tokens';
import { EMPTY_WIDGET_STATE, useWidgetState } from '../state/widgetRuntimeStore';
import { ArtifactGraphCard } from './ArtifactGraphCard';
import type { MonitorFeedbackPillState } from '../canvas-runtime/monitorFeedback';
import { MonitorFeedbackPill } from './MonitorFeedbackPill';
import {
  ArtifactSourceFileControls,
  ArtifactSourceMissingBanner,
} from './ArtifactSourceFileControls';
import { CanvasCard } from './CanvasCard';
import { CardAiResultPanel } from './CardAiResultPanel';
import { CardResizeHandles } from './CardResizeHandles';
import { HtmlSandboxCard } from './HtmlSandboxCard';
import { PinToggleButton } from './PinToggleButton';
import { RichArtifactView } from './RichArtifactView';
import { SchemaCard } from './SchemaCard';
import { SemanticCardShell } from './SemanticCardShell';
import { SvgCard } from './SvgCard';
import { WidgetSetupCard } from './WidgetSetupCard';

export interface WidgetAlertHighlight {
  historyId: string;
  ruleId: string;
  ruleName: string;
  title: string;
  body: string;
  firedAt: number;
}

interface WidgetCardFrameProps {
  bundle: WidgetBundleDto & { layout: CanvasLayoutItem };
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
  artifactSourceInfo?: ParentCardResolution | null;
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
  onFocusSourceSession?: (info: ParentCardResolution) => void;
  onOpenArtifactFocus?: (widgetId: string) => void;
  onRequestGraphFork?: (payload: GraphForkRequestPayload) => void;
  artifactLiveBusy?: boolean;
  artifactLivePulseSeq?: number;
  monitorFeedbackPill?: MonitorFeedbackPillState | null;
  onRequestActivateArtifactLive?: (widgetId: string) => void;
  onToggleArtifactFeedback?: (widgetId: string, enabled: boolean) => void;
  onLocateFeedbackSession?: (session: AcpSessionCardRecord) => void;
  onPauseArtifactLive?: (widgetId: string) => void;
  onRefreshArtifactLive?: (widgetId: string) => void;
  onPromoteArtifact?: (widgetId: string) => void;
  onArchiveArtifact?: (widgetId: string) => void;
  artifactSourceState?: ArtifactSourceUiState | null;
  onReloadArtifactSource?: (widgetId: string) => void;
  onRevealArtifactSourceFile?: (widgetId: string) => void;
  onExportArtifactFile?: (widgetId: string) => void;
  onShiftSelectPointerDown: (widgetId: string, e: React.PointerEvent<HTMLDivElement>) => void;
  onActivateCard?: (widgetId: string) => void;
  onDragStart: (widgetId: string, e: React.PointerEvent<HTMLDivElement>) => void;
  onResizeStart: (
    layout: CanvasLayoutItem,
    e: React.PointerEvent<HTMLDivElement>,
    corner?: ResizeCorner,
  ) => void;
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
  onTogglePin?: (widgetId: string) => void;
  pinActive?: boolean;
  edgePromotedFromPinned?: boolean;
  pinnedViewportBounds?: {
    viewportSize: ViewportDimensions;
    insets?: Partial<PinnedSafeInsets>;
  };
  onRequestUnhide?: () => void;
  developerMode?: boolean;
  zoomLod?: SemanticZoomLod;
  offscreenCulled?: boolean;
  zoneCollapsed?: boolean;
  onDiveInCard?: (box: RenderedBox) => void;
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
  artifactSourceInfo = null,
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
  onFocusSourceSession,
  onOpenArtifactFocus,
  onRequestGraphFork,
  artifactLiveBusy = false,
  artifactLivePulseSeq = 0,
  monitorFeedbackPill = null,
  onRequestActivateArtifactLive,
  onToggleArtifactFeedback,
  onLocateFeedbackSession,
  onPauseArtifactLive,
  onRefreshArtifactLive,
  onPromoteArtifact,
  onArchiveArtifact,
  artifactSourceState = null,
  onReloadArtifactSource,
  onRevealArtifactSourceFile,
  onExportArtifactFile,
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
}) {
  const { resolvedLocale, t } = useI18n();
  const wf = t.widgetFrame;
  const ac = t.artifactCard;
  const isDevMode = useDeveloperMode(developerMode);
  const [artifactCopied, setArtifactCopied] = useState(false);
  const artifactCopyTimerRef = useRef<number | null>(null);
  const [isLivePulsing, setIsLivePulsing] = useState(false);
  const livePulseTimerRef = useRef<number | null>(null);
  const lastLivePulseSignalRef = useRef<string | null>(null);

  useEffect(() => {
    return () => {
      if (artifactCopyTimerRef.current !== null) {
        window.clearTimeout(artifactCopyTimerRef.current);
      }
      if (livePulseTimerRef.current !== null) {
        window.clearTimeout(livePulseTimerRef.current);
      }
    };
  }, []);

  const id = bundle.package.manifest.id;
  const subscribedWidgetState = useWidgetState(widgetStateProp === undefined ? id : null);
  const widgetState =
    widgetStateProp ??
    subscribedWidgetState ??
    (bundle.state?.state !== undefined ? toPlainRecord(bundle.state.state) : EMPTY_WIDGET_STATE);
  const artifact = bundle.package.manifest.artifact ?? null;
  const artifactLiveStatus = getArtifactLiveStatus(artifact);
  const artifactHasLiveProposal = hasArtifactLiveProposal(artifact);
  const artifactLiveLabel =
    artifact && artifactLiveStatus === 'active'
      ? formatArtifactLiveStatusLabel(bundle.package.manifest, resolvedLocale)
      : null;
  const hasPullSources = (bundle.package.manifest.sources?.length ?? 0) > 0;
  const livePulseTs =
    typeof widgetState.livePulseTs === 'number' ? widgetState.livePulseTs : 0;
  const livePulseSignal = `${artifactLivePulseSeq}:${livePulseTs}`;

  useEffect(() => {
    if (lastLivePulseSignalRef.current === null) {
      lastLivePulseSignalRef.current = livePulseSignal;
      return;
    }
    if (lastLivePulseSignalRef.current === livePulseSignal) {
      return;
    }
    lastLivePulseSignalRef.current = livePulseSignal;
    if (!artifact || artifactLiveStatus !== 'active' || windowHidden) {
      return;
    }
    setIsLivePulsing(true);
    if (livePulseTimerRef.current !== null) {
      window.clearTimeout(livePulseTimerRef.current);
    }
    livePulseTimerRef.current = window.setTimeout(() => {
      livePulseTimerRef.current = null;
      setIsLivePulsing(false);
    }, 650);
  }, [artifact, artifactLiveStatus, livePulseSignal, windowHidden]);
  const safeArtifactUrl = artifact ? isSafeArtifactUrl(artifact.sourceUrl) : null;
  const artifactSourceCopy =
    artifact && artifactSourceInfo
      ? formatArtifactSourceCopy(artifactSourceInfo, resolvedLocale)
      : null;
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

  const displayW = isResizingThis && resizingPreview ? resizingPreview.w : layout.w;
  const displayH = isResizingThis && resizingPreview ? resizingPreview.h : layout.h;
  const activeResizeCorner = isResizingThis && resizingPreview ? resizingPreview.corner : null;
  const baseOuterW = layout.w + WIDGET_FRAME_BORDER_PX;
  const baseOuterH =
    layout.h +
    WIDGET_HEADER_HEIGHT +
    (artifact ? ARTIFACT_SOURCE_BAR_HEIGHT : 0) +
    (barActions.length > 0 ? 40 : 0) +
    WIDGET_FRAME_BORDER_PX;
  const clampedOrigin =
    isPinned && pinnedViewportBounds
      ? clampPinnedPosition(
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

  const handleCopyArtifactContent = async () => {
    const content = extractArtifactCopyText(bundle, widgetState);
    if (!content) return;
    const ok = await copyTextToClipboard(content);
    if (!ok) return;
    setArtifactCopied(true);
    if (artifactCopyTimerRef.current !== null) {
      window.clearTimeout(artifactCopyTimerRef.current);
    }
    artifactCopyTimerRef.current = window.setTimeout(() => {
      artifactCopyTimerRef.current = null;
      setArtifactCopied(false);
    }, 1800);
  };

  const handleFrameRef = useCallback(
    (node: HTMLDivElement | null) => {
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
    (artifact ? ARTIFACT_SOURCE_BAR_HEIGHT : 0) +
    (artifact && monitorFeedbackPill ? 26 : 0) +
    (readiness.ready && barActions.length > 0 ? WIDGET_ACTION_BAR_HEIGHT : 0) +
    WIDGET_FRAME_BORDER_PX;
  const semanticShellHeight =
    displayH +
    WIDGET_HEADER_HEIGHT +
    (artifact ? ARTIFACT_SOURCE_BAR_HEIGHT : 0) +
    (readiness.ready && barActions.length > 0 ? WIDGET_ACTION_BAR_HEIGHT : 0);

  const semanticModel =
    effectiveLod !== 'detail'
      ? artifact
        ? extractArtifactSemanticModel({
            bundle,
            widgetState,
            hasAlert: Boolean(alertHighlight),
            locale: resolvedLocale,
          })
        : extractWidgetSemanticModel({
            bundle,
            widgetState,
            hasAlert: Boolean(alertHighlight),
            readiness,
            locale: resolvedLocale,
          })
      : null;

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

  const handleActivateThisCard = useCallback(() => {
    onActivateCard?.(id);
  }, [id, onActivateCard]);

  return (
    <div
      ref={handleFrameRef}
      data-widget-id={id}
      data-zoom-lod={effectiveLod}
      data-semantic-tone={semanticModel?.tone}
      data-artifact-card={artifact ? 'true' : undefined}
      data-artifact-kind={artifact ? artifact.kind : undefined}
      data-artifact-version={artifact ? artifact.version : undefined}
      data-artifact-live-status={artifact ? artifactLiveStatus : undefined}
      data-artifact-live-pulsing={artifact && isLivePulsing ? 'true' : undefined}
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
        artifact ? 'widget-frame-artifact' : '',
        isSelected ? 'widget-frame-selected' : '',
        isPinned ? 'widget-frame-pinned' : '',
        isLineageHighlighted ? 'artifact-lineage-highlighted' : '',
        isLineageDimmed ? 'acp-lineage-dimmed' : '',
        isLineageSpawning ? 'artifact-lineage-spawning' : '',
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
          if (artifact) {
            onOpenArtifactFocus?.(id);
          }
        }}
      >
        <span
          className="widget-bar-title"
          title={isDevMode ? `${widgetTitle} (${id})` : widgetTitle}
        >
          {widgetTitle}
        </span>
        <div className="widget-bar-actions" onPointerDown={(e) => e.stopPropagation()}>
          {artifact && onOpenArtifactFocus && (
            <button
              type="button"
              className="mini-btn artifact-mini-action-btn"
              data-testid="artifact-focus-btn"
              title={ac.focusBtnTitle}
              aria-label={ac.focusBtnAria(widgetTitle)}
              onClick={() => onOpenArtifactFocus(id)}
            >
              <svg width="11" height="11" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <path
                  d="M9.5 2.5h4v4M6.5 13.5h-4v-4M13.5 2.5 9 7M2.5 13.5 7 9"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </button>
          )}
          {artifact && (
            <button
              type="button"
              className={`mini-btn artifact-mini-action-btn ${artifactCopied ? 'is-copied' : ''}`}
              data-testid="artifact-copy-btn"
              data-copied={artifactCopied ? 'true' : 'false'}
              title={artifactCopied ? ac.copiedBtnLabel : ac.copyBtnTitle}
              aria-label={ac.copyBtnAria(widgetTitle)}
              onClick={() => void handleCopyArtifactContent()}
            >
              {artifactCopied ? (
                <svg width="11" height="11" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                  <path
                    d="M3.25 8.5 6.5 11.75 12.75 4.5"
                    stroke="currentColor"
                    strokeWidth="1.6"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              ) : (
                <svg width="11" height="11" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                  <rect
                    x="5.5"
                    y="5.5"
                    width="8"
                    height="8"
                    rx="1.25"
                    stroke="currentColor"
                    strokeWidth="1.35"
                  />
                  <path
                    d="M3.5 10.5H3A1.25 1.25 0 0 1 1.75 9.25v-6A1.25 1.25 0 0 1 3 2h6A1.25 1.25 0 0 1 10.25 3.25v.5"
                    stroke="currentColor"
                    strokeWidth="1.35"
                    strokeLinecap="round"
                  />
                </svg>
              )}
            </button>
          )}
          {artifact && onArchiveArtifact && (
            <button
              type="button"
              className="mini-btn artifact-mini-action-btn"
              data-testid="artifact-archive-btn"
              title={ac.archiveBtnTitle}
              aria-label={ac.archiveBtnAria(widgetTitle)}
              onClick={() => onArchiveArtifact(id)}
            >
              <svg width="11" height="11" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <rect
                  x="2"
                  y="2.5"
                  width="12"
                  height="3"
                  rx="0.8"
                  stroke="currentColor"
                  strokeWidth="1.35"
                />
                <path
                  d="M3.2 5.5V12.5C3.2 13.05 3.65 13.5 4.2 13.5H11.8C12.35 13.5 12.8 13.05 12.8 12.5V5.5M6.3 8.5H9.7"
                  stroke="currentColor"
                  strokeWidth="1.35"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </button>
          )}
          {artifact && safeArtifactUrl && (
            <a
              className="mini-btn artifact-mini-action-btn"
              data-testid="artifact-open-url-btn"
              href={safeArtifactUrl}
              target="_blank"
              rel="noopener noreferrer"
              title={ac.openLinkBtnTitle}
              aria-label={ac.openLinkBtnAria(widgetTitle)}
              onClick={(e) => e.stopPropagation()}
            >
              <svg width="11" height="11" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <path
                  d="M6.5 3.5H3.75A1.25 1.25 0 0 0 2.5 4.75v7.5A1.25 1.25 0 0 0 3.75 13.5h7.5a1.25 1.25 0 0 0 1.25-1.25V9.5M9.5 2.5h4v4M13.5 2.5 7.5 8.5"
                  stroke="currentColor"
                  strokeWidth="1.4"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </a>
          )}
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
            title={wf.editWithAgentTitle(widgetTitle)}
            aria-label={wf.editWithAgentAria(widgetTitle)}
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

      {artifact && (
        <div
          className="artifact-source-bar"
          data-testid="artifact-source-bar"
          onPointerDown={(e) => e.stopPropagation()}
        >
          <span
            className="artifact-kind-badge"
            data-artifact-badge-kind={artifact.kind}
            data-testid="artifact-kind-badge"
          >
            {getArtifactKindBadgeLabel(artifact.kind, resolvedLocale)}
          </span>
          <span
            className="artifact-version-pill"
            data-testid="artifact-version-pill"
            title={isDevMode ? `${artifact.artifactId} · v${artifact.version}` : undefined}
          >
            {ac.versionBadge(artifact.version ?? 1)}
          </span>
          {artifactSourceCopy &&
            artifactSourceInfo &&
            (artifactSourceInfo.clickable && onFocusSourceSession ? (
              <button
                type="button"
                className="artifact-source-link artifact-source-link--clickable"
                data-testid="artifact-source-session-link"
                data-source-status={artifactSourceInfo.status}
                title={artifactSourceCopy.tooltip}
                onClick={() => onFocusSourceSession(artifactSourceInfo)}
              >
                {artifactSourceCopy.label}
              </button>
            ) : (
              <span
                className={`artifact-source-link ${
                  artifactSourceInfo.status === 'missing'
                    ? 'artifact-source-link--orphan'
                    : 'artifact-source-link--muted'
                }`}
                data-testid="artifact-source-session-link"
                data-source-status={artifactSourceInfo.status}
                title={artifactSourceCopy.tooltip}
              >
                {artifactSourceCopy.label}
              </span>
            ))}
          {artifactHasLiveProposal && artifactLiveStatus !== 'active' && onRequestActivateArtifactLive && (
            <div className="artifact-live-controls">
              <button
                type="button"
                className="artifact-live-btn artifact-live-btn--enable"
                data-testid="artifact-live-enable-btn"
                data-live-status={artifactLiveStatus}
                disabled={artifactLiveBusy}
                title={
                  artifactLiveStatus === 'pending_approval'
                    ? ac.live.enableBtnTitle
                    : ac.live.resumeBtnTitle
                }
                onClick={() => onRequestActivateArtifactLive(id)}
              >
                <span className="artifact-live-spark" aria-hidden="true">
                  ●
                </span>
                <span>
                  {artifactLiveStatus === 'pending_approval'
                    ? ac.live.enableBtn
                    : ac.live.resumeBtn}
                </span>
              </button>
            </div>
          )}
          {artifactLiveStatus === 'active' && (
            <div className="artifact-live-controls" data-testid="artifact-live-controls">
              <span
                className="artifact-live-status-chip"
                data-testid="artifact-live-status-chip"
                data-pulsing={isLivePulsing && !windowHidden ? 'true' : 'false'}
              >
                <span
                  className={`artifact-live-dot ${isLivePulsing && !windowHidden ? 'is-pulsing' : ''}`}
                  aria-hidden="true"
                />
                <span>{artifactLiveLabel}</span>
              </span>
              {hasPullSources && onRefreshArtifactLive && (
                <button
                  type="button"
                  className="artifact-live-btn artifact-live-btn--icon"
                  data-testid="artifact-live-refresh-btn"
                  disabled={artifactLiveBusy}
                  title={ac.live.refreshBtnTitle}
                  aria-label={ac.live.refreshBtnAria(widgetTitle)}
                  onClick={() => onRefreshArtifactLive(id)}
                >
                  ↻
                </button>
              )}
              {onPauseArtifactLive && (
                <button
                  type="button"
                  className="artifact-live-btn"
                  data-testid="artifact-live-pause-btn"
                  disabled={artifactLiveBusy}
                  title={ac.live.pauseBtnTitle}
                  onClick={() => onPauseArtifactLive(id)}
                >
                  {ac.live.pauseBtn}
                </button>
              )}
              {onPromoteArtifact && (
                <button
                  type="button"
                  className="artifact-live-btn artifact-live-btn--promote"
                  data-testid="artifact-live-promote-btn"
                  disabled={artifactLiveBusy}
                  title={ac.live.promoteBtnTitle}
                  onClick={() => onPromoteArtifact(id)}
                >
                  {ac.live.promoteBtn}
                </button>
              )}
            </div>
          )}
          {isFileBackedArtifact(artifact) && (
            <ArtifactSourceFileControls
              widgetId={id}
              title={widgetTitle}
              artifact={artifact}
              sourceState={artifactSourceState}
              variant="card"
              developerMode={isDevMode}
              onReloadSource={onReloadArtifactSource}
              onRevealSourceFile={onRevealArtifactSourceFile}
              onExportFile={onExportArtifactFile}
            />
          )}
        </div>
      )}

      {artifact && isFileBackedArtifact(artifact) && artifactSourceState?.status === 'missing' && (
        <ArtifactSourceMissingBanner sourcePath={artifact.sourcePath} variant="card" />
      )}

      {artifact && monitorFeedbackPill && (
        <MonitorFeedbackPill
          widgetId={id}
          pill={monitorFeedbackPill}
          busy={artifactLiveBusy}
          developerMode={isDevMode}
          onToggleFeedback={onToggleArtifactFeedback}
          onLocateSession={onLocateFeedbackSession}
        />
      )}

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
        ) : artifact?.kind === 'graph' ? (
          <ArtifactGraphCard
            widgetId={id}
            artifactId={artifact.artifactId}
            title={widgetTitle}
            sourceSessionId={artifact.sourceSessionId ?? null}
            widgetState={widgetState}
            permissions={bundle.package.manifest.permissions}
            mode="card"
            windowHidden={windowHidden}
            isCardSelected={isSelected}
            isCanvasZoomPassThrough={isCanvasZoomPassThrough}
            onActivateCard={handleActivateThisCard}
            onRequestFork={onRequestGraphFork}
            onOpenFocus={onOpenArtifactFocus ? () => onOpenArtifactFocus(id) : undefined}
          />
        ) : bundle.package.manifest.renderer === 'svg' ? (
          <SvgCard title={widgetTitle} state={widgetState} />
        ) : artifact?.kind === 'rich' ? (
          <RichArtifactView
            widgetId={id}
            artifactId={artifact.artifactId}
            artifactVersion={artifact.version ?? 1}
            title={widgetTitle}
            widgetState={widgetState}
            permissions={bundle.package.manifest.permissions}
            mode="card"
            windowHidden={windowHidden}
            onStateChange={onUpdateWidgetState ? handleSchemaStateChange : undefined}
          />
        ) : (
          <SchemaCard
            title={widgetTitle}
            state={widgetState}
            permissions={bundle.package.manifest.permissions}
            onStateChange={onUpdateWidgetState ? handleSchemaStateChange : undefined}
          />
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
});
