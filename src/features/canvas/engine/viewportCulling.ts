import type { ViewportState } from './Viewport';

/**
 * Default buffer ratio applied to each side of the visible world rectangle (1.25x viewport width/height)
 * so cards near the viewport edges remain eagerly rendered and never flash white when panned in.
 */
export const DEFAULT_VIEWPORT_CULL_BUFFER_RATIO = 1.25;
export const DEFAULT_MIN_CULL_BUFFER_WORLD_PX = 240;

export interface ViewportWorldBounds {
  x: number;
  y: number;
  width: number;
  height: number;
  right: number;
  bottom: number;
}

export interface ViewportCullingTarget {
  id: string;
  canvasId?: string;
  x: number;
  y: number;
  width: number;
  height: number;
  pinned?: boolean;
  isDragging?: boolean;
  isResizing?: boolean;
  isSelected?: boolean;
  isActive?: boolean;
}

export interface ViewportCullingOptions {
  activeCanvasId?: string;
  bufferRatio?: number;
  minBufferWorldPx?: number;
}

function resolveContainerDimension(value: number, fallback: number): number {
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

function resolveSafeScale(scale: number): number {
  return Number.isFinite(scale) && scale > 0 ? scale : 1;
}

/**
 * Project the screen viewport into canvas world coordinates matching
 * `.hybrid-canvas-stage` (`transform-origin: 0 0; translate3d(offsetX, offsetY, 0) scale(scale)`).
 */
export function computeViewportWorldRect(
  viewport: ViewportState,
  viewportSize: { width: number; height: number },
): ViewportWorldBounds {
  const scale = resolveSafeScale(viewport.scale);
  const offsetX = Number.isFinite(viewport.offsetX) ? viewport.offsetX : 0;
  const offsetY = Number.isFinite(viewport.offsetY) ? viewport.offsetY : 0;
  const screenW = resolveContainerDimension(viewportSize.width, 1280);
  const screenH = resolveContainerDimension(viewportSize.height, 800);

  const x = -offsetX / scale;
  const y = -offsetY / scale;
  const width = screenW / scale;
  const height = screenH / scale;

  return {
    x,
    y,
    width,
    height,
    right: x + width,
    bottom: y + height,
  };
}

/**
 * Compute the buffered world-coordinate culling bounds by expanding the visible
 * world viewport outward on all four sides (`bufferRatio`, default 1.25x).
 */
export function computeBufferedViewportWorldRect(
  viewport: ViewportState,
  viewportSize: { width: number; height: number },
  options: Pick<ViewportCullingOptions, 'bufferRatio' | 'minBufferWorldPx'> = {},
): ViewportWorldBounds {
  const base = computeViewportWorldRect(viewport, viewportSize);
  const rawRatio = options.bufferRatio;
  const bufferRatio =
    typeof rawRatio === 'number' && Number.isFinite(rawRatio) && rawRatio >= 0
      ? rawRatio
      : DEFAULT_VIEWPORT_CULL_BUFFER_RATIO;
  const rawMinPad = options.minBufferWorldPx;
  const minPad =
    typeof rawMinPad === 'number' && Number.isFinite(rawMinPad) && rawMinPad >= 0
      ? rawMinPad
      : DEFAULT_MIN_CULL_BUFFER_WORLD_PX;

  const padX = bufferRatio > 0 ? Math.max(minPad, base.width * bufferRatio) : 0;
  const padY = bufferRatio > 0 ? Math.max(minPad, base.height * bufferRatio) : 0;

  const x = base.x - padX;
  const y = base.y - padY;
  const width = base.width + padX * 2;
  const height = base.height + padY * 2;

  return {
    x,
    y,
    width,
    height,
    right: x + width,
    bottom: y + height,
  };
}

export function doesWorldBoxIntersectRect(
  box: Pick<ViewportCullingTarget, 'x' | 'y' | 'width' | 'height'>,
  bounds: ViewportWorldBounds,
): boolean {
  if (
    !Number.isFinite(box.x) ||
    !Number.isFinite(box.y) ||
    !Number.isFinite(box.width) ||
    !Number.isFinite(box.height) ||
    box.width <= 0 ||
    box.height <= 0
  ) {
    // Keep malformed cards unculled rather than hiding them unexpectedly.
    return true;
  }

  const cardRight = box.x + box.width;
  const cardBottom = box.y + box.height;
  return (
    cardRight >= bounds.x &&
    box.x <= bounds.right &&
    cardBottom >= bounds.y &&
    box.y <= bounds.bottom
  );
}

/**
 * Cards that are pinned, actively dragged/resized, selected, or actively focused/highlighted
 * are always exempted from offscreen culling.
 */
export function isCardCullingExempt(
  card: Pick<
    ViewportCullingTarget,
    'pinned' | 'isDragging' | 'isResizing' | 'isSelected' | 'isActive'
  >,
): boolean {
  return Boolean(
    card.pinned || card.isDragging || card.isResizing || card.isSelected || card.isActive,
  );
}

/**
 * Decide whether a single card should enter offscreen culling (`data-offscreen-culled="true"`).
 */
export function shouldCullOffscreenCard(
  card: ViewportCullingTarget,
  bufferedBounds: ViewportWorldBounds,
  activeCanvasId?: string,
): boolean {
  if (activeCanvasId && card.canvasId && card.canvasId !== activeCanvasId) {
    return true;
  }
  if (isCardCullingExempt(card)) {
    return false;
  }
  return !doesWorldBoxIntersectRect(card, bufferedBounds);
}

/**
 * Collect the set of card IDs that lie outside the buffered viewport and are not exempt.
 */
export function collectOffscreenCulledIds(
  cards: readonly ViewportCullingTarget[],
  viewport: ViewportState,
  viewportSize: { width: number; height: number },
  options: ViewportCullingOptions = {},
): Set<string> {
  const bufferedBounds = computeBufferedViewportWorldRect(viewport, viewportSize, options);
  const culled = new Set<string>();
  for (const card of cards) {
    if (shouldCullOffscreenCard(card, bufferedBounds, options.activeCanvasId)) {
      culled.add(card.id);
    }
  }
  return culled;
}
