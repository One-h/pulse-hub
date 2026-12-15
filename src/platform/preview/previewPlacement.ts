import {
  ACP_CARD_MIN_CONTENT_HEIGHT,
  ACP_DRAWER_SESSION_ID,
  ARTIFACT_SOURCE_BAR_CHROME_HEIGHT,
  CANVAS_DEFAULT_ORIGIN_X,
  CANVAS_DEFAULT_ORIGIN_Y,
  CANVAS_GRID_SNAP,
  CANVAS_RECOMMENDED_GAP,
  CARD_FRAME_BORDER_PX,
  CARD_HEADER_HEIGHT,
  DEFAULT_ACTION_BAR_HEIGHT,
  DEFAULT_CANVAS_ID,
  type AcpSessionCardRecord,
  type CanvasLayoutItem,
  type CardChromeMetrics,
  type CardParentAnchor,
  type PlaceCardArgs,
  type PlaceCardResult,
  type PlaceCardViewportSize,
  type RenderedBox,
  type WidgetPackage,
} from '@contracts';

const PINNED_SAFE_TOP = 72;
const PINNED_SAFE_BOTTOM = 72;
const PINNED_SAFE_LEFT = 16;
const PINNED_SAFE_RIGHT = 16;
const PINNED_MIN_WIDGET_WIDTH = 220;
const PINNED_MIN_WIDGET_HEIGHT = 140;
const PINNED_SLOT_GAP = 16;
const PINNED_DEFAULT_VIEWPORT_WIDTH = 1280;
const PINNED_DEFAULT_VIEWPORT_HEIGHT = 800;

function rustRound(value: number): number {
  const rounded = value >= 0 ? Math.round(value) : -Math.round(-value);
  return rounded === 0 ? 0 : rounded;
}

function snap(v: number): number {
  const snapped = rustRound(v / CANVAS_GRID_SNAP) * CANVAS_GRID_SNAP;
  return snapped === 0 ? 0 : snapped;
}

function snapAfter(raw: number, minPos: number): number {
  const snapped = snap(raw);
  if (snapped < minPos) {
    const ceiled = Math.ceil(minPos / CANVAS_GRID_SNAP) * CANVAS_GRID_SNAP;
    return ceiled === 0 ? 0 : ceiled;
  }
  return snapped;
}

function snapBefore(raw: number, maxPos: number): number {
  const snapped = snap(raw);
  if (snapped > maxPos) {
    const floored = Math.floor(maxPos / CANVAS_GRID_SNAP) * CANVAS_GRID_SNAP;
    return floored === 0 ? 0 : floored;
  }
  return snapped;
}

function roundPinnedCoord(value: number): number {
  const rounded = rustRound(value * 100) / 100;
  return rounded === 0 ? 0 : rounded;
}

function dedupSortedCoords(coords: number[]): number[] {
  const sorted = [...coords].sort((a, b) => a - b);
  const out: number[] = [];
  for (const val of sorted) {
    if (out.length === 0 || Math.abs(out[out.length - 1] - val) >= 0.5) {
      out.push(val);
    }
  }
  return out;
}

function overlapsWithGap(
  x: number,
  y: number,
  candW: number,
  candH: number,
  occupied: readonly RenderedBox[],
  gap: number,
): RenderedBox | undefined {
  return occupied.find(
    (box) =>
      x < box.x + box.width + gap &&
      x + candW + gap > box.x &&
      y < box.y + box.height + gap &&
      y + candH + gap > box.y,
  );
}

function boxesRoughlyMatch(a: RenderedBox, b: RenderedBox): boolean {
  return (
    Math.abs(a.x - b.x) < 0.5 &&
    Math.abs(a.y - b.y) < 0.5 &&
    Math.abs(a.width - b.width) < 0.5 &&
    Math.abs(a.height - b.height) < 0.5
  );
}

function isSiblingBox(candidate: RenderedBox, siblingBoxes: readonly RenderedBox[]): boolean {
  return siblingBoxes.some((sib) => boxesRoughlyMatch(candidate, sib));
}

export function computePreviewCardChrome(pkg?: Pick<WidgetPackage, 'manifest'> | null): CardChromeMetrics {
  const hasActions = pkg
    ? (pkg.manifest.actions ?? []).some((action) => {
        const effectiveKind = (action.kind ?? action.type ?? '').trim();
        return !(
          pkg.manifest.renderer === 'html-sandbox' &&
          effectiveKind === 'bus_publish' &&
          !action.requiresConfirm
        );
      })
    : false;
  return {
    headerHeight: CARD_HEADER_HEIGHT,
    actionBarHeight: hasActions ? DEFAULT_ACTION_BAR_HEIGHT : 0,
    borderPx: CARD_FRAME_BORDER_PX,
  };
}

export function computePreviewRenderedBox(
  layout: Pick<CanvasLayoutItem, 'x' | 'y' | 'w' | 'h'>,
  pkg?: Pick<WidgetPackage, 'manifest'> | null,
): RenderedBox {
  const chrome = computePreviewCardChrome(pkg);
  return {
    x: layout.x,
    y: layout.y,
    width: layout.w + chrome.borderPx,
    height: layout.h + chrome.headerHeight + chrome.actionBarHeight + chrome.borderPx,
  };
}

export function computePreviewAcpRenderedBox(
  card: Pick<AcpSessionCardRecord, 'x' | 'y' | 'w' | 'h'>,
): RenderedBox {
  return {
    x: card.x,
    y: card.y,
    width: card.w + CARD_FRAME_BORDER_PX,
    height: Math.max(ACP_CARD_MIN_CONTENT_HEIGHT, card.h) + CARD_HEADER_HEIGHT + CARD_FRAME_BORDER_PX,
  };
}

export function clampPreviewPinnedPosition(
  x: number,
  y: number,
  outerW: number,
  outerH: number,
  vpW: number,
  vpH: number,
): { x: number; y: number } {
  const safeVpW = Number.isFinite(vpW) && vpW > 0 ? vpW : PINNED_DEFAULT_VIEWPORT_WIDTH;
  const safeVpH = Number.isFinite(vpH) && vpH > 0 ? vpH : PINNED_DEFAULT_VIEWPORT_HEIGHT;
  const cardW = Number.isFinite(outerW) && outerW > 0 ? outerW : PINNED_MIN_WIDGET_WIDTH;
  const cardH = Number.isFinite(outerH) && outerH > 0 ? outerH : PINNED_MIN_WIDGET_HEIGHT;

  const minX = PINNED_SAFE_LEFT;
  const maxX = Math.max(minX, safeVpW - PINNED_SAFE_RIGHT - cardW);
  const minY = PINNED_SAFE_TOP;
  const maxY = Math.max(minY, safeVpH - PINNED_SAFE_BOTTOM - cardH);

  const safeX = Number.isFinite(x) ? x : minX;
  const safeY = Number.isFinite(y) ? y : minY;

  return {
    x: Math.min(maxX, Math.max(minX, safeX)),
    y: Math.min(maxY, Math.max(minY, safeY)),
  };
}

export function computePreviewNextPinnedViewportSlot(
  existingPinnedBoxes: readonly RenderedBox[],
  candW: number,
  candH: number,
  viewportSize?: PlaceCardViewportSize | null,
): { x: number; y: number } {
  const vpW =
    viewportSize && Number.isFinite(viewportSize.width) && viewportSize.width > 0
      ? viewportSize.width
      : PINNED_DEFAULT_VIEWPORT_WIDTH;
  const vpH =
    viewportSize && Number.isFinite(viewportSize.height) && viewportSize.height > 0
      ? viewportSize.height
      : PINNED_DEFAULT_VIEWPORT_HEIGHT;

  const rightX = Math.max(PINNED_SAFE_LEFT, vpW - PINNED_SAFE_RIGHT - candW);
  const centerX = Math.max(PINNED_SAFE_LEFT, rustRound((vpW - candW) / 2));
  const candidateXs = Array.from(new Set([rightX, PINNED_SAFE_LEFT, centerX]));

  for (let row = 0; row < 8; row += 1) {
    const rawY = PINNED_SAFE_TOP + row * 120;
    for (const rawX of candidateXs) {
      const clamped = clampPreviewPinnedPosition(rawX, rawY, candW, candH, vpW, vpH);
      const overlaps = existingPinnedBoxes.some(
        (existing) =>
          !(
            clamped.x + candW + PINNED_SLOT_GAP <= existing.x ||
            existing.x + existing.width + PINNED_SLOT_GAP <= clamped.x ||
            clamped.y + candH + PINNED_SLOT_GAP <= existing.y ||
            existing.y + existing.height + PINNED_SLOT_GAP <= clamped.y
          ),
      );
      if (!overlaps) {
        return {
          x: roundPinnedCoord(clamped.x),
          y: roundPinnedCoord(clamped.y),
        };
      }
    }
  }

  const step = (existingPinnedBoxes.length % 4) * 24;
  const fallback = clampPreviewPinnedPosition(
    rightX - step,
    PINNED_SAFE_TOP + step,
    candW,
    candH,
    vpW,
    vpH,
  );
  return {
    x: roundPinnedCoord(fallback.x),
    y: roundPinnedCoord(fallback.y),
  };
}

export function findPreviewNonOverlappingCardSlot(
  occupied: readonly RenderedBox[],
  cardW: number,
  cardH: number,
  extraChromeHeight: number,
  gap?: number,
): { x: number; y: number } {
  const effectiveGap = Math.max(8, gap ?? CANVAS_RECOMMENDED_GAP);
  const candW = cardW + CARD_FRAME_BORDER_PX;
  const candH = cardH + CARD_HEADER_HEIGHT + Math.max(0, extraChromeHeight) + CARD_FRAME_BORDER_PX;

  const rawYs = [CANVAS_DEFAULT_ORIGIN_Y];
  for (const box of occupied) {
    const bottom = box.y + box.height;
    const nextY = snapAfter(bottom + effectiveGap, bottom + effectiveGap);
    if (nextY >= CANVAS_DEFAULT_ORIGIN_Y) {
      rawYs.push(nextY);
    }
  }
  const candYs = dedupSortedCoords(rawYs);

  const cols = [CANVAS_DEFAULT_ORIGIN_X, 460, 860];
  for (const y of candYs) {
    for (const rawX of cols) {
      const x = snap(rawX);
      if (!overlapsWithGap(x, y, candW, candH, occupied, effectiveGap)) {
        return { x, y };
      }
    }
  }

  const fallbackStep = snapAfter(candH + effectiveGap, candH + effectiveGap);
  return {
    x: CANVAS_DEFAULT_ORIGIN_X,
    y: snapAfter(CANVAS_DEFAULT_ORIGIN_Y + occupied.length * fallbackStep, CANVAS_DEFAULT_ORIGIN_Y),
  };
}

export function findPreviewNonOverlappingChildCardSlot(
  occupied: readonly RenderedBox[],
  parentBox: RenderedBox,
  parentPinned: boolean,
  siblingBoxes: readonly RenderedBox[],
  cardW: number,
  cardH: number,
  extraChromeHeight: number,
  gap?: number,
): { x: number; y: number } {
  const effectiveGap = Math.max(8, gap ?? CANVAS_RECOMMENDED_GAP);
  const candW = cardW + CARD_FRAME_BORDER_PX;
  const candH = cardH + CARD_HEADER_HEIGHT + Math.max(0, extraChromeHeight) + CARD_FRAME_BORDER_PX;

  const minSafeX =
    !parentPinned && parentBox.x < CANVAS_DEFAULT_ORIGIN_X
      ? snap(parentBox.x)
      : CANVAS_DEFAULT_ORIGIN_X;
  const minSafeY =
    !parentPinned && parentBox.y < CANVAS_DEFAULT_ORIGIN_Y
      ? snap(parentBox.y)
      : CANVAS_DEFAULT_ORIGIN_Y;

  const parentX = parentPinned
    ? Math.max(CANVAS_DEFAULT_ORIGIN_X, snap(parentBox.x))
    : snap(parentBox.x);
  const parentY =
    parentPinned || parentBox.y >= 0
      ? Math.max(CANVAS_DEFAULT_ORIGIN_Y, snap(parentBox.y))
      : snap(parentBox.y);

  const rightX = snapAfter(
    parentBox.x + parentBox.width + effectiveGap,
    parentBox.x + parentBox.width + effectiveGap,
  );
  const belowY = snapAfter(
    parentBox.y + parentBox.height + effectiveGap,
    parentBox.y + parentBox.height + effectiveGap,
  );

  // 1. Prefer right column of parent
  let rightY = parentY;
  for (let i = 0; i < 4; i += 1) {
    const blocker = overlapsWithGap(rightX, rightY, candW, candH, occupied, effectiveGap);
    if (!blocker) {
      return { x: rightX, y: rightY };
    }
    if (isSiblingBox(blocker, siblingBoxes)) {
      rightY = snapAfter(
        blocker.y + blocker.height + effectiveGap,
        blocker.y + blocker.height + effectiveGap,
      );
    } else {
      break;
    }
  }

  // 2. Fallback below parent
  let downY = belowY;
  for (let i = 0; i < 3; i += 1) {
    const blocker = overlapsWithGap(parentX, downY, candW, candH, occupied, effectiveGap);
    if (!blocker) {
      return { x: parentX, y: downY };
    }
    if (isSiblingBox(blocker, siblingBoxes)) {
      downY = snapAfter(
        blocker.y + blocker.height + effectiveGap,
        blocker.y + blocker.height + effectiveGap,
      );
    } else {
      break;
    }
  }

  // 3. Surrounding ring search
  const leftX = snapBefore(parentBox.x - effectiveGap - candW, parentBox.x - effectiveGap - candW);
  const left2X = snapBefore(leftX - effectiveGap - candW, leftX - effectiveGap - candW);
  const right2X = snapAfter(rightX + candW + effectiveGap, rightX + candW + effectiveGap);
  const right3X = snapAfter(right2X + candW + effectiveGap, right2X + candW + effectiveGap);

  const aboveY = snapBefore(parentBox.y - effectiveGap - candH, parentBox.y - effectiveGap - candH);
  const above2Y = snapBefore(aboveY - effectiveGap - candH, aboveY - effectiveGap - candH);
  const below2Y = snapAfter(belowY + candH + effectiveGap, belowY + candH + effectiveGap);
  const below3Y = snapAfter(below2Y + candH + effectiveGap, below2Y + candH + effectiveGap);

  const rawXs = [left2X, leftX, parentX, rightX, right2X, right3X];
  const rawYs = [above2Y, aboveY, parentY, belowY, below2Y, below3Y];
  for (const box of occupied) {
    rawXs.push(snapAfter(box.x + box.width + effectiveGap, box.x + box.width + effectiveGap));
    rawYs.push(snapAfter(box.y + box.height + effectiveGap, box.y + box.height + effectiveGap));
  }
  const candXs = dedupSortedCoords(rawXs);
  const candYs = dedupSortedCoords(rawYs);

  const parentCx = parentBox.x + parentBox.width / 2;
  const parentCy = parentBox.y + parentBox.height / 2;

  interface BestKey {
    outOfSafe: boolean;
    distSq: number;
    preferLeftPenalty: boolean;
    preferAbovePenalty: boolean;
    y: number;
    x: number;
  }

  let best: BestKey | null = null;
  for (const x of candXs) {
    for (const y of candYs) {
      if (overlapsWithGap(x, y, candW, candH, occupied, effectiveGap)) {
        continue;
      }
      const outOfSafe = x < minSafeX || y < minSafeY;
      const cx = x + candW / 2;
      const cy = y + candH / 2;
      const distSq = (cx - parentCx) ** 2 + (cy - parentCy) ** 2;
      const preferLeftPenalty = x < parentBox.x;
      const preferAbovePenalty = y < parentBox.y;
      const key: BestKey = {
        outOfSafe,
        distSq,
        preferLeftPenalty,
        preferAbovePenalty,
        y,
        x,
      };
      let replace = false;
      if (!best) {
        replace = true;
      } else if (key.outOfSafe !== best.outOfSafe) {
        replace = !key.outOfSafe;
      } else if (Math.abs(key.distSq - best.distSq) > 0.5) {
        replace = key.distSq < best.distSq;
      } else {
        const cmpBool = (a: boolean, b: boolean) => (a === b ? 0 : a ? 1 : -1);
        const c1 = cmpBool(key.preferLeftPenalty, best.preferLeftPenalty);
        const c2 = cmpBool(key.preferAbovePenalty, best.preferAbovePenalty);
        if (c1 !== 0) replace = c1 < 0;
        else if (c2 !== 0) replace = c2 < 0;
        else if (key.y !== best.y) replace = key.y < best.y;
        else replace = key.x < best.x;
      }
      if (replace) {
        best = key;
      }
    }
  }

  if (best) {
    return { x: best.x, y: best.y };
  }

  return findPreviewNonOverlappingCardSlot(occupied, cardW, cardH, extraChromeHeight, effectiveGap);
}

export interface PreviewPlaceCardSnapshotInput {
  args: PlaceCardArgs;
  widgets: readonly WidgetPackage[];
  layouts: readonly CanvasLayoutItem[];
  acpSessions: readonly AcpSessionCardRecord[];
}

export function placeCardInPreviewSnapshot({
  args,
  widgets,
  layouts,
  acpSessions,
}: PreviewPlaceCardSnapshotInput): PlaceCardResult {
  const { w, h } = args.size;
  if (!(w > 0 && h > 0)) {
    throw new Error('card placement width and height must be > 0');
  }

  const cid = args.canvasId?.trim() || DEFAULT_CANVAS_ID;
  const effectiveH = args.kind === 'acpSession' ? Math.max(140, h) : h;
  const extraChrome = Math.max(
    0,
    args.extraChromeHeight ??
      (args.kind === 'artifact' ? ARTIFACT_SOURCE_BAR_CHROME_HEIGHT : 0),
  );

  const widgetMap = new Map<string, WidgetPackage>(
    widgets.map((pkg) => [pkg.manifest.id, pkg]),
  );

  const occupied: RenderedBox[] = [];
  const pinnedBoxes: RenderedBox[] = [];
  const siblingBoxes: RenderedBox[] = [];
  let resolvedParent: { box: RenderedBox; pinned: boolean } | null = null;
  let maxZ = 0;

  const anchor: CardParentAnchor | null = args.parentAnchor ?? null;

  for (const layout of layouts) {
    const layoutCid = layout.canvasId?.trim() || DEFAULT_CANVAS_ID;
    if (
      layoutCid !== cid ||
      layout.visible === false ||
      args.excludeWidgetId === layout.widgetId
    ) {
      continue;
    }
    const existingPkg = widgetMap.get(layout.widgetId) ?? null;
    const rbox = computePreviewRenderedBox(layout, existingPkg);
    if (existingPkg?.manifest.artifact) {
      rbox.height += ARTIFACT_SOURCE_BAR_CHROME_HEIGHT;
    }
    if (anchor?.kind === 'widget' && layout.widgetId === anchor.widgetId) {
      resolvedParent = { box: rbox, pinned: Boolean(layout.pinned) };
    } else if (
      anchor?.kind === 'session' &&
      !layout.pinned &&
      existingPkg?.manifest.artifact?.sourceSessionId === anchor.sessionId
    ) {
      siblingBoxes.push(rbox);
    }

    if (layout.pinned) {
      pinnedBoxes.push(rbox);
    } else {
      occupied.push(rbox);
    }
    maxZ = Math.max(maxZ, layout.zIndex ?? 0);
  }

  for (const card of acpSessions) {
    const cardCid = card.canvasId?.trim() || DEFAULT_CANVAS_ID;
    if (
      cardCid !== cid ||
      !card.visible ||
      card.archived ||
      card.archivedAt != null ||
      card.sessionId === ACP_DRAWER_SESSION_ID
    ) {
      continue;
    }
    const cardBox = computePreviewAcpRenderedBox(card);
    if (anchor?.kind === 'session') {
      if (card.sessionId === anchor.sessionId) {
        resolvedParent = { box: cardBox, pinned: Boolean(card.pinned) };
      } else if (!card.pinned && card.parentSessionId === anchor.sessionId) {
        siblingBoxes.push(cardBox);
      }
    }
    if (card.pinned) {
      pinnedBoxes.push(cardBox);
    } else {
      occupied.push(cardBox);
    }
    maxZ = Math.max(maxZ, card.zIndex ?? 0);
  }

  const candW = w + CARD_FRAME_BORDER_PX;
  const candH = effectiveH + CARD_HEADER_HEIGHT + extraChrome + CARD_FRAME_BORDER_PX;
  const pinned = Boolean(args.pinned);

  const pos = pinned
    ? computePreviewNextPinnedViewportSlot(pinnedBoxes, candW, candH, args.viewportSize)
    : resolvedParent
      ? findPreviewNonOverlappingChildCardSlot(
          occupied,
          resolvedParent.box,
          resolvedParent.pinned,
          siblingBoxes,
          w,
          effectiveH,
          extraChrome,
        )
      : findPreviewNonOverlappingCardSlot(occupied, w, effectiveH, extraChrome);

  return {
    canvasId: cid,
    x: pos.x,
    y: pos.y,
    w,
    h,
    zIndex: maxZ + 1,
    pinned,
    renderedBox: {
      x: pos.x,
      y: pos.y,
      width: candW,
      height: candH,
    },
  };
}
