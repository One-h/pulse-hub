import type { AcpSessionStatus, RenderedBox } from '@contracts';
import type { LineageEdgeKind } from './acpLineage';
import { clamp01 } from '../../../../canvas-runtime/pulseBeam'; // TODO(#378)

export interface GeometryPoint2D {
  x: number;
  y: number;
}

export type LineageDirection = 'right' | 'bottom' | 'left' | 'top';
export type LineageRoutingMode = 'orthogonal-bus' | 'fallback-bezier';

export const LINEAGE_CORNER_RADIUS_PX = 11;
export const LINEAGE_MIN_CHANNEL_GAP_PX = 12;
export const LINEAGE_SPAWN_REVEAL_MS = 320;
export const LINEAGE_FLOW_CYCLE_MS = 2200;
export const LINEAGE_FLOW_FRAME_INTERVAL_MS = 42;

export type LineagePathSegment =
  | { kind: 'line'; from: GeometryPoint2D; to: GeometryPoint2D; length: number }
  | {
      kind: 'quad';
      from: GeometryPoint2D;
      cp: GeometryPoint2D;
      to: GeometryPoint2D;
      length: number;
    }
  | {
      kind: 'cubic';
      from: GeometryPoint2D;
      cp1: GeometryPoint2D;
      cp2: GeometryPoint2D;
      to: GeometryPoint2D;
      length: number;
    };

export interface LineageCompiledPath {
  segments: readonly LineagePathSegment[];
  totalLength: number;
  start: GeometryPoint2D;
  end: GeometryPoint2D;
  endAngle: number;
}

export interface LineageEdgeInput {
  key: string;
  parentSessionId: string;
  childSessionId: string;
  edgeKind?: LineageEdgeKind;
  parentBox: RenderedBox;
  childBox: RenderedBox;
  childStatus: AcpSessionStatus;
  highlightIntensity: number;
  revealProgress: number;
}

export interface RoutedLineageEdge {
  key: string;
  parentSessionId: string;
  childSessionId: string;
  edgeKind: LineageEdgeKind;
  direction: LineageDirection;
  mode: LineageRoutingMode;
  childStatus: AcpSessionStatus;
  highlightIntensity: number;
  revealProgress: number;
  parentPort: GeometryPoint2D;
  childAnchor: GeometryPoint2D;
  endAngle: number;
  trunkCoord: number | null;
  cornerRadius: number;
  path: LineageCompiledPath;
}

export interface LineageBusStrokePiece {
  segments: readonly LineagePathSegment[];
  winnerEdgeKey: string;
  edgeKind: LineageEdgeKind;
  childStatus: AcpSessionStatus;
  highlightIntensity: number;
  revealProgress: number;
}

export interface RoutedLineageBusGroup {
  groupKey: string;
  parentSessionId: string;
  edgeKind: LineageEdgeKind;
  direction: LineageDirection;
  parentPort: GeometryPoint2D;
  trunkCoord: number;
  edges: readonly RoutedLineageEdge[];
  topPriorityStatus: AcpSessionStatus;
  maxHighlightIntensity: number;
  maxRevealProgress: number;
  staticPieces: readonly LineageBusStrokePiece[];
}

export interface LineageLayoutPlan {
  busGroups: readonly RoutedLineageBusGroup[];
  fallbackEdges: readonly RoutedLineageEdge[];
  allEdges: readonly RoutedLineageEdge[];
}

export interface LineageLayoutOptions {
  cornerRadiusPx?: number;
  minChannelGapPx?: number;
}

interface LocalPoint {
  u: number;
  v: number;
}

const ALIGNED_EPSILON_PX = 1.5;
const SIBLING_ALIGNMENT_TOLERANCE_PX = 48;

export function getLineageStatusPriority(status: AcpSessionStatus): number {
  switch (status) {
    case 'running':
      return 4;
    case 'waiting':
      return 3;
    case 'error':
      return 2;
    case 'idle':
      return 1;
    case 'done':
      return 0;
  }
}

export function compareLineageVisualPriority(
  a: Pick<RoutedLineageEdge, 'key' | 'childStatus' | 'highlightIntensity'>,
  b: Pick<RoutedLineageEdge, 'key' | 'childStatus' | 'highlightIntensity'>,
): number {
  if (Math.abs(a.highlightIntensity - b.highlightIntensity) > 0.05) {
    return a.highlightIntensity - b.highlightIntensity;
  }
  const statusDiff = getLineageStatusPriority(a.childStatus) - getLineageStatusPriority(b.childStatus);
  if (statusDiff !== 0) {
    return statusDiff;
  }
  return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
}

function pickWinningEdge<T extends Pick<RoutedLineageEdge, 'key' | 'childStatus' | 'highlightIntensity'>>(
  edges: readonly T[],
): T {
  let winner = edges[0];
  for (let i = 1; i < edges.length; i += 1) {
    if (compareLineageVisualPriority(edges[i], winner) > 0) {
      winner = edges[i];
    }
  }
  return winner;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function lerpPoint(a: GeometryPoint2D, b: GeometryPoint2D, t: number): GeometryPoint2D {
  return { x: lerp(a.x, b.x, t), y: lerp(a.y, b.y, t) };
}

function dist(a: GeometryPoint2D, b: GeometryPoint2D): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

function evalQuadPoint(
  p0: GeometryPoint2D,
  cp: GeometryPoint2D,
  p2: GeometryPoint2D,
  t: number,
): GeometryPoint2D {
  const mt = 1 - t;
  return {
    x: mt * mt * p0.x + 2 * mt * t * cp.x + t * t * p2.x,
    y: mt * mt * p0.y + 2 * mt * t * cp.y + t * t * p2.y,
  };
}

function evalQuadTangent(
  p0: GeometryPoint2D,
  cp: GeometryPoint2D,
  p2: GeometryPoint2D,
  t: number,
): GeometryPoint2D {
  const mt = 1 - t;
  return {
    x: 2 * mt * (cp.x - p0.x) + 2 * t * (p2.x - cp.x),
    y: 2 * mt * (cp.y - p0.y) + 2 * t * (p2.y - cp.y),
  };
}

function evalCubicPoint(
  p0: GeometryPoint2D,
  p1: GeometryPoint2D,
  p2: GeometryPoint2D,
  p3: GeometryPoint2D,
  t: number,
): GeometryPoint2D {
  const mt = 1 - t;
  const mt2 = mt * mt;
  const t2 = t * t;
  return {
    x: mt2 * mt * p0.x + 3 * mt2 * t * p1.x + 3 * mt * t2 * p2.x + t2 * t * p3.x,
    y: mt2 * mt * p0.y + 3 * mt2 * t * p1.y + 3 * mt * t2 * p2.y + t2 * t * p3.y,
  };
}

function evalCubicTangent(
  p0: GeometryPoint2D,
  p1: GeometryPoint2D,
  p2: GeometryPoint2D,
  p3: GeometryPoint2D,
  t: number,
): GeometryPoint2D {
  const mt = 1 - t;
  return {
    x:
      3 * mt * mt * (p1.x - p0.x) +
      6 * mt * t * (p2.x - p1.x) +
      3 * t * t * (p3.x - p2.x),
    y:
      3 * mt * mt * (p1.y - p0.y) +
      6 * mt * t * (p2.y - p1.y) +
      3 * t * t * (p3.y - p2.y),
  };
}

function approxQuadLength(
  p0: GeometryPoint2D,
  cp: GeometryPoint2D,
  p2: GeometryPoint2D,
  steps = 8,
): number {
  let total = 0;
  let prev = p0;
  for (let i = 1; i <= steps; i += 1) {
    const cur = evalQuadPoint(p0, cp, p2, i / steps);
    total += dist(prev, cur);
    prev = cur;
  }
  return total;
}

function approxCubicLength(
  p0: GeometryPoint2D,
  p1: GeometryPoint2D,
  p2: GeometryPoint2D,
  p3: GeometryPoint2D,
  steps = 12,
): number {
  let total = 0;
  let prev = p0;
  for (let i = 1; i <= steps; i += 1) {
    const cur = evalCubicPoint(p0, p1, p2, p3, i / steps);
    total += dist(prev, cur);
    prev = cur;
  }
  return total;
}

function makeLineSegment(from: GeometryPoint2D, to: GeometryPoint2D): LineagePathSegment | null {
  const length = dist(from, to);
  if (length <= 0.1) return null;
  return { kind: 'line', from, to, length };
}

function makeQuadSegment(
  from: GeometryPoint2D,
  cp: GeometryPoint2D,
  to: GeometryPoint2D,
): LineagePathSegment | null {
  const length = approxQuadLength(from, cp, to);
  if (length <= 0.1) return null;
  return { kind: 'quad', from, cp, to, length };
}

function makeCubicSegment(
  from: GeometryPoint2D,
  cp1: GeometryPoint2D,
  cp2: GeometryPoint2D,
  to: GeometryPoint2D,
): LineagePathSegment | null {
  const length = approxCubicLength(from, cp1, cp2, to);
  if (length <= 0.1) return null;
  return { kind: 'cubic', from, cp1, cp2, to, length };
}

function compileSegments(
  segments: readonly LineagePathSegment[],
  fallbackStart: GeometryPoint2D,
  fallbackEnd: GeometryPoint2D,
  fallbackAngle: number,
): LineageCompiledPath {
  if (segments.length === 0) {
    return {
      segments: [],
      totalLength: 0,
      start: fallbackStart,
      end: fallbackEnd,
      endAngle: fallbackAngle,
    };
  }
  let totalLength = 0;
  for (const seg of segments) {
    totalLength += seg.length;
  }
  const first = segments[0];
  const last = segments[segments.length - 1];
  let endAngle = fallbackAngle;
  if (last.kind === 'line') {
    endAngle = Math.atan2(last.to.y - last.from.y, last.to.x - last.from.x);
  } else if (last.kind === 'quad') {
    const tan = evalQuadTangent(last.from, last.cp, last.to, 1);
    if (Math.hypot(tan.x, tan.y) > 1e-4) {
      endAngle = Math.atan2(tan.y, tan.x);
    }
  } else {
    const tan = evalCubicTangent(last.from, last.cp1, last.cp2, last.to, 1);
    if (Math.hypot(tan.x, tan.y) > 1e-4) {
      endAngle = Math.atan2(tan.y, tan.x);
    }
  }
  return {
    segments,
    totalLength,
    start: first.from,
    end: last.to,
    endAngle,
  };
}

function fromLocal(local: LocalPoint, direction: LineageDirection): GeometryPoint2D {
  switch (direction) {
    case 'right':
      return { x: local.u, y: local.v };
    case 'left':
      return { x: -local.u, y: local.v };
    case 'bottom':
      return { x: local.v, y: local.u };
    case 'top':
      return { x: local.v, y: -local.u };
  }
}

function getParentLocalEdge(box: RenderedBox, direction: LineageDirection): { u: number; v: number } {
  switch (direction) {
    case 'right':
      return { u: box.x + box.width, v: box.y + box.height / 2 };
    case 'left':
      return { u: -box.x, v: box.y + box.height / 2 };
    case 'bottom':
      return { u: box.y + box.height, v: box.x + box.width / 2 };
    case 'top':
      return { u: -box.y, v: box.x + box.width / 2 };
  }
}

function getChildLocalEdge(box: RenderedBox, direction: LineageDirection): { u: number; v: number } {
  switch (direction) {
    case 'right':
      return { u: box.x, v: box.y + box.height / 2 };
    case 'left':
      return { u: -(box.x + box.width), v: box.y + box.height / 2 };
    case 'bottom':
      return { u: box.y, v: box.x + box.width / 2 };
    case 'top':
      return { u: -(box.y + box.height), v: box.x + box.width / 2 };
  }
}

function directionToAngle(direction: LineageDirection): number {
  switch (direction) {
    case 'right':
      return 0;
    case 'bottom':
      return Math.PI / 2;
    case 'left':
      return Math.PI;
    case 'top':
      return -Math.PI / 2;
  }
}

function computeGaps(parentBox: RenderedBox, childBox: RenderedBox) {
  return {
    right: childBox.x - (parentBox.x + parentBox.width),
    left: parentBox.x - (childBox.x + childBox.width),
    bottom: childBox.y - (parentBox.y + parentBox.height),
    top: parentBox.y - (childBox.y + childBox.height),
  };
}

function computeBoxAnchorToward(box: RenderedBox, toward: GeometryPoint2D, outsetPx = 1): GeometryPoint2D {
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  const dx = toward.x - cx;
  const dy = toward.y - cy;
  if (Math.abs(dx) < 1e-3 && Math.abs(dy) < 1e-3) {
    return { x: cx + box.width / 2 + outsetPx, y: cy };
  }
  const hw = box.width / 2 + outsetPx;
  const hh = box.height / 2 + outsetPx;
  const scaleX = Math.abs(dx) > 1e-6 ? hw / Math.abs(dx) : Number.POSITIVE_INFINITY;
  const scaleY = Math.abs(dy) > 1e-6 ? hh / Math.abs(dy) : Number.POSITIVE_INFINITY;
  const t = Math.min(scaleX, scaleY);
  return { x: cx + dx * t, y: cy + dy * t };
}

/**
 * Classify each child card's relative bus direction under a shared parent.
 * Uses sibling-aware column/row grouping so 3–5 cascaded right-column (or bottom-row)
 * children stay unified on a single orthogonal bus trunk instead of splitting awkwardly.
 */
export function classifyParentChildDirections(
  parentBox: RenderedBox,
  children: readonly { key: string; childBox: RenderedBox }[],
): Map<string, LineageDirection> {
  const result = new Map<string, LineageDirection>();
  const strictDirections = new Map<string, LineageDirection>();
  const strictCounts: Record<LineageDirection, number> = {
    right: 0,
    bottom: 0,
    left: 0,
    top: 0,
  };

  const parentCx = parentBox.x + parentBox.width / 2;
  const parentCy = parentBox.y + parentBox.height / 2;

  for (const item of children) {
    const gaps = computeGaps(parentBox, item.childBox);
    if (gaps.right >= 0 && gaps.top < 0 && gaps.bottom < 0) {
      strictDirections.set(item.key, 'right');
      strictCounts.right += 1;
    } else if (gaps.left >= 0 && gaps.top < 0 && gaps.bottom < 0) {
      strictDirections.set(item.key, 'left');
      strictCounts.left += 1;
    } else if (gaps.bottom >= 0 && gaps.left < 0 && gaps.right < 0) {
      strictDirections.set(item.key, 'bottom');
      strictCounts.bottom += 1;
    } else if (gaps.top >= 0 && gaps.left < 0 && gaps.right < 0) {
      strictDirections.set(item.key, 'top');
      strictCounts.top += 1;
    }
  }

  for (const item of children) {
    const strict = strictDirections.get(item.key);
    if (strict) {
      result.set(item.key, strict);
      continue;
    }

    const gaps = computeGaps(parentBox, item.childBox);
    const childCx = item.childBox.x + item.childBox.width / 2;
    const childCy = item.childBox.y + item.childBox.height / 2;
    const dx = childCx - parentCx;
    const dy = childCy - parentCy;

    const hDir: LineageDirection | null =
      gaps.right >= 0 ? 'right' : gaps.left >= 0 ? 'left' : null;
    const vDir: LineageDirection | null =
      gaps.bottom >= 0 ? 'bottom' : gaps.top >= 0 ? 'top' : null;

    if (hDir && vDir) {
      const hGap = hDir === 'right' ? gaps.right : gaps.left;
      const vGap = vDir === 'bottom' ? gaps.bottom : gaps.top;

      let alignedInColumn = strictCounts[hDir] > 0;
      let alignedInRow = strictCounts[vDir] > 0;

      for (const other of children) {
        if (other.key === item.key) continue;
        const otherGaps = computeGaps(parentBox, other.childBox);
        if (
          !alignedInColumn &&
          otherGaps[hDir] >= 0 &&
          Math.abs(other.childBox.x - item.childBox.x) <= SIBLING_ALIGNMENT_TOLERANCE_PX &&
          Math.abs(other.childBox.y - item.childBox.y) > SIBLING_ALIGNMENT_TOLERANCE_PX
        ) {
          alignedInColumn = true;
        }
        if (
          !alignedInRow &&
          otherGaps[vDir] >= 0 &&
          Math.abs(other.childBox.y - item.childBox.y) <= SIBLING_ALIGNMENT_TOLERANCE_PX &&
          Math.abs(other.childBox.x - item.childBox.x) > SIBLING_ALIGNMENT_TOLERANCE_PX
        ) {
          alignedInRow = true;
        }
      }

      if (alignedInColumn && !alignedInRow) {
        result.set(item.key, hDir);
      } else if (alignedInRow && !alignedInColumn) {
        result.set(item.key, vDir);
      } else if (hGap < vGap * 0.65 || Math.abs(dx) * 1.15 >= Math.abs(dy)) {
        result.set(item.key, hDir);
      } else {
        result.set(item.key, vDir);
      }
      continue;
    }

    if (hDir) {
      result.set(item.key, hDir);
    } else if (vDir) {
      result.set(item.key, vDir);
    } else if (Math.abs(dx) >= Math.abs(dy)) {
      result.set(item.key, dx >= 0 ? 'right' : 'left');
    } else {
      result.set(item.key, dy >= 0 ? 'bottom' : 'top');
    }
  }

  return result;
}

function buildFallbackBezierEdge(
  input: LineageEdgeInput,
  direction: LineageDirection,
): RoutedLineageEdge {
  const parentCenter = {
    x: input.parentBox.x + input.parentBox.width / 2,
    y: input.parentBox.y + input.parentBox.height / 2,
  };
  const childCenter = {
    x: input.childBox.x + input.childBox.width / 2,
    y: input.childBox.y + input.childBox.height / 2,
  };

  const centerDist = dist(parentCenter, childCenter);
  let start: GeometryPoint2D;
  let end: GeometryPoint2D;
  if (centerDist < 8) {
    // Coincident cards: gracefully connect top-right of parent to top-left offset without spike
    start = {
      x: input.parentBox.x + input.parentBox.width + 2,
      y: input.parentBox.y + input.parentBox.height * 0.35,
    };
    end = {
      x: input.childBox.x + input.childBox.width + 2,
      y: input.childBox.y + input.childBox.height * 0.65,
    };
  } else {
    start = computeBoxAnchorToward(input.parentBox, childCenter, 1);
    end = computeBoxAnchorToward(input.childBox, parentCenter, 1.5);
  }

  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const span = Math.hypot(dx, dy);
  const bend = Math.min(40, Math.max(12, span * 0.34));
  let cp1: GeometryPoint2D;
  let cp2: GeometryPoint2D;

  if (Math.abs(dx) >= Math.abs(dy)) {
    const dirX = dx >= 0 ? 1 : -1;
    const lift = Math.abs(dy) < 16 ? -Math.min(22, Math.max(8, span * 0.16)) : 0;
    cp1 = { x: start.x + dirX * bend, y: start.y + lift };
    cp2 = { x: end.x - dirX * bend, y: end.y + lift };
  } else {
    const dirY = dy >= 0 ? 1 : -1;
    const lift = Math.abs(dx) < 16 ? Math.min(22, Math.max(8, span * 0.16)) : 0;
    cp1 = { x: start.x + lift, y: start.y + dirY * bend };
    cp2 = { x: end.x + lift, y: end.y - dirY * bend };
  }

  const seg = makeCubicSegment(start, cp1, cp2, end);
  const fallbackAngle = span > 1e-3 ? Math.atan2(dy, dx) : directionToAngle(direction);
  const path = compileSegments(seg ? [seg] : [], start, end, fallbackAngle);

  return {
    key: input.key,
    parentSessionId: input.parentSessionId,
    childSessionId: input.childSessionId,
    edgeKind: input.edgeKind ?? 'session',
    direction,
    mode: 'fallback-bezier',
    childStatus: input.childStatus,
    highlightIntensity: clamp01(input.highlightIntensity),
    revealProgress: clamp01(input.revealProgress),
    parentPort: start,
    childAnchor: end,
    endAngle: path.endAngle,
    trunkCoord: null,
    cornerRadius: 0,
    path,
  };
}

interface PreparedOrthogonalChild {
  input: LineageEdgeInput;
  childU: number;
  childV: number;
  childEndLocal: LocalPoint;
  dv: number;
  cornerRadius: number;
  routed: RoutedLineageEdge;
}

function buildSingleOrthogonalPath(
  parentU: number,
  parentV: number,
  trunkU: number,
  childEndLocal: LocalPoint,
  cornerRadius: number,
  direction: LineageDirection,
): LineageCompiledPath {
  const start = fromLocal({ u: parentU, v: parentV }, direction);
  const end = fromLocal(childEndLocal, direction);
  const angle = directionToAngle(direction);
  const dv = childEndLocal.v - parentV;

  if (Math.abs(dv) <= ALIGNED_EPSILON_PX) {
    const seg = makeLineSegment(start, end);
    return compileSegments(seg ? [seg] : [], start, end, angle);
  }

  const dirV = dv > 0 ? 1 : -1;
  const r = Math.max(0, cornerRadius);
  const p0 = start;
  const p1In = fromLocal({ u: trunkU - r, v: parentV }, direction);
  const p1Corner = fromLocal({ u: trunkU, v: parentV }, direction);
  const p1Out = fromLocal({ u: trunkU, v: parentV + dirV * r }, direction);
  const p2In = fromLocal({ u: trunkU, v: childEndLocal.v - dirV * r }, direction);
  const p2Corner = fromLocal({ u: trunkU, v: childEndLocal.v }, direction);
  const p2Out = fromLocal({ u: trunkU + r, v: childEndLocal.v }, direction);
  const p3 = end;

  const segments: LineagePathSegment[] = [];
  const push = (seg: LineagePathSegment | null) => {
    if (seg) segments.push(seg);
  };

  push(makeLineSegment(p0, p1In));
  if (r > 0.25) {
    push(makeQuadSegment(p1In, p1Corner, p1Out));
  }
  push(makeLineSegment(p1Out, p2In));
  if (r > 0.25) {
    push(makeQuadSegment(p2In, p2Corner, p2Out));
  }
  push(makeLineSegment(p2Out, p3));

  return compileSegments(segments, start, end, angle);
}

function buildBusStaticPieces(
  parentU: number,
  parentV: number,
  trunkU: number,
  maxBusRadius: number,
  direction: LineageDirection,
  fullyRevealed: readonly PreparedOrthogonalChild[],
): LineageBusStrokePiece[] {
  if (fullyRevealed.length === 0) {
    return [];
  }
  if (fullyRevealed.length === 1) {
    const only = fullyRevealed[0].routed;
    return [
      {
        segments: only.path.segments,
        winnerEdgeKey: only.key,
        edgeKind: only.edgeKind,
        childStatus: only.childStatus,
        highlightIntensity: only.highlightIntensity,
        revealProgress: 1,
      },
    ];
  }

  const pieces: LineageBusStrokePiece[] = [];
  const emitPiece = (
    segments: readonly LineagePathSegment[],
    winner: RoutedLineageEdge,
  ) => {
    if (segments.length === 0) return;
    pieces.push({
      segments,
      winnerEdgeKey: winner.key,
      edgeKind: winner.edgeKind,
      childStatus: winner.childStatus,
      highlightIntensity: winner.highlightIntensity,
      revealProgress: 1,
    });
  };

  const aligned = fullyRevealed
    .filter((item) => Math.abs(item.dv) <= ALIGNED_EPSILON_PX)
    .sort((a, b) => a.childEndLocal.u - b.childEndLocal.u);
  const above = fullyRevealed
    .filter((item) => item.dv < -ALIGNED_EPSILON_PX)
    .sort((a, b) => Math.abs(a.dv) - Math.abs(b.dv));
  const below = fullyRevealed
    .filter((item) => item.dv > ALIGNED_EPSILON_PX)
    .sort((a, b) => Math.abs(a.dv) - Math.abs(b.dv));

  const rAbove0 =
    above.length > 0 ? Math.min(maxBusRadius, above[0].cornerRadius, Math.abs(above[0].dv) / 2) : 0;
  const rBelow0 =
    below.length > 0 ? Math.min(maxBusRadius, below[0].cornerRadius, Math.abs(below[0].dv) / 2) : 0;
  const maxTurnRadius = Math.max(rAbove0, rBelow0);
  const stemStopU = trunkU - maxTurnRadius;

  // 1. Shared stem from parent anchor to the bus split entry point (drawn once, zero alpha stack)
  const overallWinner = pickWinningEdge(fullyRevealed.map((item) => item.routed));
  const stemSeg = makeLineSegment(
    fromLocal({ u: parentU, v: parentV }, direction),
    fromLocal({ u: stemStopU, v: parentV }, direction),
  );
  if (stemSeg) {
    emitPiece([stemSeg], overallWinner);
  }

  // 2. Straight aligned branch(es) crossing the trunk directly to aligned child(ren)
  if (aligned.length > 0) {
    let cursorU = stemStopU;
    for (let i = 0; i < aligned.length; i += 1) {
      const targetU = aligned[i].childEndLocal.u;
      if (targetU > cursorU + 0.1) {
        const winner = pickWinningEdge(aligned.slice(i).map((item) => item.routed));
        const seg = makeLineSegment(
          fromLocal({ u: cursorU, v: parentV }, direction),
          fromLocal({ u: targetU, v: parentV }, direction),
        );
        if (seg) {
          emitPiece([seg], winner);
        }
        cursorU = targetU;
      }
    }
  }

  // 3. Upper & lower smooth-step vertical trunk + rounded child branches
  const buildSide = (sideItems: readonly PreparedOrthogonalChild[], dirV: -1 | 1, r0: number) => {
    if (sideItems.length === 0) return;
    const sideWinner = pickWinningEdge(sideItems.map((item) => item.routed));
    const entrySegments: LineagePathSegment[] = [];
    const elbowStartU = trunkU - r0;
    if (elbowStartU > stemStopU + 0.1) {
      const bridge = makeLineSegment(
        fromLocal({ u: stemStopU, v: parentV }, direction),
        fromLocal({ u: elbowStartU, v: parentV }, direction),
      );
      if (bridge) entrySegments.push(bridge);
    }
    if (r0 > 0.25) {
      const elbow = makeQuadSegment(
        fromLocal({ u: elbowStartU, v: parentV }, direction),
        fromLocal({ u: trunkU, v: parentV }, direction),
        fromLocal({ u: trunkU, v: parentV + dirV * r0 }, direction),
      );
      if (elbow) entrySegments.push(elbow);
    }
    emitPiece(entrySegments, sideWinner);

    let cursorV = parentV + dirV * r0;
    for (let i = 0; i < sideItems.length; i += 1) {
      const item = sideItems[i];
      const availableV = Math.max(0, dirV * (item.childV - cursorV));
      const rChild = Math.min(item.cornerRadius, availableV);
      const turnStartV = item.childV - dirV * rChild;

      // Shared vertical trunk span up to this child's curve departure point
      if (dirV * (turnStartV - cursorV) > 0.1) {
        const trunkWinner = pickWinningEdge(sideItems.slice(i).map((entry) => entry.routed));
        const vSeg = makeLineSegment(
          fromLocal({ u: trunkU, v: cursorV }, direction),
          fromLocal({ u: trunkU, v: turnStartV }, direction),
        );
        if (vSeg) {
          emitPiece([vSeg], trunkWinner);
        }
      }

      // Disjoint child branch rounding from trunk into child anchor
      const branchSegments: LineagePathSegment[] = [];
      if (rChild > 0.25) {
        const curve = makeQuadSegment(
          fromLocal({ u: trunkU, v: turnStartV }, direction),
          fromLocal({ u: trunkU, v: item.childV }, direction),
          fromLocal({ u: trunkU + rChild, v: item.childV }, direction),
        );
        if (curve) branchSegments.push(curve);
      }
      const tail = makeLineSegment(
        fromLocal({ u: trunkU + rChild, v: item.childV }, direction),
        fromLocal(item.childEndLocal, direction),
      );
      if (tail) branchSegments.push(tail);
      emitPiece(branchSegments, item.routed);

      cursorV = turnStartV;
    }
  };

  buildSide(above, -1, rAbove0);
  buildSide(below, 1, rBelow0);

  return pieces;
}

/**
 * Compute grouped orthogonal smooth-step bus geometry (and graceful fallback curves for
 * overlapping/tight-contact cards) for all same-canvas ACP lineage edges.
 */
export function buildLineageLayoutPlan(
  edges: readonly LineageEdgeInput[],
  options: LineageLayoutOptions = {},
): LineageLayoutPlan {
  const desiredCornerRadius = options.cornerRadiusPx ?? LINEAGE_CORNER_RADIUS_PX;
  const minChannelGapPx = options.minChannelGapPx ?? LINEAGE_MIN_CHANNEL_GAP_PX;

  if (edges.length === 0) {
    return { busGroups: [], fallbackEdges: [], allEdges: [] };
  }

  // Group inputs by parent first so sibling column/row structure informs direction choice.
  const byParent = new Map<string, LineageEdgeInput[]>();
  for (const edge of edges) {
    const list = byParent.get(edge.parentSessionId);
    if (list) {
      list.push(edge);
    } else {
      byParent.set(edge.parentSessionId, [edge]);
    }
  }

  const busGroups: RoutedLineageBusGroup[] = [];
  const fallbackEdges: RoutedLineageEdge[] = [];
  const allEdges: RoutedLineageEdge[] = [];

  for (const [parentSessionId, parentEdges] of byParent) {
    const parentBox = parentEdges[0].parentBox;
    const directionsByKey = classifyParentChildDirections(
      parentBox,
      parentEdges.map((edge) => ({ key: edge.key, childBox: edge.childBox })),
    );

    const orthoByDirAndKind = new Map<string, { direction: LineageDirection; edgeKind: LineageEdgeKind; items: LineageEdgeInput[] }>();
    const kindsByDir = new Map<LineageDirection, Set<LineageEdgeKind>>();
    for (const edge of parentEdges) {
      const dir = directionsByKey.get(edge.key) ?? 'right';
      const edgeKind: LineageEdgeKind = edge.edgeKind ?? 'session';
      const gaps = computeGaps(edge.parentBox, edge.childBox);
      if (gaps[dir] < minChannelGapPx) {
        const routedFallback = buildFallbackBezierEdge(edge, dir);
        fallbackEdges.push(routedFallback);
        allEdges.push(routedFallback);
        continue;
      }
      const bucketKey = `${dir}:${edgeKind}`;
      const bucket = orthoByDirAndKind.get(bucketKey);
      if (bucket) {
        bucket.items.push(edge);
      } else {
        orthoByDirAndKind.set(bucketKey, { direction: dir, edgeKind, items: [edge] });
      }
      let dirKinds = kindsByDir.get(dir);
      if (!dirKinds) {
        dirKinds = new Set<LineageEdgeKind>();
        kindsByDir.set(dir, dirKinds);
      }
      dirKinds.add(edgeKind);
    }

    for (const { direction, edgeKind, items: groupInputs } of orthoByDirAndKind.values()) {
      const baseParentLocal = getParentLocalEdge(parentBox, direction);
      const hasBothKindsOnSide = (kindsByDir.get(direction)?.size ?? 0) > 1;
      const sideSpan =
        direction === 'right' || direction === 'left' ? parentBox.height : parentBox.width;
      const portShift = hasBothKindsOnSide
        ? Math.min(14, Math.max(8, sideSpan * 0.1)) * (edgeKind === 'artifact' ? 1 : -1)
        : 0;
      const parentLocal = {
        u: baseParentLocal.u,
        v: baseParentLocal.v + portShift,
      };
      const childLocals = groupInputs.map((input) => ({
        input,
        local: getChildLocalEdge(input.childBox, direction),
      }));

      const minChildU = Math.min(...childLocals.map((c) => c.local.u));
      const gap = minChildU - parentLocal.u;
      const trunkOffset = hasBothKindsOnSide
        ? Math.min(4, gap * 0.12) * (edgeKind === 'artifact' ? 1 : -1)
        : 0;
      const trunkU = parentLocal.u + gap / 2 + trunkOffset;
      const seg1 = trunkU - parentLocal.u;
      const portOutset = Math.min(3.5, Math.max(1.5, gap * 0.2));
      const arrowOutset = Math.min(1.5, Math.max(0.75, gap * 0.1));
      const parentPort = fromLocal({ u: parentLocal.u + portOutset, v: parentLocal.v }, direction);
      const maxBusRadius = Math.max(0, Math.min(desiredCornerRadius, Math.max(0, seg1 - 3.5)));
      const trunkCoord =
        direction === 'right' || direction === 'bottom' ? trunkU : -trunkU;

      const prepared: PreparedOrthogonalChild[] = childLocals.map(({ input, local }) => {
        const childEndLocal: LocalPoint = {
          u: local.u - arrowOutset,
          v: local.v,
        };
        const seg3 = childEndLocal.u - trunkU;
        const dv = local.v - parentLocal.v;
        const cornerRadius =
          Math.abs(dv) <= ALIGNED_EPSILON_PX
            ? 0
            : Math.max(
                0,
                Math.min(
                  maxBusRadius,
                  Math.max(0, seg3 - 5.5),
                  Math.abs(dv) / 2,
                ),
              );
        const path = buildSingleOrthogonalPath(
          parentLocal.u,
          parentLocal.v,
          trunkU,
          childEndLocal,
          cornerRadius,
          direction,
        );
        const routed: RoutedLineageEdge = {
          key: input.key,
          parentSessionId: input.parentSessionId,
          childSessionId: input.childSessionId,
          edgeKind,
          direction,
          mode: 'orthogonal-bus',
          childStatus: input.childStatus,
          highlightIntensity: clamp01(input.highlightIntensity),
          revealProgress: clamp01(input.revealProgress),
          parentPort,
          childAnchor: fromLocal(childEndLocal, direction),
          endAngle: path.endAngle,
          trunkCoord,
          cornerRadius,
          path,
        };
        return {
          input,
          childU: local.u,
          childV: local.v,
          childEndLocal,
          dv,
          cornerRadius,
          routed,
        };
      });

      const routedEdges = prepared.map((item) => item.routed);
      for (const routed of routedEdges) {
        allEdges.push(routed);
      }

      const fullyRevealed = prepared.filter((item) => item.routed.revealProgress >= 0.999);
      const staticPieces = buildBusStaticPieces(
        parentLocal.u,
        parentLocal.v,
        trunkU,
        maxBusRadius,
        direction,
        fullyRevealed,
      );

      const groupWinner = pickWinningEdge(routedEdges);
      const maxHighlightIntensity = routedEdges.reduce(
        (max, edge) => Math.max(max, edge.highlightIntensity),
        0,
      );
      const maxRevealProgress = routedEdges.reduce(
        (max, edge) => Math.max(max, edge.revealProgress),
        0,
      );

      busGroups.push({
        groupKey: edgeKind === 'artifact' ? `${parentSessionId}:${direction}:artifact` : `${parentSessionId}:${direction}`,
        parentSessionId,
        edgeKind,
        direction,
        parentPort,
        trunkCoord,
        edges: routedEdges,
        topPriorityStatus: groupWinner.childStatus,
        maxHighlightIntensity,
        maxRevealProgress,
        staticPieces,
      });
    }
  }

  return { busGroups, fallbackEdges, allEdges };
}

/**
 * Sample a point and tangent angle at normalized arc-length `u ∈ [0, 1]` along a compiled path.
 */
export function sampleLineagePath(
  path: LineageCompiledPath,
  u: number,
): { point: GeometryPoint2D; angle: number } {
  const clamped = clamp01(u);
  if (path.segments.length === 0 || path.totalLength <= 1e-4) {
    return { point: path.start, angle: path.endAngle };
  }

  const targetDist = clamped * path.totalLength;
  let traversed = 0;

  for (let i = 0; i < path.segments.length; i += 1) {
    const seg = path.segments[i];
    const isLast = i === path.segments.length - 1;
    if (traversed + seg.length >= targetDist || isLast) {
      const localT = seg.length > 1e-4 ? clamp01((targetDist - traversed) / seg.length) : 1;
      if (seg.kind === 'line') {
        return {
          point: lerpPoint(seg.from, seg.to, localT),
          angle: Math.atan2(seg.to.y - seg.from.y, seg.to.x - seg.from.x),
        };
      }
      if (seg.kind === 'quad') {
        const pt = evalQuadPoint(seg.from, seg.cp, seg.to, localT);
        const tan = evalQuadTangent(seg.from, seg.cp, seg.to, localT);
        return {
          point: pt,
          angle:
            Math.hypot(tan.x, tan.y) > 1e-4 ? Math.atan2(tan.y, tan.x) : path.endAngle,
        };
      }
      const pt = evalCubicPoint(seg.from, seg.cp1, seg.cp2, seg.to, localT);
      const tan = evalCubicTangent(seg.from, seg.cp1, seg.cp2, seg.to, localT);
      return {
        point: pt,
        angle: Math.hypot(tan.x, tan.y) > 1e-4 ? Math.atan2(tan.y, tan.x) : path.endAngle,
      };
    }
    traversed += seg.length;
  }

  return { point: path.end, angle: path.endAngle };
}

/**
 * Trace a sequence of compiled path segments onto a Canvas2D context and stroke it.
 */
export function traceLineageSegments(
  ctx: CanvasRenderingContext2D,
  segments: readonly LineagePathSegment[],
): boolean {
  if (segments.length === 0) return false;
  ctx.beginPath();
  let cur: GeometryPoint2D | null = null;
  for (const seg of segments) {
    if (!cur || Math.hypot(seg.from.x - cur.x, seg.from.y - cur.y) > 0.5) {
      ctx.moveTo(seg.from.x, seg.from.y);
    }
    if (seg.kind === 'line') {
      ctx.lineTo(seg.to.x, seg.to.y);
    } else if (seg.kind === 'quad') {
      ctx.quadraticCurveTo(seg.cp.x, seg.cp.y, seg.to.x, seg.to.y);
    } else {
      ctx.bezierCurveTo(seg.cp1.x, seg.cp1.y, seg.cp2.x, seg.cp2.y, seg.to.x, seg.to.y);
    }
    cur = seg.to;
  }
  return true;
}

/**
 * Trace the prefix `[0, progress]` of a compiled path using exact De Casteljau subdivision
 * for curved segments, supporting smooth 0 → 1 Spawn Reveal growth.
 */
export function traceLineagePathPartial(
  ctx: CanvasRenderingContext2D,
  path: LineageCompiledPath,
  progress: number,
): boolean {
  const clamped = clamp01(progress);
  if (clamped <= 0.001 || path.segments.length === 0 || path.totalLength <= 1e-4) {
    return false;
  }
  if (clamped >= 0.999) {
    return traceLineageSegments(ctx, path.segments);
  }

  const targetDist = clamped * path.totalLength;
  let traversed = 0;

  ctx.beginPath();
  ctx.moveTo(path.segments[0].from.x, path.segments[0].from.y);

  for (const seg of path.segments) {
    if (traversed + seg.length <= targetDist) {
      if (seg.kind === 'line') {
        ctx.lineTo(seg.to.x, seg.to.y);
      } else if (seg.kind === 'quad') {
        ctx.quadraticCurveTo(seg.cp.x, seg.cp.y, seg.to.x, seg.to.y);
      } else {
        ctx.bezierCurveTo(seg.cp1.x, seg.cp1.y, seg.cp2.x, seg.cp2.y, seg.to.x, seg.to.y);
      }
      traversed += seg.length;
      if (traversed >= targetDist - 1e-4) break;
      continue;
    }

    const t = seg.length > 1e-4 ? clamp01((targetDist - traversed) / seg.length) : 1;
    if (seg.kind === 'line') {
      const pt = lerpPoint(seg.from, seg.to, t);
      ctx.lineTo(pt.x, pt.y);
    } else if (seg.kind === 'quad') {
      const q1 = lerpPoint(seg.from, seg.cp, t);
      const q2 = evalQuadPoint(seg.from, seg.cp, seg.to, t);
      ctx.quadraticCurveTo(q1.x, q1.y, q2.x, q2.y);
    } else {
      const a = lerpPoint(seg.from, seg.cp1, t);
      const b = lerpPoint(seg.cp1, seg.cp2, t);
      const c = lerpPoint(seg.cp2, seg.to, t);
      const d = lerpPoint(a, b, t);
      const e = lerpPoint(b, c, t);
      const f = lerpPoint(d, e, t);
      ctx.bezierCurveTo(a.x, a.y, d.x, d.y, f.x, f.y);
    }
    break;
  }

  return true;
}

/**
 * Compute deterministic phase offset `[0, 1)` from an edge key so sibling running streams
 * glide gracefully out-of-phase instead of pulsing in mechanical lockstep.
 */
export function computeLineageFlowPhaseOffset(edgeKey: string): number {
  let hash = 2166136261;
  for (let i = 0; i < edgeKey.length; i += 1) {
    hash ^= edgeKey.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return ((hash >>> 0) % 1000) / 1000;
}

/**
 * Compute eased 0..1 spawn reveal progress for a lineage edge.
 */
export function computeLineageRevealProgress(
  spawnedAtMs: number | undefined,
  nowMs: number,
  reducedMotion: boolean,
  durationMs = LINEAGE_SPAWN_REVEAL_MS,
): number {
  if (reducedMotion || spawnedAtMs === undefined || !Number.isFinite(spawnedAtMs)) {
    return 1;
  }
  const elapsed = nowMs - spawnedAtMs;
  if (elapsed <= 0) return 0;
  if (elapsed >= durationMs) return 1;
  const t = elapsed / durationMs;
  return 1 - Math.pow(1 - t, 3);
}
