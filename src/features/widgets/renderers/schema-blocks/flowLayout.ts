import {
  normalizeFlowBlock,
  type FlowBlock,
  type FlowDirection,
  type NormalizedFlow,
  type NormalizedFlowEdge,
  type NormalizedFlowNode,
  type SchemaTone,
} from '../schemaBlocks';

export type FlowEdgeRouteKind = 'forward' | 'forward-skip' | 'back' | 'self';

export interface FlowLayoutPoint {
  x: number;
  y: number;
}

export interface FlowLayoutNode {
  id: string;
  label: string;
  sublabel?: string;
  tone: SchemaTone;
  hasExplicitTone: boolean;
  targetTab?: string;
  rank: number;
  lane: number;
  x: number;
  y: number;
  width: number;
  height: number;
  cx: number;
  cy: number;
  labelLines: string[];
  sublabelLines: string[];
}

export interface FlowLayoutEdge {
  id: string;
  from: string;
  to: string;
  label?: string;
  dashed: boolean;
  tone?: SchemaTone;
  kind: FlowEdgeRouteKind;
  path: string;
  points: FlowLayoutPoint[];
  labelPos?: FlowLayoutPoint;
  labelWidth?: number;
  outerTrack?: number;
}

export interface FlowLayoutResult {
  direction: FlowDirection;
  width: number;
  height: number;
  nodes: FlowLayoutNode[];
  edges: FlowLayoutEdge[];
  nodeBounds: {
    minX: number;
    minY: number;
    maxX: number;
    maxY: number;
  };
}

const NODE_PAD_X = 12;
const NODE_PAD_Y = 9;
const LABEL_FONT_SIZE = 12;
const LABEL_LINE_HEIGHT = 16;
const SUBLABEL_FONT_SIZE = 10.5;
const SUBLABEL_LINE_HEIGHT = 14;
const LABEL_SUBLABEL_GAP = 3;
const EDGE_LABEL_FONT_SIZE = 10;
const EDGE_LABEL_PAD_X = 12;
const EDGE_LABEL_HALF_H = 10;

const LR_NODE_MIN_WIDTH = 114;
const LR_NODE_MAX_WIDTH = 172;
const TB_NODE_MIN_WIDTH = 152;
const TB_NODE_MAX_WIDTH = 220;

const LR_RANK_GAP = 56;
const LR_LANE_GAP = 22;
const TB_RANK_GAP = 48;
const TB_LANE_GAP = 28;

const BACK_EDGE_CLEARANCE = 34;
const BACK_EDGE_STEP = 28;
const SKIP_EDGE_CLEARANCE = 30;
const SKIP_EDGE_STEP = 26;
const SELF_LOOP_DEPTH = 28;
const SELF_LOOP_STEP = 18;
const GUTTER_OFFSET = 16;
const CANVAS_PAD = 18;

function isWideChar(code: number): boolean {
  return (
    (code >= 0x2e80 && code <= 0xa4cf) ||
    (code >= 0xac00 && code <= 0xd7af) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0xfe30 && code <= 0xfe6f) ||
    (code >= 0xff00 && code <= 0xff60) ||
    (code >= 0xffe0 && code <= 0xffe6)
  );
}

/**
 * Deterministic pure character-width estimation for CJK + Latin labels so layout
 * stays pure, SSR-safe, and readable without DOM measurement.
 */
export function estimateFlowTextWidth(text: string, fontSize: number): number {
  let width = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (isWideChar(code)) {
      width += fontSize * 1.02;
    } else if (code === 32) {
      width += fontSize * 0.34;
    } else if (code >= 65 && code <= 90) {
      width += fontSize * 0.66;
    } else if (
      code === 105 ||
      code === 108 ||
      code === 73 ||
      code === 46 ||
      code === 44 ||
      code === 58 ||
      code === 59 ||
      code === 47
    ) {
      width += fontSize * 0.36;
    } else {
      width += fontSize * 0.58;
    }
  }
  return width;
}

/**
 * Wrap short node labels into up to `maxLines` readable lines without collapsing font size.
 */
export function wrapFlowText(
  text: string,
  maxWidthPx: number,
  fontSize: number,
  maxLines = 2,
): string[] {
  const clean = text.trim();
  if (!clean) return [];
  if (estimateFlowTextWidth(clean, fontSize) <= maxWidthPx || maxLines <= 1) {
    return [truncateFlowLine(clean, maxWidthPx, fontSize)];
  }

  const lines: string[] = [];
  let remaining = clean;

  while (remaining.length > 0 && lines.length < maxLines) {
    if (lines.length === maxLines - 1) {
      lines.push(truncateFlowLine(remaining.trim(), maxWidthPx, fontSize));
      break;
    }

    let cut = remaining.length;
    let width = 0;
    let lastSoftBreak = -1;

    for (let i = 0; i < remaining.length; i += 1) {
      const ch = remaining[i];
      const chW = estimateFlowTextWidth(ch, fontSize);
      if (width + chW > maxWidthPx && i > 0) {
        cut = lastSoftBreak > 0 ? lastSoftBreak : i;
        break;
      }
      width += chW;
      if (ch === ' ' || ch === '-' || ch === '/' || ch === '_' || isWideChar(remaining.charCodeAt(i))) {
        lastSoftBreak = ch === ' ' ? i : i + 1;
      }
    }

    if (cut <= 0) cut = 1;
    const line = remaining.slice(0, cut).trim();
    if (line) {
      lines.push(line);
    }
    remaining = remaining.slice(cut).trim();
  }

  return lines.length > 0 ? lines : [clean];
}

function truncateFlowLine(text: string, maxWidthPx: number, fontSize: number): string {
  if (estimateFlowTextWidth(text, fontSize) <= maxWidthPx) {
    return text;
  }
  const ellipsis = '…';
  const ellipsisW = estimateFlowTextWidth(ellipsis, fontSize);
  let width = 0;
  let end = 0;
  for (let i = 0; i < text.length; i += 1) {
    const chW = estimateFlowTextWidth(text[i], fontSize);
    if (width + chW + ellipsisW > maxWidthPx) {
      break;
    }
    width += chW;
    end = i + 1;
  }
  return `${text.slice(0, Math.max(1, end)).trimEnd()}${ellipsis}`;
}

function measureNodeBox(
  node: NormalizedFlowNode,
  direction: FlowDirection,
): {
  width: number;
  height: number;
  labelLines: string[];
  sublabelLines: string[];
} {
  const minW = direction === 'TB' ? TB_NODE_MIN_WIDTH : LR_NODE_MIN_WIDTH;
  const maxW = direction === 'TB' ? TB_NODE_MAX_WIDTH : LR_NODE_MAX_WIDTH;
  const maxInnerW = maxW - NODE_PAD_X * 2;

  const labelLines = wrapFlowText(node.label, maxInnerW, LABEL_FONT_SIZE, 2);
  const sublabelLines = node.sublabel
    ? wrapFlowText(node.sublabel, maxInnerW, SUBLABEL_FONT_SIZE, 2)
    : [];

  let contentMaxW = 0;
  for (const line of labelLines) {
    contentMaxW = Math.max(contentMaxW, estimateFlowTextWidth(line, LABEL_FONT_SIZE));
  }
  for (const line of sublabelLines) {
    contentMaxW = Math.max(contentMaxW, estimateFlowTextWidth(line, SUBLABEL_FONT_SIZE));
  }

  const width = Math.round(Math.min(maxW, Math.max(minW, contentMaxW + NODE_PAD_X * 2 + 4)));
  const labelH = Math.max(1, labelLines.length) * LABEL_LINE_HEIGHT;
  const sublabelH =
    sublabelLines.length > 0
      ? LABEL_SUBLABEL_GAP + sublabelLines.length * SUBLABEL_LINE_HEIGHT
      : 0;
  const minH = sublabelLines.length > 0 ? 52 : 42;
  const height = Math.round(Math.max(minH, NODE_PAD_Y * 2 + labelH + sublabelH));

  return { width, height, labelLines, sublabelLines };
}

/**
 * Identify cycle-closing edges via deterministic DFS preferring root nodes (in-degree 0)
 * and original input order, then assign longest-path ranks on the resulting DAG.
 */
function assignRanks(
  nodes: NormalizedFlowNode[],
  edges: NormalizedFlowEdge[],
): Map<string, number> {
  const orderMap = new Map<string, number>();
  const outgoing = new Map<string, NormalizedFlowEdge[]>();
  const inDegree = new Map<string, number>();

  nodes.forEach((node, idx) => {
    orderMap.set(node.id, idx);
    outgoing.set(node.id, []);
    inDegree.set(node.id, 0);
  });

  const nonSelfEdges = edges.filter((e) => e.from !== e.to);
  for (const edge of nonSelfEdges) {
    outgoing.get(edge.from)?.push(edge);
    inDegree.set(edge.to, (inDegree.get(edge.to) ?? 0) + 1);
  }

  const visited = new Set<string>();
  const onStack = new Set<string>();
  const cycleEdgeIds = new Set<string>();

  const dfs = (nodeId: string) => {
    visited.add(nodeId);
    onStack.add(nodeId);
    const out = outgoing.get(nodeId) ?? [];
    for (const edge of out) {
      if (onStack.has(edge.to)) {
        cycleEdgeIds.add(edge.id);
      } else if (!visited.has(edge.to)) {
        dfs(edge.to);
      }
    }
    onStack.delete(nodeId);
  };

  // Start from in-degree 0 roots first (in input order), then remaining nodes in input order.
  for (const node of nodes) {
    if (!visited.has(node.id) && (inDegree.get(node.id) ?? 0) === 0) {
      dfs(node.id);
    }
  }
  for (const node of nodes) {
    if (!visited.has(node.id)) {
      dfs(node.id);
    }
  }

  // Compute longest-path rank in DAG (guaranteed acyclic after removing cycleEdgeIds)
  const dagInDegree = new Map<string, number>();
  const dagOut = new Map<string, string[]>();
  for (const node of nodes) {
    dagInDegree.set(node.id, 0);
    dagOut.set(node.id, []);
  }
  for (const edge of nonSelfEdges) {
    if (cycleEdgeIds.has(edge.id)) continue;
    dagOut.get(edge.from)?.push(edge.to);
    dagInDegree.set(edge.to, (dagInDegree.get(edge.to) ?? 0) + 1);
  }

  const rankMap = new Map<string, number>();
  const queue: string[] = [];
  for (const node of nodes) {
    rankMap.set(node.id, 0);
    if ((dagInDegree.get(node.id) ?? 0) === 0) {
      queue.push(node.id);
    }
  }

  while (queue.length > 0) {
    const current = queue.shift()!;
    const currentRank = rankMap.get(current) ?? 0;
    for (const next of dagOut.get(current) ?? []) {
      const candidate = currentRank + 1;
      if (candidate > (rankMap.get(next) ?? 0)) {
        rankMap.set(next, candidate);
      }
      const nextIn = (dagInDegree.get(next) ?? 1) - 1;
      dagInDegree.set(next, nextIn);
      if (nextIn === 0) {
        queue.push(next);
      }
    }
  }

  return rankMap;
}

function fmt(n: number): string {
  return Number(n.toFixed(1)).toString();
}

/**
 * Build a smooth SVG path through orthogonal/polygonal waypoints using quadratic rounded corners.
 */
function buildRoundedPolylinePath(points: FlowLayoutPoint[], maxRadius = 16): string {
  if (points.length === 0) return '';
  if (points.length === 1) return `M ${fmt(points[0].x)} ${fmt(points[0].y)}`;
  if (points.length === 2) {
    return `M ${fmt(points[0].x)} ${fmt(points[0].y)} L ${fmt(points[1].x)} ${fmt(points[1].y)}`;
  }

  const cmds: string[] = [`M ${fmt(points[0].x)} ${fmt(points[0].y)}`];
  for (let i = 1; i < points.length - 1; i += 1) {
    const prev = points[i - 1];
    const curr = points[i];
    const next = points[i + 1];

    const v1x = prev.x - curr.x;
    const v1y = prev.y - curr.y;
    const v2x = next.x - curr.x;
    const v2y = next.y - curr.y;

    const len1 = Math.hypot(v1x, v1y);
    const len2 = Math.hypot(v2x, v2y);
    if (len1 < 0.5 || len2 < 0.5) {
      cmds.push(`L ${fmt(curr.x)} ${fmt(curr.y)}`);
      continue;
    }

    const r = Math.min(maxRadius, len1 / 2, len2 / 2);
    const p1x = curr.x + (v1x / len1) * r;
    const p1y = curr.y + (v1y / len1) * r;
    const p2x = curr.x + (v2x / len2) * r;
    const p2y = curr.y + (v2y / len2) * r;

    cmds.push(`L ${fmt(p1x)} ${fmt(p1y)}`);
    cmds.push(`Q ${fmt(curr.x)} ${fmt(curr.y)} ${fmt(p2x)} ${fmt(p2y)}`);
  }

  const last = points[points.length - 1];
  cmds.push(`L ${fmt(last.x)} ${fmt(last.y)}`);
  return cmds.join(' ');
}

function segmentIntersectsRect(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  rect: { x: number; y: number; width: number; height: number },
  pad = 4,
): boolean {
  const minX = rect.x - pad;
  const maxX = rect.x + rect.width + pad;
  const minY = rect.y - pad;
  const maxY = rect.y + rect.height + pad;

  const dx = x2 - x1;
  const dy = y2 - y1;
  let t0 = 0;
  let t1 = 1;

  const checks: Array<[number, number]> = [
    [-dx, x1 - minX],
    [dx, maxX - x1],
    [-dy, y1 - minY],
    [dy, maxY - y1],
  ];

  for (const [p, q] of checks) {
    if (Math.abs(p) < 1e-9) {
      if (q < 0) return false;
    } else {
      const r = q / p;
      if (p < 0) {
        if (r > t1) return false;
        if (r > t0) t0 = r;
      } else {
        if (r < t0) return false;
        if (r < t1) t1 = r;
      }
    }
  }
  return t0 <= t1;
}

/**
 * Pure deterministic layout for SchemaCard `flow` blocks.
 * Guarantees:
 * - Zero overlapping node boxes in both LR and TB orientations
 * - Back-edges (rank[to] <= rank[from]) route along outer corridors with smooth rounded arcs,
 *   never cutting across intermediate node boxes
 * - Forward skip edges blocked by intermediate nodes route along the opposite outer corridor
 * - Self-loops render cleanly on the node edge without clipping
 */
export function computeFlowLayout(
  input: NormalizedFlow | Partial<FlowBlock> | unknown,
): FlowLayoutResult {
  const normalized: NormalizedFlow =
    input &&
    typeof input === 'object' &&
    'nodes' in input &&
    'edges' in input &&
    'direction' in input &&
    Array.isArray((input as NormalizedFlow).nodes) &&
    Array.isArray((input as NormalizedFlow).edges) &&
    ((input as NormalizedFlow).direction === 'LR' || (input as NormalizedFlow).direction === 'TB') &&
    (input as NormalizedFlow).nodes.every(
      (n) => typeof n.hasExplicitTone === 'boolean',
    )
      ? (input as NormalizedFlow)
      : normalizeFlowBlock(input);

  const { direction, nodes, edges } = normalized;

  if (nodes.length === 0) {
    return {
      direction,
      width: 0,
      height: 0,
      nodes: [],
      edges: [],
      nodeBounds: { minX: 0, minY: 0, maxX: 0, maxY: 0 },
    };
  }

  const orderMap = new Map<string, number>();
  nodes.forEach((node, idx) => orderMap.set(node.id, idx));

  const rankMap = assignRanks(nodes, edges);

  // Group nodes by rank
  let maxRank = 0;
  for (const r of rankMap.values()) {
    if (r > maxRank) maxRank = r;
  }
  const rankGroups: NormalizedFlowNode[][] = Array.from({ length: maxRank + 1 }, () => []);
  for (const node of nodes) {
    rankGroups[rankMap.get(node.id) ?? 0].push(node);
  }

  // Incoming forward predecessors for barycenter lane ordering
  const forwardPreds = new Map<string, string[]>();
  for (const node of nodes) {
    forwardPreds.set(node.id, []);
  }
  for (const edge of edges) {
    const rFrom = rankMap.get(edge.from) ?? 0;
    const rTo = rankMap.get(edge.to) ?? 0;
    if (rTo > rFrom) {
      forwardPreds.get(edge.to)?.push(edge.from);
    }
  }

  const laneIndexMap = new Map<string, number>();
  for (let r = 0; r <= maxRank; r += 1) {
    const group = rankGroups[r];
    if (r > 0 && group.length > 1) {
      group.sort((a, b) => {
        const predsA = forwardPreds.get(a.id) ?? [];
        const predsB = forwardPreds.get(b.id) ?? [];
        const baryA =
          predsA.length > 0
            ? predsA.reduce((sum, id) => sum + (laneIndexMap.get(id) ?? 0), 0) / predsA.length
            : Number.POSITIVE_INFINITY;
        const baryB =
          predsB.length > 0
            ? predsB.reduce((sum, id) => sum + (laneIndexMap.get(id) ?? 0), 0) / predsB.length
            : Number.POSITIVE_INFINITY;
        if (baryA !== baryB) return baryA - baryB;
        return (orderMap.get(a.id) ?? 0) - (orderMap.get(b.id) ?? 0);
      });
    }
    group.forEach((node, lane) => laneIndexMap.set(node.id, lane));
  }

  // Measure every node
  const measured = new Map<
    string,
    { width: number; height: number; labelLines: string[]; sublabelLines: string[] }
  >();
  for (const node of nodes) {
    measured.set(node.id, measureNodeBox(node, direction));
  }

  // Equalize column widths in LR or row heights in TB for crisp grid alignment
  const rankPrimaryExtent: number[] = [];
  const rankCrossExtent: number[] = [];

  for (let r = 0; r <= maxRank; r += 1) {
    const group = rankGroups[r];
    if (direction === 'LR') {
      const colW = group.reduce((m, n) => Math.max(m, measured.get(n.id)!.width), LR_NODE_MIN_WIDTH);
      rankPrimaryExtent.push(colW);
      const totalH =
        group.reduce((sum, n) => sum + measured.get(n.id)!.height, 0) +
        Math.max(0, group.length - 1) * LR_LANE_GAP;
      rankCrossExtent.push(totalH);
    } else {
      const rowH = group.reduce((m, n) => Math.max(m, measured.get(n.id)!.height), 42);
      rankPrimaryExtent.push(rowH);
      const totalW =
        group.reduce((sum, n) => sum + measured.get(n.id)!.width, 0) +
        Math.max(0, group.length - 1) * TB_LANE_GAP;
      rankCrossExtent.push(totalW);
    }
  }

  const maxCrossExtent = Math.max(...rankCrossExtent, 0);

  // Compute adaptive per-rank gaps in LR so forward edge labels never crowd adjacent node boxes
  const rankGapAfter: number[] = Array.from(
    { length: maxRank + 1 },
    () => (direction === 'LR' ? LR_RANK_GAP : TB_RANK_GAP),
  );
  if (direction === 'LR') {
    for (const edge of edges) {
      if (!edge.label) continue;
      const rFrom = rankMap.get(edge.from) ?? 0;
      const rTo = rankMap.get(edge.to) ?? 0;
      if (rTo === rFrom + 1) {
        const labelW = Math.round(estimateFlowTextWidth(edge.label, EDGE_LABEL_FONT_SIZE) + EDGE_LABEL_PAD_X);
        const needed = Math.min(116, Math.max(LR_RANK_GAP, labelW + 22));
        if (needed > rankGapAfter[rFrom]) {
          rankGapAfter[rFrom] = needed;
        }
      }
    }
  }

  // Place nodes
  const layoutNodes: FlowLayoutNode[] = [];
  const nodeMap = new Map<string, FlowLayoutNode>();
  let primaryCursor = 0;

  for (let r = 0; r <= maxRank; r += 1) {
    const group = rankGroups[r];
    const crossStart = (maxCrossExtent - rankCrossExtent[r]) / 2;
    let crossCursor = crossStart;

    for (let lane = 0; lane < group.length; lane += 1) {
      const node = group[lane];
      const box = measured.get(node.id)!;
      const width = direction === 'LR' ? rankPrimaryExtent[r] : box.width;
      const height = direction === 'TB' ? rankPrimaryExtent[r] : box.height;
      const x = direction === 'LR' ? primaryCursor : crossCursor;
      const y = direction === 'LR' ? crossCursor : primaryCursor;

      const placed: FlowLayoutNode = {
        id: node.id,
        label: node.label,
        sublabel: node.sublabel,
        tone: node.tone,
        hasExplicitTone: node.hasExplicitTone,
        targetTab: node.targetTab,
        rank: r,
        lane,
        x,
        y,
        width,
        height,
        cx: x + width / 2,
        cy: y + height / 2,
        labelLines: box.labelLines,
        sublabelLines: box.sublabelLines,
      };
      layoutNodes.push(placed);
      nodeMap.set(placed.id, placed);

      crossCursor += (direction === 'LR' ? height + LR_LANE_GAP : width + TB_LANE_GAP);
    }

    primaryCursor += rankPrimaryExtent[r] + rankGapAfter[r];
  }

  const rawBounds = {
    minX: Math.min(...layoutNodes.map((n) => n.x)),
    minY: Math.min(...layoutNodes.map((n) => n.y)),
    maxX: Math.max(...layoutNodes.map((n) => n.x + n.width)),
    maxY: Math.max(...layoutNodes.map((n) => n.y + n.height)),
  };

  // Helpers to detect whether another node sits between a node and an outer corridor
  const hasNodeBelowInRank = (target: FlowLayoutNode) =>
    layoutNodes.some((n) => n.id !== target.id && n.rank === target.rank && n.y > target.y);
  const hasNodeAboveInRank = (target: FlowLayoutNode) =>
    layoutNodes.some((n) => n.id !== target.id && n.rank === target.rank && n.y < target.y);
  const hasNodeRightInRank = (target: FlowLayoutNode) =>
    layoutNodes.some((n) => n.id !== target.id && n.rank === target.rank && n.x > target.x);
  const hasNodeLeftInRank = (target: FlowLayoutNode) =>
    layoutNodes.some((n) => n.id !== target.id && n.rank === target.rank && n.x < target.x);

  // Separate edges into self, back, forward-skip, forward
  const selfEdges: NormalizedFlowEdge[] = [];
  const backEdges: NormalizedFlowEdge[] = [];
  const forwardSkipEdges: NormalizedFlowEdge[] = [];
  const forwardDirectEdges: NormalizedFlowEdge[] = [];

  for (const edge of edges) {
    const fromNode = nodeMap.get(edge.from);
    const toNode = nodeMap.get(edge.to);
    if (!fromNode || !toNode) continue;

    if (edge.from === edge.to) {
      selfEdges.push(edge);
    } else if (toNode.rank <= fromNode.rank) {
      backEdges.push(edge);
    } else if (toNode.rank - fromNode.rank > 1) {
      const startX = direction === 'LR' ? fromNode.x + fromNode.width : fromNode.cx;
      const startY = direction === 'LR' ? fromNode.cy : fromNode.y + fromNode.height;
      const endX = direction === 'LR' ? toNode.x : toNode.cx;
      const endY = direction === 'LR' ? toNode.cy : toNode.y;
      const blocked = layoutNodes.some(
        (other) =>
          other.id !== fromNode.id &&
          other.id !== toNode.id &&
          segmentIntersectsRect(startX, startY, endX, endY, other, 6),
      );
      if (blocked) {
        forwardSkipEdges.push(edge);
      } else {
        forwardDirectEdges.push(edge);
      }
    } else {
      forwardDirectEdges.push(edge);
    }
  }

  // Sort back-edges by rank span ascending so shorter loops hug inner rails & longer loops wrap outside
  backEdges.sort((a, b) => {
    const spanA = (nodeMap.get(a.from)!.rank - nodeMap.get(a.to)!.rank);
    const spanB = (nodeMap.get(b.from)!.rank - nodeMap.get(b.to)!.rank);
    return spanA - spanB;
  });

  forwardSkipEdges.sort((a, b) => {
    const spanA = (nodeMap.get(a.to)!.rank - nodeMap.get(a.from)!.rank);
    const spanB = (nodeMap.get(b.to)!.rank - nodeMap.get(b.from)!.rank);
    return spanA - spanB;
  });

  const layoutEdges: FlowLayoutEdge[] = [];
  const selfCountByNode = new Map<string, number>();
  let minSelfTopY = rawBounds.minY;
  let maxSelfRightX = rawBounds.maxX;

  // 1. Self-loops
  for (const edge of selfEdges) {
    const node = nodeMap.get(edge.from)!;
    const selfIdx = selfCountByNode.get(node.id) ?? 0;
    selfCountByNode.set(node.id, selfIdx + 1);
    const labelWidth = edge.label
      ? Math.round(estimateFlowTextWidth(edge.label, EDGE_LABEL_FONT_SIZE) + EDGE_LABEL_PAD_X)
      : undefined;

    if (direction === 'LR') {
      const x1 = node.cx - 14;
      const x2 = node.cx + 14;
      const y0 = node.y;
      const peakY = node.y - SELF_LOOP_DEPTH - selfIdx * SELF_LOOP_STEP;
      minSelfTopY = Math.min(minSelfTopY, peakY - (edge.label ? 16 : 4));
      const path = `M ${fmt(x1)} ${fmt(y0)} C ${fmt(x1 - 4)} ${fmt(peakY)}, ${fmt(x2 + 4)} ${fmt(peakY)}, ${fmt(x2)} ${fmt(y0 - 2)}`;
      layoutEdges.push({
        ...edge,
        kind: 'self',
        path,
        points: [
          { x: x1, y: y0 },
          { x: node.cx, y: peakY },
          { x: x2, y: y0 - 2 },
        ],
        labelPos: edge.label ? { x: node.cx, y: peakY - 4 } : undefined,
        labelWidth,
      });
    } else {
      const y1 = node.cy - 12;
      const y2 = node.cy + 12;
      const x0 = node.x + node.width;
      const peakX = x0 + SELF_LOOP_DEPTH + 6 + selfIdx * SELF_LOOP_STEP;
      maxSelfRightX = Math.max(maxSelfRightX, peakX + (labelWidth ? labelWidth / 2 + 8 : 6));
      const path = `M ${fmt(x0)} ${fmt(y1)} C ${fmt(peakX)} ${fmt(y1 - 4)}, ${fmt(peakX)} ${fmt(y2 + 4)}, ${fmt(x0 + 2)} ${fmt(y2)}`;
      layoutEdges.push({
        ...edge,
        kind: 'self',
        path,
        points: [
          { x: x0, y: y1 },
          { x: peakX, y: node.cy },
          { x: x0 + 2, y: y2 },
        ],
        labelPos: edge.label ? { x: peakX + (labelWidth ? labelWidth / 2 : 0) + 4, y: node.cy } : undefined,
        labelWidth,
      });
    }
  }

  // 2. Direct forward edges
  const parallelForwardCount = new Map<string, number>();
  const parallelForwardSeen = new Map<string, number>();
  for (const edge of forwardDirectEdges) {
    const key = `${edge.from}->${edge.to}`;
    parallelForwardCount.set(key, (parallelForwardCount.get(key) ?? 0) + 1);
  }

  for (const edge of forwardDirectEdges) {
    const fromNode = nodeMap.get(edge.from)!;
    const toNode = nodeMap.get(edge.to)!;
    const key = `${edge.from}->${edge.to}`;
    const total = parallelForwardCount.get(key) ?? 1;
    const idx = parallelForwardSeen.get(key) ?? 0;
    parallelForwardSeen.set(key, idx + 1);
    const spread = total > 1 ? (idx - (total - 1) / 2) * 14 : 0;
    const labelWidth = edge.label
      ? Math.round(estimateFlowTextWidth(edge.label, EDGE_LABEL_FONT_SIZE) + EDGE_LABEL_PAD_X)
      : undefined;

    if (direction === 'LR') {
      const x1 = fromNode.x + fromNode.width;
      const y1 = fromNode.cy + spread;
      const x2 = toNode.x - 2;
      const y2 = toNode.cy + spread;
      const dx = Math.max(12, x2 - x1);
      const path =
        Math.abs(y1 - y2) < 1
          ? `M ${fmt(x1)} ${fmt(y1)} L ${fmt(x2)} ${fmt(y2)}`
          : `M ${fmt(x1)} ${fmt(y1)} C ${fmt(x1 + dx * 0.48)} ${fmt(y1)}, ${fmt(x2 - dx * 0.48)} ${fmt(y2)}, ${fmt(x2)} ${fmt(y2)}`;
      layoutEdges.push({
        ...edge,
        kind: 'forward',
        path,
        points: [
          { x: x1, y: y1 },
          { x: x2, y: y2 },
        ],
        labelPos: edge.label
          ? {
              x: (x1 + x2) / 2,
              y: (y1 + y2) / 2 - (Math.abs(y1 - y2) < 1 ? 11 : 2),
            }
          : undefined,
        labelWidth,
      });
    } else {
      const x1 = fromNode.cx + spread;
      const y1 = fromNode.y + fromNode.height;
      const x2 = toNode.cx + spread;
      const y2 = toNode.y - 2;
      const dy = Math.max(12, y2 - y1);
      const path =
        Math.abs(x1 - x2) < 1
          ? `M ${fmt(x1)} ${fmt(y1)} L ${fmt(x2)} ${fmt(y2)}`
          : `M ${fmt(x1)} ${fmt(y1)} C ${fmt(x1)} ${fmt(y1 + dy * 0.48)}, ${fmt(x2)} ${fmt(y2 - dy * 0.48)}, ${fmt(x2)} ${fmt(y2)}`;
      layoutEdges.push({
        ...edge,
        kind: 'forward',
        path,
        points: [
          { x: x1, y: y1 },
          { x: x2, y: y2 },
        ],
        labelPos: edge.label
          ? {
              x: (x1 + x2) / 2,
              y: (y1 + y2) / 2,
            }
          : undefined,
        labelWidth,
      });
    }
  }

  // 3. Forward skip edges (routed along top corridor in LR or left corridor in TB)
  forwardSkipEdges.forEach((edge, trackIdx) => {
    const fromNode = nodeMap.get(edge.from)!;
    const toNode = nodeMap.get(edge.to)!;
    const labelWidth = edge.label
      ? Math.round(estimateFlowTextWidth(edge.label, EDGE_LABEL_FONT_SIZE) + EDGE_LABEL_PAD_X)
      : undefined;

    if (direction === 'LR') {
      const railY = minSelfTopY - SKIP_EDGE_CLEARANCE - trackIdx * SKIP_EDGE_STEP;
      const pts: FlowLayoutPoint[] = [];
      let railStartX: number;
      if (hasNodeAboveInRank(fromNode)) {
        railStartX = fromNode.x + fromNode.width + GUTTER_OFFSET;
        pts.push(
          { x: fromNode.x + fromNode.width, y: fromNode.cy },
          { x: railStartX, y: fromNode.cy },
          { x: railStartX, y: railY },
        );
      } else {
        railStartX = fromNode.cx;
        pts.push({ x: railStartX, y: fromNode.y }, { x: railStartX, y: railY });
      }

      let railEndX: number;
      if (hasNodeAboveInRank(toNode)) {
        railEndX = toNode.x - GUTTER_OFFSET;
        pts.push(
          { x: railEndX, y: railY },
          { x: railEndX, y: toNode.cy },
          { x: toNode.x - 2, y: toNode.cy },
        );
      } else {
        railEndX = toNode.cx;
        pts.push({ x: railEndX, y: railY }, { x: railEndX, y: toNode.y - 2 });
      }

      layoutEdges.push({
        ...edge,
        kind: 'forward-skip',
        path: buildRoundedPolylinePath(pts, 16),
        points: pts,
        labelPos: edge.label ? { x: (railStartX + railEndX) / 2, y: railY } : undefined,
        labelWidth,
        outerTrack: trackIdx,
      });
    } else {
      const railX = rawBounds.minX - SKIP_EDGE_CLEARANCE - trackIdx * SKIP_EDGE_STEP;
      const pts: FlowLayoutPoint[] = [];
      let railStartY: number;
      if (hasNodeLeftInRank(fromNode)) {
        railStartY = fromNode.y + fromNode.height + GUTTER_OFFSET;
        pts.push(
          { x: fromNode.cx, y: fromNode.y + fromNode.height },
          { x: fromNode.cx, y: railStartY },
          { x: railX, y: railStartY },
        );
      } else {
        railStartY = fromNode.cy;
        pts.push({ x: fromNode.x, y: railStartY }, { x: railX, y: railStartY });
      }

      let railEndY: number;
      if (hasNodeLeftInRank(toNode)) {
        railEndY = toNode.y - GUTTER_OFFSET;
        pts.push(
          { x: railX, y: railEndY },
          { x: toNode.cx, y: railEndY },
          { x: toNode.cx, y: toNode.y - 2 },
        );
      } else {
        railEndY = toNode.cy;
        pts.push({ x: railX, y: railEndY }, { x: toNode.x - 2, y: railEndY });
      }

      layoutEdges.push({
        ...edge,
        kind: 'forward-skip',
        path: buildRoundedPolylinePath(pts, 16),
        points: pts,
        labelPos: edge.label ? { x: railX, y: (railStartY + railEndY) / 2 } : undefined,
        labelWidth,
        outerTrack: trackIdx,
      });
    }
  });

  // 4. Back-edges (strictly routed along outer corridor: bottom in LR, right in TB)
  const backExitUsed = new Map<string, number>();
  const backEnterUsed = new Map<string, number>();
  const maxTbBackLabelW =
    direction === 'TB'
      ? backEdges.reduce((maxW, edge) => {
          if (!edge.label) return maxW;
          const w = Math.round(estimateFlowTextWidth(edge.label, EDGE_LABEL_FONT_SIZE) + EDGE_LABEL_PAD_X);
          return Math.max(maxW, w);
        }, 0)
      : 0;
  const tbBackClearance = Math.max(
    BACK_EDGE_CLEARANCE,
    Math.min(72, Math.ceil(maxTbBackLabelW / 2) + 18),
  );
  const tbBackStep = Math.max(BACK_EDGE_STEP, Math.min(84, maxTbBackLabelW + 14));

  backEdges.forEach((edge, trackIdx) => {
    const fromNode = nodeMap.get(edge.from)!;
    const toNode = nodeMap.get(edge.to)!;
    const exitIdx = backExitUsed.get(fromNode.id) ?? 0;
    backExitUsed.set(fromNode.id, exitIdx + 1);
    const enterIdx = backEnterUsed.get(toNode.id) ?? 0;
    backEnterUsed.set(toNode.id, enterIdx + 1);
    const exitShift = exitIdx === 0 ? 0 : (exitIdx % 2 === 1 ? 10 : -10) * Math.ceil(exitIdx / 2);
    const enterShift =
      enterIdx === 0 ? 0 : (enterIdx % 2 === 1 ? -10 : 10) * Math.ceil(enterIdx / 2);
    const labelWidth = edge.label
      ? Math.round(estimateFlowTextWidth(edge.label, EDGE_LABEL_FONT_SIZE) + EDGE_LABEL_PAD_X)
      : undefined;

    if (direction === 'LR') {
      const railY = rawBounds.maxY + BACK_EDGE_CLEARANCE + trackIdx * BACK_EDGE_STEP;
      const pts: FlowLayoutPoint[] = [];

      if (fromNode.rank === toNode.rank) {
        // Same-rank vertical edge: route cleanly through right gutter
        const gutterX = fromNode.x + fromNode.width + GUTTER_OFFSET + trackIdx * 14;
        pts.push(
          { x: fromNode.x + fromNode.width, y: fromNode.cy },
          { x: gutterX, y: fromNode.cy },
          { x: gutterX, y: toNode.cy },
          { x: toNode.x + toNode.width + 2, y: toNode.cy },
        );
        layoutEdges.push({
          ...edge,
          kind: 'back',
          path: buildRoundedPolylinePath(pts, 12),
          points: pts,
          labelPos: edge.label
            ? { x: gutterX + (labelWidth ? labelWidth / 2 : 0) + 4, y: (fromNode.cy + toNode.cy) / 2 }
            : undefined,
          labelWidth,
          outerTrack: trackIdx,
        });
        return;
      }

      let railStartX: number;
      if (hasNodeBelowInRank(fromNode)) {
        railStartX = fromNode.x + fromNode.width + GUTTER_OFFSET;
        pts.push(
          { x: fromNode.x + fromNode.width, y: fromNode.cy },
          { x: railStartX, y: fromNode.cy },
          { x: railStartX, y: railY },
        );
      } else {
        railStartX = Math.max(
          fromNode.x + 16,
          Math.min(fromNode.x + fromNode.width - 16, fromNode.cx + exitShift),
        );
        pts.push(
          { x: railStartX, y: fromNode.y + fromNode.height },
          { x: railStartX, y: railY },
        );
      }

      let railEndX: number;
      if (hasNodeBelowInRank(toNode)) {
        railEndX = toNode.x - GUTTER_OFFSET;
        pts.push(
          { x: railEndX, y: railY },
          { x: railEndX, y: toNode.cy },
          { x: toNode.x - 2, y: toNode.cy },
        );
      } else {
        railEndX = Math.max(
          toNode.x + 16,
          Math.min(toNode.x + toNode.width - 16, toNode.cx + enterShift),
        );
        pts.push(
          { x: railEndX, y: railY },
          { x: railEndX, y: toNode.y + toNode.height + 2 },
        );
      }

      layoutEdges.push({
        ...edge,
        kind: 'back',
        path: buildRoundedPolylinePath(pts, 18),
        points: pts,
        labelPos: edge.label ? { x: (railStartX + railEndX) / 2, y: railY } : undefined,
        labelWidth,
        outerTrack: trackIdx,
      });
    } else {
      const railX = maxSelfRightX + tbBackClearance + trackIdx * tbBackStep;
      const pts: FlowLayoutPoint[] = [];

      if (fromNode.rank === toNode.rank) {
        const gutterY = fromNode.y + fromNode.height + GUTTER_OFFSET + trackIdx * 14;
        pts.push(
          { x: fromNode.cx, y: fromNode.y + fromNode.height },
          { x: fromNode.cx, y: gutterY },
          { x: toNode.cx, y: gutterY },
          { x: toNode.cx, y: toNode.y + toNode.height + 2 },
        );
        layoutEdges.push({
          ...edge,
          kind: 'back',
          path: buildRoundedPolylinePath(pts, 12),
          points: pts,
          labelPos: edge.label ? { x: (fromNode.cx + toNode.cx) / 2, y: gutterY } : undefined,
          labelWidth,
          outerTrack: trackIdx,
        });
        return;
      }

      let railStartY: number;
      if (hasNodeRightInRank(fromNode)) {
        railStartY = fromNode.y + fromNode.height + GUTTER_OFFSET;
        pts.push(
          { x: fromNode.cx, y: fromNode.y + fromNode.height },
          { x: fromNode.cx, y: railStartY },
          { x: railX, y: railStartY },
        );
      } else {
        railStartY = Math.max(
          fromNode.y + 12,
          Math.min(fromNode.y + fromNode.height - 12, fromNode.cy + exitShift),
        );
        pts.push(
          { x: fromNode.x + fromNode.width, y: railStartY },
          { x: railX, y: railStartY },
        );
      }

      let railEndY: number;
      if (hasNodeRightInRank(toNode)) {
        railEndY = toNode.y - GUTTER_OFFSET;
        pts.push(
          { x: railX, y: railEndY },
          { x: toNode.cx, y: railEndY },
          { x: toNode.cx, y: toNode.y - 2 },
        );
      } else {
        railEndY = Math.max(
          toNode.y + 12,
          Math.min(toNode.y + toNode.height - 12, toNode.cy + enterShift),
        );
        pts.push(
          { x: railX, y: railEndY },
          { x: toNode.x + toNode.width + 2, y: railEndY },
        );
      }

      layoutEdges.push({
        ...edge,
        kind: 'back',
        path: buildRoundedPolylinePath(pts, 18),
        points: pts,
        labelPos: edge.label ? { x: railX, y: (railStartY + railEndY) / 2 } : undefined,
        labelWidth,
        outerTrack: trackIdx,
      });
    }
  });

  // Compute true bounding box covering all nodes, edges, and labels, then normalize to (0, 0) + CANVAS_PAD
  let minX = rawBounds.minX;
  let minY = rawBounds.minY;
  let maxX = rawBounds.maxX;
  let maxY = rawBounds.maxY;

  for (const edge of layoutEdges) {
    for (const pt of edge.points) {
      if (pt.x < minX) minX = pt.x;
      if (pt.y < minY) minY = pt.y;
      if (pt.x > maxX) maxX = pt.x;
      if (pt.y > maxY) maxY = pt.y;
    }
    if (edge.labelPos) {
      const halfW = (edge.labelWidth ?? 40) / 2 + 4;
      minX = Math.min(minX, edge.labelPos.x - halfW);
      maxX = Math.max(maxX, edge.labelPos.x + halfW);
      minY = Math.min(minY, edge.labelPos.y - EDGE_LABEL_HALF_H - 2);
      maxY = Math.max(maxY, edge.labelPos.y + EDGE_LABEL_HALF_H + 2);
    }
  }

  const offsetX = CANVAS_PAD - minX;
  const offsetY = CANVAS_PAD - minY;

  const shiftedNodes: FlowLayoutNode[] = layoutNodes.map((n) => ({
    ...n,
    x: Math.round((n.x + offsetX) * 10) / 10,
    y: Math.round((n.y + offsetY) * 10) / 10,
    cx: Math.round((n.cx + offsetX) * 10) / 10,
    cy: Math.round((n.cy + offsetY) * 10) / 10,
  }));

  const shiftedEdges: FlowLayoutEdge[] = layoutEdges.map((edge) => {
    const shiftedPts = edge.points.map((pt) => ({
      x: Math.round((pt.x + offsetX) * 10) / 10,
      y: Math.round((pt.y + offsetY) * 10) / 10,
    }));
    const shiftedLabel = edge.labelPos
      ? {
          x: Math.round((edge.labelPos.x + offsetX) * 10) / 10,
          y: Math.round((edge.labelPos.y + offsetY) * 10) / 10,
        }
      : undefined;

    // Shift SVG path coordinates cleanly using the translated node / point coordinates
    const translatedPath = shiftSvgPath(edge.path, offsetX, offsetY);

    return {
      ...edge,
      path: translatedPath,
      points: shiftedPts,
      labelPos: shiftedLabel,
    };
  });

  const finalWidth = Math.ceil(maxX - minX + CANVAS_PAD * 2);
  const finalHeight = Math.ceil(maxY - minY + CANVAS_PAD * 2);

  return {
    direction,
    width: finalWidth,
    height: finalHeight,
    nodes: shiftedNodes,
    edges: shiftedEdges,
    nodeBounds: {
      minX: Math.round((rawBounds.minX + offsetX) * 10) / 10,
      minY: Math.round((rawBounds.minY + offsetY) * 10) / 10,
      maxX: Math.round((rawBounds.maxX + offsetX) * 10) / 10,
      maxY: Math.round((rawBounds.maxY + offsetY) * 10) / 10,
    },
  };
}

/**
 * Translate absolute SVG path commands (M, L, Q, C) by `(dx, dy)`.
 */
function shiftSvgPath(path: string, dx: number, dy: number): string {
  const tokens = path.trim().split(/[\s,]+/);
  const out: string[] = [];
  let i = 0;
  while (i < tokens.length) {
    const tok = tokens[i];
    if (tok === 'M' || tok === 'L') {
      const x = Number(tokens[i + 1]) + dx;
      const y = Number(tokens[i + 2]) + dy;
      out.push(`${tok} ${fmt(x)} ${fmt(y)}`);
      i += 3;
    } else if (tok === 'Q') {
      const cx = Number(tokens[i + 1]) + dx;
      const cy = Number(tokens[i + 2]) + dy;
      const x = Number(tokens[i + 3]) + dx;
      const y = Number(tokens[i + 4]) + dy;
      out.push(`Q ${fmt(cx)} ${fmt(cy)} ${fmt(x)} ${fmt(y)}`);
      i += 5;
    } else if (tok === 'C') {
      const c1x = Number(tokens[i + 1]) + dx;
      const c1y = Number(tokens[i + 2]) + dy;
      const c2x = Number(tokens[i + 3]) + dx;
      const c2y = Number(tokens[i + 4]) + dy;
      const x = Number(tokens[i + 5]) + dx;
      const y = Number(tokens[i + 6]) + dy;
      out.push(`C ${fmt(c1x)} ${fmt(c1y)}, ${fmt(c2x)} ${fmt(c2y)}, ${fmt(x)} ${fmt(y)}`);
      i += 7;
    } else {
      out.push(tok);
      i += 1;
    }
  }
  return out.join(' ');
}
