import type { GraphNodeStatus } from '@contracts';
import {
  computeGraphFitTransform,
  type GraphEdgeLayout,
  type GraphGroupZoneLayout,
  type GraphNodeLayout,
  type GraphViewportTransform,
} from '../../../graph/model/artifactGraph';
import type { GraphVideoKeyframe, GraphVideoWorldBounds } from './types';

export interface Point2D {
  x: number;
  y: number;
}

export interface ParsedSvgSegment {
  cmd: 'M' | 'L' | 'C' | 'Q';
  nums: number[];
}

export interface ParsedSvgPath {
  segments: ParsedSvgSegment[];
  endX: number;
  endY: number;
  endAngle: number;
}

export interface SampledSvgPath {
  points: Point2D[];
  cumulativeLengths: number[];
  totalLength: number;
  endAngle: number;
}

export interface SlicedSvgPath {
  points: Point2D[];
  headPoint: Point2D;
  headAngle: number;
  progress: number;
}

export interface AnimatedGroupFrame {
  group: GraphGroupZoneLayout;
  x: number;
  y: number;
  w: number;
  h: number;
  alpha: number;
  scale: number;
  isNew: boolean;
  isMorphed: boolean;
}

export interface AnimatedNodeFrame {
  nodeLayout: GraphNodeLayout;
  x: number;
  y: number;
  w: number;
  h: number;
  scale: number;
  alpha: number;
  liftY: number;
  isNew: boolean;
  isMorphed: boolean;
  statusChanged: boolean;
  prevStatus: GraphNodeStatus | null;
  rippleProgress: number;
}

export interface AnimatedEdgeFrame {
  edgeLayout: GraphEdgeLayout;
  sampledPath: SampledSvgPath;
  slicedPath: SlicedSvgPath;
  drawProgress: number;
  arrowAlpha: number;
  arrowScale: number;
  labelAlpha: number;
  labelX: number;
  labelY: number;
  pulseAlpha: number;
  isNew: boolean;
  isMorphed: boolean;
}

export interface InterpolatedGraphSceneFrame {
  groups: AnimatedGroupFrame[];
  nodes: AnimatedNodeFrame[];
  edges: AnimatedEdgeFrame[];
}

export interface BoundingBox2D {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  width: number;
  height: number;
}

// ---------------------------------------------------------------------------
// Deterministic Easing & Math Utilities (pure functions, t in [0, 1])
// ---------------------------------------------------------------------------

export function clamp01(t: number): number {
  if (!Number.isFinite(t)) return 0;
  return Math.max(0, Math.min(1, t));
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function easeOutCubic(t: number): number {
  const clamped = clamp01(t);
  const inv = 1 - clamped;
  return 1 - inv * inv * inv;
}

export function easeInOutCubic(t: number): number {
  const clamped = clamp01(t);
  return clamped < 0.5
    ? 4 * clamped * clamped * clamped
    : 1 - Math.pow(-2 * clamped + 2, 3) / 2;
}

export function easeOutQuart(t: number): number {
  const clamped = clamp01(t);
  const inv = 1 - clamped;
  return 1 - inv * inv * inv * inv;
}

export function easeOutBack(t: number, overshoot = 1.35): number {
  const clamped = clamp01(t);
  const c1 = overshoot;
  const c3 = c1 + 1;
  return 1 + c3 * Math.pow(clamped - 1, 3) + c1 * Math.pow(clamped - 1, 2);
}

// ---------------------------------------------------------------------------
// SVG Path Parsing, Arc-Length Bézier Sampling, Progressive Slicing & Morphing
// ---------------------------------------------------------------------------

export function parseSvgPathData(d: string): ParsedSvgPath {
  const tokens = d.match(/[MLCQ]|-?\d*\.?\d+/g) ?? [];
  const segments: ParsedSvgSegment[] = [];
  let i = 0;
  let curX = 0;
  let curY = 0;
  let prevCtrlX = 0;
  let prevCtrlY = 0;

  while (i < tokens.length) {
    const cmd = tokens[i];
    if (cmd === 'M' || cmd === 'L') {
      const x = Number(tokens[i + 1]);
      const y = Number(tokens[i + 2]);
      if (Number.isFinite(x) && Number.isFinite(y)) {
        segments.push({ cmd, nums: [x, y] });
        prevCtrlX = curX;
        prevCtrlY = curY;
        curX = x;
        curY = y;
      }
      i += 3;
    } else if (cmd === 'Q') {
      const cx = Number(tokens[i + 1]);
      const cy = Number(tokens[i + 2]);
      const x = Number(tokens[i + 3]);
      const y = Number(tokens[i + 4]);
      if ([cx, cy, x, y].every(Number.isFinite)) {
        segments.push({ cmd: 'Q', nums: [cx, cy, x, y] });
        prevCtrlX = cx;
        prevCtrlY = cy;
        curX = x;
        curY = y;
      }
      i += 5;
    } else if (cmd === 'C') {
      const c1x = Number(tokens[i + 1]);
      const c1y = Number(tokens[i + 2]);
      const c2x = Number(tokens[i + 3]);
      const c2y = Number(tokens[i + 4]);
      const x = Number(tokens[i + 5]);
      const y = Number(tokens[i + 6]);
      if ([c1x, c1y, c2x, c2y, x, y].every(Number.isFinite)) {
        segments.push({ cmd: 'C', nums: [c1x, c1y, c2x, c2y, x, y] });
        prevCtrlX = c2x;
        prevCtrlY = c2y;
        curX = x;
        curY = y;
      }
      i += 7;
    } else {
      i += 1;
    }
  }

  const endAngle = Math.atan2(curY - prevCtrlY, curX - prevCtrlX);
  return { segments, endX: curX, endY: curY, endAngle };
}

function evalQuadBezier(p0: Point2D, p1: Point2D, p2: Point2D, t: number): Point2D {
  const mt = 1 - t;
  return {
    x: mt * mt * p0.x + 2 * mt * t * p1.x + t * t * p2.x,
    y: mt * mt * p0.y + 2 * mt * t * p1.y + t * t * p2.y,
  };
}

function evalCubicBezier(
  p0: Point2D,
  p1: Point2D,
  p2: Point2D,
  p3: Point2D,
  t: number,
): Point2D {
  const mt = 1 - t;
  const mt2 = mt * mt;
  const t2 = t * t;
  return {
    x: mt2 * mt * p0.x + 3 * mt2 * t * p1.x + 3 * mt * t2 * p2.x + t2 * t * p3.x,
    y: mt2 * mt * p0.y + 3 * mt2 * t * p1.y + 3 * mt * t2 * p2.y + t2 * t * p3.y,
  };
}

function buildSampledPathFromPoints(points: Point2D[], fallbackEndAngle = 0): SampledSvgPath {
  if (points.length === 0) {
    return {
      points: [],
      cumulativeLengths: [],
      totalLength: 0,
      endAngle: fallbackEndAngle,
    };
  }
  const cumulativeLengths: number[] = [0];
  let total = 0;
  for (let i = 1; i < points.length; i += 1) {
    const dx = points[i].x - points[i - 1].x;
    const dy = points[i].y - points[i - 1].y;
    total += Math.hypot(dx, dy);
    cumulativeLengths.push(total);
  }
  let endAngle = fallbackEndAngle;
  for (let i = points.length - 1; i >= 1; i -= 1) {
    const dx = points[i].x - points[i - 1].x;
    const dy = points[i].y - points[i - 1].y;
    if (Math.hypot(dx, dy) > 1e-4) {
      endAngle = Math.atan2(dy, dx);
      break;
    }
  }
  return {
    points,
    cumulativeLengths,
    totalLength: total,
    endAngle,
  };
}

/**
 * Sample an SVG path (`M`/`L`/`Q`/`C`) into dense polyline points with cumulative arc-length metadata.
 */
export function sampleSvgPath(d: string, stepsPerCurve = 24): SampledSvgPath {
  const parsed = parseSvgPathData(d);
  const points: Point2D[] = [];
  let cur: Point2D = { x: 0, y: 0 };
  const curveSteps = Math.max(4, Math.round(stepsPerCurve));

  const pushPoint = (pt: Point2D) => {
    const prev = points[points.length - 1];
    if (!prev || Math.hypot(pt.x - prev.x, pt.y - prev.y) > 1e-4) {
      points.push(pt);
    }
  };

  for (const seg of parsed.segments) {
    if (seg.cmd === 'M') {
      cur = { x: seg.nums[0], y: seg.nums[1] };
      pushPoint(cur);
    } else if (seg.cmd === 'L') {
      const target = { x: seg.nums[0], y: seg.nums[1] };
      const dist = Math.hypot(target.x - cur.x, target.y - cur.y);
      const lineSteps = Math.max(1, Math.min(12, Math.ceil(dist / 24)));
      for (let s = 1; s <= lineSteps; s += 1) {
        const u = s / lineSteps;
        pushPoint({ x: lerp(cur.x, target.x, u), y: lerp(cur.y, target.y, u) });
      }
      cur = target;
    } else if (seg.cmd === 'Q') {
      const ctrl = { x: seg.nums[0], y: seg.nums[1] };
      const target = { x: seg.nums[2], y: seg.nums[3] };
      for (let s = 1; s <= curveSteps; s += 1) {
        pushPoint(evalQuadBezier(cur, ctrl, target, s / curveSteps));
      }
      cur = target;
    } else if (seg.cmd === 'C') {
      const c1 = { x: seg.nums[0], y: seg.nums[1] };
      const c2 = { x: seg.nums[2], y: seg.nums[3] };
      const target = { x: seg.nums[4], y: seg.nums[5] };
      for (let s = 1; s <= curveSteps; s += 1) {
        pushPoint(evalCubicBezier(cur, c1, c2, target, s / curveSteps));
      }
      cur = target;
    }
  }

  return buildSampledPathFromPoints(points, parsed.endAngle);
}

/**
 * Evaluate point and tangent angle at normalized arc-length fraction `u in [0, 1]`.
 */
export function evaluateSampledPathAt(
  sampled: SampledSvgPath,
  u: number,
): { point: Point2D; angle: number } {
  const { points, cumulativeLengths, totalLength, endAngle } = sampled;
  if (points.length === 0) {
    return { point: { x: 0, y: 0 }, angle: 0 };
  }
  if (points.length === 1 || totalLength <= 1e-6) {
    return { point: { ...points[0] }, angle: endAngle };
  }

  const clamped = clamp01(u);
  if (clamped <= 0) {
    const dx = points[1].x - points[0].x;
    const dy = points[1].y - points[0].y;
    return { point: { ...points[0] }, angle: Math.atan2(dy, dx) };
  }
  if (clamped >= 1) {
    return { point: { ...points[points.length - 1] }, angle: endAngle };
  }

  const targetDist = clamped * totalLength;
  let lo = 0;
  let hi = cumulativeLengths.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (cumulativeLengths[mid] <= targetDist) {
      lo = mid;
    } else {
      hi = mid;
    }
  }

  const segStart = cumulativeLengths[lo];
  const segEnd = cumulativeLengths[hi];
  const segLen = Math.max(1e-6, segEnd - segStart);
  const localT = clamp01((targetDist - segStart) / segLen);
  const pA = points[lo];
  const pB = points[hi];

  return {
    point: {
      x: lerp(pA.x, pB.x, localT),
      y: lerp(pA.y, pB.y, localT),
    },
    angle: Math.atan2(pB.y - pA.y, pB.x - pA.x),
  };
}

/**
 * Slice a sampled path progressively from arc-length `0` to `progress in [0, 1]` for progressive edge draw.
 */
export function sliceSampledPath(sampled: SampledSvgPath, progress: number): SlicedSvgPath {
  const clamped = clamp01(progress);
  const { points, cumulativeLengths, totalLength, endAngle } = sampled;

  if (points.length === 0) {
    return {
      points: [],
      headPoint: { x: 0, y: 0 },
      headAngle: 0,
      progress: clamped,
    };
  }
  if (points.length === 1 || totalLength <= 1e-6) {
    return {
      points: [{ ...points[0] }],
      headPoint: { ...points[0] },
      headAngle: endAngle,
      progress: clamped,
    };
  }
  if (clamped <= 0) {
    const dx = points[1].x - points[0].x;
    const dy = points[1].y - points[0].y;
    return {
      points: [{ ...points[0] }],
      headPoint: { ...points[0] },
      headAngle: Math.atan2(dy, dx),
      progress: 0,
    };
  }
  if (clamped >= 1) {
    return {
      points: points.slice(),
      headPoint: { ...points[points.length - 1] },
      headAngle: endAngle,
      progress: 1,
    };
  }

  const targetDist = clamped * totalLength;
  const sliced: Point2D[] = [{ ...points[0] }];
  let headPoint: Point2D = { ...points[0] };
  let headAngle = endAngle;

  for (let i = 1; i < points.length; i += 1) {
    const dist = cumulativeLengths[i];
    if (dist < targetDist) {
      sliced.push({ ...points[i] });
    } else {
      const prevDist = cumulativeLengths[i - 1];
      const segLen = Math.max(1e-6, dist - prevDist);
      const localT = clamp01((targetDist - prevDist) / segLen);
      const pA = points[i - 1];
      const pB = points[i];
      headPoint = {
        x: lerp(pA.x, pB.x, localT),
        y: lerp(pA.y, pB.y, localT),
      };
      headAngle = Math.atan2(pB.y - pA.y, pB.x - pA.x);
      sliced.push(headPoint);
      break;
    }
  }

  return {
    points: sliced,
    headPoint,
    headAngle,
    progress: clamped,
  };
}

/**
 * Resample and linearly morph between two SVG paths at uniform arc-length samples so existing edges
 * glide smoothly alongside moving nodes during layout morphing.
 */
export function interpolateSampledPaths(
  fromPath: SampledSvgPath,
  toPath: SampledSvgPath,
  t: number,
  sampleCount = 28,
): SampledSvgPath {
  const clamped = clamp01(t);
  if (clamped <= 0) return fromPath;
  if (clamped >= 1) return toPath;
  if (fromPath.points.length < 2) return toPath;
  if (toPath.points.length < 2) return fromPath;

  const count = Math.max(8, sampleCount);
  const morphed: Point2D[] = [];
  for (let i = 0; i <= count; i += 1) {
    const u = i / count;
    const a = evaluateSampledPathAt(fromPath, u).point;
    const b = evaluateSampledPathAt(toPath, u).point;
    morphed.push({
      x: lerp(a.x, b.x, clamped),
      y: lerp(a.y, b.y, clamped),
    });
  }
  return buildSampledPathFromPoints(morphed, toPath.endAngle);
}

// ---------------------------------------------------------------------------
// Layout Morphing, Node Elastic Pop-In, Status Ripple & Edge Draw State
// ---------------------------------------------------------------------------

/**
 * Compute deterministic interpolated geometry and animation attributes for every group, node, and edge
 * at `t in [0, 1]` between `prevLayout` and `keyframe.layout`.
 */
export function interpolateGraphSceneLayout(
  keyframe: GraphVideoKeyframe,
  t: number,
): InterpolatedGraphSceneFrame {
  const rawT = clamp01(t);
  const morphEase = easeInOutCubic(rawT);
  const fadeEase = easeOutCubic(rawT);
  const popBackEase = easeOutBack(rawT, 1.35);

  const prevLayout = keyframe.prevLayout;
  const prevGroups = new Map<string, GraphGroupZoneLayout>();
  const prevNodes = new Map<string, GraphNodeLayout>();
  const prevEdges = new Map<string, GraphEdgeLayout>();

  if (prevLayout) {
    for (const g of prevLayout.groups) prevGroups.set(g.id, g);
    for (const n of prevLayout.nodes) prevNodes.set(n.node.id, n);
    for (const e of prevLayout.edges) prevEdges.set(e.edge.id, e);
  }

  const prevStatusByNodeId = new Map<string, GraphNodeStatus>();
  if (keyframe.prevProjection) {
    for (const n of keyframe.prevProjection.nodes ?? []) {
      prevStatusByNodeId.set(n.id, n.status);
    }
  }
  const statusChangedSet = new Set(keyframe.statusChangedNodeIds);

  // 1. Groups: morph existing boxes smoothly; gently fade & expand new boxes
  const groups: AnimatedGroupFrame[] = keyframe.layout.groups.map((grp) => {
    const prev = prevGroups.get(grp.id);
    if (prev) {
      const moved =
        Math.abs(prev.x - grp.x) > 0.25 ||
        Math.abs(prev.y - grp.y) > 0.25 ||
        Math.abs(prev.w - grp.w) > 0.25 ||
        Math.abs(prev.h - grp.h) > 0.25;
      return {
        group: grp,
        x: lerp(prev.x, grp.x, morphEase),
        y: lerp(prev.y, grp.y, morphEase),
        w: lerp(prev.w, grp.w, morphEase),
        h: lerp(prev.h, grp.h, morphEase),
        alpha: 1,
        scale: 1,
        isNew: false,
        isMorphed: moved,
      };
    }

    return {
      group: grp,
      x: grp.x,
      y: grp.y,
      w: grp.w,
      h: grp.h,
      alpha: 0.15 + 0.85 * fadeEase,
      scale: lerp(0.95, 1.0, fadeEase),
      isNew: true,
      isMorphed: false,
    };
  });

  // 2. Nodes: morph existing nodes, pop-in new nodes with scale(0.86 -> 1.0), ripple on status transitions
  const nodes: AnimatedNodeFrame[] = keyframe.layout.nodes.map((nl) => {
    const prev = prevNodes.get(nl.node.id);
    const isRejected = nl.node.status === 'rejected';
    const targetAlpha = isRejected ? 0.68 : 1;
    const prevStatus = prevStatusByNodeId.get(nl.node.id) ?? null;
    const statusChanged =
      statusChangedSet.has(nl.node.id) || (prevStatus !== null && prevStatus !== nl.node.status);

    if (prev) {
      const moved =
        Math.abs(prev.x - nl.x) > 0.25 ||
        Math.abs(prev.y - nl.y) > 0.25 ||
        Math.abs(prev.w - nl.w) > 0.25 ||
        Math.abs(prev.h - nl.h) > 0.25;
      const prevAlpha = prev.node.status === 'rejected' ? 0.68 : 1;
      return {
        nodeLayout: nl,
        x: lerp(prev.x, nl.x, morphEase),
        y: lerp(prev.y, nl.y, morphEase),
        w: lerp(prev.w, nl.w, morphEase),
        h: lerp(prev.h, nl.h, morphEase),
        scale: statusChanged ? 1 + Math.sin(rawT * Math.PI) * 0.035 : 1,
        alpha: lerp(prevAlpha, targetAlpha, fadeEase),
        liftY: 0,
        isNew: false,
        isMorphed: moved,
        statusChanged,
        prevStatus,
        rippleProgress: statusChanged ? rawT : 0,
      };
    }

    // Newly introduced node: elastic scale(0.86 -> 1.0) + smooth fade-in
    const popScale = lerp(0.86, 1.0, popBackEase);
    const popAlpha = targetAlpha * easeOutCubic(clamp01(rawT * 1.45));
    const liftY = (1 - fadeEase) * 7;

    return {
      nodeLayout: nl,
      x: nl.x,
      y: nl.y,
      w: nl.w,
      h: nl.h,
      scale: popScale,
      alpha: popAlpha,
      liftY,
      isNew: true,
      isMorphed: false,
      statusChanged: false,
      prevStatus: null,
      rippleProgress: 0,
    };
  });

  // 3. Edges: morph existing paths with moving endpoints; progressively draw new edges with glowing pulse
  const edges: AnimatedEdgeFrame[] = keyframe.layout.edges.map((el) => {
    const prev = prevEdges.get(el.edge.id);
    const targetSampled = sampleSvgPath(el.path);

    if (prev) {
      const pathChanged = prev.path !== el.path;
      const sampledPath = pathChanged
        ? interpolateSampledPaths(sampleSvgPath(prev.path), targetSampled, morphEase)
        : targetSampled;
      const slicedPath = sliceSampledPath(sampledPath, 1);

      return {
        edgeLayout: el,
        sampledPath,
        slicedPath,
        drawProgress: 1,
        arrowAlpha: 1,
        arrowScale: 1,
        labelAlpha: 1,
        labelX: lerp(prev.labelX, el.labelX, morphEase),
        labelY: lerp(prev.labelY, el.labelY, morphEase),
        pulseAlpha: 0,
        isNew: false,
        isMorphed: pathChanged,
      };
    }

    // Newly added edge: progressive Bézier growth + glowing pulse head + smooth arrow reveal
    const drawWindowT = clamp01((rawT - 0.1) / 0.8);
    const drawProgress = easeInOutCubic(drawWindowT);
    const slicedPath = sliceSampledPath(targetSampled, drawProgress);
    const arrowAlpha = easeOutCubic(clamp01((drawProgress - 0.8) / 0.2));
    const arrowScale = lerp(0.7, 1.0, arrowAlpha);
    const labelAlpha = easeOutCubic(clamp01((drawProgress - 0.52) / 0.36));
    const pulseAlpha =
      drawProgress > 0.015 && drawProgress < 0.995
        ? Math.sin(clamp01((drawProgress - 0.015) / 0.98) * Math.PI)
        : 0;

    return {
      edgeLayout: el,
      sampledPath: targetSampled,
      slicedPath,
      drawProgress,
      arrowAlpha,
      arrowScale,
      labelAlpha,
      labelX: el.labelX,
      labelY: el.labelY,
      pulseAlpha,
      isNew: true,
      isMorphed: false,
    };
  });

  return { groups, nodes, edges };
}

// ---------------------------------------------------------------------------
// Smart Camera Pan & Zoom + Ending Panoramic Zoom-Out Reveal
// ---------------------------------------------------------------------------

export function computeGlobalGraphCamera(
  worldBounds: GraphVideoWorldBounds,
  stageWidth: number,
  stageHeight: number,
): GraphViewportTransform {
  return computeGraphFitTransform(stageWidth, stageHeight, worldBounds.width, worldBounds.height, {
    padding: 24,
    maxScale: 1.15,
    minScale: 0.24,
  });
}

function mergeBox(acc: BoundingBox2D | null, x: number, y: number, w: number, h: number): BoundingBox2D {
  const minX = acc ? Math.min(acc.minX, x) : x;
  const minY = acc ? Math.min(acc.minY, y) : y;
  const maxX = acc ? Math.max(acc.maxX, x + w) : x + w;
  const maxY = acc ? Math.max(acc.maxY, y + h) : y + h;
  return {
    minX,
    minY,
    maxX,
    maxY,
    width: Math.max(1, maxX - minX),
    height: Math.max(1, maxY - minY),
  };
}

/**
 * Compute the bounding box of the active focus region for `keyframe`:
 * changed/new nodes + their 1-hop causal neighbors connected by changed edges,
 * falling back cleanly to changed/visible groups when no nodes are present yet.
 */
export function computeKeyframeFocusBounds(keyframe: GraphVideoKeyframe): BoundingBox2D {
  const { layout } = keyframe;
  const nodeById = new Map<string, GraphNodeLayout>();
  for (const nl of layout.nodes) {
    nodeById.set(nl.node.id, nl);
  }

  const focusNodeIds = new Set<string>();
  for (const id of keyframe.changedNodeIds) {
    if (nodeById.has(id)) focusNodeIds.add(id);
  }
  for (const id of keyframe.newNodeIds) {
    if (nodeById.has(id)) focusNodeIds.add(id);
  }
  for (const id of keyframe.statusChangedNodeIds) {
    if (nodeById.has(id)) focusNodeIds.add(id);
  }

  // Pull in directly connected endpoints of newly added / changed edges so edges stay framed in full
  const changedEdgeSet = new Set([...keyframe.changedEdgeIds, ...keyframe.newEdgeIds]);
  for (const el of layout.edges) {
    if (changedEdgeSet.has(el.edge.id)) {
      if (nodeById.has(el.edge.from)) focusNodeIds.add(el.edge.from);
      if (nodeById.has(el.edge.to)) focusNodeIds.add(el.edge.to);
    }
  }

  // Also include 1-hop upstream/downstream neighbors of changed nodes for visual context
  if (focusNodeIds.size > 0 && focusNodeIds.size <= 3) {
    const seedIds = Array.from(focusNodeIds);
    for (const el of layout.edges) {
      if (seedIds.includes(el.edge.to) && nodeById.has(el.edge.from)) {
        focusNodeIds.add(el.edge.from);
      }
      if (seedIds.includes(el.edge.from) && nodeById.has(el.edge.to)) {
        focusNodeIds.add(el.edge.to);
      }
    }
  }

  let box: BoundingBox2D | null = null;
  for (const id of focusNodeIds) {
    const nl = nodeById.get(id);
    if (nl) {
      box = mergeBox(box, nl.x, nl.y, nl.w, nl.h);
    }
  }

  // If milestone step without specific node changes, frame all current nodes cleanly
  if (!box && layout.nodes.length > 0) {
    for (const nl of layout.nodes) {
      box = mergeBox(box, nl.x, nl.y, nl.w, nl.h);
    }
  }

  // Fallback to changed or visible groups when no nodes exist yet (e.g., initial group setup keyframe)
  if (!box && layout.groups.length > 0) {
    const changedGroups = layout.groups.filter((g) => g.isChanged);
    const targets = changedGroups.length > 0 ? changedGroups : layout.groups;
    for (const grp of targets) {
      box = mergeBox(box, grp.x, grp.y, grp.w, grp.h);
    }
  }

  if (!box) {
    return {
      minX: 0,
      minY: 0,
      maxX: Math.max(1, layout.width),
      maxY: Math.max(1, layout.height),
      width: Math.max(1, layout.width),
      height: Math.max(1, layout.height),
    };
  }

  // Add breathing margin around focus elements so surrounding group titles and arrows stay clear
  const padX = 76;
  const padY = 58;
  const minX = Math.max(0, box.minX - padX);
  const minY = Math.max(0, box.minY - padY);
  const maxX = Math.min(Math.max(layout.width, box.maxX + padX), box.maxX + padX);
  const maxY = Math.min(Math.max(layout.height, box.maxY + padY), box.maxY + padY);

  return {
    minX,
    minY,
    maxX,
    maxY,
    width: Math.max(1, maxX - minX),
    height: Math.max(1, maxY - minY),
  };
}

/**
 * Compute the smart camera transform for a keyframe:
 * - Keeps early/mid nodes crisp and readable by framing active changed nodes + context
 * - Never zooms in absurdly (capped at `1.12`) and never zooms out beyond the global fit
 * - Gently blends into the current graph fit when the whole visible layout already fits comfortably
 */
export function computeSmartCameraTarget(
  keyframe: GraphVideoKeyframe,
  worldBounds: GraphVideoWorldBounds,
  stageWidth: number,
  stageHeight: number,
): GraphViewportTransform {
  const globalCam = computeGlobalGraphCamera(worldBounds, stageWidth, stageHeight);

  // If the entire final graph already fits at >= 0.96 scale, keep a calm global view
  // (tiny subtle focus only when current layout is noticeably smaller than final world)
  const currentFit = computeGraphFitTransform(
    stageWidth,
    stageHeight,
    keyframe.layout.width,
    keyframe.layout.height,
    { padding: 24, maxScale: 1.12, minScale: 0.24 },
  );

  if (globalCam.scale >= 0.96) {
    return globalCam;
  }

  // Milestone beats pull back slightly to give celebratory breadth across the current graph
  if (keyframe.milestone && keyframe.changedNodeIds.length === 0) {
    return currentFit;
  }

  const focusBox = computeKeyframeFocusBounds(keyframe);
  const availW = Math.max(80, stageWidth - 48);
  const availH = Math.max(80, stageHeight - 40);
  const rawFocusScale = Math.min(availW / focusBox.width, availH / focusBox.height);

  // Target a comfortable readable scale between globalCam.scale and 1.12
  const clampedScale = Math.max(
    globalCam.scale,
    Math.min(1.12, rawFocusScale),
  );

  // If current full graph already fits cleanly at >= 0.88 scale, prefer framing current layout smoothly
  const useWholeCurrent = currentFit.scale >= 0.88 && clampedScale - currentFit.scale < 0.16;
  if (useWholeCurrent) {
    return currentFit;
  }

  const focusCx = (focusBox.minX + focusBox.maxX) / 2;
  const focusCy = (focusBox.minY + focusBox.maxY) / 2;

  let tx = stageWidth / 2 - focusCx * clampedScale;
  let ty = stageHeight / 2 - focusCy * clampedScale;

  // Soft clamp so the camera stays gracefully anchored within the active layout bounds
  const contentW = Math.max(keyframe.layout.width, worldBounds.width * 0.5) * clampedScale;
  const contentH = Math.max(keyframe.layout.height, worldBounds.height * 0.5) * clampedScale;
  const pad = 28;

  if (contentW + pad * 2 <= stageWidth) {
    tx = (stageWidth - keyframe.layout.width * clampedScale) / 2;
  } else {
    const minTx = stageWidth - pad - keyframe.layout.width * clampedScale;
    const maxTx = pad;
    if (minTx <= maxTx) {
      tx = Math.max(minTx, Math.min(maxTx, tx));
    }
  }

  if (contentH + pad * 2 <= stageHeight) {
    ty = (stageHeight - keyframe.layout.height * clampedScale) / 2;
  } else {
    const minTy = stageHeight - pad - keyframe.layout.height * clampedScale;
    const maxTy = pad;
    if (minTy <= maxTy) {
      ty = Math.max(minTy, Math.min(maxTy, ty));
    }
  }

  return {
    scale: Math.round(clampedScale * 1000) / 1000,
    x: Math.round(tx * 10) / 10,
    y: Math.round(ty * 10) / 10,
  };
}

/**
 * Interpolate camera transforms in world-center + scale space (drift-free Ken Burns pan & zoom).
 */
export function interpolateCameraTransform(
  from: GraphViewportTransform,
  to: GraphViewportTransform,
  t: number,
  stageWidth: number,
  stageHeight: number,
): GraphViewportTransform {
  const clamped = clamp01(t);
  if (clamped <= 0) return { ...from };
  if (clamped >= 1) return { ...to };

  const fromScale = Math.max(0.05, from.scale);
  const toScale = Math.max(0.05, to.scale);
  const fromCx = (stageWidth / 2 - from.x) / fromScale;
  const fromCy = (stageHeight / 2 - from.y) / fromScale;
  const toCx = (stageWidth / 2 - to.x) / toScale;
  const toCy = (stageHeight / 2 - to.y) / toScale;

  const scale = lerp(fromScale, toScale, clamped);
  const cx = lerp(fromCx, toCx, clamped);
  const cy = lerp(fromCy, toCy, clamped);

  return {
    scale: Math.round(scale * 1000) / 1000,
    x: Math.round((stageWidth / 2 - cx * scale) * 10) / 10,
    y: Math.round((stageHeight / 2 - cy * scale) * 10) / 10,
  };
}

/**
 * Resolve the exact camera transform at `(transitionProgress, holdProgress)` for a keyframe,
 * including smooth inter-keyframe pan/zoom AND the ending Zoom-Out Reveal to global panorama.
 */
export function resolveFrameCameraTransform(params: {
  prevCamera: GraphViewportTransform;
  targetCamera: GraphViewportTransform;
  globalCamera: GraphViewportTransform;
  transitionProgress: number;
  holdProgress: number;
  isFinalKeyframe: boolean;
  stageWidth: number;
  stageHeight: number;
}): GraphViewportTransform {
  const {
    prevCamera,
    targetCamera,
    globalCamera,
    transitionProgress,
    holdProgress,
    isFinalKeyframe,
    stageWidth,
    stageHeight,
  } = params;

  const transT = easeInOutCubic(transitionProgress);
  const stepCamera = interpolateCameraTransform(
    prevCamera,
    targetCamera,
    transT,
    stageWidth,
    stageHeight,
  );

  if (!isFinalKeyframe || transitionProgress < 1 || holdProgress <= 0) {
    return stepCamera;
  }

  // Ending Zoom-Out Reveal: gracefully pull back from final focus camera to full global panorama
  // during holdProgress in [0.06, 0.68], then rest crisply on the global view for [0.68, 1.0].
  const revealWindowT = clamp01((holdProgress - 0.06) / 0.62);
  const revealEased = easeInOutCubic(revealWindowT);
  return interpolateCameraTransform(
    targetCamera,
    globalCamera,
    revealEased,
    stageWidth,
    stageHeight,
  );
}
