import type { AcpSessionCardRecord, CanvasLayoutItem, RenderedBox } from '@contracts';
import type { WidgetBundleDto } from '../../../../../canvas-runtime/canvasSync'; // TODO(#378)
import { isLayoutVisibleOnCanvas } from '../../../../../canvas-runtime/canvasSync'; // TODO(#378)
import {
  ACP_DRAWER_SESSION_ID,
  CANVAS_GRID_SNAP,
  CANVAS_RECOMMENDED_GAP,
  CANVAS_SAFE_ORIGIN_X,
  CANVAS_SAFE_ORIGIN_Y,
  computeAcpCardRenderedBox,
  computeRenderedBox,
} from '../../../../../canvas-runtime/cardGeometry'; // TODO(#378)
import { snapToGrid } from '../../../../../canvas-runtime/Viewport'; // TODO(#378)
import { findViewportFirstSlot, isValidViewportWorldRect } from '../../../../../canvas-runtime/viewportPlacement'; // TODO(#378)
import { DEFAULT_ACP_CARD_HEIGHT, DEFAULT_ACP_CARD_WIDTH } from './types';

function snapAfter(target: number, minExclusiveOrEqual: number): number {
  const step = CANVAS_GRID_SNAP;
  let snapped = Math.round(target / step) * step;
  if (snapped < minExclusiveOrEqual - 0.5) {
    snapped = Math.ceil(target / step) * step;
  }
  return snapped;
}

function snapBefore(target: number, maxExclusiveOrEqual: number): number {
  const step = CANVAS_GRID_SNAP;
  let snapped = Math.round(target / step) * step;
  if (snapped > maxExclusiveOrEqual + 0.5) {
    snapped = Math.floor(target / step) * step;
  }
  return snapped;
}

function findOverlappingBox(
  x: number,
  y: number,
  width: number,
  height: number,
  occupied: readonly RenderedBox[],
  gap: number,
): RenderedBox | null {
  for (const box of occupied) {
    const overlapX = x < box.x + box.width + gap - 0.5 && x + width + gap - 0.5 > box.x;
    const overlapY = y < box.y + box.height + gap - 0.5 && y + height + gap - 0.5 > box.y;
    if (overlapX && overlapY) {
      return box;
    }
  }
  return null;
}

function boxesRoughlyMatch(a: RenderedBox, b: RenderedBox): boolean {
  return (
    Math.abs(a.x - b.x) < 1 &&
    Math.abs(a.y - b.y) < 1 &&
    Math.abs(a.width - b.width) < 1 &&
    Math.abs(a.height - b.height) < 1
  );
}

function dedupSortedCoords(coords: number[]): number[] {
  coords.sort((a, b) => a - b);
  const out: number[] = [];
  for (const v of coords) {
    if (out.length === 0 || Math.abs(out[out.length - 1] - v) > 0.5) {
      out.push(v);
    }
  }
  return out;
}

function findNonOverlappingChildCardSlot(
  occupied: readonly RenderedBox[],
  parentBox: RenderedBox,
  parentPinned: boolean,
  siblingBoxes: readonly RenderedBox[],
  cardW: number,
  cardH: number,
  gap = CANVAS_RECOMMENDED_GAP,
): { x: number; y: number } | null {
  const candBox = computeAcpCardRenderedBox({ x: 0, y: 0, w: cardW, h: cardH });
  const candW = candBox.width;
  const candH = candBox.height;

  const minSafeX =
    !parentPinned && parentBox.x < CANVAS_SAFE_ORIGIN_X
      ? snapToGrid(parentBox.x)
      : CANVAS_SAFE_ORIGIN_X;
  const minSafeY =
    !parentPinned && parentBox.y < CANVAS_SAFE_ORIGIN_Y
      ? snapToGrid(parentBox.y)
      : CANVAS_SAFE_ORIGIN_Y;

  const parentX = parentPinned
    ? Math.max(CANVAS_SAFE_ORIGIN_X, snapToGrid(parentBox.x))
    : snapToGrid(parentBox.x);
  const parentY =
    parentPinned || parentBox.y >= 0
      ? Math.max(CANVAS_SAFE_ORIGIN_Y, snapToGrid(parentBox.y))
      : snapToGrid(parentBox.y);

  const rightX = snapAfter(parentBox.x + parentBox.width + gap, parentBox.x + parentBox.width + gap);
  const belowY = snapAfter(parentBox.y + parentBox.height + gap, parentBox.y + parentBox.height + gap);

  // 1. Prefer right column of parent, cascading downward aligned with existing siblings
  let rightY = parentY;
  for (let i = 0; i < 4; i++) {
    const blocker = findOverlappingBox(rightX, rightY, candW, candH, occupied, gap);
    if (!blocker) {
      return { x: rightX, y: rightY };
    }
    if (siblingBoxes.some((sib) => boxesRoughlyMatch(blocker, sib))) {
      rightY = snapAfter(blocker.y + blocker.height + gap, blocker.y + blocker.height + gap);
      continue;
    }
    break;
  }

  // 2. Fallback below parent when right column is occupied
  let downY = belowY;
  for (let i = 0; i < 3; i++) {
    const blocker = findOverlappingBox(parentX, downY, candW, candH, occupied, gap);
    if (!blocker) {
      return { x: parentX, y: downY };
    }
    if (siblingBoxes.some((sib) => boxesRoughlyMatch(blocker, sib))) {
      downY = snapAfter(blocker.y + blocker.height + gap, blocker.y + blocker.height + gap);
      continue;
    }
    break;
  }

  // 3. Nearest collision-free ring slots surrounding the parent
  const leftX = snapBefore(parentBox.x - gap - candW, parentBox.x - gap - candW);
  const left2X = snapBefore(leftX - gap - candW, leftX - gap - candW);
  const right2X = snapAfter(rightX + candW + gap, rightX + candW + gap);
  const right3X = snapAfter(right2X + candW + gap, right2X + candW + gap);

  const aboveY = snapBefore(parentBox.y - gap - candH, parentBox.y - gap - candH);
  const above2Y = snapBefore(aboveY - gap - candH, aboveY - gap - candH);
  const below2Y = snapAfter(belowY + candH + gap, belowY + candH + gap);
  const below3Y = snapAfter(below2Y + candH + gap, below2Y + candH + gap);

  const candXs = dedupSortedCoords([
    left2X,
    leftX,
    parentX,
    rightX,
    right2X,
    right3X,
    ...occupied.map((b) => snapAfter(b.x + b.width + gap, b.x + b.width + gap)),
  ]);
  const candYs = dedupSortedCoords([
    above2Y,
    aboveY,
    parentY,
    belowY,
    below2Y,
    below3Y,
    ...occupied.map((b) => snapAfter(b.y + b.height + gap, b.y + b.height + gap)),
  ]);

  const parentCx = parentBox.x + parentBox.width / 2;
  const parentCy = parentBox.y + parentBox.height / 2;

  let best: {
    outOfSafe: boolean;
    distSq: number;
    preferLeft: boolean;
    preferAbove: boolean;
    y: number;
    x: number;
  } | null = null;

  for (const x of candXs) {
    for (const y of candYs) {
      if (findOverlappingBox(x, y, candW, candH, occupied, gap)) continue;
      const outOfSafe = x < minSafeX || y < minSafeY;
      const cx = x + candW / 2;
      const cy = y + candH / 2;
      const distSq = (cx - parentCx) ** 2 + (cy - parentCy) ** 2;
      const preferLeft = x < parentBox.x;
      const preferAbove = y < parentBox.y;
      if (
        !best ||
        (outOfSafe !== best.outOfSafe
          ? !outOfSafe
          : Math.abs(distSq - best.distSq) > 0.5
            ? distSq < best.distSq
            : preferLeft !== best.preferLeft
              ? !preferLeft
              : preferAbove !== best.preferAbove
                ? !preferAbove
                : y !== best.y
                  ? y < best.y
                  : x < best.x)
      ) {
        best = { outOfSafe, distSq, preferLeft, preferAbove, y, x };
      }
    }
  }

  return best ? { x: best.x, y: best.y } : null;
}

/**
 * Compute a non-overlapping placement for a new ACP session card on `canvasId`,
 * taking both Widget cards and existing ACP session cards into account.
 * - When `parentSessionId` resolves to an active visible parent card on the same canvas,
 *   prefers placing the child card directly to the right (or nearest surrounding ring) of the parent.
 * - Otherwise, when `viewportWorldRect` is provided, prefers a collision-free slot inside the
 *   current visible viewport safe area, falling back to the nearest ring immediately outside
 *   the viewport edges (right/bottom/left/top).
 * - When `viewportWorldRect` is omitted, preserves the legacy origin-anchored grid fallback.
 */
export function computeNextAcpCardLayout(
  bundles: readonly WidgetBundleDto[],
  acpCards: readonly AcpSessionCardRecord[],
  canvasId: string,
  w = DEFAULT_ACP_CARD_WIDTH,
  h = DEFAULT_ACP_CARD_HEIGHT,
  parentSessionId?: string | null,
  viewportWorldRect?: RenderedBox | null,
): { x: number; y: number; w: number; h: number; zIndex: number } {
  const occupied: Array<RenderedBox & { zIndex: number }> = [];

  for (const b of bundles) {
    if (!isLayoutVisibleOnCanvas(b.layout, canvasId) || b.layout.pinned) continue;
    const box = computeRenderedBox(b.layout, b.package);
    occupied.push({
      ...box,
      zIndex: b.layout.zIndex ?? 0,
    });
  }

  let parentCard: AcpSessionCardRecord | null = null;
  const siblingBoxes: RenderedBox[] = [];

  for (const card of acpCards) {
    if (
      !card.visible ||
      card.archived ||
      card.archivedAt != null ||
      card.sessionId === ACP_DRAWER_SESSION_ID ||
      card.canvasId !== canvasId
    ) {
      continue;
    }
    const cardBox = computeAcpCardRenderedBox(card);
    if (parentSessionId && card.sessionId === parentSessionId) {
      parentCard = card;
    }
    if (card.pinned) continue;
    if (parentSessionId && card.parentSessionId === parentSessionId) {
      siblingBoxes.push(cardBox);
    }
    occupied.push({
      ...cardBox,
      zIndex: card.zIndex ?? 0,
    });
  }

  const maxZ = occupied.reduce((acc, box) => Math.max(acc, box.zIndex), 0);

  if (parentCard) {
    const parentSlot = findNonOverlappingChildCardSlot(
      occupied,
      computeAcpCardRenderedBox(parentCard),
      Boolean(parentCard.pinned),
      siblingBoxes,
      w,
      h,
      CANVAS_RECOMMENDED_GAP,
    );
    if (parentSlot) {
      return { x: parentSlot.x, y: parentSlot.y, w, h, zIndex: maxZ + 1 };
    }
  }

  const gap = CANVAS_RECOMMENDED_GAP;
  const candBox = computeAcpCardRenderedBox({ x: 0, y: 0, w, h });
  const candidateW = candBox.width;
  const candidateH = candBox.height;

  if (isValidViewportWorldRect(viewportWorldRect)) {
    const vpSlot = findViewportFirstSlot(occupied, candidateW, candidateH, viewportWorldRect, gap);
    return { x: vpSlot.x, y: vpSlot.y, w, h, zIndex: maxZ + 1 };
  }

  const candidateCols = [CANVAS_SAFE_ORIGIN_X, 460, 860];

  const candidateYs = [CANVAS_SAFE_ORIGIN_Y];
  for (const box of occupied) {
    const bottom = box.y + box.height;
    const nextY = snapAfter(bottom + gap, bottom + gap);
    if (nextY >= CANVAS_SAFE_ORIGIN_Y) {
      candidateYs.push(nextY);
    }
  }
  const sortedCandidateYs = dedupSortedCoords(candidateYs);

  for (const y of sortedCandidateYs) {
    for (const rawX of candidateCols) {
      const x = snapToGrid(rawX);
      if (!findOverlappingBox(x, y, candidateW, candidateH, occupied, gap)) {
        return { x, y, w, h, zIndex: maxZ + 1 };
      }
    }
  }

  const fallbackStep = snapAfter(candidateH + gap, candidateH + gap);
  return {
    x: CANVAS_SAFE_ORIGIN_X,
    y: snapAfter(CANVAS_SAFE_ORIGIN_Y + occupied.length * fallbackStep, CANVAS_SAFE_ORIGIN_Y),
    w,
    h,
    zIndex: maxZ + 1,
  };
}

export function acpRecordToCanvasLayoutItem(card: AcpSessionCardRecord): CanvasLayoutItem {
  return {
    canvasId: card.canvasId,
    widgetId: card.sessionId,
    x: card.x,
    y: card.y,
    w: card.w,
    h: card.h,
    visible: card.visible,
    zIndex: card.zIndex,
    pinned: Boolean(card.pinned),
  };
}
