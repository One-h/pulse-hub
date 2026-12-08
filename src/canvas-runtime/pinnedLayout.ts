import type { CanvasLayoutItem } from '../generated/protocol';
import {
  WIDGET_FRAME_BORDER_PX,
  WIDGET_HEADER_HEIGHT,
} from './cardGeometry';
import {
  MIN_WIDGET_HEIGHT,
  MIN_WIDGET_WIDTH,
  type CornerResizedRect,
  type ResizeCorner,
  type ViewportState,
} from './Viewport';

export interface PinnedSafeInsets {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

export interface ViewportDimensions {
  width: number;
  height: number;
}

export const PINNED_SAFE_INSETS: PinnedSafeInsets = {
  top: 72,
  bottom: 72,
  left: 16,
  right: 16,
};

function sanitizeInset(value: number | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : fallback;
}

function roundCoord(value: number): number {
  const rounded = Math.round(value * 100) / 100;
  return rounded === 0 ? 0 : rounded;
}

export function getEffectivePinnedSafeInsets(
  insets?: Partial<PinnedSafeInsets>,
): PinnedSafeInsets {
  return {
    top: sanitizeInset(insets?.top, PINNED_SAFE_INSETS.top),
    bottom: sanitizeInset(insets?.bottom, PINNED_SAFE_INSETS.bottom),
    left: sanitizeInset(insets?.left, PINNED_SAFE_INSETS.left),
    right: sanitizeInset(insets?.right, PINNED_SAFE_INSETS.right),
  };
}

export function canvasToViewportPoint(
  x: number,
  y: number,
  viewport: ViewportState,
): { x: number; y: number } {
  const scale = Number.isFinite(viewport.scale) && viewport.scale > 0 ? viewport.scale : 1;
  return {
    x: viewport.offsetX + x * scale,
    y: viewport.offsetY + y * scale,
  };
}

export function viewportToCanvasPoint(
  vx: number,
  vy: number,
  viewport: ViewportState,
): { x: number; y: number } {
  const scale = Number.isFinite(viewport.scale) && viewport.scale > 0 ? viewport.scale : 1;
  return {
    x: (vx - viewport.offsetX) / scale,
    y: (vy - viewport.offsetY) / scale,
  };
}

export function clampPinnedPosition(
  x: number,
  y: number,
  outerW: number,
  outerH: number,
  viewportSize: ViewportDimensions,
  insets?: Partial<PinnedSafeInsets>,
): { x: number; y: number } {
  const safe = getEffectivePinnedSafeInsets(insets);
  const vpW = Number.isFinite(viewportSize.width) && viewportSize.width > 0 ? viewportSize.width : 1280;
  const vpH = Number.isFinite(viewportSize.height) && viewportSize.height > 0 ? viewportSize.height : 800;
  const cardW = Number.isFinite(outerW) && outerW > 0 ? outerW : MIN_WIDGET_WIDTH;
  const cardH = Number.isFinite(outerH) && outerH > 0 ? outerH : MIN_WIDGET_HEIGHT;

  const minX = safe.left;
  const maxX = Math.max(minX, vpW - safe.right - cardW);
  const minY = safe.top;
  const maxY = Math.max(minY, vpH - safe.bottom - cardH);

  const safeX = Number.isFinite(x) ? x : minX;
  const safeY = Number.isFinite(y) ? y : minY;

  return {
    x: Math.min(maxX, Math.max(minX, safeX)),
    y: Math.min(maxY, Math.max(minY, safeY)),
  };
}

export function clampPinnedSize(
  x: number,
  y: number,
  w: number,
  h: number,
  viewportSize: ViewportDimensions,
  extraW = WIDGET_FRAME_BORDER_PX,
  extraH = WIDGET_HEADER_HEIGHT + WIDGET_FRAME_BORDER_PX,
  insets?: Partial<PinnedSafeInsets>,
  minW = MIN_WIDGET_WIDTH,
  minH = MIN_WIDGET_HEIGHT,
): { w: number; h: number } {
  const safe = getEffectivePinnedSafeInsets(insets);
  const vpW = Number.isFinite(viewportSize.width) && viewportSize.width > 0 ? viewportSize.width : 1280;
  const vpH = Number.isFinite(viewportSize.height) && viewportSize.height > 0 ? viewportSize.height : 800;

  const clampedOriginX = Math.max(safe.left, Number.isFinite(x) ? x : safe.left);
  const clampedOriginY = Math.max(safe.top, Number.isFinite(y) ? y : safe.top);

  const availOuterW = Math.max(minW + extraW, vpW - safe.right - clampedOriginX);
  const availOuterH = Math.max(minH + extraH, vpH - safe.bottom - clampedOriginY);

  const maxW = Math.max(minW, Math.floor(availOuterW - extraW));
  const maxH = Math.max(minH, Math.floor(availOuterH - extraH));

  const nextW = Number.isFinite(w) ? w : minW;
  const nextH = Number.isFinite(h) ? h : minH;

  return {
    w: Math.max(minW, Math.min(maxW, nextW)),
    h: Math.max(minH, Math.min(maxH, nextH)),
  };
}

/**
 * Clamp a four-corner resize candidate for a viewport-pinned card inside `PINNED_SAFE_INSETS`
 * while strictly anchoring the opposite edge(s) so dragging any corner never drifts the card
 * or crosses viewport safe boundaries.
 */
export function clampPinnedResizedRect(
  orig: CornerResizedRect,
  candidate: CornerResizedRect,
  corner: ResizeCorner,
  viewportSize: ViewportDimensions,
  extraW = WIDGET_FRAME_BORDER_PX,
  extraH = WIDGET_HEADER_HEIGHT + WIDGET_FRAME_BORDER_PX,
  insets?: Partial<PinnedSafeInsets>,
  minW = MIN_WIDGET_WIDTH,
  minH = MIN_WIDGET_HEIGHT,
): CornerResizedRect {
  const safe = getEffectivePinnedSafeInsets(insets);
  const vpW = Number.isFinite(viewportSize.width) && viewportSize.width > 0 ? viewportSize.width : 1280;
  const vpH = Number.isFinite(viewportSize.height) && viewportSize.height > 0 ? viewportSize.height : 800;
  const safeExtraW = Number.isFinite(extraW) && extraW >= 0 ? extraW : WIDGET_FRAME_BORDER_PX;
  const safeExtraH =
    Number.isFinite(extraH) && extraH >= 0 ? extraH : WIDGET_HEADER_HEIGHT + WIDGET_FRAME_BORDER_PX;

  const origX = Number.isFinite(orig.x) ? orig.x : safe.left;
  const origY = Number.isFinite(orig.y) ? orig.y : safe.top;
  const origW = Number.isFinite(orig.w) && orig.w > 0 ? orig.w : minW;
  const origH = Number.isFinite(orig.h) && orig.h > 0 ? orig.h : minH;
  const candW = Number.isFinite(candidate.w) ? candidate.w : origW;
  const candH = Number.isFinite(candidate.h) ? candidate.h : origH;

  let x: number;
  let w: number;
  if (corner === 'sw' || corner === 'nw') {
    const anchorRightInner = origX + origW;
    const maxW = Math.max(minW, Math.floor(anchorRightInner - safe.left));
    w = Math.max(minW, Math.min(maxW, candW));
    x = roundCoord(anchorRightInner - w);
  } else {
    const anchorLeft = Math.max(safe.left, origX);
    const availOuterW = Math.max(minW + safeExtraW, vpW - safe.right - anchorLeft);
    const maxW = Math.max(minW, Math.floor(availOuterW - safeExtraW));
    w = Math.max(minW, Math.min(maxW, candW));
    x = roundCoord(anchorLeft);
  }

  let y: number;
  let h: number;
  if (corner === 'ne' || corner === 'nw') {
    const anchorBottomInner = origY + origH;
    const maxH = Math.max(minH, Math.floor(anchorBottomInner - safe.top));
    h = Math.max(minH, Math.min(maxH, candH));
    y = roundCoord(anchorBottomInner - h);
  } else {
    const anchorTop = Math.max(safe.top, origY);
    const availOuterH = Math.max(minH + safeExtraH, vpH - safe.bottom - anchorTop);
    const maxH = Math.max(minH, Math.floor(availOuterH - safeExtraH));
    h = Math.max(minH, Math.min(maxH, candH));
    y = roundCoord(anchorTop);
  }

  return { x, y, w, h };
}

export function toggleLayoutPinned(
  layout: CanvasLayoutItem,
  viewport: ViewportState,
  targetPinned: boolean,
  viewportSize: ViewportDimensions,
  outerSize?: { w: number; h: number },
  insets?: Partial<PinnedSafeInsets>,
): CanvasLayoutItem {
  const cardOuterW = outerSize?.w ?? layout.w + WIDGET_FRAME_BORDER_PX;
  const cardOuterH = outerSize?.h ?? layout.h + WIDGET_HEADER_HEIGHT + WIDGET_FRAME_BORDER_PX;

  if (targetPinned) {
    const vpPoint = layout.pinned
      ? { x: layout.x, y: layout.y }
      : canvasToViewportPoint(layout.x, layout.y, viewport);
    const clamped = clampPinnedPosition(
      vpPoint.x,
      vpPoint.y,
      cardOuterW,
      cardOuterH,
      viewportSize,
      insets,
    );
    return {
      ...layout,
      x: roundCoord(clamped.x),
      y: roundCoord(clamped.y),
      pinned: true,
    };
  }

  if (!layout.pinned) {
    return {
      ...layout,
      pinned: false,
    };
  }

  const visibleVpPoint = clampPinnedPosition(
    layout.x,
    layout.y,
    cardOuterW,
    cardOuterH,
    viewportSize,
    insets,
  );
  const canvasPoint = viewportToCanvasPoint(visibleVpPoint.x, visibleVpPoint.y, viewport);
  return {
    ...layout,
    x: roundCoord(canvasPoint.x),
    y: roundCoord(canvasPoint.y),
    pinned: false,
  };
}

export function computeNextPinnedViewportSlot(
  existingPinnedLayouts: readonly Pick<CanvasLayoutItem, 'x' | 'y' | 'w' | 'h' | 'zIndex'>[],
  w: number,
  h: number,
  outerExtra: { w: number; h: number } = {
    w: WIDGET_FRAME_BORDER_PX,
    h: WIDGET_HEADER_HEIGHT + WIDGET_FRAME_BORDER_PX,
  },
  viewportSize: ViewportDimensions = { width: 1280, height: 800 },
  insets?: Partial<PinnedSafeInsets>,
): { x: number; y: number; zIndex: number } {
  const safe = getEffectivePinnedSafeInsets(insets);
  const vpW = Number.isFinite(viewportSize.width) && viewportSize.width > 0 ? viewportSize.width : 1280;
  const vpH = Number.isFinite(viewportSize.height) && viewportSize.height > 0 ? viewportSize.height : 800;

  const candidateW = w + outerExtra.w;
  const candidateH = h + outerExtra.h;
  const maxZ = existingPinnedLayouts.reduce((acc, item) => Math.max(acc, item.zIndex ?? 0), 0);

  const rightX = Math.max(safe.left, vpW - safe.right - candidateW);
  const candidateXs = Array.from(
    new Set([rightX, safe.left, Math.max(safe.left, Math.round((vpW - candidateW) / 2))]),
  );

  for (let row = 0; row < 8; row++) {
    const rawY = safe.top + row * 120;
    for (const rawX of candidateXs) {
      const clamped = clampPinnedPosition(
        rawX,
        rawY,
        candidateW,
        candidateH,
        { width: vpW, height: vpH },
        safe,
      );
      const overlaps = existingPinnedLayouts.some((existing) => {
        const exW = existing.w + outerExtra.w;
        const exH = existing.h + outerExtra.h;
        return !(
          clamped.x + candidateW + 16 <= existing.x ||
          existing.x + exW + 16 <= clamped.x ||
          clamped.y + candidateH + 16 <= existing.y ||
          existing.y + exH + 16 <= clamped.y
        );
      });
      if (!overlaps) {
        return {
          x: roundCoord(clamped.x),
          y: roundCoord(clamped.y),
          zIndex: maxZ + 1,
        };
      }
    }
  }

  const fallback = clampPinnedPosition(
    rightX - (existingPinnedLayouts.length % 4) * 24,
    safe.top + (existingPinnedLayouts.length % 4) * 24,
    candidateW,
    candidateH,
    { width: vpW, height: vpH },
    safe,
  );
  return {
    x: roundCoord(fallback.x),
    y: roundCoord(fallback.y),
    zIndex: maxZ + 1,
  };
}
