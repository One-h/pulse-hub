import type { RenderedBox } from '../generated/protocol';
import {
  CANVAS_GRID_SNAP,
  CANVAS_RECOMMENDED_GAP,
  CANVAS_SAFE_ORIGIN_X,
} from './cardGeometry';
import { snapToGrid } from './Viewport';

function normalizeZero(value: number): number {
  return value === 0 ? 0 : value;
}

function snapCeilGrid(value: number, grid = CANVAS_GRID_SNAP): number {
  return normalizeZero(Math.ceil((value - 1e-6) / grid) * grid);
}

function snapFloorGrid(value: number, grid = CANVAS_GRID_SNAP): number {
  return normalizeZero(Math.floor((value + 1e-6) / grid) * grid);
}

function snapAfterGrid(target: number, minVal: number, grid = CANVAS_GRID_SNAP): number {
  let snapped = Math.round(target / grid) * grid;
  if (snapped < minVal - 0.5) {
    snapped = Math.ceil(target / grid) * grid;
  }
  return normalizeZero(snapped);
}

function snapBeforeGrid(target: number, maxVal: number, grid = CANVAS_GRID_SNAP): number {
  let snapped = Math.round(target / grid) * grid;
  if (snapped > maxVal + 0.5) {
    snapped = Math.floor(target / grid) * grid;
  }
  return normalizeZero(snapped);
}

function dedupSorted(values: number[]): number[] {
  values.sort((a, b) => a - b);
  const out: number[] = [];
  for (const value of values) {
    if (!Number.isFinite(value)) continue;
    const normalized = normalizeZero(value);
    if (out.length === 0 || Math.abs(out[out.length - 1] - normalized) > 0.5) {
      out.push(normalized);
    }
  }
  return out;
}

function hasOverlap(
  x: number,
  y: number,
  width: number,
  height: number,
  occupied: readonly RenderedBox[],
  gap: number,
): boolean {
  for (const box of occupied) {
    const overlapX = x < box.x + box.width + gap - 0.5 && x + width + gap - 0.5 > box.x;
    const overlapY = y < box.y + box.height + gap - 0.5 && y + height + gap - 0.5 > box.y;
    if (overlapX && overlapY) {
      return true;
    }
  }
  return false;
}

export function isValidViewportWorldRect(
  rect: RenderedBox | null | undefined,
): rect is RenderedBox {
  return Boolean(
    rect &&
      Number.isFinite(rect.x) &&
      Number.isFinite(rect.y) &&
      Number.isFinite(rect.width) &&
      Number.isFinite(rect.height) &&
      rect.width > 0 &&
      rect.height > 0,
  );
}

function buildBoundedGridSamples(
  minVal: number,
  maxVal: number,
  grid: number,
  maxSteps: number,
): number[] {
  if (minVal > maxVal) return [];
  const span = maxVal - minVal;
  const rawStep = span <= grid * maxSteps ? grid : Math.ceil(span / maxSteps / grid) * grid;
  const step = Math.max(grid, rawStep);
  const out: number[] = [];
  for (let v = minVal; v <= maxVal + 0.5; v += step) {
    out.push(normalizeZero(v));
  }
  if (out.length === 0 || Math.abs(out[out.length - 1] - maxVal) > 0.5) {
    out.push(normalizeZero(maxVal));
  }
  return out;
}

function pickNearestBoxes(
  occupied: readonly RenderedBox[],
  anchorX: number,
  anchorY: number,
  limit: number,
): readonly RenderedBox[] {
  if (occupied.length <= limit) return occupied;
  return [...occupied]
    .sort((a, b) => {
      const da =
        (a.x + a.width / 2 - anchorX) ** 2 + (a.y + a.height / 2 - anchorY) ** 2;
      const db =
        (b.x + b.width / 2 - anchorX) ** 2 + (b.y + b.height / 2 - anchorY) ** 2;
      return da - db;
    })
    .slice(0, limit);
}

/**
 * Find a grid-snapped, collision-free slot for a card of outer size `(candidateW, candidateH)`:
 * 1. First searches strictly inside `viewportWorldRect` in comfortable top-left reading order
 *    (left-to-right, top-to-bottom, with a `CANVAS_SAFE_ORIGIN_X` breathing margin when room allows,
 *    so the default `(0, 0)` viewport naturally begins at `(60, 80)` and consecutive creations
 *    pack predictably without jumping).
 * 2. If no slot fits completely inside `viewportWorldRect`:
 *    - First prefers a natural next-row wrap aligned within the viewport's horizontal span that
 *      still visibly intersects the viewport (e.g. wrapping the 4th card cleanly to `(60, 580)`).
 *    - Otherwise searches the closest collision-free ring immediately outside the viewport edges
 *      (Right -> Bottom -> Left -> Top).
 */
export function findViewportFirstSlot(
  occupied: readonly RenderedBox[],
  candidateW: number,
  candidateH: number,
  viewportWorldRect: RenderedBox,
  gap = CANVAS_RECOMMENDED_GAP,
  grid = CANVAS_GRID_SNAP,
): { x: number; y: number } {
  const vp = viewportWorldRect;
  const vpRight = vp.x + vp.width;
  const vpBottom = vp.y + vp.height;
  const vpCenterX = vp.x + vp.width / 2;
  const vpCenterY = vp.y + vp.height / 2;

  const strictMinX = snapCeilGrid(vp.x, grid);
  const strictMaxX = snapFloorGrid(vpRight - candidateW, grid);
  const strictMinY = snapCeilGrid(vp.y, grid);
  const strictMaxY = snapFloorGrid(vpBottom - candidateH, grid);

  const comfortPadX =
    vp.width >= candidateW + CANVAS_SAFE_ORIGIN_X * 2 ? CANVAS_SAFE_ORIGIN_X : 0;
  const comfortMinX =
    strictMinX <= strictMaxX
      ? Math.min(strictMaxX, Math.max(strictMinX, snapCeilGrid(vp.x + comfortPadX, grid)))
      : snapCeilGrid(vp.x + comfortPadX, grid);
  const comfortMinY = strictMinY;

  // Phase 1: Strictly inside current visible viewport safe area (top-left reading order)
  if (strictMinX <= strictMaxX && strictMinY <= strictMaxY) {
    const localOccupied = occupied.filter(
      (b) =>
        b.x < vpRight + gap &&
        b.x + b.width > vp.x - gap &&
        b.y < vpBottom + gap &&
        b.y + b.height > vp.y - gap,
    );

    const xs: number[] = [
      comfortMinX,
      strictMinX,
      strictMaxX,
      ...buildBoundedGridSamples(strictMinX, strictMaxX, grid, 24),
    ];
    const ys: number[] = [
      comfortMinY,
      strictMinY,
      strictMaxY,
      ...buildBoundedGridSamples(strictMinY, strictMaxY, grid, 20),
    ];

    if (strictMinX + grid <= strictMaxX) xs.push(strictMinX + grid);
    if (strictMaxX - grid >= strictMinX) xs.push(strictMaxX - grid);
    if (strictMinY + grid <= strictMaxY) ys.push(strictMinY + grid);
    if (strictMaxY - grid >= strictMinY) ys.push(strictMaxY - grid);

    for (const box of localOccupied) {
      const rightEdge = snapAfterGrid(box.x + box.width + gap, box.x + box.width + gap, grid);
      const leftEdge = snapBeforeGrid(box.x - gap - candidateW, box.x - gap - candidateW, grid);
      const boxAlignedX = snapToGrid(box.x, grid);
      if (rightEdge >= strictMinX && rightEdge <= strictMaxX) xs.push(rightEdge);
      if (leftEdge >= strictMinX && leftEdge <= strictMaxX) xs.push(leftEdge);
      if (boxAlignedX >= strictMinX && boxAlignedX <= strictMaxX) xs.push(boxAlignedX);

      const bottomEdge = snapAfterGrid(box.y + box.height + gap, box.y + box.height + gap, grid);
      const topEdge = snapBeforeGrid(box.y - gap - candidateH, box.y - gap - candidateH, grid);
      const boxAlignedY = snapToGrid(box.y, grid);
      if (bottomEdge >= strictMinY && bottomEdge <= strictMaxY) ys.push(bottomEdge);
      if (topEdge >= strictMinY && topEdge <= strictMaxY) ys.push(topEdge);
      if (boxAlignedY >= strictMinY && boxAlignedY <= strictMaxY) ys.push(boxAlignedY);
    }

    const candXs = dedupSorted(xs);
    const candYs = dedupSorted(ys);

    let bestInViewport: {
      inComfortMargin: boolean;
      y: number;
      x: number;
    } | null = null;
    for (const y of candYs) {
      for (const x of candXs) {
        if (hasOverlap(x, y, candidateW, candidateH, localOccupied, gap)) continue;
        const inComfortMargin = x >= comfortMinX - 0.5 && y >= comfortMinY - 0.5;
        if (
          !bestInViewport ||
          (inComfortMargin !== bestInViewport.inComfortMargin
            ? inComfortMargin
            : y !== bestInViewport.y
              ? y < bestInViewport.y
              : x < bestInViewport.x)
        ) {
          bestInViewport = { inComfortMargin, y, x };
        }
      }
    }

    if (bestInViewport) {
      return { x: bestInViewport.x, y: bestInViewport.y };
    }
  }

  // Phase 2: Viewport is full (or smaller than card) -> natural row-wrap or nearest outside ring
  const stepX = snapAfterGrid(candidateW + gap, candidateW + gap, grid);
  const stepY = snapAfterGrid(candidateH + gap, candidateH + gap, grid);

  const alignedX = snapToGrid(vp.x + (vp.width - candidateW) * 0.5, grid);
  const alignedY = snapToGrid(vp.y + (vp.height - candidateH) * 0.5, grid);
  const vpLeftAlignedX = snapCeilGrid(vp.x, grid);
  const vpTopAlignedY = snapCeilGrid(vp.y, grid);
  const vpRightAlignedX = snapFloorGrid(vpRight - candidateW, grid);
  const vpBottomAlignedY = snapFloorGrid(vpBottom - candidateH, grid);

  const right1 = snapAfterGrid(vpRight + gap, vpRight + gap, grid);
  const left1 = snapBeforeGrid(vp.x - gap - candidateW, vp.x - gap - candidateW, grid);
  const bottom1 = snapAfterGrid(vpBottom + gap, vpBottom + gap, grid);
  const top1 = snapBeforeGrid(vp.y - gap - candidateH, vp.y - gap - candidateH, grid);

  const ringXsRaw: number[] = [
    comfortMinX,
    alignedX,
    vpLeftAlignedX,
    vpRightAlignedX,
    right1,
    right1 + stepX,
    right1 + stepX * 2,
    left1,
    left1 - stepX,
    left1 - stepX * 2,
  ];
  const ringYsRaw: number[] = [
    comfortMinY,
    alignedY,
    vpTopAlignedY,
    vpBottomAlignedY,
    bottom1,
    bottom1 + stepY,
    bottom1 + stepY * 2,
    top1,
    top1 - stepY,
    top1 - stepY * 2,
  ];

  const nearbyBoxes = pickNearestBoxes(occupied, vpCenterX, vpCenterY, 40);
  for (const box of nearbyBoxes) {
    ringXsRaw.push(
      snapToGrid(box.x, grid),
      snapAfterGrid(box.x + box.width + gap, box.x + box.width + gap, grid),
      snapBeforeGrid(box.x - gap - candidateW, box.x - gap - candidateW, grid),
    );
    ringYsRaw.push(
      snapToGrid(box.y, grid),
      snapAfterGrid(box.y + box.height + gap, box.y + box.height + gap, grid),
      snapBeforeGrid(box.y - gap - candidateH, box.y - gap - candidateH, grid),
    );
  }

  // Always include global outer bounds of occupied boxes so a collision-free slot is guaranteed.
  if (occupied.length > 0) {
    let minLeft = Number.POSITIVE_INFINITY;
    let maxRight = Number.NEGATIVE_INFINITY;
    let minTop = Number.POSITIVE_INFINITY;
    let maxBottom = Number.NEGATIVE_INFINITY;
    for (const box of occupied) {
      minLeft = Math.min(minLeft, box.x);
      maxRight = Math.max(maxRight, box.x + box.width);
      minTop = Math.min(minTop, box.y);
      maxBottom = Math.max(maxBottom, box.y + box.height);
    }
    ringXsRaw.push(
      snapAfterGrid(maxRight + gap, maxRight + gap, grid),
      snapBeforeGrid(minLeft - gap - candidateW, minLeft - gap - candidateW, grid),
    );
    ringYsRaw.push(
      snapAfterGrid(maxBottom + gap, maxBottom + gap, grid),
      snapBeforeGrid(minTop - gap - candidateH, minTop - gap - candidateH, grid),
    );
  }

  const ringXs = dedupSorted(ringXsRaw);
  const ringYs = dedupSorted(ringYsRaw);

  let bestRowWrap: {
    inComfortMargin: boolean;
    y: number;
    x: number;
  } | null = null;

  let bestOutside: {
    ringBand: number;
    dirRank: number;
    tangentDist: number;
    centerDistSq: number;
    y: number;
    x: number;
  } | null = null;

  for (const x of ringXs) {
    for (const y of ringYs) {
      if (hasOverlap(x, y, candidateW, candidateH, occupied, gap)) continue;

      // Tier 0: Natural next-row wrap within the viewport's horizontal span that still
      // visibly intersects the viewport vertically (preserves predictable grid row wrapping).
      if (strictMinX <= strictMaxX && x >= strictMinX - 0.5 && x <= strictMaxX + 0.5) {
        const interH = Math.min(y + candidateH, vpBottom) - Math.max(y, vp.y);
        if (y >= strictMinY - 0.5 && interH >= grid) {
          const inComfortMargin = x >= comfortMinX - 0.5;
          if (
            !bestRowWrap ||
            (inComfortMargin !== bestRowWrap.inComfortMargin
              ? inComfortMargin
              : y !== bestRowWrap.y
                ? y < bestRowWrap.y
                : x < bestRowWrap.x)
          ) {
            bestRowWrap = { inComfortMargin, y, x };
          }
          continue;
        }
      }

      const outsideGapX = Math.max(0, x - vpRight, vp.x - (x + candidateW));
      const outsideGapY = Math.max(0, y - vpBottom, vp.y - (y + candidateH));
      const edgeDist = Math.hypot(outsideGapX, outsideGapY);
      const ringBandSize = Math.max(grid * 2, gap + grid * 2);
      const ringBand = Math.floor(edgeDist / ringBandSize);

      const cx = x + candidateW / 2;
      const cy = y + candidateH / 2;

      // Prefer cardinal sides in order: Right (0) -> Bottom (1) -> Left (2) -> Top (3) -> Diagonal (4)
      let dirRank = 4;
      let tangentDist = Math.hypot(cx - vpCenterX, cy - vpCenterY);
      if (x + candidateW > vpRight && outsideGapY <= 0.5) {
        dirRank = 0;
        tangentDist = Math.abs(cy - vpCenterY);
      } else if (y + candidateH > vpBottom && outsideGapX <= 0.5) {
        dirRank = 1;
        tangentDist = Math.abs(cx - vpCenterX);
      } else if (x < vp.x && outsideGapY <= 0.5) {
        dirRank = 2;
        tangentDist = Math.abs(cy - vpCenterY);
      } else if (y < vp.y && outsideGapX <= 0.5) {
        dirRank = 3;
        tangentDist = Math.abs(cx - vpCenterX);
      }

      const centerDistSq = (cx - vpCenterX) ** 2 + (cy - vpCenterY) ** 2;

      const isBetter =
        !bestOutside ||
        (ringBand !== bestOutside.ringBand
          ? ringBand < bestOutside.ringBand
          : dirRank !== bestOutside.dirRank
            ? dirRank < bestOutside.dirRank
            : Math.abs(tangentDist - bestOutside.tangentDist) > 0.5
              ? tangentDist < bestOutside.tangentDist
              : Math.abs(centerDistSq - bestOutside.centerDistSq) > 0.5
                ? centerDistSq < bestOutside.centerDistSq
                : y !== bestOutside.y
                  ? y < bestOutside.y
                  : x < bestOutside.x);

      if (isBetter) {
        bestOutside = { ringBand, dirRank, tangentDist, centerDistSq, y, x };
      }
    }
  }

  if (bestRowWrap) {
    return { x: bestRowWrap.x, y: bestRowWrap.y };
  }

  if (bestOutside) {
    return { x: bestOutside.x, y: bestOutside.y };
  }

  // Theoretical fallback (unreachable because global outer bounds are included above)
  return { x: right1, y: alignedY };
}
