import React from 'react';
import type {
  AcpPermissionDecision,
  AcpPermissionMode,
  AcpSessionCardRecord,
} from '../generated/protocol';
import type { DragPreviewState, ResizingPreviewState } from '../hooks/useCanvasGestures';
import {
  deriveDefaultAcpCardTitle,
  extractCwdName,
  getAcpEngineMeta,
  getAcpStatusMeta,
  getPendingPermissions,
  isDblClickInteractiveTarget,
  type AcpSessionRuntimeState,
} from '../canvas-runtime/acpSessionTimeline';
import {
  WIDGET_FRAME_BORDER_PX,
  WIDGET_HEADER_HEIGHT,
} from '../canvas-runtime/cardGeometry';
import {
  clampPinnedPosition,
  type PinnedSafeInsets,
  type ViewportDimensions,
} from '../canvas-runtime/pinnedLayout';
import { useI18n } from '../i18n';
import { AcpCwdBadge } from './AcpCwdBadge';
import { AcpSessionControls } from './AcpSessionControls';
import { AcpTimelineView } from './AcpTimelineView';
import { PinToggleButton } from './PinToggleButton';
import '../styles/acp-session-card.css';
import '../styles/pinned-cards.css';

export interface AcpSessionCardProps {
  session: AcpSessionCardRecord;
  runtime: AcpSessionRuntimeState;
  activeCanvasId?: string;
  activeCanvasName?: string;
  windowHidden?: boolean;
  isSelected: boolean;
  arrivingColor?: string;
  dragPreview: DragPreviewState | null;
  resizingPreview: ResizingPreviewState | null;
  onShiftSelectPointerDown: (id: string, e: React.PointerEvent<HTMLDivElement>) => void;
  onDragStart: (id: string, e: React.PointerEvent<HTMLDivElement>) => void;
  onResizeStart: (session: AcpSessionCardRecord, e: React.PointerEvent<HTMLDivElement>) => void;
  onOpenFocus: (sessionId: string) => void;
  onDelete: (sessionId: string) => void | Promise<void>;
  onSendPrompt: (sessionId: string, text: string) => void | Promise<void>;
  onCancelTurn: (sessionId: string) => void | Promise<void>;
  onRespondPermission: (
    sessionId: string,
    requestId: string,
    decision: AcpPermissionDecision,
  ) => void | Promise<void>;
  onChangeModel?: (sessionId: string, modelId: string) => void | Promise<void>;
  onChangePermissionMode?: (sessionId: string, mode: AcpPermissionMode) => void | Promise<void>;
  onRunQueuedPrompt?: (sessionId: string, index: number) => void | Promise<void>;
  onRemoveQueuedPrompt: (sessionId: string, index: number) => void;
  onTogglePin?: (sessionId: string) => void;
  pinActive?: boolean;
  edgePromotedFromPinned?: boolean;
  pinnedViewportBounds?: {
    viewportSize: ViewportDimensions;
    insets?: Partial<PinnedSafeInsets>;
  };
  cardRefCallback?: (id: string, el: HTMLDivElement | null) => void;
}

export const AcpSessionCard: React.FC<AcpSessionCardProps> = ({
  session,
  runtime,
  activeCanvasId,
  activeCanvasName,
  windowHidden = false,
  isSelected,
  arrivingColor,
  dragPreview,
  resizingPreview,
  onShiftSelectPointerDown,
  onDragStart,
  onResizeStart,
  onOpenFocus,
  onDelete,
  onSendPrompt,
  onCancelTurn,
  onRespondPermission,
  onChangeModel,
  onChangePermissionMode,
  onRunQueuedPrompt,
  onRemoveQueuedPrompt,
  onTogglePin,
  pinActive,
  edgePromotedFromPinned = false,
  pinnedViewportBounds,
  cardRefCallback,
}) => {
  const isDragged = Boolean(dragPreview?.ids.has(session.sessionId));
  const isResizing = resizingPreview?.id === session.sessionId;
  const isPinned = Boolean(session.pinned);
  const showPinActive = pinActive ?? isPinned;
  const displayW = isResizing && resizingPreview ? resizingPreview.w : session.w;
  const displayH = isResizing && resizingPreview ? resizingPreview.h : session.h;
  const isPulseArriving = Boolean(arrivingColor);
  const clampedOrigin =
    isPinned && pinnedViewportBounds
      ? clampPinnedPosition(
          session.x,
          session.y,
          session.w + WIDGET_FRAME_BORDER_PX,
          session.h + WIDGET_HEADER_HEIGHT + WIDGET_FRAME_BORDER_PX,
          pinnedViewportBounds.viewportSize,
          pinnedViewportBounds.insets,
        )
      : { x: session.x, y: session.y };
  const displayX = isDragged && dragPreview ? clampedOrigin.x + dragPreview.dx : clampedOrigin.x;
  const displayY = isDragged && dragPreview ? clampedOrigin.y + dragPreview.dy : clampedOrigin.y;

  const { resolvedLocale, t } = useI18n();
  const s = t.acpSession;
  const effectiveStatus = runtime.status;
  const hasPendingPermission = getPendingPermissions(runtime).length > 0;
  const statusMeta = getAcpStatusMeta(effectiveStatus, hasPendingPermission, resolvedLocale);
  const engineMeta = getAcpEngineMeta(session.engine, resolvedLocale);
  const dirName = extractCwdName(session.cwd);
  const defaultTitle = deriveDefaultAcpCardTitle(session.engine, session.cwd, resolvedLocale);
  const customTitle = session.title && session.title !== defaultTitle ? session.title : null;
  const cardAriaTitle = customTitle || defaultTitle;

  return (
    <div
      ref={(el) => cardRefCallback?.(session.sessionId, el)}
      className={[
        'widget-frame',
        'acp-session-card',
        `acp-status-${effectiveStatus}`,
        isPinned ? 'widget-frame-pinned' : '',
        isDragged ? 'dragging' : '',
        isResizing ? 'widget-frame-resizing' : '',
        isSelected ? 'widget-frame-selected' : '',
        isPulseArriving ? 'widget-frame-pulse-arrival' : '',
        windowHidden ? 'paused' : '',
      ]
        .filter(Boolean)
        .join(' ')}
      data-session-id={session.sessionId}
      data-pulse-arrival={isPulseArriving ? 'true' : undefined}
      data-pinned={isPinned ? 'true' : 'false'}
      data-edge-pinned-promoted={edgePromotedFromPinned ? 'true' : undefined}
      data-canvas-id={session.canvasId}
      data-active-canvas-id={activeCanvasId ?? session.canvasId}
      data-acp-status={effectiveStatus}
      data-acp-engine={engineMeta.id}
      onPointerDown={(e) => onShiftSelectPointerDown(session.sessionId, e)}
      style={
        {
          left: displayX,
          top: displayY,
          width: displayW + WIDGET_FRAME_BORDER_PX,
          zIndex: session.zIndex + (isSelected ? 10 : 0) + (isDragged || isResizing ? 20 : 0),
          ...(arrivingColor ? { '--ph-pulse-color': arrivingColor } : {}),
        } as React.CSSProperties
      }
    >
      <div
        className="widget-drag-bar acp-card-header"
        title={s.headerDoubleClickTitle}
        onPointerDown={(e) => onDragStart(session.sessionId, e)}
        onDoubleClick={(e) => {
          if (isDblClickInteractiveTarget(e.target)) return;
          e.preventDefault();
          onOpenFocus(session.sessionId);
        }}
      >
        <div className="acp-header-meta">
          <span
            className={`acp-status-dot status-${effectiveStatus}`}
            aria-label={statusMeta.label}
          />
          <span className={`acp-engine-badge engine-${engineMeta.toneClass}`}>
            {engineMeta.shortLabel}
          </span>
          <span className="acp-cwd-pill" title={session.cwd}>
            {dirName}
          </span>
          {customTitle && (
            <span className="acp-custom-title" title={customTitle}>
              · {customTitle}
            </span>
          )}
        </div>

        <div className="widget-bar-actions" onPointerDown={(e) => e.stopPropagation()}>
          <span className={`acp-status-pill status-${effectiveStatus}`}>
            {effectiveStatus === 'done' ? `✓ ${statusMeta.label}` : statusMeta.label}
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
        <div
          className="acp-cwd-bar"
          data-testid="acp-card-cwd-bar"
          onPointerDown={(e) => e.stopPropagation()}
          onDoubleClick={(e) => e.stopPropagation()}
        >
          <AcpCwdBadge cwd={session.cwd} variant="card" />
        </div>
        {(onChangeModel || onChangePermissionMode) && (
          <AcpSessionControls
            session={session}
            variant="card"
            onChangeModel={onChangeModel ?? (() => undefined)}
            onChangePermissionMode={onChangePermissionMode ?? (() => undefined)}
            onDoubleClickBlank={() => onOpenFocus(session.sessionId)}
          />
        )}
        <AcpTimelineView
          sessionId={session.sessionId}
          canvasId={session.canvasId}
          activeCanvasId={activeCanvasId ?? session.canvasId}
          activeCanvasName={activeCanvasName}
          engine={session.engine}
          cwd={session.cwd}
          parentSessionId={session.parentSessionId}
          runtime={runtime}
          mode="card"
          onSendPrompt={onSendPrompt}
          onCancelTurn={onCancelTurn}
          onRespondPermission={onRespondPermission}
          onRunQueuedPrompt={onRunQueuedPrompt}
          onRemoveQueuedPrompt={onRemoveQueuedPrompt}
        />

        <div
          className="widget-resize-handle"
          title={s.resizeTitle}
          onPointerDown={(e) => onResizeStart(session, e)}
        />
        {isResizing && (
          <div className="widget-resize-pill">
            {displayW} × {displayH}
          </div>
        )}
      </div>
    </div>
  );
};
