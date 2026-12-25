import React, {
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react';
import { WIDGET_FRAME_BORDER_PX, WIDGET_HEADER_HEIGHT } from '@contracts';
import type {
  CanvasLayoutItem,
  CanvasZone,
  CanvasZoneColor,
  EdgeDirection,
  RenderedBox,
} from '@contracts';
import { useI18n } from '@shared/i18n';
import type { DesignTokens } from '@shared/theme/tokens';
import { deriveEffectiveInteractionMode } from '../engine/canvasInteraction';
import {
  collectZoneCardGeometries,
  computeZoneDiveInBox,
  computeZoneMemberships,
  ZONE_COLLAPSED_HEIGHT,
  type ZoneCardGeometry,
} from '../engine/canvasZones';
import {
  PINNED_SAFE_INSETS,
  type PinnedSafeInsets,
  type ViewportDimensions,
} from '../engine/pinnedLayout';
import {
  computeDiveInViewport,
  resolveSemanticZoomLod,
  type SemanticZoomLod,
} from '../engine/semanticZoom';
import { toCssTransform, type ViewportState } from '../engine/Viewport';
import {
  collectOffscreenCulledIds,
  type ViewportCullingTarget,
} from '../engine/viewportCulling';
import { CANVAS_ZOOM_PASS_THROUGH_SCALE } from '../engine/wheelGestureLock';
import {
  PulseOverlayCanvas,
  type PulseFeedEntry,
  type PulseFeedSubscription,
  type PulseOverlayCanvasHandle,
  type PulseSignal,
} from '../effects/PulseOverlayCanvas';
import { useCanvasGestures, type FocusSelectRequest } from '../gestures/useCanvasGestures';
import {
  getCardKind,
  type CanvasOverlayDefinition,
  type CardDescriptor,
} from '../model/cardRegistry';
import {
  useCommittedViewport,
  useOptionalViewportStore,
  useViewportAnimating,
} from '../model/ViewportContext';
import { CanvasZoneLayer } from './CanvasZoneLayer';
import './canvas.css';
import './pinned-cards.css';
import './viewport-fit.css';
import './canvas-offscreen-perf.css';

const EMPTY_ZONES: CanvasZone[] = [];

export interface CanvasStageHandle {
  deselectIds: (ids: readonly string[]) => void;
  resolveCardOuterSize: (
    cardId: string,
    width: number,
    height: number,
    extraChromeHeight?: number,
  ) => { w: number; h: number };
  getViewportSnapshot: () => ViewportState;
  getViewportSize: () => ViewportDimensions;
  getPinnedSafeInsets: () => PinnedSafeInsets;
}

export interface CanvasStageProps {
  activeCanvasId: string;
  activeEdge?: EdgeDirection | null;
  isEdgeAdapted?: boolean;
  edgeRightReservedWidth?: number;
  cards: readonly CardDescriptor[];
  knownCardIds?: ReadonlySet<string>;
  zones?: readonly CanvasZone[];
  tokens: DesignTokens;
  viewport?: ViewportState;
  viewportAnimating?: boolean;
  marqueeMode?: boolean;
  spaceHeld: boolean;
  windowHidden: boolean;
  pulseSignal?: PulseSignal | null;
  pulseEvents?: readonly PulseFeedEntry[];
  pulseFeedStore?: PulseFeedSubscription | null;
  pulseTopologyEnabled?: boolean;
  locatedCardId?: string | null;
  hoveredCardId?: string | null;
  focusSelectRequest?: FocusSelectRequest | null;
  overlayContext?: Readonly<Record<string, unknown>>;
  overlays?: readonly CanvasOverlayDefinition[];
  cardContext?: Readonly<Record<string, unknown>>;
  onHoverCard?: (cardId: string | null, leftId?: string) => void;
  onViewportChange: React.Dispatch<React.SetStateAction<ViewportState>>;
  onFastPathViewport?: (nextOrUpdater: React.SetStateAction<ViewportState>) => ViewportState;
  onCommitFastPathViewport?: (nextOverride?: ViewportState) => void;
  onDiveInBox?: (box: RenderedBox) => void;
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
  onTogglePin?: (cardId: string) => void;
}

export const CanvasStage = React.memo(
  React.forwardRef<CanvasStageHandle, CanvasStageProps>(function CanvasStage(
    {
      activeCanvasId,
      activeEdge = null,
      isEdgeAdapted = false,
      edgeRightReservedWidth = 0,
      cards,
      knownCardIds,
      zones = EMPTY_ZONES,
      tokens,
      viewport: viewportProp,
      viewportAnimating: viewportAnimatingProp,
      marqueeMode = false,
      spaceHeld,
      windowHidden,
      pulseSignal = null,
      pulseEvents,
      pulseFeedStore,
      pulseTopologyEnabled = true,
      locatedCardId = null,
      hoveredCardId = null,
      focusSelectRequest = null,
      overlayContext,
      overlays,
      cardContext,
      onHoverCard,
      onViewportChange,
      onFastPathViewport,
      onCommitFastPathViewport,
      onDiveInBox,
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
      onTogglePin,
    },
    ref,
  ) {
    const viewportStore = useOptionalViewportStore();
    const viewport = useCommittedViewport(viewportProp);
    const viewportAnimating = useViewportAnimating(viewportAnimatingProp);
    const [viewportSize, setViewportSize] = useState<ViewportDimensions>(() =>
      typeof window !== 'undefined'
        ? { width: window.innerWidth, height: window.innerHeight }
        : { width: 1280, height: 800 },
    );
    const [safePinnedInsets, setSafePinnedInsets] =
      useState<PinnedSafeInsets>(PINNED_SAFE_INSETS);
    const [arrivingCards, setArrivingCards] = useState<ReadonlyMap<string, string>>(
      () => new Map(),
    );

    const rootRef = useRef<HTMLDivElement | null>(null);
    const stageRef = useRef<HTMLDivElement | null>(null);
    const cardFrameRefs = useRef<Map<string, HTMLDivElement>>(new Map());
    const pulseOverlayRef = useRef<PulseOverlayCanvasHandle | null>(null);
    const stageInteractingRef = useRef<boolean>(false);
    const stageInteractingTimerRef = useRef<number | null>(null);

    const onViewportChangeRef = useRef(onViewportChange);
    onViewportChangeRef.current = onViewportChange;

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

    const visibleIdSet = useMemo(() => new Set(cards.map((card) => card.id)), [cards]);

    const effectiveMode = deriveEffectiveInteractionMode(marqueeMode, spaceHeld);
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
          stageEl.style.setProperty(
            '--ph-stage-scale',
            String(isEdgeAdaptedLiveRef.current ? 1 : live.scale),
          );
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
      cards,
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
      onLayoutChange,
      onBatchLayoutChange,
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
      const zoneCards = collectZoneCardGeometries({
        canvasId: activeCanvasId,
        cards,
      });
      return computeZoneMemberships(activeZones, zoneCards);
    }, [activeCanvasId, activeZones, cards]);

    const registerFrameRef = useCallback((cardId: string, node: HTMLDivElement | null) => {
      if (node) {
        cardFrameRefs.current.set(cardId, node);
      } else {
        cardFrameRefs.current.delete(cardId);
      }
    }, []);

    const onHoverCardRef = useRef(onHoverCard);
    onHoverCardRef.current = onHoverCard;

    const handleHoverCard = useCallback((cardId: string | null, leftId?: string) => {
      pulseOverlayRef.current?.setHoveredWidgetId(cardId);
      onHoverCardRef.current?.(cardId, leftId);
    }, []);

    const resolveCardOuterSize = useCallback(
      (
        cardId: string,
        width: number,
        height: number,
        extraChromeHeight = WIDGET_HEADER_HEIGHT + WIDGET_FRAME_BORDER_PX,
      ) => {
        const el = cardFrameRefs.current.get(cardId);
        if (el && el.offsetWidth > 0 && el.offsetHeight > 0) {
          return { w: el.offsetWidth, h: el.offsetHeight };
        }
        return {
          w: width + WIDGET_FRAME_BORDER_PX,
          h: height + extraChromeHeight,
        };
      },
      [],
    );

    const viewportRef = useRef(viewport);
    viewportRef.current = viewport;
    const viewportSizeRef = useRef(viewportSize);
    viewportSizeRef.current = viewportSize;
    const safePinnedInsetsRef = useRef(safePinnedInsets);
    safePinnedInsetsRef.current = safePinnedInsets;
    const deselectIdsRef = useRef(gestures.deselectIds);
    deselectIdsRef.current = gestures.deselectIds;

    useImperativeHandle(
      ref,
      () => ({
        deselectIds: (ids: readonly string[]) => deselectIdsRef.current(ids),
        resolveCardOuterSize,
        getViewportSnapshot: () => viewportRef.current,
        getViewportSize: () => viewportSizeRef.current,
        getPinnedSafeInsets: () => safePinnedInsetsRef.current,
      }),
      [resolveCardOuterSize],
    );

    const stageCards = useMemo(() => cards.filter((card) => !card.pinned), [cards]);
    const pinnedCards = useMemo(() => cards.filter((card) => card.pinned), [cards]);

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
      const targets: ViewportCullingTarget[] = stageCards.map((card) => ({
        id: card.id,
        canvasId: card.canvasId,
        x: card.box.x,
        y: card.box.y,
        width: card.box.width,
        height: card.box.height,
        pinned: card.pinned,
        isDragging: Boolean(gestures.dragPreview?.ids.has(card.id)),
        isResizing: gestures.resizingPreview?.id === card.id,
        isSelected: gestures.selectedIds.has(card.id),
        isActive: card.isActive || locatedCardId === card.id || hoveredCardId === card.id,
      }));
      return collectOffscreenCulledIds(targets, viewport, viewportSize, {
        activeCanvasId,
      });
    }, [
      activeCanvasId,
      gestures.dragPreview,
      gestures.resizingPreview,
      gestures.selectedIds,
      hoveredCardId,
      locatedCardId,
      stageCards,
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
        if (
          e.target !== rootRef.current &&
          !(e.target instanceof Element && e.target.classList.contains('canvas-zone-layer'))
        ) {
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

    const renderDescriptor = (
      descriptor: CardDescriptor,
      zoomLod: SemanticZoomLod,
      offscreenCulled: boolean,
      zoneCollapsed: boolean,
    ) => {
      const def = getCardKind(descriptor.kind);
      if (!def) return null;
      const id = descriptor.id;
      return def.render({
        descriptor,
        activeCanvasId,
        zoomLod,
        offscreenCulled,
        zoneCollapsed,
        isSelected: gestures.selectedIds.has(id),
        isLocateHighlighted: locatedCardId === id,
        cardPointerEventsEnabled,
        isCanvasZoomPassThrough: descriptor.pinned ? false : isCanvasZoomPassThrough,
        dragPreview: gestures.dragPreview?.ids.has(id) ? gestures.dragPreview : null,
        resizingPreview: gestures.resizingPreview?.id === id ? gestures.resizingPreview : null,
        arrivingColor: pulseTopologyEnabled ? arrivingCards.get(id) : undefined,
        pinnedViewportBounds,
        registerFrameRef,
        onHoverCard: handleHoverCard,
        onDiveInCard: handleDiveInBox,
        onShiftSelectPointerDown: gestures.handleCardShiftSelectPointerDown,
        onActivateCard: gestures.activateCardSelection,
        onDragStart: gestures.handleCardDragStart,
        onResizeStart: gestures.handleCardResizeStart,
        onTogglePin,
        runtimeContext: cardContext,
      });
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
          cards={cards}
          knownCardIds={knownCardIds}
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
          pulseFeedStore={pulseFeedStore}
          dragPreview={gestures.dragPreview}
          resizingPreview={gestures.resizingPreview}
          onArrivingWidgetsChange={setArrivingCards}
          overlayContext={overlayContext}
          overlays={overlays}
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
                onFeedZoneToAgent={onFeedZoneToAgent}
                onFeedZoneDragStart={onFeedZoneDragStart}
                onToggleCollapse={onToggleZoneCollapse}
                onDeleteZone={onDeleteZone}
                onDiveInZone={handleDiveInZone}
              />
            )}
          {stageCards.map((card) =>
            renderDescriptor(
              card,
              stageZoomLod,
              culledCardIds.has(card.id),
              zoneMemberships.collapsedCardIds.has(card.id),
            ),
          )}
        </div>

        <div
          className="pinned-cards-layer"
          onPointerDownCapture={gestures.handleStagePointerDownCapture}
          onClickCapture={gestures.handleStageClickCapture}
        >
          {pinnedCards.map((card) => renderDescriptor(card, 'detail', false, false))}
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

        {cards.length === 0 && activeZones.length === 0 && (
          <div className="canvas-empty-hint">
            {t.cards.emptyCanvasHintPrefix}
            <strong>{t.cards.emptyCanvasHintStrong}</strong>
            {t.cards.emptyCanvasHintSuffix}
          </div>
        )}
      </div>
    );
  }),
);
