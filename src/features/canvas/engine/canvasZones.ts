import {
  TASK_ZONE_ID_PREFIX,
  type CanvasLayoutItem,
  type CanvasZone,
  type CanvasZoneColor,
  type RenderedBox,
} from '@contracts';
import type { CardDescriptor } from '../model/cardRegistry';
import {
  computeCardsUnionBounds,
  GRID_SIZE,
  snapToGrid,
  type ViewportState,
} from './Viewport';

export const CANVAS_ZONE_COLORS: readonly CanvasZoneColor[] = [
  'blue',
  'teal',
  'green',
  'orange',
  'violet',
  'gray',
];

export const ZONE_HEADER_HEIGHT = 38;
export const ZONE_PADDING_X = 24;
export const ZONE_PADDING_TOP = 16;
export const ZONE_PADDING_BOTTOM = 24;
export const ZONE_MIN_WIDTH = 280;
export const ZONE_MIN_HEIGHT = 180;
export const ZONE_COLLAPSED_HEIGHT = 42;
export const ZONE_CARD_GAP = 20;
export const DEFAULT_ZONE_WIDTH = 560;
export const DEFAULT_ZONE_HEIGHT = 360;

export interface ZoneCardGeometry {
  id: string;
  kind: string;
  layout: CanvasLayoutItem;
  box: RenderedBox;
  pinned: boolean;
}

export interface ZoneMembershipResult {
  cardToZoneId: Map<string, string>;
  cardsByZoneId: Map<string, ZoneCardGeometry[]>;
  collapsedCardIds: Set<string>;
}

export function isCanvasZoneColor(raw: unknown): raw is CanvasZoneColor {
  return typeof raw === 'string' && (CANVAS_ZONE_COLORS as readonly string[]).includes(raw);
}

export function normalizeCanvasZoneColor(raw: unknown): CanvasZoneColor {
  return isCanvasZoneColor(raw) ? raw : 'blue';
}

export function normalizeCanvasZone(
  raw: unknown,
  fallbackCanvasId = 'default',
): CanvasZone | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Partial<CanvasZone>;
  if (typeof obj.id !== 'string' || !obj.id.trim()) return null;
  if (typeof obj.title !== 'string' || !obj.title.trim()) return null;
  if (
    typeof obj.x !== 'number' ||
    !Number.isFinite(obj.x) ||
    typeof obj.y !== 'number' ||
    !Number.isFinite(obj.y) ||
    typeof obj.w !== 'number' ||
    !Number.isFinite(obj.w) ||
    obj.w <= 0 ||
    typeof obj.h !== 'number' ||
    !Number.isFinite(obj.h) ||
    obj.h <= 0
  ) {
    return null;
  }
  return {
    id: obj.id.trim(),
    canvasId:
      typeof obj.canvasId === 'string' && obj.canvasId.trim()
        ? obj.canvasId.trim()
        : fallbackCanvasId,
    title: obj.title.trim(),
    color: normalizeCanvasZoneColor(obj.color),
    x: obj.x,
    y: obj.y,
    w: obj.w,
    h: obj.h,
    zIndex: typeof obj.zIndex === 'number' && Number.isFinite(obj.zIndex) ? obj.zIndex : 0,
    collapsed: Boolean(obj.collapsed),
    updatedAt:
      typeof obj.updatedAt === 'number' && Number.isFinite(obj.updatedAt) ? obj.updatedAt : 0,
  };
}

export function normalizeCanvasZoneList(
  raw: unknown,
  fallbackCanvasId = 'default',
): CanvasZone[] {
  if (!Array.isArray(raw)) return [];
  const out: CanvasZone[] = [];
  for (const item of raw) {
    const normalized = normalizeCanvasZone(item, fallbackCanvasId);
    if (normalized) {
      out.push(normalized);
    }
  }
  return out;
}

export function nextCanvasZoneColor(current: CanvasZoneColor): CanvasZoneColor {
  const idx = CANVAS_ZONE_COLORS.indexOf(current);
  if (idx < 0) return CANVAS_ZONE_COLORS[0];
  return CANVAS_ZONE_COLORS[(idx + 1) % CANVAS_ZONE_COLORS.length];
}

function ceilToGrid(value: number, grid = GRID_SIZE): number {
  return Math.ceil(value / grid) * grid;
}

function floorToGrid(value: number, grid = GRID_SIZE): number {
  return Math.floor(value / grid) * grid;
}

export function collectZoneCardGeometries(params: {
  canvasId: string;
  cards: readonly CardDescriptor[];
}): ZoneCardGeometry[] {
  const { canvasId, cards } = params;
  const out: ZoneCardGeometry[] = [];

  for (const card of cards) {
    if (!card.layout.visible || card.canvasId !== canvasId) continue;
    out.push({
      id: card.id,
      kind: card.kind,
      layout: card.layout,
      box: card.zoneBox,
      pinned: card.pinned,
    });
  }

  return out;
}

export function isCardCenterInZone(
  cardBox: RenderedBox,
  zone: Pick<CanvasZone, 'x' | 'y' | 'w' | 'h'>,
): boolean {
  if (
    !Number.isFinite(cardBox.x) ||
    !Number.isFinite(cardBox.y) ||
    !Number.isFinite(cardBox.width) ||
    !Number.isFinite(cardBox.height) ||
    !Number.isFinite(zone.x) ||
    !Number.isFinite(zone.y) ||
    !Number.isFinite(zone.w) ||
    !Number.isFinite(zone.h) ||
    zone.w <= 0 ||
    zone.h <= 0
  ) {
    return false;
  }
  const cx = cardBox.x + cardBox.width / 2;
  const cy = cardBox.y + cardBox.height / 2;
  return cx >= zone.x && cx <= zone.x + zone.w && cy >= zone.y && cy <= zone.y + zone.h;
}

/**
 * Compute non-invasive automatic membership:
 * - Uses card outer rendered box center point against zone bounds
 * - Excludes `pinned` cards
 * - When multiple zones overlap, picks the topmost zone (`zIndex` desc, then `updatedAt` desc, `id` asc)
 */
export function computeZoneMemberships(
  zones: readonly CanvasZone[],
  cards: readonly ZoneCardGeometry[],
): ZoneMembershipResult {
  const safeZones = Array.isArray(zones) ? zones : [];
  const safeCards = Array.isArray(cards) ? cards : [];
  const cardToZoneId = new Map<string, string>();
  const cardsByZoneId = new Map<string, ZoneCardGeometry[]>();
  const collapsedCardIds = new Set<string>();

  for (const zone of safeZones) {
    cardsByZoneId.set(zone.id, []);
  }

  const orderedZones = [...safeZones]
    .filter((z) => z.w > 0 && z.h > 0)
    .sort((a, b) => b.zIndex - a.zIndex || b.updatedAt - a.updatedAt || a.id.localeCompare(b.id));

  const collapsedZoneIds = new Set(safeZones.filter((z) => z.collapsed).map((z) => z.id));

  for (const card of safeCards) {
    if (card.pinned) continue;
    const matched = orderedZones.find(
      (z) => z.canvasId === card.layout.canvasId && isCardCenterInZone(card.box, z),
    );
    if (!matched) continue;
    cardToZoneId.set(card.id, matched.id);
    cardsByZoneId.get(matched.id)?.push(card);
    if (collapsedZoneIds.has(matched.id)) {
      collapsedCardIds.add(card.id);
    }
  }

  return { cardToZoneId, cardsByZoneId, collapsedCardIds };
}

/**
 * Compute grid-snapped zone bounds enclosing the provided card outer boxes,
 * reserving header height + safe side/bottom padding.
 */
export function computeZoneBoundsFromBoxes(
  boxes: readonly RenderedBox[],
): { x: number; y: number; w: number; h: number } | null {
  const union = computeCardsUnionBounds(boxes);
  if (!union) return null;

  const x = floorToGrid(union.x - ZONE_PADDING_X);
  const y = floorToGrid(union.y - ZONE_HEADER_HEIGHT - ZONE_PADDING_TOP);
  const right = ceilToGrid(union.x + union.width + ZONE_PADDING_X);
  const bottom = ceilToGrid(union.y + union.height + ZONE_PADDING_BOTTOM);

  return {
    x,
    y,
    w: Math.max(ZONE_MIN_WIDTH, right - x),
    h: Math.max(ZONE_MIN_HEIGHT, bottom - y),
  };
}

export function isTaskZoneId(zoneId: string): boolean {
  return zoneId.trim().startsWith(TASK_ZONE_ID_PREFIX);
}

export interface AutoTaskZoneSpec {
  id: string;
  title: string;
  color: CanvasZoneColor;
  boxes: readonly RenderedBox[];
}

/**
 * Pure reconciler for auto-managed task cluster zones (`zone-task-*`).
 * Preserves all manually created user zones untouched, creates or updates
 * matching auto task zones (preserving `collapsed` and `zIndex`), and drops
 * stale empty auto task zones.
 */
export function reconcileAutoTaskZones(params: {
  canvasId: string;
  existingZones: readonly CanvasZone[];
  specs: readonly AutoTaskZoneSpec[];
  nowMs?: number;
}): CanvasZone[] {
  const { canvasId, existingZones, specs, nowMs = Date.now() } = params;
  const manualZones = existingZones.filter((z) => !isTaskZoneId(z.id));
  const existingById = new Map(existingZones.map((z) => [z.id, z]));
  let nextZ = computeNextZoneZIndex(existingZones);
  const nextTaskZones: CanvasZone[] = [];

  for (const spec of specs) {
    if (!isTaskZoneId(spec.id) || spec.boxes.length === 0) continue;
    const bounds = computeZoneBoundsFromBoxes(spec.boxes);
    if (!bounds) continue;
    const prev = existingById.get(spec.id);
    const zIndex = prev ? prev.zIndex : nextZ++;
    nextTaskZones.push({
      id: spec.id,
      canvasId,
      title: spec.title.trim() || spec.id,
      color: normalizeCanvasZoneColor(spec.color),
      x: bounds.x,
      y: bounds.y,
      w: bounds.w,
      h: bounds.h,
      zIndex,
      collapsed: prev ? Boolean(prev.collapsed) : false,
      updatedAt: nowMs,
    });
  }

  return [...manualZones, ...nextTaskZones];
}

export function createZoneId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `zone-${crypto.randomUUID().slice(0, 8)}`;
  }
  return `zone-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

export function computeNextZoneZIndex(zones: readonly CanvasZone[]): number {
  const safeZones = Array.isArray(zones) ? zones : [];
  return safeZones.reduce((max, z) => Math.max(max, z.zIndex), 0) + 1;
}

export function computeZoneCreationFromSelection(params: {
  canvasId: string;
  selectedIds: ReadonlySet<string>;
  cards: readonly ZoneCardGeometry[];
  existingZones: readonly CanvasZone[];
  title: string;
  color?: CanvasZoneColor;
  id?: string;
  nowMs?: number;
}): CanvasZone | null {
  const {
    canvasId,
    selectedIds,
    cards,
    existingZones,
    title,
    color = 'blue',
    id = createZoneId(),
    nowMs = Date.now(),
  } = params;
  const selectedBoxes = cards
    .filter((c) => !c.pinned && selectedIds.has(c.id))
    .map((c) => c.box);
  const bounds = computeZoneBoundsFromBoxes(selectedBoxes);
  if (!bounds) return null;

  return {
    id,
    canvasId,
    title: title.trim() || 'Zone',
    color,
    x: bounds.x,
    y: bounds.y,
    w: bounds.w,
    h: bounds.h,
    zIndex: computeNextZoneZIndex(existingZones),
    collapsed: false,
    updatedAt: nowMs,
  };
}

export function computeEmptyZoneAtViewportCenter(params: {
  canvasId: string;
  viewport: ViewportState;
  containerSize: { width: number; height: number };
  existingZones: readonly CanvasZone[];
  title: string;
  color?: CanvasZoneColor;
  id?: string;
  nowMs?: number;
}): CanvasZone {
  const {
    canvasId,
    viewport,
    containerSize,
    existingZones,
    title,
    color = 'blue',
    id = createZoneId(),
    nowMs = Date.now(),
  } = params;

  const scale = Number.isFinite(viewport.scale) && viewport.scale > 0 ? viewport.scale : 1;
  const viewW =
    Number.isFinite(containerSize.width) && containerSize.width > 0 ? containerSize.width : 1280;
  const viewH =
    Number.isFinite(containerSize.height) && containerSize.height > 0 ? containerSize.height : 800;

  const worldCenterX = (viewW / 2 - viewport.offsetX) / scale;
  const worldCenterY = (viewH / 2 - viewport.offsetY) / scale;

  // Offset slightly if an existing zone sits at the exact same snapped origin
  let x = snapToGrid(worldCenterX - DEFAULT_ZONE_WIDTH / 2);
  let y = snapToGrid(worldCenterY - DEFAULT_ZONE_HEIGHT / 2);
  const occupied = new Set(
    existingZones.filter((z) => z.canvasId === canvasId).map((z) => `${z.x},${z.y}`),
  );
  for (let i = 0; i < 8 && occupied.has(`${x},${y}`); i += 1) {
    x += GRID_SIZE * 2;
    y += GRID_SIZE * 2;
  }

  return {
    id,
    canvasId,
    title: title.trim() || 'Zone',
    color,
    x,
    y,
    w: DEFAULT_ZONE_WIDTH,
    h: DEFAULT_ZONE_HEIGHT,
    zIndex: computeNextZoneZIndex(existingZones),
    collapsed: false,
    updatedAt: nowMs,
  };
}

/**
 * Commit a zone drag along with all belonging member cards using the exact same snapped delta
 * so cards never drift relative to their parent zone frame.
 */
export function computeZoneAndCardsDragCommit(params: {
  zone: CanvasZone;
  memberCards: readonly ZoneCardGeometry[];
  rawDx: number;
  rawDy: number;
  nowMs?: number;
}): {
  nextZone: CanvasZone;
  nextCardLayouts: CanvasLayoutItem[];
  appliedDx: number;
  appliedDy: number;
} {
  const { zone, memberCards, rawDx, rawDy, nowMs = Date.now() } = params;
  const nextX = snapToGrid(zone.x + rawDx);
  const nextY = snapToGrid(zone.y + rawDy);
  const appliedDx = nextX - zone.x;
  const appliedDy = nextY - zone.y;

  const nextZone: CanvasZone = {
    ...zone,
    x: nextX,
    y: nextY,
    updatedAt: nowMs,
  };

  const nextCardLayouts = memberCards.map((card) => ({
    ...card.layout,
    x: card.layout.x + appliedDx,
    y: card.layout.y + appliedDy,
  }));

  return {
    nextZone,
    nextCardLayouts,
    appliedDx,
    appliedDy,
  };
}

/**
 * Locally arrange cards inside a single zone (grid/flow wrapping within zone width)
 * and gently adjust zone height (and width only if a card exceeds inner width) to wrap them.
 * Never modifies cards outside this zone.
 */
export function computeZoneLocalArrange(params: {
  zone: CanvasZone;
  memberCards: readonly ZoneCardGeometry[];
  nowMs?: number;
}): {
  nextZone: CanvasZone;
  nextCardLayouts: CanvasLayoutItem[];
} {
  const { zone, memberCards, nowMs = Date.now() } = params;
  if (memberCards.length === 0) {
    return { nextZone: zone, nextCardLayouts: [] };
  }

  const ordered = [...memberCards].sort((a, b) => {
    const rowA = Math.round(a.box.y / 60);
    const rowB = Math.round(b.box.y / 60);
    if (rowA !== rowB) return rowA - rowB;
    if (a.box.x !== b.box.x) return a.box.x - b.box.x;
    return a.id.localeCompare(b.id);
  });

  const startX = ceilToGrid(zone.x + ZONE_PADDING_X);
  const startY = ceilToGrid(zone.y + ZONE_HEADER_HEIGHT + ZONE_PADDING_TOP);
  const widestCard = Math.max(...ordered.map((c) => c.box.width));
  const innerWidth = Math.max(widestCard, zone.w - (startX - zone.x) - ZONE_PADDING_X);
  const maxRowRight = startX + innerWidth;

  let curX = startX;
  let curY = startY;
  let rowMaxBottom = startY;
  let maxRight = startX;
  let maxBottom = startY;

  const nextCardLayouts: CanvasLayoutItem[] = [];

  for (let i = 0; i < ordered.length; i += 1) {
    const card = ordered[i];
    const cardW = card.box.width;
    const cardH = card.box.height;

    if (curX > startX && curX + cardW > maxRowRight + 1) {
      curX = startX;
      curY = ceilToGrid(rowMaxBottom + ZONE_CARD_GAP);
      rowMaxBottom = curY;
    }

    nextCardLayouts.push({
      ...card.layout,
      x: curX,
      y: curY,
    });

    const cardRight = curX + cardW;
    const cardBottom = curY + cardH;
    maxRight = Math.max(maxRight, cardRight);
    maxBottom = Math.max(maxBottom, cardBottom);
    rowMaxBottom = Math.max(rowMaxBottom, cardBottom);
    curX = ceilToGrid(cardRight + ZONE_CARD_GAP);
  }

  const requiredW = ceilToGrid(maxRight + ZONE_PADDING_X - zone.x);
  const requiredH = ceilToGrid(maxBottom + ZONE_PADDING_BOTTOM - zone.y);

  const nextZone: CanvasZone = {
    ...zone,
    w: Math.max(zone.w, ZONE_MIN_WIDTH, requiredW),
    h: Math.max(zone.h, ZONE_MIN_HEIGHT, requiredH),
    updatedAt: nowMs,
  };

  return { nextZone, nextCardLayouts };
}

export function computeZoneDiveInBox(
  zone: Pick<CanvasZone, 'x' | 'y' | 'w' | 'h' | 'collapsed'>,
): RenderedBox {
  return {
    x: zone.x,
    y: zone.y,
    width: zone.w,
    height: zone.collapsed ? ZONE_COLLAPSED_HEIGHT : zone.h,
  };
}
