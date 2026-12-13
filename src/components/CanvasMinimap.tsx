import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AcpSessionRuntimeState } from '../canvas-runtime/acpSessionTimeline';
import {
  collectZoneCardGeometries,
  computeZoneMemberships,
} from '../canvas-runtime/canvasZones';
import {
  collectMinimapCards,
  collectMinimapZones,
  computeMinimapProjection,
  computeOffscreenMinimapSummary,
  computeViewportCenteredAtMinimapPoint,
  computeViewportFromMinimapDragDelta,
  computeViewportWorldRect,
  isPointInsideMinimapRect,
  MINIMAP_HEIGHT,
  MINIMAP_MIN_VIEWPORT_SIZE_PX,
  MINIMAP_WIDTH,
  pickNextOffscreenCard,
  projectWorldRectToMinimap,
  type MinimapPoint,
  type MinimapProjectionBasis,
  type ProjectedMinimapCard,
} from '../canvas-runtime/minimapGeometry';
import {
  DEFAULT_FIT_BOTTOM_INSET_PX,
  DEFAULT_FIT_TOP_INSET_PX,
  type ViewportState,
} from '../canvas-runtime/Viewport';
import type { AcpSessionCardRecord, CanvasZone } from '@contracts';
import type { WidgetBundleDto } from '../canvas-runtime/canvasSync';
import { useI18n } from '@shared/i18n';
import { useAcpRuntimeStore, useAcpStatusVersion } from '../state/acpRuntimeStore';
import { useCommittedViewport, useOptionalViewportStore } from '../state/ViewportContext';
import type { WidgetAlertHighlight } from '@features/widgets';
import '../styles/canvas-minimap.css';
import '../styles/canvas-offscreen-perf.css';
import '../styles/canvas-zones.css';

const MINIMAP_DRAG_THRESHOLD_PX = 3;

interface MinimapDragSession {
  pointerId: number;
  mode: 'viewport-drag' | 'click-or-drag';
  startClientX: number;
  startClientY: number;
  startViewport: ViewportState;
  lastViewport: ViewportState;
  moved: boolean;
  basis: MinimapProjectionBasis;
  surfaceRect: { left: number; top: number; width: number; height: number };
}

export interface CanvasMinimapProps {
  activeCanvasId: string;
  bundles: readonly WidgetBundleDto[];
  acpSessions: readonly AcpSessionCardRecord[];
  zones?: readonly CanvasZone[];
  acpRuntimeById?: Readonly<Record<string, AcpSessionRuntimeState | undefined>>;
  highlightedWidgets?: Readonly<Record<string, WidgetAlertHighlight>>;
  viewport?: ViewportState;
  isEdgeAdapted: boolean;
  acpDrawerOpen: boolean;
  visible: boolean;
  collapsed: boolean;
  onToggleCollapsed: () => void;
  onViewportChange: (next: ViewportState) => void;
  onFastPathViewportChange?: (next: ViewportState) => void;
  onViewportCommit: (next: ViewportState) => void;
  onViewportJump: (next: ViewportState) => void;
  onFocusOffscreenCard: (card: ProjectedMinimapCard) => void;
}

const MinimapGlyph: React.FC<{ size?: number }> = ({ size = 14 }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <rect
      x="1.75"
      y="2.5"
      width="12.5"
      height="11"
      rx="2"
      stroke="currentColor"
      strokeWidth="1.35"
    />
    <rect x="3.8" y="4.8" width="3.4" height="2.4" rx="0.6" fill="currentColor" fillOpacity="0.45" />
    <rect x="8.8" y="8.8" width="3.4" height="2.6" rx="0.6" fill="currentColor" fillOpacity="0.45" />
    <rect
      x="6.2"
      y="5.6"
      width="5.2"
      height="3.8"
      rx="0.8"
      stroke="currentColor"
      strokeWidth="1.2"
    />
  </svg>
);

const CollapseGlyph: React.FC = () => (
  <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path
      d="M3.5 8H12.5"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
    />
  </svg>
);

function mapClientToMinimapPoint(
  clientX: number,
  clientY: number,
  rect: { left: number; top: number; width: number; height: number },
): MinimapPoint {
  const safeW = rect.width > 0 ? rect.width : MINIMAP_WIDTH;
  const safeH = rect.height > 0 ? rect.height : MINIMAP_HEIGHT;
  return {
    x: ((clientX - rect.left) / safeW) * MINIMAP_WIDTH,
    y: ((clientY - rect.top) / safeH) * MINIMAP_HEIGHT,
  };
}

export const CanvasMinimap: React.FC<CanvasMinimapProps> = React.memo(function CanvasMinimap({
  activeCanvasId,
  bundles,
  acpSessions,
  zones,
  acpRuntimeById,
  highlightedWidgets,
  viewport: viewportProp,
  isEdgeAdapted,
  acpDrawerOpen,
  visible,
  collapsed,
  onToggleCollapsed,
  onViewportChange,
  onFastPathViewportChange,
  onViewportCommit,
  onViewportJump,
  onFocusOffscreenCard,
}) {
  const { t, resolvedLocale } = useI18n();
  const isHidden = isEdgeAdapted || !visible;
  const viewportStore = useOptionalViewportStore();
  const viewport = useCommittedViewport(viewportProp);

  // Subscribe only to ACP status transitions (never streaming chunks) when runtime map isn't passed directly.
  const acpRuntimeStore = useAcpRuntimeStore();
  const acpStatusVersion = useAcpStatusVersion(!isHidden && !acpRuntimeById);

  const [viewportSize, setViewportSize] = useState<{ width: number; height: number }>(() =>
    typeof window !== 'undefined'
      ? { width: window.innerWidth, height: window.innerHeight }
      : { width: 1280, height: 800 },
  );
  const [lockedBasis, setLockedBasis] = useState<MinimapProjectionBasis | null>(null);

  const surfaceRef = useRef<HTMLDivElement | null>(null);
  const viewportRectRef = useRef<SVGRectElement | null>(null);
  const dragRef = useRef<MinimapDragSession | null>(null);
  const lastJumpedCardIdRef = useRef<string | null>(null);
  const viewportSizeRef = useRef(viewportSize);
  viewportSizeRef.current = viewportSize;
  const liveViewportRef = useRef(
    viewportProp === undefined && viewportStore ? viewportStore.getLiveViewport() : viewport,
  );
  if (viewportProp !== undefined) {
    liveViewportRef.current = viewport;
  }

  useEffect(() => {
    lastJumpedCardIdRef.current = null;
  }, [activeCanvasId]);

  useEffect(() => {
    if (isHidden || typeof window === 'undefined') return;
    const handleResize = () => {
      setViewportSize({ width: window.innerWidth, height: window.innerHeight });
    };
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, [isHidden]);

  const effectiveRuntimeMap = useMemo(() => {
    if (acpRuntimeById) return acpRuntimeById;
    if (isHidden) return undefined;
    // Reference acpStatusVersion so memo recomputes solely on status transitions.
    void acpStatusVersion;
    return acpRuntimeStore?.getSnapshot();
  }, [acpRuntimeById, acpRuntimeStore, acpStatusVersion, isHidden]);

  const safeZones = useMemo(() => (Array.isArray(zones) ? zones : []), [zones]);

  const minimapZones = useMemo(() => {
    if (isHidden || safeZones.length === 0) return [];
    return collectMinimapZones(activeCanvasId, safeZones);
  }, [activeCanvasId, isHidden, safeZones]);

  const collapsedZoneCardIds = useMemo(() => {
    if (isHidden || safeZones.length === 0) return undefined;
    const hasCollapsed = safeZones.some((z) => z.canvasId === activeCanvasId && z.collapsed);
    if (!hasCollapsed) return undefined;
    const cardsGeo = collectZoneCardGeometries({
      canvasId: activeCanvasId,
      bundles,
      acpSessions,
    });
    return computeZoneMemberships(safeZones, cardsGeo).collapsedCardIds;
  }, [acpSessions, activeCanvasId, bundles, isHidden, safeZones]);

  const cards = useMemo(() => {
    if (isHidden) return [];
    return collectMinimapCards({
      canvasId: activeCanvasId,
      bundles,
      acpSessions,
      acpRuntimeById: effectiveRuntimeMap,
      highlightedWidgets,
      collapsedCardIds: collapsedZoneCardIds,
      locale: resolvedLocale,
    });
  }, [
    acpSessions,
    activeCanvasId,
    bundles,
    collapsedZoneCardIds,
    effectiveRuntimeMap,
    highlightedWidgets,
    isHidden,
    resolvedLocale,
  ]);

  const visibilityOptions = useMemo(
    () => ({
      topInset: DEFAULT_FIT_TOP_INSET_PX,
      bottomInset: DEFAULT_FIT_BOTTOM_INSET_PX,
    }),
    [],
  );

  const projection = useMemo(() => {
    return computeMinimapProjection({
      cards,
      zones: minimapZones,
      viewport,
      containerSize: viewportSize,
      mapWidth: MINIMAP_WIDTH,
      mapHeight: MINIMAP_HEIGHT,
      visibilityOptions,
      lockedBasis,
    });
  }, [cards, lockedBasis, minimapZones, viewport, viewportSize, visibilityOptions]);

  const projectionRef = useRef(projection);
  projectionRef.current = projection;

  useEffect(() => {
    if (viewportProp !== undefined || !viewportStore || isHidden || collapsed) {
      return;
    }
    const syncViewportRect = (liveViewport: ViewportState) => {
      liveViewportRef.current = liveViewport;
      const rectEl = viewportRectRef.current;
      if (!rectEl) return;
      const proj = projectionRef.current;
      const basis: MinimapProjectionBasis = {
        mapWidth: proj.mapWidth,
        mapHeight: proj.mapHeight,
        paddingPx: proj.paddingPx,
        worldBounds: proj.worldBounds,
        scale: proj.scale,
        originX: proj.originX,
        originY: proj.originY,
      };
      const worldRect = computeViewportWorldRect(liveViewport, viewportSizeRef.current);
      const nextRect = projectWorldRectToMinimap(
        worldRect,
        basis,
        MINIMAP_MIN_VIEWPORT_SIZE_PX,
        MINIMAP_MIN_VIEWPORT_SIZE_PX,
      );
      rectEl.setAttribute('x', String(nextRect.x));
      rectEl.setAttribute('y', String(nextRect.y));
      rectEl.setAttribute('width', String(nextRect.width));
      rectEl.setAttribute('height', String(nextRect.height));
    };
    syncViewportRect(viewportStore.getLiveViewport());
    return viewportStore.subscribeLive(syncViewportRect);
  }, [collapsed, isHidden, viewportProp, viewportStore]);

  const offscreen = useMemo(
    () => computeOffscreenMinimapSummary(projection.cards),
    [projection.cards],
  );

  useEffect(() => {
    if (offscreen.totalActiveCount === 0) {
      lastJumpedCardIdRef.current = null;
    }
  }, [offscreen.totalActiveCount]);

  // Clear any active drag cleanly if minimap hides or collapses mid-drag.
  useEffect(() => {
    if (isHidden || collapsed) {
      dragRef.current = null;
      setLockedBasis(null);
    }
  }, [collapsed, isHidden]);

  const stopBubble = useCallback((e: React.SyntheticEvent) => {
    e.stopPropagation();
  }, []);

  const handleSurfacePointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      e.stopPropagation();
      if (e.button !== 0) return;
      e.preventDefault();

      const surface = surfaceRef.current;
      if (!surface) return;
      const rect = surface.getBoundingClientRect();
      const localPoint = mapClientToMinimapPoint(e.clientX, e.clientY, rect);

      const basis: MinimapProjectionBasis = {
        mapWidth: projection.mapWidth,
        mapHeight: projection.mapHeight,
        paddingPx: projection.paddingPx,
        worldBounds: projection.worldBounds,
        scale: projection.scale,
        originX: projection.originX,
        originY: projection.originY,
      };

      const currentViewport = liveViewportRef.current;
      const insideViewport = isPointInsideMinimapRect(localPoint, projection.viewportRect, 4);
      const startViewport = insideViewport
        ? currentViewport
        : computeViewportCenteredAtMinimapPoint(localPoint, basis, currentViewport, viewportSize);

      dragRef.current = {
        pointerId: e.pointerId,
        mode: insideViewport ? 'viewport-drag' : 'click-or-drag',
        startClientX: e.clientX,
        startClientY: e.clientY,
        startViewport,
        lastViewport: startViewport,
        moved: false,
        basis,
        surfaceRect: {
          left: rect.left,
          top: rect.top,
          width: rect.width > 0 ? rect.width : MINIMAP_WIDTH,
          height: rect.height > 0 ? rect.height : MINIMAP_HEIGHT,
        },
      };

      try {
        surface.setPointerCapture(e.pointerId);
      } catch {
        // Ignore in synthetic pointer environments
      }
    },
    [projection, viewport, viewportSize],
  );

  const handleSurfacePointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const session = dragRef.current;
      if (!session || e.pointerId !== session.pointerId) return;
      e.stopPropagation();

      const scaleX = MINIMAP_WIDTH / session.surfaceRect.width;
      const scaleY = MINIMAP_HEIGHT / session.surfaceRect.height;
      const deltaMapX = (e.clientX - session.startClientX) * scaleX;
      const deltaMapY = (e.clientY - session.startClientY) * scaleY;

      if (!session.moved) {
        if (Math.hypot(deltaMapX, deltaMapY) < MINIMAP_DRAG_THRESHOLD_PX) {
          return;
        }
        session.moved = true;
        setLockedBasis(session.basis);
      }

      const nextViewport = computeViewportFromMinimapDragDelta(
        session.startViewport,
        deltaMapX,
        deltaMapY,
        session.basis,
      );
      session.lastViewport = nextViewport;
      if (onFastPathViewportChange) {
        onFastPathViewportChange(nextViewport);
      } else {
        onViewportChange(nextViewport);
      }
    },
    [onFastPathViewportChange, onViewportChange],
  );

  const finishDragSession = useCallback(
    (e: React.PointerEvent<HTMLDivElement>, cancelled: boolean) => {
      const session = dragRef.current;
      if (!session || e.pointerId !== session.pointerId) return;
      e.stopPropagation();

      dragRef.current = null;
      setLockedBasis(null);

      const surface = surfaceRef.current;
      if (surface && typeof surface.releasePointerCapture === 'function') {
        try {
          if (
            typeof surface.hasPointerCapture !== 'function' ||
            surface.hasPointerCapture(e.pointerId)
          ) {
            surface.releasePointerCapture(e.pointerId);
          }
        } catch {
          // Ignore if already released
        }
      }

      if (cancelled) return;

      if (session.moved) {
        onViewportCommit(session.lastViewport);
      } else if (session.mode === 'click-or-drag') {
        onViewportJump(session.startViewport);
      }
    },
    [onViewportCommit, onViewportJump],
  );

  const handleSurfacePointerUp = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      finishDragSession(e, false);
    },
    [finishDragSession],
  );

  const handleSurfacePointerCancel = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      finishDragSession(e, true);
    },
    [finishDragSession],
  );

  const handleClickOffscreenBadge = useCallback(
    (e: React.MouseEvent<HTMLButtonElement>) => {
      e.stopPropagation();
      const picked = pickNextOffscreenCard(offscreen.offscreenCards, lastJumpedCardIdRef.current);
      if (!picked) return;
      lastJumpedCardIdRef.current = picked.card.id;
      onFocusOffscreenCard(picked.card);
    },
    [offscreen.offscreenCards, onFocusOffscreenCard],
  );

  if (isHidden) {
    return null;
  }

  const rootClassName = [
    'canvas-minimap',
    collapsed ? 'is-collapsed' : '',
    acpDrawerOpen ? 'is-drawer-open' : '',
  ]
    .filter(Boolean)
    .join(' ');

  if (collapsed) {
    const expandAria =
      offscreen.totalActiveCount > 0
        ? t.minimap.expandWithOffscreenAria(offscreen.attentionCount, offscreen.runningCount)
        : t.minimap.expandAria;

    return (
      <aside
        className={rootClassName}
        aria-label={t.minimap.regionAria}
        data-testid="canvas-minimap"
        data-collapsed="true"
        data-drawer-open={acpDrawerOpen ? 'true' : 'false'}
        data-offscreen-attention={offscreen.attentionCount}
        data-offscreen-running={offscreen.runningCount}
        onPointerDown={stopBubble}
        onWheel={stopBubble}
      >
        <button
          type="button"
          className="canvas-minimap-collapsed-btn"
          data-testid="canvas-minimap-expand-btn"
          title={expandAria}
          aria-label={expandAria}
          aria-expanded="false"
          onClick={onToggleCollapsed}
        >
          <MinimapGlyph size={16} />
          {offscreen.highestTone && (
            <span
              className={`canvas-minimap-collapsed-dot tone-${offscreen.highestTone}`}
              data-testid="canvas-minimap-collapsed-dot"
              data-tone={offscreen.highestTone}
              aria-hidden="true"
            />
          )}
        </button>
      </aside>
    );
  }

  const nextOffscreenPreview = pickNextOffscreenCard(
    offscreen.offscreenCards,
    lastJumpedCardIdRef.current,
  );
  const offscreenSummaryLabel =
    offscreen.attentionCount > 0 && offscreen.runningCount > 0
      ? t.minimap.offscreenBothLabel(offscreen.attentionCount, offscreen.runningCount)
      : offscreen.attentionCount > 0
        ? t.minimap.offscreenAttentionLabel(offscreen.attentionCount)
        : t.minimap.offscreenRunningLabel(offscreen.runningCount);

  return (
    <aside
      className={rootClassName}
      aria-label={t.minimap.regionAria}
      data-testid="canvas-minimap"
      data-collapsed="false"
      data-drawer-open={acpDrawerOpen ? 'true' : 'false'}
      data-offscreen-attention={offscreen.attentionCount}
      data-offscreen-running={offscreen.runningCount}
      onPointerDown={stopBubble}
      onWheel={stopBubble}
    >
      <div className="canvas-minimap-header">
        <span className="canvas-minimap-title">
          <MinimapGlyph size={13} />
          <span>{t.minimap.title}</span>
        </span>
        <button
          type="button"
          className="canvas-minimap-collapse-btn"
          data-testid="canvas-minimap-collapse-btn"
          title={t.minimap.collapseTitle}
          aria-label={t.minimap.collapseAria}
          aria-expanded="true"
          onClick={onToggleCollapsed}
        >
          <CollapseGlyph />
        </button>
      </div>

      <div
        ref={surfaceRef}
        className={lockedBasis ? 'canvas-minimap-surface is-dragging' : 'canvas-minimap-surface'}
        data-testid="canvas-minimap-surface"
        role="application"
        aria-label={t.minimap.mapAria}
        onPointerDown={handleSurfacePointerDown}
        onPointerMove={handleSurfacePointerMove}
        onPointerUp={handleSurfacePointerUp}
        onPointerCancel={handleSurfacePointerCancel}
      >
        <svg
          className="canvas-minimap-svg"
          width={MINIMAP_WIDTH}
          height={MINIMAP_HEIGHT}
          viewBox={`0 0 ${MINIMAP_WIDTH} ${MINIMAP_HEIGHT}`}
          aria-hidden="true"
        >
          {projection.zones.map((zone) => (
            <rect
              key={zone.id}
              className={`canvas-minimap-zone tone-${zone.color}${zone.collapsed ? ' is-collapsed' : ''}`}
              data-testid="canvas-minimap-zone"
              data-zone-id={zone.id}
              data-zone-color={zone.color}
              data-collapsed={zone.collapsed ? 'true' : 'false'}
              x={zone.rect.x}
              y={zone.rect.y}
              width={zone.rect.width}
              height={zone.rect.height}
              rx={2}
            />
          ))}

          {projection.cards.map((card) => {
            const showAttentionRing =
              card.isOffscreen && (card.tone === 'danger' || card.tone === 'warning');
            return (
              <g key={card.id}>
                {showAttentionRing && (
                  <rect
                    className={`canvas-minimap-card-ring tone-${card.tone}`}
                    x={card.rect.x - 1.5}
                    y={card.rect.y - 1.5}
                    width={card.rect.width + 3}
                    height={card.rect.height + 3}
                    rx={2.5}
                  />
                )}
                <rect
                  className={`canvas-minimap-card tone-${card.tone}`}
                  data-testid="canvas-minimap-card"
                  data-card-id={card.id}
                  data-card-kind={card.kind}
                  data-card-tone={card.tone}
                  data-offscreen={card.isOffscreen ? 'true' : 'false'}
                  x={card.rect.x}
                  y={card.rect.y}
                  width={card.rect.width}
                  height={card.rect.height}
                  rx={1.5}
                />
              </g>
            );
          })}

          <rect
            ref={viewportRectRef}
            className="canvas-minimap-viewport"
            data-testid="canvas-minimap-viewport"
            x={projection.viewportRect.x}
            y={projection.viewportRect.y}
            width={projection.viewportRect.width}
            height={projection.viewportRect.height}
            rx={3}
          />
        </svg>

        {projection.cards.length === 0 && projection.zones.length === 0 && (
          <div className="canvas-minimap-empty">{t.minimap.emptyHint}</div>
        )}
      </div>

      {offscreen.totalActiveCount > 0 && nextOffscreenPreview && offscreen.highestTone && (
        <button
          type="button"
          className={`canvas-minimap-offscreen-btn tone-${offscreen.highestTone}`}
          data-testid="canvas-minimap-offscreen-badge"
          data-tone={offscreen.highestTone}
          title={t.minimap.offscreenJumpTitle(
            nextOffscreenPreview.card.title,
            nextOffscreenPreview.index + 1,
            offscreen.totalActiveCount,
          )}
          aria-label={t.minimap.offscreenJumpAria(
            offscreenSummaryLabel,
            nextOffscreenPreview.card.title,
          )}
          onClick={handleClickOffscreenBadge}
        >
          <span className="canvas-minimap-offscreen-dot" aria-hidden="true" />
          <span className="canvas-minimap-offscreen-label">{offscreenSummaryLabel}</span>
          <span className="canvas-minimap-offscreen-arrow" aria-hidden="true">
            ↗
          </span>
        </button>
      )}
    </aside>
  );
});
