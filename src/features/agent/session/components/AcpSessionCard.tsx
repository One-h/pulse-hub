import React, { useCallback, useEffect, useState } from 'react';
import {
  ACP_CARD_MIN_CONTENT_HEIGHT,
  WIDGET_FRAME_BORDER_PX,
  WIDGET_HEADER_HEIGHT,
  type AcpPermissionDecision,
  type AcpPermissionMode,
  type AcpPromptAttachment,
  type AcpSessionCardRecord,
  type RenderedBox,
} from '@contracts';
import {
  canvasGeometry,
  CardResizeHandles,
  PinToggleButton,
  SemanticCardShell,
  type CardRenderProps,
  type DragPreviewState,
  type ResizeCorner,
  type ResizingPreviewState,
  type SemanticZoomLod,
} from '@features/canvas';
import { computeAcpCardRenderedBox } from '../model/acpCardGeometry';
import { extractAcpSemanticModel } from '../model/acpSemantic';
import type { RunQueuedPromptOptions } from '../model/acpTypes';
import {
  createInitialAcpRuntimeState,
  deriveDefaultAcpCardTitle,
  getAcpEngineMeta,
  getAcpStatusMeta,
  getPendingPermissions,
  isDblClickInteractiveTarget,
  type AcpSessionRuntimeState,
} from '../../timeline/model/acpSessionTimeline';
import {
  formatParentLineageBadgeCopy,
  type ParentCardResolution,
} from '../../lineage/model/acpLineage';
import type {
  ResolvedTimelineArtifact,
  ResolveTimelineArtifactFn,
} from '../../timeline/model/acpTimelineArtifactLink';
import { useI18n } from '@shared/i18n';
import { useAcpSessionRuntime } from '../model/acpRuntimeStore';
import { AcpCwdBadge } from './AcpCwdBadge';
import { AcpInlineTitle } from './AcpInlineTitle';
import { AcpSessionControls } from './AcpSessionControls';
import { AcpTimelineView } from '../../timeline/components/AcpTimelineView';
import './acp-session-card.css';
import '../../lineage/components/acp-lineage.css';
import '@features/artifacts';

export interface AcpSessionCardProps {
  session: AcpSessionCardRecord;
  runtime?: AcpSessionRuntimeState;
  activeCanvasId?: string;
  activeCanvasName?: string;
  windowHidden?: boolean;
  isSelected: boolean;
  isLocateHighlighted?: boolean;
  focusInputNonce?: number;
  isLineageHighlighted?: boolean;
  isLineageDimmed?: boolean;
  isLineageSpawning?: boolean;
  parentInfo?: ParentCardResolution | null;
  childCount?: number;
  linkedArtifactsTotal?: number;
  linkedArtifactsVisible?: number;
  arrivingColor?: string;
  dragPreview: DragPreviewState | null;
  resizingPreview: ResizingPreviewState | null;
  onHoverCard?: (sessionId: string | null, leftSessionId?: string) => void;
  onFocusParentSession?: (parentInfo: ParentCardResolution) => void;
  onFocusFamily?: (sessionId: string) => void;
  onToggleArtifactsCollapse?: (sessionId: string) => void;
  onGatherLinkedArtifacts?: (sessionId: string) => void;
  onShiftSelectPointerDown: (id: string, e: React.PointerEvent<HTMLDivElement>) => void;
  onDragStart: (id: string, e: React.PointerEvent<HTMLDivElement>) => void;
  onResizeStart: (
    session: AcpSessionCardRecord,
    e: React.PointerEvent<HTMLDivElement>,
    corner?: ResizeCorner,
  ) => void;
  onOpenFocus: (sessionId: string) => void;
  onRenameTitle?: (sessionId: string, nextTitle: string) => void | Promise<void>;
  onMarkRead?: (sessionId: string) => void;
  onDelete: (sessionId: string) => void | Promise<void>;
  onSendPrompt: (
    sessionId: string,
    text: string,
    attachments?: AcpPromptAttachment[],
    wireText?: string,
  ) => void | Promise<void>;
  onCancelTurn: (sessionId: string) => void | Promise<void>;
  onRespondPermission: (
    sessionId: string,
    requestId: string,
    decision: AcpPermissionDecision,
  ) => void | Promise<void>;
  onChangeModel?: (sessionId: string, modelId: string) => void | Promise<void>;
  onChangeThoughtLevel?: (sessionId: string, thoughtLevel: string) => void | Promise<void>;
  onChangePermissionMode?: (sessionId: string, mode: AcpPermissionMode) => void | Promise<void>;
  onToggleAutoDeliverArtifacts?: (sessionId: string, enabled: boolean) => void | Promise<void>;
  canvasObserverEnabled?: boolean;
  onToggleObserverPaused?: (sessionId: string, paused: boolean) => void | Promise<void>;
  onRunQueuedPrompt?: (
    sessionId: string,
    index: number,
    options?: RunQueuedPromptOptions,
  ) => void | Promise<void>;
  onRemoveQueuedPrompt: (sessionId: string, index: number) => void;
  onLoadEarlierHistory?: (sessionId: string) => void | Promise<void>;
  resolveTimelineArtifact?: ResolveTimelineArtifactFn;
  onLocateTimelineArtifact?: (resolved: ResolvedTimelineArtifact) => void | Promise<void>;
  onTogglePin?: (sessionId: string) => void;
  pinActive?: boolean;
  edgePromotedFromPinned?: boolean;
  pinnedViewportBounds?: CardRenderProps['pinnedViewportBounds'];
  cardRefCallback?: (id: string, el: HTMLDivElement | null) => void;
  zoomLod?: SemanticZoomLod;
  offscreenCulled?: boolean;
  zoneCollapsed?: boolean;
  onDiveInCard?: (box: RenderedBox) => void;
}

const NOOP_CHANGE_MODEL = () => undefined;
const NOOP_CHANGE_PERMISSION_MODE = () => undefined;
const fallbackCardRuntimeCache = new WeakMap<AcpSessionCardRecord, AcpSessionRuntimeState>();

function getFallbackCardRuntime(session: AcpSessionCardRecord): AcpSessionRuntimeState {
  let cached = fallbackCardRuntimeCache.get(session);
  if (!cached) {
    cached = createInitialAcpRuntimeState(
      session.status,
      session.lastError ?? null,
      session.timeline ?? [],
    );
    fallbackCardRuntimeCache.set(session, cached);
  }
  return cached;
}

export const AcpSessionCard: React.FC<AcpSessionCardProps> = React.memo(function AcpSessionCard({
  session,
  runtime: runtimeProp,
  activeCanvasId,
  activeCanvasName,
  windowHidden = false,
  isSelected,
  isLocateHighlighted = false,
  focusInputNonce = 0,
  isLineageHighlighted = false,
  isLineageDimmed = false,
  isLineageSpawning = false,
  parentInfo = null,
  childCount = 0,
  linkedArtifactsTotal = 0,
  linkedArtifactsVisible = 0,
  arrivingColor,
  dragPreview,
  resizingPreview,
  onHoverCard,
  onFocusParentSession,
  onFocusFamily,
  onToggleArtifactsCollapse,
  onGatherLinkedArtifacts,
  onShiftSelectPointerDown,
  onDragStart,
  onResizeStart,
  onOpenFocus,
  onRenameTitle,
  onMarkRead,
  onDelete,
  onSendPrompt,
  onCancelTurn,
  onRespondPermission,
  onChangeModel,
  onChangeThoughtLevel,
  onChangePermissionMode,
  onToggleAutoDeliverArtifacts,
  canvasObserverEnabled = false,
  onToggleObserverPaused,
  onRunQueuedPrompt,
  onRemoveQueuedPrompt,
  onLoadEarlierHistory,
  resolveTimelineArtifact,
  onLocateTimelineArtifact,
  onTogglePin,
  pinActive,
  edgePromotedFromPinned = false,
  pinnedViewportBounds,
  cardRefCallback,
  zoomLod = 'detail',
  offscreenCulled = false,
  zoneCollapsed = false,
  onDiveInCard,
}) {
  const subscribedRuntime = useAcpSessionRuntime(
    runtimeProp === undefined ? session.sessionId : null,
  );
  const runtime = runtimeProp ?? subscribedRuntime ?? getFallbackCardRuntime(session);

  const isDragged = Boolean(dragPreview?.ids.has(session.sessionId));
  const isResizing = resizingPreview?.id === session.sessionId;
  const isPinned = Boolean(session.pinned);
  const showPinActive = pinActive ?? isPinned;
  const displayW = isResizing && resizingPreview ? resizingPreview.w : session.w;
  const displayH = isResizing && resizingPreview ? resizingPreview.h : session.h;
  const activeResizeCorner = isResizing && resizingPreview ? resizingPreview.corner : null;
  const isPulseArriving = Boolean(arrivingColor);
  const clampedOrigin =
    isPinned && pinnedViewportBounds
      ? canvasGeometry.clampPinnedPosition(
          session.x,
          session.y,
          session.w + WIDGET_FRAME_BORDER_PX,
          session.h + WIDGET_HEADER_HEIGHT + WIDGET_FRAME_BORDER_PX,
          pinnedViewportBounds.viewportSize,
          pinnedViewportBounds.insets,
        )
      : { x: session.x, y: session.y };
  const displayX =
    isResizing && resizingPreview
      ? resizingPreview.x
      : isDragged && dragPreview
        ? clampedOrigin.x + dragPreview.dx
        : clampedOrigin.x;
  const displayY =
    isResizing && resizingPreview
      ? resizingPreview.y
      : isDragged && dragPreview
        ? clampedOrigin.y + dragPreview.dy
        : clampedOrigin.y;

  const [isEditingTitle, setIsEditingTitle] = useState(false);
  const [composerDraft, setComposerDraft] = useState('');

  const { resolvedLocale, t } = useI18n();
  const s = t.acpSession;
  const effectiveLod: SemanticZoomLod = isPinned ? 'detail' : zoomLod;
  const effectiveOffscreenCulled = (!isPinned && offscreenCulled) || zoneCollapsed;
  const intrinsicOuterW = displayW + WIDGET_FRAME_BORDER_PX;
  const intrinsicOuterH =
    Math.max(ACP_CARD_MIN_CONTENT_HEIGHT, displayH) +
    WIDGET_HEADER_HEIGHT +
    WIDGET_FRAME_BORDER_PX;
  const effectiveStatus = runtime.status;
  const isUnreadDone = effectiveStatus === 'done' && Boolean(runtime.hasUnreadReply);
  const hasPendingPermission = getPendingPermissions(runtime).length > 0;
  const statusMeta = getAcpStatusMeta(
    effectiveStatus,
    hasPendingPermission,
    resolvedLocale,
    isUnreadDone,
  );
  const engineMeta = getAcpEngineMeta(session.engine, resolvedLocale);
  const defaultTitle = deriveDefaultAcpCardTitle(session.engine, session.cwd, resolvedLocale);
  const displayTitle = session.title?.trim() || defaultTitle;
  const cardAriaTitle = displayTitle;

  useEffect(() => {
    if (effectiveLod === 'detail' && isSelected && isUnreadDone) {
      onMarkRead?.(session.sessionId);
    }
  }, [effectiveLod, isSelected, isUnreadDone, onMarkRead, session.sessionId]);
  const renderedBox = computeAcpCardRenderedBox({
    x: displayX,
    y: displayY,
    w: displayW,
    h: displayH,
  });
  const parentBadge = parentInfo ? formatParentLineageBadgeCopy(parentInfo, resolvedLocale) : null;
  const hasLinkedArtifacts = linkedArtifactsTotal > 0;
  const allArtifactsCollapsed = hasLinkedArtifacts && linkedArtifactsVisible === 0;
  const partiallyVisibleArtifacts =
    hasLinkedArtifacts &&
    linkedArtifactsVisible > 0 &&
    linkedArtifactsVisible < linkedArtifactsTotal;
  const artifactsToggleLabel = allArtifactsCollapsed
    ? s.artifactsExpandLabel(linkedArtifactsTotal)
    : partiallyVisibleArtifacts
      ? s.artifactsPartialCollapseLabel(linkedArtifactsVisible, linkedArtifactsTotal)
      : s.artifactsCollapseLabel(linkedArtifactsTotal);
  const artifactsToggleTitle = allArtifactsCollapsed
    ? s.artifactsExpandTitle(linkedArtifactsTotal)
    : partiallyVisibleArtifacts
      ? s.artifactsPartialCollapseTitle(linkedArtifactsVisible, linkedArtifactsTotal)
      : s.artifactsCollapseTitle(linkedArtifactsTotal);
  const hasLineageBar = Boolean(parentBadge) || childCount > 0 || hasLinkedArtifacts;

  const handleCardRef = useCallback(
    (el: HTMLDivElement | null) => {
      cardRefCallback?.(session.sessionId, el);
    },
    [cardRefCallback, session.sessionId],
  );

  const handleDoubleClickBlank = useCallback(() => {
    onOpenFocus(session.sessionId);
  }, [onOpenFocus, session.sessionId]);

  const handleCornerResizeStart = useCallback(
    (corner: ResizeCorner, e: React.PointerEvent<HTMLDivElement>) => {
      onResizeStart(session, e, corner);
    },
    [onResizeStart, session],
  );

  const semanticShellHeight = Math.max(140, displayH) + WIDGET_HEADER_HEIGHT;
  const semanticModel =
    effectiveLod !== 'detail'
      ? extractAcpSemanticModel({
          session,
          runtime,
          linkedArtifactsTotal,
          childCount,
          locale: resolvedLocale,
        })
      : null;

  const handleSemanticDragStart = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      onDragStart(session.sessionId, e);
    },
    [onDragStart, session.sessionId],
  );

  const handleDiveIn = useCallback(() => {
    onDiveInCard?.(
      computeAcpCardRenderedBox({
        x: clampedOrigin.x,
        y: clampedOrigin.y,
        w: displayW,
        h: displayH,
      }),
    );
  }, [clampedOrigin.x, clampedOrigin.y, displayH, displayW, onDiveInCard]);

  return (
    <div
      ref={handleCardRef}
      data-zoom-lod={effectiveLod}
      data-semantic-tone={semanticModel?.tone}
      className={[
        'widget-frame',
        'acp-session-card',
        `acp-status-${effectiveStatus}`,
        isUnreadDone ? 'acp-status-done-unread' : '',
        isPinned ? 'widget-frame-pinned' : '',
        isDragged ? 'dragging' : '',
        isResizing ? 'widget-frame-resizing' : '',
        isSelected ? 'widget-frame-selected' : '',
        isLocateHighlighted ? 'widget-frame-locate-highlight' : '',
        isLineageHighlighted ? 'acp-lineage-highlighted' : '',
        isLineageDimmed ? 'acp-lineage-dimmed' : '',
        isLineageSpawning ? 'acp-lineage-spawning' : '',
        isPulseArriving ? 'widget-frame-pulse-arrival' : '',
        windowHidden ? 'paused' : '',
      ]
        .filter(Boolean)
        .join(' ')}
      data-session-id={session.sessionId}
      data-selected={isSelected ? 'true' : undefined}
      data-locate-highlighted={isLocateHighlighted ? 'true' : undefined}
      data-parent-session-id={session.parentSessionId?.trim() || undefined}
      data-lineage-highlighted={isLineageHighlighted ? 'true' : undefined}
      data-lineage-dimmed={isLineageDimmed ? 'true' : undefined}
      data-lineage-spawning={isLineageSpawning ? 'true' : undefined}
      data-rendered-box={`${renderedBox.x},${renderedBox.y},${renderedBox.width},${renderedBox.height}`}
      data-pulse-arrival={isPulseArriving ? 'true' : undefined}
      data-pinned={isPinned ? 'true' : 'false'}
      data-edge-pinned-promoted={edgePromotedFromPinned ? 'true' : undefined}
      data-canvas-id={session.canvasId}
      data-active-canvas-id={activeCanvasId ?? session.canvasId}
      data-offscreen-culled={effectiveOffscreenCulled ? 'true' : 'false'}
      data-zone-collapsed={zoneCollapsed ? 'true' : undefined}
      aria-hidden={zoneCollapsed ? true : undefined}
      data-acp-status={effectiveStatus}
      data-acp-unread={isUnreadDone ? 'true' : undefined}
      data-acp-engine={engineMeta.id}
      onMouseEnter={() => onHoverCard?.(session.sessionId)}
      onMouseLeave={() => onHoverCard?.(null, session.sessionId)}
      onFocusCapture={() => {
        if (effectiveLod === 'detail' && isUnreadDone) {
          onMarkRead?.(session.sessionId);
        }
      }}
      onPointerDown={(e) => {
        if (effectiveLod === 'detail' && isUnreadDone) {
          onMarkRead?.(session.sessionId);
        }
        onShiftSelectPointerDown(session.sessionId, e);
      }}
      style={
        {
          left: displayX,
          top: displayY,
          width: intrinsicOuterW,
          '--ph-card-intrinsic-w': `${intrinsicOuterW}px`,
          '--ph-card-intrinsic-h': `${intrinsicOuterH}px`,
          zIndex: (session.zIndex ?? 0) + (isSelected ? 10 : 0) + (isDragged || isResizing ? 20 : 0),
          ...(arrivingColor ? { '--ph-pulse-color': arrivingColor } : {}),
        } as React.CSSProperties
      }
    >
      {effectiveLod !== 'detail' && semanticModel ? (
        <SemanticCardShell
          cardId={session.sessionId}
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
            className={`widget-drag-bar acp-card-header${isEditingTitle ? ' is-editing-title' : ''}`}
        title={isEditingTitle ? undefined : s.headerDoubleClickTitle}
        onPointerDown={(e) => {
          if (isEditingTitle) return;
          onDragStart(session.sessionId, e);
        }}
        onDoubleClick={(e) => {
          if (isEditingTitle || isDblClickInteractiveTarget(e.target)) return;
          e.preventDefault();
          onOpenFocus(session.sessionId);
        }}
      >
        <div
          className={`acp-status-bar status-${effectiveStatus}${isUnreadDone ? ' status-done-unread' : ''}`}
          data-testid="acp-status-bar"
          aria-hidden="true"
        />
        <div className="acp-header-meta">
          <span
            className={`acp-status-dot status-${effectiveStatus}${isUnreadDone ? ' status-done-unread' : ''}`}
            aria-label={statusMeta.label}
          />
          <span className={`acp-engine-badge engine-${engineMeta.toneClass}`}>
            {engineMeta.shortLabel}
          </span>
          <AcpInlineTitle
            sessionId={session.sessionId}
            title={displayTitle}
            variant="card"
            onRenameTitle={onRenameTitle}
            onEditingChange={setIsEditingTitle}
          />
        </div>

        <div className="widget-bar-actions" onPointerDown={(e) => e.stopPropagation()}>
          <span
            className={`acp-status-pill status-${effectiveStatus}${isUnreadDone ? ' status-done-unread' : ''}`}
            data-testid="acp-status-pill"
          >
            {isUnreadDone ? (
              <>
                <span className="acp-status-pill-dot" aria-hidden="true" />
                <span>{statusMeta.label}</span>
              </>
            ) : effectiveStatus === 'done' ? (
              `✓ ${statusMeta.label}`
            ) : (
              statusMeta.label
            )}
          </span>
          <button
            type="button"
            className="acp-focus-btn"
            aria-label={s.focusAria}
            title={s.focusTitle}
            onClick={() => onOpenFocus(session.sessionId)}
          >
            {s.focusBtn}
          </button>
          {onTogglePin && (
            <PinToggleButton
              cardId={session.sessionId}
              pinned={showPinActive}
              title={showPinActive ? s.unpinCardTitle : s.pinCardTitle}
              ariaLabel={
                showPinActive ? s.unpinCardAria(cardAriaTitle) : s.pinCardAria(cardAriaTitle)
              }
              onToggle={onTogglePin}
            />
          )}
          <button
            type="button"
            className="mini-btn mini-btn-danger"
            aria-label={s.closeCardAria}
            title={s.closeCardTitle}
            onClick={() => void onDelete(session.sessionId)}
          >
            ✕
          </button>
        </div>
      </div>

      <div
        className="widget-content"
        style={{
          width: displayW,
          height: Math.max(140, displayH),
          display: 'flex',
          flexDirection: 'column',
        }}
      >
        {hasLineageBar && (
          <div className="acp-lineage-bar" data-testid={`acp-lineage-bar-${session.sessionId}`}>
            {parentBadge &&
              parentInfo &&
              (parentInfo.clickable && onFocusParentSession ? (
                <button
                  type="button"
                  className="acp-lineage-parent-link acp-lineage-parent-link--clickable"
                  data-testid="acp-lineage-parent-link"
                  data-parent-status={parentInfo.status}
                  data-parent-session-id={parentInfo.parentSessionId}
                  title={parentBadge.tooltip}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation();
                    onFocusParentSession(parentInfo);
                  }}
                >
                  {parentBadge.label}
                </button>
              ) : (
                <span
                  className="acp-lineage-parent-link acp-lineage-parent-link--muted"
                  data-testid="acp-lineage-parent-link"
                  data-parent-status={parentInfo.status}
                  data-parent-session-id={parentInfo.parentSessionId}
                  title={parentBadge.tooltip}
                >
                  {parentBadge.label}
                </span>
              ))}
            {(childCount > 0 || hasLinkedArtifacts) && (
              <div className="acp-lineage-actions">
                {childCount > 0 && (
                  <button
                    type="button"
                    className="acp-lineage-children-badge"
                    data-testid="acp-lineage-children-count"
                    data-child-count={childCount}
                    title={s.childSessionsTitle(childCount)}
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={(e) => {
                      e.stopPropagation();
                      onFocusFamily?.(session.sessionId);
                    }}
                  >
                    {s.childSessionsCount(childCount)}
                  </button>
                )}
                {hasLinkedArtifacts && linkedArtifactsVisible > 0 && onGatherLinkedArtifacts && (
                  <button
                    type="button"
                    className="acp-lineage-artifacts-toggle"
                    data-testid="acp-gather-artifacts-btn"
                    data-session-id={session.sessionId}
                    title={s.gatherArtifactsTitle}
                    onPointerDown={(e) => e.stopPropagation()}
                    onDoubleClick={(e) => e.stopPropagation()}
                    onClick={(e) => {
                      e.stopPropagation();
                      onGatherLinkedArtifacts(session.sessionId);
                    }}
                  >
                    <span>{s.gatherArtifactsLabel}</span>
                  </button>
                )}
                {hasLinkedArtifacts && (
                  <button
                    type="button"
                    className={[
                      'acp-lineage-artifacts-toggle',
                      allArtifactsCollapsed ? 'acp-lineage-artifacts-toggle--collapsed' : '',
                    ]
                      .filter(Boolean)
                      .join(' ')}
                    data-testid="acp-artifacts-toggle-btn"
                    data-session-id={session.sessionId}
                    data-artifacts-collapsed={allArtifactsCollapsed ? 'true' : 'false'}
                    data-artifacts-total={linkedArtifactsTotal}
                    data-artifacts-visible={linkedArtifactsVisible}
                    aria-expanded={!allArtifactsCollapsed}
                    title={artifactsToggleTitle}
                    onPointerDown={(e) => e.stopPropagation()}
                    onDoubleClick={(e) => e.stopPropagation()}
                    onClick={(e) => {
                      e.stopPropagation();
                      onToggleArtifactsCollapse?.(session.sessionId);
                    }}
                  >
                    <svg
                      className="acp-lineage-artifacts-icon"
                      viewBox="0 0 14 14"
                      fill="none"
                      aria-hidden="true"
                    >
                      {allArtifactsCollapsed ? (
                        <path
                          d="M4.5 3.25L8.75 7L4.5 10.75M9.5 3.25V10.75"
                          stroke="currentColor"
                          strokeWidth="1.4"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                      ) : (
                        <path
                          d="M9.5 3.25L5.25 7L9.5 10.75M4.5 3.25V10.75"
                          stroke="currentColor"
                          strokeWidth="1.4"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                      )}
                    </svg>
                    <span>{artifactsToggleLabel}</span>
                  </button>
                )}
              </div>
            )}
          </div>
        )}
        <div
          className="acp-cwd-bar"
          data-testid="acp-card-cwd-bar"
          onPointerDown={(e) => e.stopPropagation()}
          onDoubleClick={(e) => e.stopPropagation()}
        >
          <AcpCwdBadge cwd={session.cwd} variant="card" />
        </div>
        {(onChangeModel ||
          onChangeThoughtLevel ||
          onChangePermissionMode ||
          onToggleAutoDeliverArtifacts) && (
          <AcpSessionControls
            session={session}
            variant="card"
            canvasObserverEnabled={canvasObserverEnabled}
            observerStatus={runtime.observerStatus}
            observerEngine={runtime.observerEngine}
            observerModel={runtime.observerModel}
            observerUpdateCount={runtime.observerUpdateCount}
            observerLastObservedSeq={runtime.observerLastObservedSeq}
            onChangeModel={onChangeModel ?? NOOP_CHANGE_MODEL}
            onChangeThoughtLevel={onChangeThoughtLevel}
            onChangePermissionMode={onChangePermissionMode ?? NOOP_CHANGE_PERMISSION_MODE}
            onToggleAutoDeliverArtifacts={onToggleAutoDeliverArtifacts}
            onToggleObserverPaused={onToggleObserverPaused}
            onDoubleClickBlank={handleDoubleClickBlank}
          />
        )}
        <AcpTimelineView
          sessionId={session.sessionId}
          canvasId={session.canvasId}
          activeCanvasId={activeCanvasId ?? session.canvasId}
          activeCanvasName={activeCanvasName}
          engine={session.engine}
          cwd={session.cwd}
          promptCapabilities={session.promptCapabilities}
          parentSessionId={session.parentSessionId}
          systemPrompt={session.systemPrompt}
          autoDeliverArtifacts={Boolean(session.autoDeliverArtifacts)}
          hideEmptySpawnSource={Boolean(parentBadge)}
          runtime={runtime}
          mode="card"
          offscreenCulled={effectiveOffscreenCulled}
          draftValue={composerDraft}
          onDraftChange={setComposerDraft}
          focusInputNonce={focusInputNonce}
          onSendPrompt={onSendPrompt}
          onCancelTurn={onCancelTurn}
          onRespondPermission={onRespondPermission}
          onRunQueuedPrompt={onRunQueuedPrompt}
          onRemoveQueuedPrompt={onRemoveQueuedPrompt}
          onLoadEarlierHistory={onLoadEarlierHistory}
          resolveTimelineArtifact={resolveTimelineArtifact}
          onLocateTimelineArtifact={onLocateTimelineArtifact}
        />
      </div>

      <CardResizeHandles
        ariaLabel={s.resizeTitle}
        title={s.resizeTitle}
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
