import type { AcpSessionCardRecord, RenderedBox } from '@contracts';
import type { WidgetBundleDto } from './canvasSync';
import { isEligibleAcpAutoLayoutCard } from './AutoLayout';
import { isLayoutVisibleOnCanvas } from './canvasSync';
import { computeAcpCardRenderedBox, computeRenderedBox } from './cardGeometry';
import {
  areViewportsEqual,
  computeCenterOnBoxViewport,
  computeFitToViewViewport,
  DEFAULT_FIT_BOTTOM_INSET_PX,
  DEFAULT_FIT_TOP_INSET_PX,
  type ViewportState,
} from './Viewport';

export const DEFAULT_MIN_VISIBLE_OVERLAP_PX = 24;
export const MIN_COMBINED_GUARD_SCALE = 0.25;

export interface ViewportVisibilityInsets {
  topInset?: number;
  rightInset?: number;
  bottomInset?: number;
  leftInset?: number;
}

export interface ViewportVisibilityOptions extends ViewportVisibilityInsets {
  minVisibleOverlapPx?: number;
}

export interface ScreenRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

/**
 * Project a logical stage-space card `RenderedBox` into viewport screen pixels
 * matching `.hybrid-canvas-stage` (`transform-origin: 0 0; translate3d(offsetX, offsetY, 0) scale(scale)`).
 */
export function projectBoxToViewportRect(box: RenderedBox, viewport: ViewportState): ScreenRect {
  const scale = Number.isFinite(viewport.scale) && viewport.scale > 0 ? viewport.scale : 1;
  const offsetX = Number.isFinite(viewport.offsetX) ? viewport.offsetX : 0;
  const offsetY = Number.isFinite(viewport.offsetY) ? viewport.offsetY : 0;
  const left = offsetX + box.x * scale;
  const top = offsetY + box.y * scale;
  const width = Math.max(0, box.width * scale);
  const height = Math.max(0, box.height * scale);
  return {
    left,
    top,
    right: left + width,
    bottom: top + height,
    width,
    height,
  };
}

/**
 * Determine whether a logical stage-space card box has a meaningful visible intersection
 * inside the dock-free viewport safe area.
 */
export function isBoxVisibleInViewport(
  box: RenderedBox,
  viewport: ViewportState,
  containerSize: { width: number; height: number },
  options: ViewportVisibilityOptions = {},
): boolean {
  if (
    !Number.isFinite(box.x) ||
    !Number.isFinite(box.y) ||
    !Number.isFinite(box.width) ||
    !Number.isFinite(box.height) ||
    box.width <= 0 ||
    box.height <= 0
  ) {
    return false;
  }

  const width =
    Number.isFinite(containerSize.width) && containerSize.width > 0 ? containerSize.width : 1280;
  const height =
    Number.isFinite(containerSize.height) && containerSize.height > 0 ? containerSize.height : 800;

  const leftInset = options.leftInset ?? 0;
  const rightInset = options.rightInset ?? 0;
  const topInset = options.topInset ?? DEFAULT_FIT_TOP_INSET_PX;
  const bottomInset = options.bottomInset ?? DEFAULT_FIT_BOTTOM_INSET_PX;

  const safeLeft = leftInset;
  const safeTop = topInset;
  const safeRight = Math.max(safeLeft + 1, width - rightInset);
  const safeBottom = Math.max(safeTop + 1, height - bottomInset);

  const rect = projectBoxToViewportRect(box, viewport);
  const overlapW = Math.min(rect.right, safeRight) - Math.max(rect.left, safeLeft);
  const overlapH = Math.min(rect.bottom, safeBottom) - Math.max(rect.top, safeTop);
  if (overlapW <= 0 || overlapH <= 0) {
    return false;
  }

  const threshold = options.minVisibleOverlapPx ?? DEFAULT_MIN_VISIBLE_OVERLAP_PX;
  const minW = Math.max(1, Math.min(threshold, rect.width * 0.5));
  const minH = Math.max(1, Math.min(threshold, rect.height * 0.5));
  return overlapW >= minW && overlapH >= minH;
}

export interface ViewportFullContainmentOptions extends ViewportVisibilityInsets {
  tolerancePx?: number;
}

/**
 * Determine whether a logical stage-space card box is completely contained inside the
 * dock-free viewport safe area (within optional subpixel tolerance).
 */
export function isBoxFullyInViewport(
  box: RenderedBox,
  viewport: ViewportState,
  containerSize: { width: number; height: number },
  options: ViewportFullContainmentOptions = {},
): boolean {
  if (
    !Number.isFinite(box.x) ||
    !Number.isFinite(box.y) ||
    !Number.isFinite(box.width) ||
    !Number.isFinite(box.height) ||
    box.width <= 0 ||
    box.height <= 0
  ) {
    return false;
  }

  const width =
    Number.isFinite(containerSize.width) && containerSize.width > 0 ? containerSize.width : 1280;
  const height =
    Number.isFinite(containerSize.height) && containerSize.height > 0 ? containerSize.height : 800;

  const leftInset = options.leftInset ?? 0;
  const rightInset = options.rightInset ?? 0;
  const topInset = options.topInset ?? DEFAULT_FIT_TOP_INSET_PX;
  const bottomInset = options.bottomInset ?? DEFAULT_FIT_BOTTOM_INSET_PX;
  const tolerance = options.tolerancePx ?? 1;

  const safeLeft = leftInset;
  const safeTop = topInset;
  const safeRight = Math.max(safeLeft + 1, width - rightInset);
  const safeBottom = Math.max(safeTop + 1, height - bottomInset);

  const rect = projectBoxToViewportRect(box, viewport);
  return (
    rect.left >= safeLeft - tolerance &&
    rect.top >= safeTop - tolerance &&
    rect.right <= safeRight + tolerance &&
    rect.bottom <= safeBottom + tolerance
  );
}

export type ViewportVisibilityGuardReason =
  | 'no_cards'
  | 'already_visible'
  | 'acp_offscreen'
  | 'all_cards_offscreen';

export interface ViewportVisibilityGuardDecision {
  shouldAdjust: boolean;
  reason: ViewportVisibilityGuardReason;
  nextViewport: ViewportState | null;
}

export interface EvaluateViewportVisibilityGuardParams {
  canvasId: string;
  bundles: readonly WidgetBundleDto[];
  acpSessions: readonly AcpSessionCardRecord[];
  viewport: ViewportState;
  containerSize: { width: number; height: number };
  insets?: ViewportVisibilityInsets;
}

/**
 * Evaluate whether the recovered viewport leaves unpinned visible ACP cards (or all unpinned
 * visible cards on the canvas) offscreen on startup or canvas switch.
 *
 * - Strictly preserves the saved viewport when at least one unpinned ACP card (or widget card
 *   when the canvas has no ACP cards) is already visibly intersecting the safe viewport area.
 * - Automatically computes a framing viewport (Fit to View across visible cards, falling back
 *   to fitting the ACP cards directly if extreme outlier widgets would shrink scale below 25%)
 *   when all unpinned visible ACP cards or all unpinned visible cards are offscreen.
 */
export function evaluateViewportVisibilityGuard({
  canvasId,
  bundles,
  acpSessions,
  viewport,
  containerSize,
  insets = {},
}: EvaluateViewportVisibilityGuardParams): ViewportVisibilityGuardDecision {
  const unpinnedWidgetBoxes: RenderedBox[] = [];
  for (const bundle of bundles) {
    if (isLayoutVisibleOnCanvas(bundle.layout, canvasId) && !bundle.layout.pinned) {
      unpinnedWidgetBoxes.push(computeRenderedBox(bundle.layout, bundle.package));
    }
  }

  const unpinnedAcpBoxes: RenderedBox[] = [];
  for (const session of acpSessions) {
    if (isEligibleAcpAutoLayoutCard(session, canvasId)) {
      unpinnedAcpBoxes.push(computeAcpCardRenderedBox(session));
    }
  }

  const allUnpinnedBoxes = [...unpinnedWidgetBoxes, ...unpinnedAcpBoxes];
  if (allUnpinnedBoxes.length === 0) {
    return { shouldAdjust: false, reason: 'no_cards', nextViewport: null };
  }

  const anyAcpVisible = unpinnedAcpBoxes.some((box) =>
    isBoxVisibleInViewport(box, viewport, containerSize, insets),
  );
  const anyWidgetVisible = unpinnedWidgetBoxes.some((box) =>
    isBoxVisibleInViewport(box, viewport, containerSize, insets),
  );

  let reason: 'acp_offscreen' | 'all_cards_offscreen' | null = null;
  if (unpinnedAcpBoxes.length > 0 && !anyAcpVisible) {
    reason = 'acp_offscreen';
  } else if (!anyAcpVisible && !anyWidgetVisible) {
    reason = 'all_cards_offscreen';
  }

  if (!reason) {
    return { shouldAdjust: false, reason: 'already_visible', nextViewport: null };
  }

  const fitOptions = {
    topInset: insets.topInset ?? DEFAULT_FIT_TOP_INSET_PX,
    rightInset: insets.rightInset ?? 0,
    bottomInset: insets.bottomInset ?? DEFAULT_FIT_BOTTOM_INSET_PX,
    leftInset: insets.leftInset ?? 0,
  };

  let nextViewport = computeFitToViewViewport(allUnpinnedBoxes, containerSize, fitOptions);
  if (
    unpinnedAcpBoxes.length > 0 &&
    (!nextViewport || nextViewport.scale < MIN_COMBINED_GUARD_SCALE)
  ) {
    nextViewport =
      computeFitToViewViewport(unpinnedAcpBoxes, containerSize, fitOptions) ??
      computeCenterOnBoxViewport(unpinnedAcpBoxes[0], containerSize, viewport, fitOptions);
  }
  if (!nextViewport) {
    nextViewport = computeCenterOnBoxViewport(
      allUnpinnedBoxes[0],
      containerSize,
      viewport,
      fitOptions,
    );
  }

  if (areViewportsEqual(viewport, nextViewport)) {
    return { shouldAdjust: false, reason: 'already_visible', nextViewport: null };
  }

  return {
    shouldAdjust: true,
    reason,
    nextViewport,
  };
}
