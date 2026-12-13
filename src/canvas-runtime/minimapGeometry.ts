import type { AcpSessionRuntimeState } from './acpSessionTimeline';
import { getArtifactLiveStatus } from './artifactDeliverables';
import { isEligibleAcpAutoLayoutCard } from './AutoLayout';
import { ZONE_COLLAPSED_HEIGHT } from './canvasZones';
import { isLayoutVisibleOnCanvas } from './canvasSync';
import { computeAcpCardRenderedBox, computeRenderedBox } from './cardGeometry';
import {
  computeArtifactCardRenderedBox,
  isArtifactWidgetId,
  resolveArtifactDisplayTitle,
} from './offscreenArtifactLocate';
import {
  computeCardsUnionBounds,
  sanitizeViewportState,
  type ViewportState,
} from './Viewport';
import {
  isBoxVisibleInViewport,
  type ViewportVisibilityOptions,
} from './viewportVisibilityGuard';
import type {
  AcpSessionCardRecord,
  CanvasZone,
  CanvasZoneColor,
  RenderedBox,
} from '@contracts';
import type { WidgetBundleDto } from './canvasSync';
import { getCurrentLocale, resolveWidgetName, type ResolvedLocale } from '@shared/i18n';

export const MINIMAP_WIDTH = 180;
export const MINIMAP_HEIGHT = 116;
export const MINIMAP_PADDING_PX = 8;
export const MINIMAP_MIN_CARD_WIDTH_PX = 4;
export const MINIMAP_MIN_CARD_HEIGHT_PX = 3;
export const MINIMAP_MIN_VIEWPORT_SIZE_PX = 10;
export const MINIMAP_WORLD_MARGIN_RATIO = 0.06;
export const MINIMAP_WORLD_MARGIN_MIN_PX = 48;
export const MINIMAP_WORLD_MARGIN_MAX_PX = 240;

export const MINIMAP_VISIBLE_STORAGE_KEY = 'pulse-hub:minimap-visible';
export const MINIMAP_COLLAPSED_STORAGE_KEY = 'pulse-hub:minimap-collapsed';

export type MinimapCardKind = 'widget' | 'artifact' | 'acp';
export type MinimapCardTone =
  | 'danger'
  | 'warning'
  | 'accent'
  | 'success'
  | 'artifact'
  | 'neutral';
export type MinimapOffscreenCategory = 'attention' | 'running';

export interface MinimapRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface MinimapPoint {
  x: number;
  y: number;
}

export interface MinimapCardItem {
  id: string;
  kind: MinimapCardKind;
  title: string;
  box: RenderedBox;
  tone: MinimapCardTone;
  zIndex: number;
  offscreenCategory: MinimapOffscreenCategory | null;
  /** Higher value indicates greater urgency: danger (3) > warning (2) > running (1) > idle (0). */
  attentionRank: number;
}

export interface ProjectedMinimapCard extends MinimapCardItem {
  rect: MinimapRect;
  isOffscreen: boolean;
}

export interface MinimapZoneItem {
  id: string;
  title: string;
  color: CanvasZoneColor;
  collapsed: boolean;
  zIndex: number;
  box: RenderedBox;
}

export interface ProjectedMinimapZone extends MinimapZoneItem {
  rect: MinimapRect;
}

export interface MinimapProjectionBasis {
  mapWidth: number;
  mapHeight: number;
  paddingPx: number;
  worldBounds: RenderedBox;
  scale: number;
  originX: number;
  originY: number;
}

export interface MinimapProjection extends MinimapProjectionBasis {
  viewportWorldRect: RenderedBox;
  viewportRect: MinimapRect;
  zones: ProjectedMinimapZone[];
  cards: ProjectedMinimapCard[];
}

export interface OffscreenMinimapSummary {
  attentionCards: ProjectedMinimapCard[];
  runningCards: ProjectedMinimapCard[];
  offscreenCards: ProjectedMinimapCard[];
  attentionCount: number;
  runningCount: number;
  totalActiveCount: number;
  highestTone: 'danger' | 'warning' | 'accent' | null;
}

export interface CollectMinimapCardsParams {
  canvasId: string;
  bundles: readonly WidgetBundleDto[];
  acpSessions: readonly AcpSessionCardRecord[];
  acpRuntimeById?: Readonly<Record<string, AcpSessionRuntimeState | undefined>>;
  highlightedWidgets?: Readonly<Record<string, unknown>>;
  collapsedCardIds?: ReadonlySet<string>;
  locale?: ResolvedLocale;
}

export interface ComputeMinimapProjectionParams {
  cards: readonly MinimapCardItem[];
  zones?: readonly MinimapZoneItem[];
  viewport: ViewportState;
  containerSize: { width: number; height: number };
  mapWidth?: number;
  mapHeight?: number;
  paddingPx?: number;
  visibilityOptions?: ViewportVisibilityOptions;
  /**
   * Optional frozen projection basis captured at pointerdown so dragging the viewport
   * frame inside the minimap stays 1:1 cursor-locked without world-bounds scale drift.
   */
  lockedBasis?: MinimapProjectionBasis | null;
}

export interface MinimapPreferences {
  visible: boolean;
  collapsed: boolean;
}

function round2(value: number): number {
  const rounded = Math.round(value * 100) / 100;
  return rounded === 0 ? 0 : rounded;
}

function resolveContainerSize(containerSize: { width: number; height: number }): {
  width: number;
  height: number;
} {
  return {
    width:
      Number.isFinite(containerSize.width) && containerSize.width > 0 ? containerSize.width : 1280,
    height:
      Number.isFinite(containerSize.height) && containerSize.height > 0
        ? containerSize.height
        : 800,
  };
}

function hasUnresolvedPermission(runtime: AcpSessionRuntimeState | undefined): boolean {
  if (!runtime || !Array.isArray(runtime.items)) {
    return false;
  }
  return runtime.items.some((item) => item.kind === 'permission' && !item.resolution);
}

export function collectMinimapZones(
  canvasId: string,
  zones: readonly CanvasZone[],
): MinimapZoneItem[] {
  if (!Array.isArray(zones)) return [];
  return zones
    .filter((z) => z.canvasId === canvasId && z.w > 0 && z.h > 0)
    .map((z) => ({
      id: z.id,
      title: z.title,
      color: z.color,
      collapsed: z.collapsed,
      zIndex: z.zIndex,
      box: {
        x: z.x,
        y: z.y,
        width: z.w,
        height: z.collapsed ? ZONE_COLLAPSED_HEIGHT : z.h,
      },
    }))
    .sort((a, b) => a.zIndex - b.zIndex || a.id.localeCompare(b.id));
}

/**
 * Collect all visible, unpinned cards on the active canvas (widgets, deliverable artifacts /
 * process graphs, and AI conversation cards) with their world `RenderedBox` and semantic status.
 */
export function collectMinimapCards({
  canvasId,
  bundles,
  acpSessions,
  acpRuntimeById,
  highlightedWidgets,
  collapsedCardIds,
  locale = getCurrentLocale(),
}: CollectMinimapCardsParams): MinimapCardItem[] {
  const items: MinimapCardItem[] = [];

  for (const bundle of bundles) {
    if (!isLayoutVisibleOnCanvas(bundle.layout, canvasId) || bundle.layout.pinned) {
      continue;
    }
    const manifest = bundle.package.manifest;
    const id = manifest.id;
    if (collapsedCardIds?.has(id)) {
      continue;
    }
    const isArtifact = Boolean(manifest.artifact) || isArtifactWidgetId(id);
    const hasAlert = Boolean(highlightedWidgets && highlightedWidgets[id]);
    const artifactLiveStatus = isArtifact ? getArtifactLiveStatus(manifest.artifact) : null;
    const isPendingApprovalArtifact = artifactLiveStatus === 'pending_approval';
    const box = isArtifact
      ? computeArtifactCardRenderedBox(bundle.layout, bundle.package)
      : computeRenderedBox(bundle.layout, bundle.package);
    const title = isArtifact
      ? resolveArtifactDisplayTitle(
          bundle,
          {
            artifactId: manifest.artifact?.artifactId ?? null,
            widgetId: id,
          },
          locale,
        )
      : resolveWidgetName(manifest, locale);

    let tone: MinimapCardTone = isArtifact ? 'artifact' : 'neutral';
    let offscreenCategory: MinimapOffscreenCategory | null = null;
    let attentionRank = 0;

    if (hasAlert) {
      tone = 'danger';
      offscreenCategory = 'attention';
      attentionRank = 3;
    } else if (isPendingApprovalArtifact) {
      tone = 'warning';
      offscreenCategory = 'attention';
      attentionRank = 2;
    }

    items.push({
      id,
      kind: isArtifact ? 'artifact' : 'widget',
      title,
      box,
      tone,
      zIndex: bundle.layout.zIndex ?? 0,
      offscreenCategory,
      attentionRank,
    });
  }

  for (const session of acpSessions) {
    if (!isEligibleAcpAutoLayoutCard(session, canvasId)) {
      continue;
    }
    if (collapsedCardIds?.has(session.sessionId)) {
      continue;
    }
    const runtime = acpRuntimeById?.[session.sessionId];
    const effectiveStatus = runtime?.status ?? session.status;
    const waitingPermission = hasUnresolvedPermission(runtime);

    let tone: MinimapCardTone = 'neutral';
    let offscreenCategory: MinimapOffscreenCategory | null = null;
    let attentionRank = 0;

    if (effectiveStatus === 'error') {
      tone = 'danger';
      offscreenCategory = 'attention';
      attentionRank = 3;
    } else if (effectiveStatus === 'waiting' || waitingPermission) {
      tone = 'warning';
      offscreenCategory = 'attention';
      attentionRank = 2;
    } else if (effectiveStatus === 'running') {
      tone = 'accent';
      offscreenCategory = 'running';
      attentionRank = 1;
    } else if (effectiveStatus === 'done' && Boolean(runtime?.hasUnreadReply)) {
      tone = 'success';
    }

    items.push({
      id: session.sessionId,
      kind: 'acp',
      title: session.title || session.sessionId,
      box: computeAcpCardRenderedBox(session),
      tone,
      zIndex: session.zIndex ?? 0,
      offscreenCategory,
      attentionRank,
    });
  }

  // Paint lower z-index neutral cards first so higher z-index & urgent cards remain legible on top.
  items.sort(
    (a, b) =>
      a.zIndex - b.zIndex ||
      a.attentionRank - b.attentionRank ||
      a.box.y - b.box.y ||
      a.box.x - b.box.x ||
      a.id.localeCompare(b.id),
  );

  return items;
}

/**
 * Convert the current screen viewport `[0..containerW, 0..containerH]` into world coordinates
 * matching `.hybrid-canvas-stage` (`translate3d(offsetX, offsetY, 0) scale(scale)`).
 */
export function computeViewportWorldRect(
  viewport: ViewportState,
  containerSize: { width: number; height: number },
): RenderedBox {
  const safeViewport = sanitizeViewportState(viewport);
  const { width, height } = resolveContainerSize(containerSize);
  const scale = safeViewport.scale > 0 ? safeViewport.scale : 1;
  return {
    x: round2(-safeViewport.offsetX / scale),
    y: round2(-safeViewport.offsetY / scale),
    width: round2(width / scale),
    height: round2(height / scale),
  };
}

/**
 * Compute the padded world bounding box enclosing all visible unpinned cards and the
 * current viewport rectangle.
 */
export function computeMinimapWorldBounds(
  cards: readonly Pick<MinimapCardItem, 'box'>[],
  viewportWorldRect: RenderedBox,
  zones: readonly Pick<MinimapZoneItem, 'box'>[] = [],
): RenderedBox {
  const boxes: RenderedBox[] = [viewportWorldRect];
  for (const zone of zones) {
    boxes.push(zone.box);
  }
  for (const card of cards) {
    boxes.push(card.box);
  }
  const union = computeCardsUnionBounds(boxes) ?? viewportWorldRect;
  const maxSpan = Math.max(union.width, union.height, 1);
  const margin = Math.max(
    MINIMAP_WORLD_MARGIN_MIN_PX,
    Math.min(MINIMAP_WORLD_MARGIN_MAX_PX, maxSpan * MINIMAP_WORLD_MARGIN_RATIO),
  );

  return {
    x: round2(union.x - margin),
    y: round2(union.y - margin),
    width: round2(union.width + margin * 2),
    height: round2(union.height + margin * 2),
  };
}

/**
 * Project a world-space rectangle into minimap CSS pixels using an aspect-preserving basis.
 */
export function projectWorldRectToMinimap(
  worldRect: RenderedBox,
  basis: MinimapProjectionBasis,
  minWidthPx = 0,
  minHeightPx = 0,
): MinimapRect {
  const rawX = basis.originX + (worldRect.x - basis.worldBounds.x) * basis.scale;
  const rawY = basis.originY + (worldRect.y - basis.worldBounds.y) * basis.scale;
  const rawW = Math.max(0, worldRect.width * basis.scale);
  const rawH = Math.max(0, worldRect.height * basis.scale);

  const width = Math.max(minWidthPx, rawW);
  const height = Math.max(minHeightPx, rawH);
  const x = rawX - (width - rawW) / 2;
  const y = rawY - (height - rawH) / 2;

  return {
    x: round2(x),
    y: round2(y),
    width: round2(width),
    height: round2(height),
  };
}

/**
 * Compute the full minimap projection: world bounds, uniform scale, projected cards,
 * projected viewport rectangle, and per-card offscreen flags.
 */
export function computeMinimapProjection({
  cards,
  zones = [],
  viewport,
  containerSize,
  mapWidth = MINIMAP_WIDTH,
  mapHeight = MINIMAP_HEIGHT,
  paddingPx = MINIMAP_PADDING_PX,
  visibilityOptions,
  lockedBasis = null,
}: ComputeMinimapProjectionParams): MinimapProjection {
  const safeContainer = resolveContainerSize(containerSize);
  const viewportWorldRect = computeViewportWorldRect(viewport, safeContainer);

  let basis: MinimapProjectionBasis;
  if (lockedBasis) {
    basis = lockedBasis;
  } else {
    const safeMapW = Number.isFinite(mapWidth) && mapWidth > 0 ? mapWidth : MINIMAP_WIDTH;
    const safeMapH = Number.isFinite(mapHeight) && mapHeight > 0 ? mapHeight : MINIMAP_HEIGHT;
    const safePad =
      Number.isFinite(paddingPx) && paddingPx >= 0
        ? Math.min(paddingPx, Math.floor(Math.min(safeMapW, safeMapH) / 4))
        : MINIMAP_PADDING_PX;

    const worldBounds = computeMinimapWorldBounds(cards, viewportWorldRect, zones);
    const drawableW = Math.max(1, safeMapW - safePad * 2);
    const drawableH = Math.max(1, safeMapH - safePad * 2);
    const scale = Math.min(
      drawableW / Math.max(1, worldBounds.width),
      drawableH / Math.max(1, worldBounds.height),
    );
    const contentW = worldBounds.width * scale;
    const contentH = worldBounds.height * scale;
    const originX = round2(safePad + (drawableW - contentW) / 2);
    const originY = round2(safePad + (drawableH - contentH) / 2);

    basis = {
      mapWidth: safeMapW,
      mapHeight: safeMapH,
      paddingPx: safePad,
      worldBounds,
      scale,
      originX,
      originY,
    };
  }

  const viewportRect = projectWorldRectToMinimap(
    viewportWorldRect,
    basis,
    MINIMAP_MIN_VIEWPORT_SIZE_PX,
    MINIMAP_MIN_VIEWPORT_SIZE_PX,
  );

  const projectedZones: ProjectedMinimapZone[] = zones.map((zone) => ({
    ...zone,
    rect: projectWorldRectToMinimap(zone.box, basis, 6, 4),
  }));

  const projectedCards: ProjectedMinimapCard[] = cards.map((card) => ({
    ...card,
    rect: projectWorldRectToMinimap(
      card.box,
      basis,
      MINIMAP_MIN_CARD_WIDTH_PX,
      MINIMAP_MIN_CARD_HEIGHT_PX,
    ),
    isOffscreen: !isBoxVisibleInViewport(card.box, viewport, safeContainer, visibilityOptions),
  }));

  return {
    ...basis,
    viewportWorldRect,
    viewportRect,
    zones: projectedZones,
    cards: projectedCards,
  };
}

/**
 * Convert a minimap-local CSS pixel point into world coordinates.
 */
export function minimapPointToWorld(
  point: MinimapPoint,
  basis: MinimapProjectionBasis,
): MinimapPoint {
  const safeScale = Number.isFinite(basis.scale) && basis.scale > 0 ? basis.scale : 1;
  return {
    x: round2(basis.worldBounds.x + (point.x - basis.originX) / safeScale),
    y: round2(basis.worldBounds.y + (point.y - basis.originY) / safeScale),
  };
}

/**
 * Hit-test whether a minimap-local pointer coordinate falls inside a projected rectangle
 * (with optional padding to keep narrow viewport boxes easy to grab).
 */
export function isPointInsideMinimapRect(
  point: MinimapPoint,
  rect: MinimapRect,
  hitPaddingPx = 4,
): boolean {
  const pad = Number.isFinite(hitPaddingPx) && hitPaddingPx >= 0 ? hitPaddingPx : 0;
  return (
    point.x >= rect.x - pad &&
    point.x <= rect.x + rect.width + pad &&
    point.y >= rect.y - pad &&
    point.y <= rect.y + rect.height + pad
  );
}

/**
 * Compute the target `ViewportState` that centers the canvas viewport on the world
 * coordinate clicked in the minimap, preserving the current zoom scale.
 */
export function computeViewportCenteredAtMinimapPoint(
  point: MinimapPoint,
  basis: MinimapProjectionBasis,
  currentViewport: ViewportState,
  containerSize: { width: number; height: number },
): ViewportState {
  const safeViewport = sanitizeViewportState(currentViewport);
  const { width, height } = resolveContainerSize(containerSize);
  const worldPoint = minimapPointToWorld(point, basis);
  return {
    offsetX: round2(width / 2 - worldPoint.x * safeViewport.scale),
    offsetY: round2(height / 2 - worldPoint.y * safeViewport.scale),
    scale: safeViewport.scale,
  };
}

/**
 * Compute the target `ViewportState` when dragging the minimap viewport rectangle
 * by `(deltaMapX, deltaMapY)` CSS pixels relative to the drag start position.
 */
export function computeViewportFromMinimapDragDelta(
  startViewport: ViewportState,
  deltaMapX: number,
  deltaMapY: number,
  basis: MinimapProjectionBasis,
): ViewportState {
  const safeStart = sanitizeViewportState(startViewport);
  const safeScale = Number.isFinite(basis.scale) && basis.scale > 0 ? basis.scale : 1;
  const dx = Number.isFinite(deltaMapX) ? deltaMapX : 0;
  const dy = Number.isFinite(deltaMapY) ? deltaMapY : 0;
  const deltaWorldX = dx / safeScale;
  const deltaWorldY = dy / safeScale;

  return {
    offsetX: round2(safeStart.offsetX - deltaWorldX * safeStart.scale),
    offsetY: round2(safeStart.offsetY - deltaWorldY * safeStart.scale),
    scale: safeStart.scale,
  };
}

/**
 * Summarize offscreen active / attention cards for the minimap badge & collapsed indicator dot.
 * Attention cards (alerts / waiting / pending approval / error) are ordered ahead of running cards.
 */
export function computeOffscreenMinimapSummary(
  projectedCards: readonly ProjectedMinimapCard[],
): OffscreenMinimapSummary {
  const attentionCards: ProjectedMinimapCard[] = [];
  const runningCards: ProjectedMinimapCard[] = [];

  for (const card of projectedCards) {
    if (!card.isOffscreen || !card.offscreenCategory) {
      continue;
    }
    if (card.offscreenCategory === 'attention') {
      attentionCards.push(card);
    } else if (card.offscreenCategory === 'running') {
      runningCards.push(card);
    }
  }

  const compareCards = (a: ProjectedMinimapCard, b: ProjectedMinimapCard) =>
    b.attentionRank - a.attentionRank ||
    a.box.y - b.box.y ||
    a.box.x - b.box.x ||
    a.id.localeCompare(b.id);

  attentionCards.sort(compareCards);
  runningCards.sort(compareCards);

  const offscreenCards = [...attentionCards, ...runningCards];
  let highestTone: 'danger' | 'warning' | 'accent' | null = null;
  if (attentionCards.some((c) => c.tone === 'danger')) {
    highestTone = 'danger';
  } else if (attentionCards.length > 0) {
    highestTone = 'warning';
  } else if (runningCards.length > 0) {
    highestTone = 'accent';
  }

  return {
    attentionCards,
    runningCards,
    offscreenCards,
    attentionCount: attentionCards.length,
    runningCount: runningCards.length,
    totalActiveCount: offscreenCards.length,
    highestTone,
  };
}

/**
 * Deterministically cycle to the next offscreen active/attention card for click-to-jump.
 */
export function pickNextOffscreenCard(
  offscreenCards: readonly ProjectedMinimapCard[],
  lastCardId: string | null,
): { card: ProjectedMinimapCard; index: number } | null {
  if (offscreenCards.length === 0) {
    return null;
  }
  if (!lastCardId) {
    return { card: offscreenCards[0], index: 0 };
  }
  const prevIndex = offscreenCards.findIndex((c) => c.id === lastCardId);
  const nextIndex = prevIndex >= 0 && prevIndex + 1 < offscreenCards.length ? prevIndex + 1 : 0;
  return { card: offscreenCards[nextIndex], index: nextIndex };
}

function parseStoredBoolean(raw: string | null, fallback: boolean): boolean {
  if (raw === 'true' || raw === '1') return true;
  if (raw === 'false' || raw === '0') return false;
  return fallback;
}

export function loadMinimapPreferences(): MinimapPreferences {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return { visible: true, collapsed: false };
    }
    return {
      visible: parseStoredBoolean(window.localStorage.getItem(MINIMAP_VISIBLE_STORAGE_KEY), true),
      collapsed: parseStoredBoolean(
        window.localStorage.getItem(MINIMAP_COLLAPSED_STORAGE_KEY),
        false,
      ),
    };
  } catch {
    return { visible: true, collapsed: false };
  }
}

export function saveMinimapVisible(visible: boolean): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return;
    }
    window.localStorage.setItem(MINIMAP_VISIBLE_STORAGE_KEY, visible ? 'true' : 'false');
  } catch {
    // Ignore storage quota / security errors
  }
}

export function saveMinimapCollapsed(collapsed: boolean): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return;
    }
    window.localStorage.setItem(MINIMAP_COLLAPSED_STORAGE_KEY, collapsed ? 'true' : 'false');
  } catch {
    // Ignore storage quota / security errors
  }
}
