import rough from 'roughjs';
import type { Options as RoughOptions } from 'roughjs/bin/core';
import type {
  RichFlowBlock,
  RichFlowDirection,
  RichFlowEdge,
  RichFlowGroup,
  RichFlowNode,
  RichFlowNodeShape,
  RichFlowNodeState,
  RichSketchColor,
  RichSketchStyle,
  RichTone,
} from '@contracts';
import { unescapeDoubleEscapedNewlines } from '../richTextUtils';
import { hashSketchSeed, roundedRectSvgPath } from './sketchLayout';

export type FlowEdgeRouteKind = 'forward' | 'forward-skip' | 'back' | 'self';

export interface FlowLayoutPoint {
  x: number;
  y: number;
}

export type FlowLayoutGroup = Omit<RichFlowGroup, 'color' | 'label'> & {
  label?: string;
  color: RichSketchColor;
  x: number;
  y: number;
  width: number;
  height: number;
  labelLines: string[];
};

export type FlowLayoutNode = Omit<
  RichFlowNode,
  'sublabel' | 'shape' | 'color' | 'state' | 'tone' | 'group' | 'targetTab'
> & {
  sublabel?: string;
  shape: RichFlowNodeShape;
  color: RichSketchColor;
  hasExplicitColor: boolean;
  state?: RichFlowNodeState;
  tone: RichTone;
  hasExplicitTone: boolean;
  group?: string;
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
};

export type FlowLayoutEdge = Omit<
  RichFlowEdge,
  'id' | 'label' | 'dashed' | 'tone' | 'color'
> & {
  id: string;
  label?: string;
  dashed: boolean;
  tone?: RichTone;
  color?: RichSketchColor;
  kind: FlowEdgeRouteKind;
  path: string;
  points: FlowLayoutPoint[];
  labelPos?: FlowLayoutPoint;
  labelWidth?: number;
  outerTrack?: number;
};

export type FlowLayoutResult = Omit<
  RichFlowBlock,
  'faded' | 'id' | 'direction' | 'style' | 'label' | 'groups' | 'nodes' | 'edges'
> & {
  direction: RichFlowDirection;
  style?: RichSketchStyle;
  label?: string;
  width: number;
  height: number;
  groups: FlowLayoutGroup[];
  nodes: FlowLayoutNode[];
  edges: FlowLayoutEdge[];
  nodeBounds: {
    minX: number;
    minY: number;
    maxX: number;
    maxY: number;
  };
};

interface ResolvedFlowGroup {
  id: string;
  label?: string;
  color: RichSketchColor;
}

interface ResolvedFlowNode {
  id: string;
  label: string;
  sublabel?: string;
  shape: RichFlowNodeShape;
  color: RichSketchColor;
  hasExplicitColor: boolean;
  state?: RichFlowNodeState;
  tone: RichTone;
  hasExplicitTone: boolean;
  group?: string;
  targetTab?: string;
}

interface ResolvedFlowEdge {
  id: string;
  from: string;
  to: string;
  label?: string;
  dashed: boolean;
  tone?: RichTone;
  color?: RichSketchColor;
}

export interface RenderedFlowGroup {
  group: FlowLayoutGroup;
  strokePaths: string[];
  fillPaths: string[];
}

export interface RenderedFlowNode {
  node: FlowLayoutNode;
  seed: number;
  fillPaths: string[];
  strokePaths: string[];
}

export interface RenderedFlowEdge {
  edge: FlowLayoutEdge;
  seed: number;
  strokePaths: string[];
}

export interface FlowRenderScene {
  style: RichSketchStyle;
  groups: RenderedFlowGroup[];
  nodes: RenderedFlowNode[];
  edges: RenderedFlowEdge[];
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

function wrapSingleFlowParagraph(
  clean: string,
  maxWidthPx: number,
  fontSize: number,
  maxLines: number,
): string[] {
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

/**
 * Wrap short node labels into up to `maxLines` readable lines without collapsing font size.
 * Preserves explicit newline breaks (including unescaped `\n`) as distinct paragraphs.
 */
export function wrapFlowText(
  text: string,
  maxWidthPx: number,
  fontSize: number,
  maxLines = 2,
): string[] {
  const normalized = text.replace(/\r\n?/g, '\n');
  const rawParagraphs = normalized
    .split('\n')
    .map((p) => p.trim())
    .filter((p) => p.length > 0);
  if (rawParagraphs.length === 0) return [];
  if (rawParagraphs.length === 1) {
    return wrapSingleFlowParagraph(rawParagraphs[0], maxWidthPx, fontSize, maxLines);
  }

  const effectiveMaxLines = Math.max(maxLines, Math.min(6, rawParagraphs.length * 2));
  const lines: string[] = [];
  for (let idx = 0; idx < rawParagraphs.length && lines.length < effectiveMaxLines; idx += 1) {
    const remainingBudget = effectiveMaxLines - lines.length;
    const perParaMax = Math.max(1, remainingBudget - (rawParagraphs.length - 1 - idx));
    lines.push(...wrapSingleFlowParagraph(rawParagraphs[idx], maxWidthPx, fontSize, perParaMax));
  }
  return lines;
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
  node: ResolvedFlowNode,
  direction: RichFlowDirection,
): {
  width: number;
  height: number;
  labelLines: string[];
  sublabelLines: string[];
} {
  const minW = direction === 'TB' ? TB_NODE_MIN_WIDTH : LR_NODE_MIN_WIDTH;
  const baseMaxW = direction === 'TB' ? TB_NODE_MAX_WIDTH : LR_NODE_MAX_WIDTH;
  const maxInnerW =
    node.shape === 'diamond'
      ? Math.max(84, Math.round((baseMaxW - NODE_PAD_X * 2) * 0.86))
      : baseMaxW - NODE_PAD_X * 2;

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

  const labelH = Math.max(1, labelLines.length) * LABEL_LINE_HEIGHT;
  const sublabelH =
    sublabelLines.length > 0
      ? LABEL_SUBLABEL_GAP + sublabelLines.length * SUBLABEL_LINE_HEIGHT
      : 0;

  if (node.shape === 'diamond') {
    const maxDiamondW = Math.max(baseMaxW + 44, 196);
    const width = Math.round(
      Math.min(maxDiamondW, Math.max(minW + 20, contentMaxW * 1.48 + 42)),
    );
    const minH = sublabelLines.length > 0 ? 84 : 70;
    const height = Math.round(
      Math.max(minH, (NODE_PAD_Y * 2 + labelH + sublabelH) * 1.52),
    );
    return { width, height, labelLines, sublabelLines };
  }

  if (node.shape === 'ellipse') {
    const maxEllipseW = baseMaxW + 24;
    const width = Math.round(
      Math.min(maxEllipseW, Math.max(minW + 10, contentMaxW + NODE_PAD_X * 2 + 24)),
    );
    const minH = sublabelLines.length > 0 ? 60 : 50;
    const height = Math.round(Math.max(minH, NODE_PAD_Y * 2 + labelH + sublabelH + 10));
    return { width, height, labelLines, sublabelLines };
  }

  const width = Math.round(Math.min(baseMaxW, Math.max(minW, contentMaxW + NODE_PAD_X * 2 + 4)));
  const minH = sublabelLines.length > 0 ? 52 : 42;
  const height = Math.round(Math.max(minH, NODE_PAD_Y * 2 + labelH + sublabelH));

  return { width, height, labelLines, sublabelLines };
}

export type FlowNodePortSide = 'left' | 'right' | 'top' | 'bottom';

/**
 * Resolve an anchor point along the geometric perimeter of a node (`rect`, `ellipse`, or `diamond`).
 * `offset` shifts laterally along the orthogonal axis; `pad` moves outward along the side normal
 * (e.g. `pad = 2` places an incoming arrowhead 2px outside the boundary).
 */
export function resolveFlowNodePort(
  node: Pick<FlowLayoutNode, 'x' | 'y' | 'width' | 'height' | 'cx' | 'cy' | 'shape'>,
  side: FlowNodePortSide,
  offset = 0,
  pad = 0,
): FlowLayoutPoint {
  const rx = Math.max(1, node.width / 2);
  const ry = Math.max(1, node.height / 2);

  if (side === 'left' || side === 'right') {
    const clampedDy = Math.max(-ry * 0.72, Math.min(ry * 0.72, offset));
    let dx = rx;
    if (node.shape === 'ellipse') {
      const ratio = clampedDy / ry;
      dx = rx * Math.sqrt(Math.max(0.06, 1 - ratio * ratio));
    } else if (node.shape === 'diamond') {
      const ratio = Math.min(0.78, Math.abs(clampedDy) / ry);
      dx = rx * (1 - ratio);
    }
    return {
      x: side === 'right' ? node.cx + dx + pad : node.cx - dx - pad,
      y: node.cy + clampedDy,
    };
  }

  const clampedDx = Math.max(-rx * 0.72, Math.min(rx * 0.72, offset));
  let dy = ry;
  if (node.shape === 'ellipse') {
    const ratio = clampedDx / rx;
    dy = ry * Math.sqrt(Math.max(0.06, 1 - ratio * ratio));
  } else if (node.shape === 'diamond') {
    const ratio = Math.min(0.78, Math.abs(clampedDx) / rx);
    dy = ry * (1 - ratio);
  }
  return {
    x: node.cx + clampedDx,
    y: side === 'bottom' ? node.cy + dy + pad : node.cy - dy - pad,
  };
}

/**
 * Identify cycle-closing edges via deterministic DFS preferring root nodes (in-degree 0)
 * and original input order, then assign longest-path ranks on the resulting DAG.
 */
function assignRanks(
  nodes: ResolvedFlowNode[],
  edges: ResolvedFlowEdge[],
): Map<string, number> {
  const orderMap = new Map<string, number>();
  const outgoing = new Map<string, ResolvedFlowEdge[]>();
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
function toneToSketchColor(tone: RichTone): RichSketchColor {
  switch (tone) {
    case 'success':
      return 'green';
    case 'warning':
      return 'orange';
    case 'danger':
      return 'red';
    case 'accent':
      return 'blue';
    case 'muted':
      return 'gray';
  }
}

function stateToToneAndColor(state: RichFlowNodeState): { tone: RichTone; color: RichSketchColor } {
  switch (state) {
    case 'done':
      return { tone: 'success', color: 'green' };
    case 'doing':
      return { tone: 'accent', color: 'blue' };
    case 'failed':
      return { tone: 'danger', color: 'red' };
    case 'dim':
      return { tone: 'muted', color: 'gray' };
    case 'todo':
    default:
      return { tone: 'muted', color: 'default' };
  }
}

function sketchColorToTone(color: RichSketchColor): RichTone | null {
  switch (color) {
    case 'green':
    case 'teal':
      return 'success';
    case 'orange':
    case 'yellow':
      return 'warning';
    case 'red':
    case 'pink':
      return 'danger';
    case 'blue':
    case 'violet':
      return 'accent';
    case 'gray':
      return 'muted';
    case 'default':
    default:
      return null;
  }
}

function trimOpt(raw: string | null | undefined): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function resolveFlowInputs(block: RichFlowBlock): {
  direction: RichFlowDirection;
  style?: RichSketchStyle;
  label?: string;
  groups: ResolvedFlowGroup[];
  nodes: ResolvedFlowNode[];
  edges: ResolvedFlowEdge[];
} {
  const label = trimOpt(block.label);
  const style: RichSketchStyle | undefined =
    block.style === 'hand' || block.style === 'clean' ? block.style : undefined;
  const direction: RichFlowDirection = block.direction === 'TB' ? 'TB' : 'LR';

  const seenGroupIds = new Set<string>();
  const groups: ResolvedFlowGroup[] = [];
  for (const entry of block.groups ?? []) {
    if (!entry || typeof entry.id !== 'string') continue;
    const gid = entry.id.trim();
    if (!gid || seenGroupIds.has(gid)) continue;
    seenGroupIds.add(gid);
    groups.push({
      id: gid,
      label: trimOpt(entry.label),
      color: entry.color ?? 'default',
    });
  }

  const seenNodeIds = new Set<string>();
  const nodes: ResolvedFlowNode[] = [];
  for (const entry of block.nodes ?? []) {
    if (!entry || typeof entry.id !== 'string' || typeof entry.label !== 'string') continue;
    const nid = entry.id.trim();
    const nodeLabel = trimOpt(unescapeDoubleEscapedNewlines(entry.label));
    if (!nid || !nodeLabel || seenNodeIds.has(nid)) continue;
    seenNodeIds.add(nid);

    const shape: RichFlowNodeShape = entry.shape ?? 'rect';
    const state = entry.state ?? undefined;
    const explicitColor = entry.color ?? undefined;
    const explicitTone = entry.tone ?? undefined;

    let tone: RichTone = 'muted';
    let hasExplicitTone = false;
    let color: RichSketchColor = 'default';

    if (explicitTone) {
      tone = explicitTone;
      hasExplicitTone = true;
      color = explicitColor ?? toneToSketchColor(tone);
    } else if (explicitColor) {
      color = explicitColor;
      const mappedTone = sketchColorToTone(color);
      if (mappedTone) {
        tone = mappedTone;
        hasExplicitTone = true;
      } else if (state) {
        const fromState = stateToToneAndColor(state);
        tone = fromState.tone;
        hasExplicitTone = state !== 'todo';
      }
    } else if (state) {
      const fromState = stateToToneAndColor(state);
      tone = fromState.tone;
      color = fromState.color;
      hasExplicitTone = state !== 'todo';
    }

    const group = trimOpt(entry.group);
    if (group && !seenGroupIds.has(group)) {
      seenGroupIds.add(group);
      groups.push({ id: group, label: group, color: 'gray' });
    }

    nodes.push({
      id: nid,
      label: nodeLabel,
      sublabel:
        typeof entry.sublabel === 'string'
          ? trimOpt(unescapeDoubleEscapedNewlines(entry.sublabel))
          : undefined,
      shape,
      color,
      hasExplicitColor: Boolean(explicitColor) || Boolean(state && color !== 'default') || hasExplicitTone,
      state,
      tone,
      hasExplicitTone,
      group,
      targetTab: trimOpt(entry.targetTab),
    });
  }

  const edges: ResolvedFlowEdge[] = [];
  const rawEdges = block.edges ?? [];
  for (let idx = 0; idx < rawEdges.length; idx += 1) {
    const entry = rawEdges[idx];
    if (!entry) continue;
    const from = typeof entry.from === 'string' ? entry.from.trim() : '';
    const to = typeof entry.to === 'string' ? entry.to.trim() : '';
    if (!from || !to || !seenNodeIds.has(from) || !seenNodeIds.has(to)) continue;
    const tone = entry.tone ?? undefined;
    const color = entry.color ?? (tone ? toneToSketchColor(tone) : undefined);
    edges.push({
      id: trimOpt(entry.id) ?? `edge-${idx}`,
      from,
      to,
      label: trimOpt(entry.label),
      dashed: entry.dashed === true,
      tone,
      color,
    });
  }

  return { direction, style, label, groups, nodes, edges };
}

export function computeFlowLayout(block: RichFlowBlock): FlowLayoutResult {
  const { direction, style, label, groups, nodes, edges } = resolveFlowInputs(block);

  if (nodes.length === 0) {
    return {
      direction,
      style,
      label,
      width: 0,
      height: 0,
      groups: [],
      nodes: [],
      edges: [],
      nodeBounds: { minX: 0, minY: 0, maxX: 0, maxY: 0 },
    };
  }

  const orderMap = new Map<string, number>();
  nodes.forEach((node, idx) => orderMap.set(node.id, idx));
  const groupOrderMap = new Map<string, number>();
  groups.forEach((grp, idx) => groupOrderMap.set(grp.id, idx));

  const rankMap = assignRanks(nodes, edges);

  // Group nodes by rank
  let maxRank = 0;
  for (const r of rankMap.values()) {
    if (r > maxRank) maxRank = r;
  }
  const rankGroups: ResolvedFlowNode[][] = Array.from({ length: maxRank + 1 }, () => []);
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
    if (group.length > 1) {
      group.sort((a, b) => {
        if (r > 0) {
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
        }
        const gA = a.group !== undefined ? (groupOrderMap.get(a.group) ?? Number.MAX_SAFE_INTEGER) : Number.MAX_SAFE_INTEGER;
        const gB = b.group !== undefined ? (groupOrderMap.get(b.group) ?? Number.MAX_SAFE_INTEGER) : Number.MAX_SAFE_INTEGER;
        if (gA !== gB) return gA - gB;
        return (orderMap.get(a.id) ?? 0) - (orderMap.get(b.id) ?? 0);
      });
    }
    group.forEach((node, lane) => laneIndexMap.set(node.id, lane));
  }

  const laneGapBetween = (a: ResolvedFlowNode, b: ResolvedFlowNode): number => {
    const baseGap = direction === 'LR' ? LR_LANE_GAP : TB_LANE_GAP;
    if (a.group !== b.group && (a.group || b.group)) {
      return baseGap + 28;
    }
    return baseGap;
  };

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
      let totalH = group.reduce((sum, n) => sum + measured.get(n.id)!.height, 0);
      for (let i = 0; i < group.length - 1; i += 1) {
        totalH += laneGapBetween(group[i], group[i + 1]);
      }
      rankCrossExtent.push(totalH);
    } else {
      const rowH = group.reduce((m, n) => Math.max(m, measured.get(n.id)!.height), 42);
      rankPrimaryExtent.push(rowH);
      let totalW = group.reduce((sum, n) => sum + measured.get(n.id)!.width, 0);
      for (let i = 0; i < group.length - 1; i += 1) {
        totalW += laneGapBetween(group[i], group[i + 1]);
      }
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
  for (let r = 0; r < maxRank; r += 1) {
    const groupsCurr = new Set(rankGroups[r].map((n) => n.group).filter(Boolean));
    const groupsNext = new Set(rankGroups[r + 1].map((n) => n.group).filter(Boolean));
    if (groupsCurr.size > 0 || groupsNext.size > 0) {
      let sharesGroup = false;
      for (const g of groupsCurr) {
        if (groupsNext.has(g)) {
          sharesGroup = true;
          break;
        }
      }
      if (!sharesGroup) {
        rankGapAfter[r] = Math.max(rankGapAfter[r], (direction === 'LR' ? LR_RANK_GAP : TB_RANK_GAP) + 28);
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
        shape: node.shape,
        color: node.color,
        hasExplicitColor: node.hasExplicitColor,
        state: node.state,
        tone: node.tone,
        hasExplicitTone: node.hasExplicitTone,
        group: node.group,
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

      const gapNext = lane < group.length - 1 ? laneGapBetween(node, group[lane + 1]) : 0;
      crossCursor += (direction === 'LR' ? height : width) + gapNext;
    }

    primaryCursor += rankPrimaryExtent[r] + rankGapAfter[r];
  }

  // Compute group bounding boxes enclosing member nodes
  const layoutGroups: FlowLayoutGroup[] = [];
  for (const grp of groups) {
    const members = layoutNodes.filter((n) => n.group === grp.id);
    if (members.length === 0) continue;
    const minGX = Math.min(...members.map((n) => n.x));
    const minGY = Math.min(...members.map((n) => n.y));
    const maxGX = Math.max(...members.map((n) => n.x + n.width));
    const maxGY = Math.max(...members.map((n) => n.y + n.height));
    const labelLines = grp.label ? wrapFlowText(grp.label, Math.max(120, maxGX - minGX), 11, 2) : [];
    const padX = 16;
    const padBottom = 15;
    const padTop = labelLines.length > 0 ? 12 + labelLines.length * 14 : 15;
    layoutGroups.push({
      id: grp.id,
      label: grp.label,
      color: grp.color,
      x: minGX - padX,
      y: minGY - padTop,
      width: maxGX - minGX + padX * 2,
      height: maxGY - minGY + padTop + padBottom,
      labelLines,
    });
  }

  const rawBounds = {
    minX: Math.min(
      ...layoutNodes.map((n) => n.x),
      ...layoutGroups.map((g) => g.x),
    ),
    minY: Math.min(
      ...layoutNodes.map((n) => n.y),
      ...layoutGroups.map((g) => g.y),
    ),
    maxX: Math.max(
      ...layoutNodes.map((n) => n.x + n.width),
      ...layoutGroups.map((g) => g.x + g.width),
    ),
    maxY: Math.max(
      ...layoutNodes.map((n) => n.y + n.height),
      ...layoutGroups.map((g) => g.y + g.height),
    ),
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
  const selfEdges: ResolvedFlowEdge[] = [];
  const backEdges: ResolvedFlowEdge[] = [];
  const forwardSkipEdges: ResolvedFlowEdge[] = [];
  const forwardDirectEdges: ResolvedFlowEdge[] = [];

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
      const p1 = resolveFlowNodePort(node, 'top', -14, 0);
      const p2 = resolveFlowNodePort(node, 'top', 14, 2);
      const peakY = node.y - SELF_LOOP_DEPTH - selfIdx * SELF_LOOP_STEP;
      minSelfTopY = Math.min(minSelfTopY, peakY - (edge.label ? 16 : 4));
      const path = `M ${fmt(p1.x)} ${fmt(p1.y)} C ${fmt(p1.x - 4)} ${fmt(peakY)}, ${fmt(p2.x + 4)} ${fmt(peakY)}, ${fmt(p2.x)} ${fmt(p2.y)}`;
      layoutEdges.push({
        ...edge,
        kind: 'self',
        path,
        points: [p1, { x: node.cx, y: peakY }, p2],
        labelPos: edge.label ? { x: node.cx, y: peakY - 4 } : undefined,
        labelWidth,
      });
    } else {
      const p1 = resolveFlowNodePort(node, 'right', -12, 0);
      const p2 = resolveFlowNodePort(node, 'right', 12, 2);
      const peakX = node.x + node.width + SELF_LOOP_DEPTH + 6 + selfIdx * SELF_LOOP_STEP;
      maxSelfRightX = Math.max(maxSelfRightX, peakX + (labelWidth ? labelWidth / 2 + 8 : 6));
      const path = `M ${fmt(p1.x)} ${fmt(p1.y)} C ${fmt(peakX)} ${fmt(p1.y - 4)}, ${fmt(peakX)} ${fmt(p2.y + 4)}, ${fmt(p2.x)} ${fmt(p2.y)}`;
      layoutEdges.push({
        ...edge,
        kind: 'self',
        path,
        points: [p1, { x: peakX, y: node.cy }, p2],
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
      const p1 = resolveFlowNodePort(fromNode, 'right', spread, 0);
      const p2 = resolveFlowNodePort(toNode, 'left', spread, 2);
      const x1 = p1.x;
      const y1 = p1.y;
      const x2 = p2.x;
      const y2 = p2.y;
      const dx = Math.max(12, x2 - x1);
      const path =
        Math.abs(y1 - y2) < 1
          ? `M ${fmt(x1)} ${fmt(y1)} L ${fmt(x2)} ${fmt(y2)}`
          : `M ${fmt(x1)} ${fmt(y1)} C ${fmt(x1 + dx * 0.48)} ${fmt(y1)}, ${fmt(x2 - dx * 0.48)} ${fmt(y2)}, ${fmt(x2)} ${fmt(y2)}`;
      layoutEdges.push({
        ...edge,
        kind: 'forward',
        path,
        points: [p1, p2],
        labelPos: edge.label
          ? {
              x: (x1 + x2) / 2,
              y: (y1 + y2) / 2 - (Math.abs(y1 - y2) < 1 ? 11 : 2),
            }
          : undefined,
        labelWidth,
      });
    } else {
      const p1 = resolveFlowNodePort(fromNode, 'bottom', spread, 0);
      const p2 = resolveFlowNodePort(toNode, 'top', spread, 2);
      const x1 = p1.x;
      const y1 = p1.y;
      const x2 = p2.x;
      const y2 = p2.y;
      const dy = Math.max(12, y2 - y1);
      const path =
        Math.abs(x1 - x2) < 1
          ? `M ${fmt(x1)} ${fmt(y1)} L ${fmt(x2)} ${fmt(y2)}`
          : `M ${fmt(x1)} ${fmt(y1)} C ${fmt(x1)} ${fmt(y1 + dy * 0.48)}, ${fmt(x2)} ${fmt(y2 - dy * 0.48)}, ${fmt(x2)} ${fmt(y2)}`;
      layoutEdges.push({
        ...edge,
        kind: 'forward',
        path,
        points: [p1, p2],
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
        const pStart = resolveFlowNodePort(fromNode, 'right', 0, 0);
        railStartX = fromNode.x + fromNode.width + GUTTER_OFFSET;
        pts.push(pStart, { x: railStartX, y: pStart.y }, { x: railStartX, y: railY });
      } else {
        const pStart = resolveFlowNodePort(fromNode, 'top', 0, 0);
        railStartX = pStart.x;
        pts.push(pStart, { x: railStartX, y: railY });
      }

      let railEndX: number;
      if (hasNodeAboveInRank(toNode)) {
        const pEnd = resolveFlowNodePort(toNode, 'left', 0, 2);
        railEndX = toNode.x - GUTTER_OFFSET;
        pts.push({ x: railEndX, y: railY }, { x: railEndX, y: pEnd.y }, pEnd);
      } else {
        const pEnd = resolveFlowNodePort(toNode, 'top', 0, 2);
        railEndX = pEnd.x;
        pts.push({ x: railEndX, y: railY }, pEnd);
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
        const pStart = resolveFlowNodePort(fromNode, 'bottom', 0, 0);
        railStartY = fromNode.y + fromNode.height + GUTTER_OFFSET;
        pts.push(pStart, { x: pStart.x, y: railStartY }, { x: railX, y: railStartY });
      } else {
        const pStart = resolveFlowNodePort(fromNode, 'left', 0, 0);
        railStartY = pStart.y;
        pts.push(pStart, { x: railX, y: railStartY });
      }

      let railEndY: number;
      if (hasNodeLeftInRank(toNode)) {
        const pEnd = resolveFlowNodePort(toNode, 'top', 0, 2);
        railEndY = toNode.y - GUTTER_OFFSET;
        pts.push({ x: railX, y: railEndY }, { x: pEnd.x, y: railEndY }, pEnd);
      } else {
        const pEnd = resolveFlowNodePort(toNode, 'left', 0, 2);
        railEndY = pEnd.y;
        pts.push({ x: railX, y: railEndY }, pEnd);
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
        const pStart = resolveFlowNodePort(fromNode, 'right', 0, 0);
        railStartX = fromNode.x + fromNode.width + GUTTER_OFFSET;
        pts.push(pStart, { x: railStartX, y: pStart.y }, { x: railStartX, y: railY });
      } else {
        const pStart = resolveFlowNodePort(fromNode, 'bottom', exitShift, 0);
        railStartX = pStart.x;
        pts.push(pStart, { x: railStartX, y: railY });
      }

      let railEndX: number;
      if (hasNodeBelowInRank(toNode)) {
        const pEnd = resolveFlowNodePort(toNode, 'left', 0, 2);
        railEndX = toNode.x - GUTTER_OFFSET;
        pts.push({ x: railEndX, y: railY }, { x: railEndX, y: pEnd.y }, pEnd);
      } else {
        const pEnd = resolveFlowNodePort(toNode, 'bottom', enterShift, 2);
        railEndX = pEnd.x;
        pts.push({ x: railEndX, y: railY }, pEnd);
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

  const shiftedGroups: FlowLayoutGroup[] = layoutGroups.map((grp) => ({
    ...grp,
    x: Math.round((grp.x + offsetX) * 10) / 10,
    y: Math.round((grp.y + offsetY) * 10) / 10,
  }));

  const finalWidth = Math.ceil(maxX - minX + CANVAS_PAD * 2);
  const finalHeight = Math.ceil(maxY - minY + CANVAS_PAD * 2);

  return {
    direction,
    style,
    label,
    width: finalWidth,
    height: finalHeight,
    groups: shiftedGroups,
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
 * Generate cached vector / hand-drawn `rough.js` paths for a laid-out `flow` diagram.
 * Designed to run inside `useMemo` on `[layout, style]` so idle frames stay strictly 0 FPS.
 */
export function buildFlowRoughScene(
  layout: FlowLayoutResult,
  styleOverride?: RichSketchStyle,
): FlowRenderScene {
  const effectiveStyle: RichSketchStyle = styleOverride ?? layout.style ?? 'clean';
  const isHand = effectiveStyle === 'hand';
  const gen = rough.generator();

  const groups: RenderedFlowGroup[] = layout.groups.map((group) => {
    const seed = hashSketchSeed(`flow-group:${group.id}`);
    const drawable = gen.path(roundedRectSvgPath(group.x, group.y, group.width, group.height, 12), {
      roughness: isHand ? 0.85 : 0,
      bowing: isHand ? 0.9 : 0,
      disableMultiStroke: !isHand,
      strokeWidth: 1.25,
      stroke: 'currentColor',
      fill: 'currentColor',
      fillStyle: 'solid',
      seed,
    });
    const fillPaths: string[] = [];
    const strokePaths: string[] = [];
    for (const p of gen.toPaths(drawable)) {
      if (p.fill && p.fill !== 'none') fillPaths.push(p.d);
      if (p.stroke && p.stroke !== 'none') strokePaths.push(p.d);
    }
    return { group, fillPaths, strokePaths };
  });

  const nodes: RenderedFlowNode[] = layout.nodes.map((node) => {
    const seed = hashSketchSeed(`flow-node:${node.id}`);
    const options: RoughOptions = {
      roughness: isHand ? 0.95 : 0,
      bowing: isHand ? 1.05 : 0,
      disableMultiStroke: !isHand,
      strokeWidth: isHand ? 1.4 : 1.3,
      stroke: 'currentColor',
      fill: 'currentColor',
      fillStyle: 'solid',
      seed,
    };
    const drawable =
      node.shape === 'ellipse'
        ? gen.ellipse(node.cx, node.cy, node.width, node.height, options)
        : node.shape === 'diamond'
          ? gen.polygon(
              [
                [node.cx, node.y],
                [node.x + node.width, node.cy],
                [node.cx, node.y + node.height],
                [node.x, node.cy],
              ],
              options,
            )
          : gen.path(roundedRectSvgPath(node.x, node.y, node.width, node.height, 8), options);

    const fillPaths: string[] = [];
    const strokePaths: string[] = [];
    for (const p of gen.toPaths(drawable)) {
      if (p.fill && p.fill !== 'none') fillPaths.push(p.d);
      if (p.stroke && p.stroke !== 'none') strokePaths.push(p.d);
    }
    return { node, seed, fillPaths, strokePaths };
  });

  const edges: RenderedFlowEdge[] = layout.edges.map((edge) => {
    const seed = hashSketchSeed(`flow-edge:${edge.id}`);
    if (!isHand) {
      return { edge, seed, strokePaths: [edge.path] };
    }
    const drawable = gen.path(edge.path, {
      roughness: 0.72,
      bowing: 0.85,
      disableMultiStroke: true,
      strokeWidth: 1.6,
      stroke: 'currentColor',
      seed,
    });
    const strokePaths: string[] = [];
    for (const p of gen.toPaths(drawable)) {
      if (p.stroke && p.stroke !== 'none') strokePaths.push(p.d);
    }
    return {
      edge,
      seed,
      strokePaths: strokePaths.length > 0 ? strokePaths : [edge.path],
    };
  });

  return {
    style: effectiveStyle,
    groups,
    nodes,
    edges,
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
