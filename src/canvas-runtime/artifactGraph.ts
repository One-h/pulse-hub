import type {
  GraphArtifactSnapshot,
  GraphBranchMeta,
  GraphEdge,
  GraphEdgeKind,
  GraphGroup,
  GraphMilestone,
  GraphNode,
  GraphNodeHistoryEntry,
  GraphNodeStatus,
  GraphOpRecord,
  GraphProjection,
} from '../generated/protocol';
import { getCurrentLocale, getDictionary, type ResolvedLocale } from '../i18n';

export const DEFAULT_GRAPH_BRANCH_ID = 'main';

export interface GraphNodeLayout {
  node: GraphNode;
  x: number;
  y: number;
  w: number;
  h: number;
  column: number;
  row: number;
  isChanged: boolean;
}

export interface GraphGroupZoneLayout {
  id: string;
  title: string;
  tone: string;
  x: number;
  y: number;
  w: number;
  h: number;
  isChanged: boolean;
  isFallback?: boolean;
}

export interface GraphEdgeLayout {
  edge: GraphEdge;
  path: string;
  labelX: number;
  labelY: number;
  isChanged: boolean;
}

export interface GraphSceneLayout {
  width: number;
  height: number;
  groups: GraphGroupZoneLayout[];
  nodes: GraphNodeLayout[];
  edges: GraphEdgeLayout[];
  rejectedTotalCount: number;
  rejectedHiddenCount: number;
}

export interface GraphForkRequestPayload {
  widgetId: string;
  artifactId: string;
  artifactTitle: string;
  fromBranch: string;
  fromSeq: number;
  focusNodeId?: string | null;
  focusNodeTitle?: string | null;
  sourceSessionId?: string | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function deriveGraphEdgeId(from: string, to: string, kind: GraphEdgeKind): string {
  return `edge:${from}->${to}:${kind}`;
}

export function extractGraphSnapshotFromState(
  state: Record<string, unknown> | null | undefined,
  fallbackArtifactId = 'graph',
): GraphArtifactSnapshot | null {
  if (!state || !isRecord(state)) return null;
  const raw = state.graph;
  if (!isRecord(raw)) return null;

  const artifactId =
    typeof raw.artifactId === 'string' && raw.artifactId.trim()
      ? raw.artifactId.trim()
      : fallbackArtifactId;
  const activeBranchId =
    typeof raw.activeBranchId === 'string' && raw.activeBranchId.trim()
      ? raw.activeBranchId.trim()
      : DEFAULT_GRAPH_BRANCH_ID;
  const branches = Array.isArray(raw.branches) ? (raw.branches as GraphBranchMeta[]) : [];
  const opsByBranch: Record<string, GraphOpRecord[]> = {};
  if (isRecord(raw.opsByBranch)) {
    for (const [bid, list] of Object.entries(raw.opsByBranch)) {
      if (Array.isArray(list)) {
        opsByBranch[bid] = list as GraphOpRecord[];
      }
    }
  }

  const rawProjection = isRecord(raw.projection)
    ? (raw.projection as unknown as GraphProjection)
    : null;

  const ensuredBranches: GraphBranchMeta[] =
    branches.length > 0
      ? branches
      : [
          {
            branchId: activeBranchId,
            title: activeBranchId,
            createdAt: Date.now(),
          },
        ];

  const projection =
    rawProjection ??
    projectGraphAtStep(
      {
        artifactId,
        branches: ensuredBranches,
        opsByBranch,
      },
      activeBranchId,
    );

  return {
    artifactId,
    activeBranchId,
    branches: ensuredBranches,
    opsByBranch,
    projection,
  };
}

export function createEmptyProjection(artifactId: string, branchId: string): GraphProjection {
  return {
    artifactId,
    branchId,
    stepSeq: 0,
    totalSteps: 0,
    groups: [],
    nodes: [],
    edges: [],
    milestones: [],
    lastStep: null,
    changedNodeIds: [],
    changedEdgeIds: [],
    changedGroupIds: [],
  };
}

/**
 * Resolve the effective ordered op list for `branchId` by inheriting `1..=forkedFromSeq`
 * from ancestor branches and concatenating local ops, strictly capped at `upToSeq`.
 */
export function resolveBranchOps(
  branches: readonly GraphBranchMeta[],
  opsByBranch: Readonly<Record<string, readonly GraphOpRecord[]>>,
  branchId: string,
  upToSeq?: number | null,
): GraphOpRecord[] {
  const branchMap = new Map<string, GraphBranchMeta>();
  for (const b of branches) {
    branchMap.set(b.branchId, b);
  }

  const chain: Array<{ branchId: string; cutoff: number | null }> = [];
  const visited = new Set<string>();
  let cursor = branchId;
  let cutoff: number | null = typeof upToSeq === 'number' ? Math.max(0, Math.floor(upToSeq)) : null;

  while (!visited.has(cursor)) {
    visited.add(cursor);
    chain.push({ branchId: cursor, cutoff });
    const meta = branchMap.get(cursor);
    if (!meta?.forkedFromBranch) break;
    const forkSeq = typeof meta.forkedFromSeq === 'number' ? meta.forkedFromSeq : null;
    const nextCutoff =
      forkSeq !== null && cutoff !== null
        ? Math.min(forkSeq, cutoff)
        : forkSeq !== null
          ? forkSeq
          : cutoff;
    cursor = meta.forkedFromBranch;
    cutoff = nextCutoff;
  }

  chain.reverse();
  const combined: GraphOpRecord[] = [];
  for (let i = 0; i < chain.length; i += 1) {
    const segment = chain[i];
    const minSeq = combined.length > 0 ? combined[combined.length - 1].seq : 0;
    const rawOps = opsByBranch[segment.branchId] ?? [];
    for (const rec of rawOps) {
      if (segment.cutoff !== null && rec.seq > segment.cutoff) continue;
      if (i === 0 || rec.seq > minSeq) {
        combined.push(rec);
      }
    }
  }

  combined.sort((a, b) => a.seq - b.seq);
  if (typeof upToSeq === 'number') {
    const cap = Math.max(0, Math.floor(upToSeq));
    return combined.filter((r) => r.seq <= cap);
  }
  return combined;
}

/**
 * Pure deterministic projection mirroring Rust `widget_pkg::project_graph_ops`.
 */
export function projectGraphAtStep(
  snapshot: Pick<GraphArtifactSnapshot, 'artifactId' | 'branches' | 'opsByBranch'>,
  branchId: string,
  upToSeq?: number | null,
): GraphProjection {
  const allOps = resolveBranchOps(snapshot.branches, snapshot.opsByBranch, branchId);
  const totalSteps = allOps.length > 0 ? allOps[allOps.length - 1].seq : 0;
  const cutoff =
    typeof upToSeq === 'number' ? Math.max(0, Math.min(totalSteps, Math.floor(upToSeq))) : totalSteps;

  const groupOrder: string[] = [];
  const groupMap = new Map<string, GraphGroup>();
  const nodeOrder: string[] = [];
  const nodeMap = new Map<string, GraphNode>();
  const edgeOrder: string[] = [];
  const edgeMap = new Map<string, GraphEdge>();
  const milestones: GraphMilestone[] = [];

  let appliedSeq = 0;
  let lastStep: GraphOpRecord | null = null;
  let changedNodeIds: string[] = [];
  let changedEdgeIds: string[] = [];
  let changedGroupIds: string[] = [];

  for (const record of allOps) {
    if (record.seq > cutoff) break;
    appliedSeq = record.seq;
    lastStep = record;
    changedNodeIds = [];
    changedEdgeIds = [];
    changedGroupIds = [];

    const op = record.op;
    switch (op.op) {
      case 'upsert_group': {
        const existing = groupMap.get(op.id);
        if (existing) {
          existing.title = op.title;
          if (op.tone != null) existing.tone = op.tone;
          existing.updatedSeq = record.seq;
        } else {
          groupOrder.push(op.id);
          groupMap.set(op.id, {
            id: op.id,
            title: op.title,
            tone: op.tone ?? null,
            createdSeq: record.seq,
            updatedSeq: record.seq,
          });
        }
        changedGroupIds.push(op.id);
        break;
      }
      case 'add_node': {
        const status: GraphNodeStatus = op.status ?? 'exploring';
        const histEntry: GraphNodeHistoryEntry = {
          seq: record.seq,
          branchId: record.branchId,
          ts: record.ts,
          status,
          title: op.title,
          summary: op.summary ?? null,
          evidence: op.evidence ?? null,
          reason: null,
          actor: record.actor ?? null,
          note: record.note ?? null,
        };
        const existing = nodeMap.get(op.id);
        if (existing) {
          existing.title = op.title;
          if (op.summary != null) existing.summary = op.summary;
          existing.status = status;
          if (op.groupId != null) existing.groupId = op.groupId;
          if (op.evidence != null) existing.evidence = op.evidence;
          if (op.fileRef != null) existing.fileRef = op.fileRef;
          if (op.url != null) existing.url = op.url;
          if (op.sessionId != null) existing.sessionId = op.sessionId;
          if (Array.isArray(op.tags) && op.tags.length > 0) existing.tags = [...op.tags];
          existing.updatedSeq = record.seq;
          existing.history.push(histEntry);
        } else {
          nodeOrder.push(op.id);
          nodeMap.set(op.id, {
            id: op.id,
            title: op.title,
            summary: op.summary ?? null,
            status,
            groupId: op.groupId ?? null,
            evidence: op.evidence ?? null,
            fileRef: op.fileRef ?? null,
            url: op.url ?? null,
            sessionId: op.sessionId ?? record.sessionId ?? null,
            tags: Array.isArray(op.tags) ? [...op.tags] : [],
            createdSeq: record.seq,
            updatedSeq: record.seq,
            history: [histEntry],
          });
        }
        changedNodeIds.push(op.id);
        break;
      }
      case 'update_node': {
        const histEntry: GraphNodeHistoryEntry = {
          seq: record.seq,
          branchId: record.branchId,
          ts: record.ts,
          status: op.status ?? null,
          title: op.title ?? null,
          summary: op.summary ?? null,
          evidence: op.evidence ?? null,
          reason: op.reason ?? null,
          actor: record.actor ?? null,
          note: record.note ?? null,
        };
        const existing = nodeMap.get(op.id);
        if (existing) {
          if (op.title != null) existing.title = op.title;
          if (op.summary != null) existing.summary = op.summary;
          if (op.status != null) existing.status = op.status;
          if (op.groupId != null) existing.groupId = op.groupId;
          if (op.evidence != null) existing.evidence = op.evidence;
          if (op.fileRef != null) existing.fileRef = op.fileRef;
          if (op.url != null) existing.url = op.url;
          existing.updatedSeq = record.seq;
          existing.history.push(histEntry);
        } else {
          nodeOrder.push(op.id);
          nodeMap.set(op.id, {
            id: op.id,
            title: op.title ?? op.id,
            summary: op.summary ?? null,
            status: op.status ?? 'exploring',
            groupId: op.groupId ?? null,
            evidence: op.evidence ?? null,
            fileRef: op.fileRef ?? null,
            url: op.url ?? null,
            sessionId: record.sessionId ?? null,
            tags: [],
            createdSeq: record.seq,
            updatedSeq: record.seq,
            history: [histEntry],
          });
        }
        changedNodeIds.push(op.id);
        break;
      }
      case 'add_edge': {
        const edgeId = op.id?.trim() || deriveGraphEdgeId(op.from, op.to, op.kind);
        const existing = edgeMap.get(edgeId);
        if (existing) {
          existing.from = op.from;
          existing.to = op.to;
          existing.kind = op.kind;
          if (op.label != null) existing.label = op.label;
        } else {
          edgeOrder.push(edgeId);
          edgeMap.set(edgeId, {
            id: edgeId,
            from: op.from,
            to: op.to,
            kind: op.kind,
            label: op.label ?? null,
            createdSeq: record.seq,
          });
        }
        changedEdgeIds.push(edgeId);
        break;
      }
      case 'mark_milestone': {
        milestones.push({
          seq: record.seq,
          branchId: record.branchId,
          ts: record.ts,
          title: op.title,
          summary: op.summary ?? null,
          actor: record.actor ?? null,
        });
        break;
      }
    }
  }

  return {
    artifactId: snapshot.artifactId,
    branchId,
    stepSeq: appliedSeq,
    totalSteps,
    groups: groupOrder.map((id) => groupMap.get(id)!).filter(Boolean),
    nodes: nodeOrder.map((id) => nodeMap.get(id)!).filter(Boolean),
    edges: edgeOrder.map((id) => edgeMap.get(id)!).filter(Boolean),
    milestones,
    lastStep,
    changedNodeIds,
    changedEdgeIds,
    changedGroupIds,
  };
}

function buildRoundedOrthogonalPath(points: ReadonlyArray<{ x: number; y: number }>, radius = 8): string {
  if (points.length === 0) return '';
  if (points.length === 1) return `M ${points[0].x} ${points[0].y}`;
  if (points.length === 2) {
    return `M ${points[0].x} ${points[0].y} L ${points[1].x} ${points[1].y}`;
  }

  const cmds: string[] = [`M ${points[0].x} ${points[0].y}`];
  for (let i = 1; i < points.length - 1; i += 1) {
    const prev = points[i - 1];
    const curr = points[i];
    const next = points[i + 1];
    const dx1 = curr.x - prev.x;
    const dy1 = curr.y - prev.y;
    const dx2 = next.x - curr.x;
    const dy2 = next.y - curr.y;
    const len1 = Math.hypot(dx1, dy1);
    const len2 = Math.hypot(dx2, dy2);
    if (len1 < 1 || len2 < 1) {
      cmds.push(`L ${curr.x} ${curr.y}`);
      continue;
    }
    const r = Math.min(radius, len1 / 2, len2 / 2);
    const p1x = curr.x - (dx1 / len1) * r;
    const p1y = curr.y - (dy1 / len1) * r;
    const p2x = curr.x + (dx2 / len2) * r;
    const p2y = curr.y + (dy2 / len2) * r;
    cmds.push(`L ${p1x.toFixed(1)} ${p1y.toFixed(1)}`);
    cmds.push(`Q ${curr.x.toFixed(1)} ${curr.y.toFixed(1)} ${p2x.toFixed(1)} ${p2y.toFixed(1)}`);
  }
  const last = points[points.length - 1];
  cmds.push(`L ${last.x.toFixed(1)} ${last.y.toFixed(1)}`);
  return cmds.join(' ');
}

function computeTopologicalColumns(nodes: readonly GraphNode[], edges: readonly GraphEdge[]): Map<string, number> {
  const nodeIds = new Set(nodes.map((n) => n.id));
  const inDegree = new Map<string, number>();
  const adj = new Map<string, string[]>();
  for (const n of nodes) {
    inDegree.set(n.id, 0);
    adj.set(n.id, []);
  }
  for (const e of edges) {
    if (!nodeIds.has(e.from) || !nodeIds.has(e.to) || e.from === e.to) continue;
    adj.get(e.from)!.push(e.to);
    inDegree.set(e.to, (inDegree.get(e.to) ?? 0) + 1);
  }

  const rank = new Map<string, number>();
  const queue: string[] = [];
  for (const n of nodes) {
    if ((inDegree.get(n.id) ?? 0) === 0) {
      rank.set(n.id, 0);
      queue.push(n.id);
    }
  }

  let head = 0;
  while (head < queue.length) {
    const cur = queue[head++];
    const curRank = rank.get(cur) ?? 0;
    for (const nxt of adj.get(cur) ?? []) {
      const nextRank = Math.max(rank.get(nxt) ?? 0, curRank + 1);
      rank.set(nxt, nextRank);
      const deg = (inDegree.get(nxt) ?? 1) - 1;
      inDegree.set(nxt, deg);
      if (deg === 0) {
        queue.push(nxt);
      }
    }
  }

  // Fallback for cyclic or disconnected nodes.
  for (const n of nodes) {
    if (!rank.has(n.id)) {
      rank.set(n.id, 0);
    }
  }
  return rank;
}

/**
 * Pure deterministic layout engine: places semantic group zones left-to-right, arranges
 * nodes cleanly with zero overlaps, and routes orthogonal rounded-corner SVG edges.
 */
export function computeGraphLayout(
  projection: GraphProjection,
  options: { hideRejected?: boolean; compact?: boolean; defaultGroupTitle?: string } = {},
): GraphSceneLayout {
  const hideRejected = Boolean(options.hideRejected);
  const compact = Boolean(options.compact);
  const nodeW = compact ? 186 : 216;
  const nodeH = compact ? 74 : 88;
  const stagePad = compact ? 18 : 28;
  const groupPadX = compact ? 14 : 18;
  const groupHeaderH = compact ? 30 : 34;
  const groupPadBottom = compact ? 14 : 18;
  const colGap = compact ? 42 : 56;
  const rowGap = compact ? 14 : 18;
  const groupGap = compact ? 28 : 40;

  const rejectedTotalCount = projection.nodes.filter((n) => n.status === 'rejected').length;
  const visibleNodes = hideRejected
    ? projection.nodes.filter((n) => n.status !== 'rejected')
    : projection.nodes;
  const rejectedHiddenCount = hideRejected ? rejectedTotalCount : 0;

  const visibleNodeIds = new Set(visibleNodes.map((n) => n.id));
  const visibleEdges = projection.edges.filter(
    (e) => visibleNodeIds.has(e.from) && visibleNodeIds.has(e.to),
  );

  const changedNodeSet = new Set(projection.changedNodeIds);
  const changedEdgeSet = new Set(projection.changedEdgeIds);
  const changedGroupSet = new Set(projection.changedGroupIds);

  const nodeLayouts: GraphNodeLayout[] = [];
  const groupZones: GraphGroupZoneLayout[] = [];
  const nodeBoxById = new Map<string, GraphNodeLayout>();

  const hasExplicitGroups = projection.groups.length > 0;
  const topoRank = computeTopologicalColumns(visibleNodes, visibleEdges);

  if (!hasExplicitGroups) {
    // Column-based DAG layout without group containers
    const byCol = new Map<number, GraphNode[]>();
    let maxCol = 0;
    for (const node of visibleNodes) {
      const col = topoRank.get(node.id) ?? 0;
      maxCol = Math.max(maxCol, col);
      const list = byCol.get(col) ?? [];
      list.push(node);
      byCol.set(col, list);
    }

    let maxRowCount = 1;
    for (let col = 0; col <= maxCol; col += 1) {
      const list = byCol.get(col) ?? [];
      maxRowCount = Math.max(maxRowCount, list.length);
      list.forEach((node, row) => {
        const x = stagePad + col * (nodeW + colGap);
        const y = stagePad + row * (nodeH + rowGap);
        const layout: GraphNodeLayout = {
          node,
          x,
          y,
          w: nodeW,
          h: nodeH,
          column: col,
          row,
          isChanged: changedNodeSet.has(node.id),
        };
        nodeLayouts.push(layout);
        nodeBoxById.set(node.id, layout);
      });
    }

    const totalW = Math.max(
      compact ? 360 : 540,
      stagePad * 2 + (maxCol + 1) * nodeW + maxCol * colGap,
    );
    const totalH = Math.max(
      compact ? 200 : 280,
      stagePad * 2 + maxRowCount * nodeH + Math.max(0, maxRowCount - 1) * rowGap,
    );

    const edgeLayouts = routeOrthogonalEdges(visibleEdges, nodeBoxById, changedEdgeSet);
    return {
      width: totalW,
      height: totalH,
      groups: [],
      nodes: nodeLayouts,
      edges: edgeLayouts,
      rejectedTotalCount,
      rejectedHiddenCount,
    };
  }

  // Group-zone layout: each semantic group becomes a clean lane arranged left-to-right.
  const declaredGroupIds = new Set(projection.groups.map((g) => g.id));
  const nodesByGroup = new Map<string, GraphNode[]>();
  for (const g of projection.groups) {
    nodesByGroup.set(g.id, []);
  }
  const ungrouped: GraphNode[] = [];
  for (const node of visibleNodes) {
    if (node.groupId && declaredGroupIds.has(node.groupId)) {
      nodesByGroup.get(node.groupId)!.push(node);
    } else {
      ungrouped.push(node);
    }
  }

  const orderedGroups: Array<{
    id: string;
    title: string;
    tone: string;
    nodes: GraphNode[];
    isFallback: boolean;
  }> = projection.groups.map((g) => ({
    id: g.id,
    title: g.title,
    tone: g.tone ?? 'default',
    nodes: nodesByGroup.get(g.id) ?? [],
    isFallback: false,
  }));

  if (ungrouped.length > 0) {
    orderedGroups.push({
      id: '__ungrouped__',
      title: options.defaultGroupTitle ?? 'Core Flow',
      tone: 'muted',
      nodes: ungrouped,
      isFallback: true,
    });
  }

  let cursorX = stagePad;
  let maxBottom = stagePad + 160;
  let globalColIndex = 0;

  for (const grp of orderedGroups) {
    // Sub-columns inside group based on relative topological rank among group members
    const grpNodes = grp.nodes;
    const minRank = grpNodes.reduce(
      (min, n) => Math.min(min, topoRank.get(n.id) ?? 0),
      grpNodes.length > 0 ? Number.POSITIVE_INFINITY : 0,
    );
    const localCols = new Map<number, GraphNode[]>();
    let maxLocalCol = 0;
    for (const n of grpNodes) {
      const relCol = Math.max(0, (topoRank.get(n.id) ?? 0) - minRank);
      // Cap local sub-columns to 2 so groups stay readable & cohesive
      const clampedCol = Math.min(relCol, 1);
      maxLocalCol = Math.max(maxLocalCol, clampedCol);
      const list = localCols.get(clampedCol) ?? [];
      list.push(n);
      localCols.set(clampedCol, list);
    }

    const subColCount = Math.max(1, maxLocalCol + 1);
    const innerColGap = compact ? 22 : 28;
    const groupW = groupPadX * 2 + subColCount * nodeW + (subColCount - 1) * innerColGap;

    let maxRowsInGroup = 1;
    for (let sc = 0; sc < subColCount; sc += 1) {
      const colNodes = localCols.get(sc) ?? [];
      maxRowsInGroup = Math.max(maxRowsInGroup, colNodes.length);
      colNodes.forEach((node, row) => {
        const x = cursorX + groupPadX + sc * (nodeW + innerColGap);
        const y = stagePad + groupHeaderH + row * (nodeH + rowGap);
        const layout: GraphNodeLayout = {
          node,
          x,
          y,
          w: nodeW,
          h: nodeH,
          column: globalColIndex + sc,
          row,
          isChanged: changedNodeSet.has(node.id),
        };
        nodeLayouts.push(layout);
        nodeBoxById.set(node.id, layout);
      });
    }

    const groupH =
      groupHeaderH +
      (grpNodes.length > 0
        ? maxRowsInGroup * nodeH + Math.max(0, maxRowsInGroup - 1) * rowGap
        : Math.round(nodeH * 0.72)) +
      groupPadBottom;

    groupZones.push({
      id: grp.id,
      title: grp.title,
      tone: grp.tone,
      x: cursorX,
      y: stagePad,
      w: groupW,
      h: groupH,
      isChanged: changedGroupSet.has(grp.id),
      isFallback: grp.isFallback,
    });

    cursorX += groupW + groupGap;
    maxBottom = Math.max(maxBottom, stagePad + groupH);
    globalColIndex += subColCount;
  }

  const totalW = Math.max(compact ? 380 : 580, cursorX - groupGap + stagePad);
  const totalH = Math.max(compact ? 210 : 300, maxBottom + stagePad);
  const edgeLayouts = routeOrthogonalEdges(visibleEdges, nodeBoxById, changedEdgeSet);

  return {
    width: totalW,
    height: totalH,
    groups: groupZones,
    nodes: nodeLayouts,
    edges: edgeLayouts,
    rejectedTotalCount,
    rejectedHiddenCount,
  };
}

function routeOrthogonalEdges(
  edges: readonly GraphEdge[],
  nodeBoxById: ReadonlyMap<string, GraphNodeLayout>,
  changedEdgeSet: ReadonlySet<string>,
): GraphEdgeLayout[] {
  const layouts: GraphEdgeLayout[] = [];

  edges.forEach((edge, idx) => {
    const src = nodeBoxById.get(edge.from);
    const dst = nodeBoxById.get(edge.to);
    if (!src || !dst) return;

    const srcRight = src.x + src.w;
    const srcCx = src.x + src.w / 2;
    const srcCy = src.y + src.h / 2;
    const dstLeft = dst.x;
    const dstCx = dst.x + dst.w / 2;
    const dstCy = dst.y + dst.h / 2;

    let points: Array<{ x: number; y: number }>;
    let labelX: number;
    let labelY: number;

    if (dstLeft >= srcRight + 10) {
      // Standard left-to-right orthogonal bus
      const stagger = ((idx % 3) - 1) * 6;
      const midX = Math.round((srcRight + dstLeft) / 2 + stagger);
      points =
        Math.abs(srcCy - dstCy) < 2
          ? [
              { x: srcRight, y: srcCy },
              { x: dstLeft, y: dstCy },
            ]
          : [
              { x: srcRight, y: srcCy },
              { x: midX, y: srcCy },
              { x: midX, y: dstCy },
              { x: dstLeft, y: dstCy },
            ];
      labelX = midX;
      labelY = (srcCy + dstCy) / 2 - 6;
    } else if (Math.abs(srcCx - dstCx) < src.w * 0.5 && dst.y >= src.y + src.h) {
      // Same-column downward flow
      const startY = src.y + src.h;
      const endY = dst.y;
      const midY = Math.round((startY + endY) / 2);
      points = [
        { x: srcCx, y: startY },
        { x: srcCx, y: midY },
        { x: dstCx, y: midY },
        { x: dstCx, y: endY },
      ];
      labelX = (srcCx + dstCx) / 2 + 8;
      labelY = midY - 4;
    } else if (Math.abs(srcCx - dstCx) < src.w * 0.5 && src.y >= dst.y + dst.h) {
      // Same-column upward link: curve gently via right gutter
      const gutterX = Math.max(srcRight, dst.x + dst.w) + 14;
      points = [
        { x: srcRight, y: srcCy },
        { x: gutterX, y: srcCy },
        { x: gutterX, y: dstCy },
        { x: dst.x + dst.w, y: dstCy },
      ];
      labelX = gutterX + 4;
      labelY = (srcCy + dstCy) / 2;
    } else {
      // Back-edge or cross-lane edge: route beneath nodes
      const bottomY = Math.max(src.y + src.h, dst.y + dst.h) + 18 + (idx % 3) * 8;
      points = [
        { x: srcCx, y: src.y + src.h },
        { x: srcCx, y: bottomY },
        { x: dstCx, y: bottomY },
        { x: dstCx, y: dst.y + dst.h },
      ];
      labelX = (srcCx + dstCx) / 2;
      labelY = bottomY - 6;
    }

    layouts.push({
      edge,
      path: buildRoundedOrthogonalPath(points, 8),
      labelX,
      labelY,
      isChanged: changedEdgeSet.has(edge.id),
    });
  });

  return layouts;
}

export function formatGraphStepCaption(
  record: GraphOpRecord | null | undefined,
  locale: ResolvedLocale = getCurrentLocale(),
): string {
  if (!record) return '';
  const g = getDictionary(locale).artifactGraph;
  const prefix = record.actor?.trim()
    ? `${g.stepPrefix(record.seq)} · ${record.actor.trim()}`
    : g.stepPrefix(record.seq);

  if (record.note?.trim()) {
    return `${prefix}：${record.note.trim()}`;
  }

  const op = record.op;
  let detail = '';
  switch (op.op) {
    case 'upsert_group':
      detail = g.opCaptions.upsertGroup(op.title);
      break;
    case 'add_node':
      detail = g.opCaptions.addNode(op.title, g.statusLabels[op.status ?? 'exploring']);
      break;
    case 'update_node':
      detail = g.opCaptions.updateNode(
        op.title?.trim() || op.id,
        op.status ? g.statusLabels[op.status] : null,
        op.reason ?? null,
      );
      break;
    case 'add_edge':
      detail = g.opCaptions.addEdge(op.from, op.to, g.edgeLabels[op.kind]);
      break;
    case 'mark_milestone':
      detail = g.opCaptions.markMilestone(op.title);
      break;
  }

  return `${prefix} · ${detail}`;
}

export function formatGraphCopyMarkdown(
  snapshot: GraphArtifactSnapshot,
  title: string,
  locale: ResolvedLocale = getCurrentLocale(),
): string {
  const g = getDictionary(locale).artifactGraph;
  const proj = snapshot.projection;
  const lines: string[] = [
    `# ${title}`,
    '',
    `- ${g.branchSelectLabel}: \`${proj.branchId}\` (${g.stepCounter(proj.stepSeq, proj.totalSteps)})`,
  ];

  if (proj.nodes.length > 0) {
    lines.push('');
    for (const node of proj.nodes) {
      const statusText = g.statusLabels[node.status];
      const summary = node.summary ? ` — ${node.summary}` : '';
      lines.push(`- [${statusText}] **${node.title}**${summary}`);
      if (node.evidence) {
        lines.push(`  - ${g.nodeEvidenceLabel}: ${node.evidence}`);
      }
      if (node.fileRef) {
        lines.push(`  - ${g.nodeFileRefLabel}: \`${node.fileRef}\``);
      }
    }
  }

  if (proj.milestones.length > 0) {
    lines.push('');
    for (const ms of proj.milestones) {
      lines.push(`- ${g.milestoneBadge} (${g.stepPrefix(ms.seq)}): ${ms.title}`);
    }
  }

  return lines.join('\n');
}

/**
 * Frontend counterpart of Rust `build_truncated_fork_context` for standalone browser preview mode.
 * Strictly includes ONLY nodes, rejected hypotheses, edges, and milestones up to `fromSeq`.
 */
export function buildPreviewTruncatedForkContext(
  projection: GraphProjection,
  newBranch: GraphBranchMeta,
  focusNodeId: string | null | undefined,
  userDirection: string,
): string {
  const fromBranch = newBranch.forkedFromBranch ?? DEFAULT_GRAPH_BRANCH_ID;
  const fromSeq = newBranch.forkedFromSeq ?? projection.stepSeq;
  const lines: string[] = [
    `[Living Graph Fork Snapshot — artifactId: ${projection.artifactId} | branchId: ${newBranch.branchId} | forked from ${fromBranch} @ Step ${fromSeq}]`,
    `Branch title: ${newBranch.title}`,
  ];

  if (focusNodeId) {
    const focus = projection.nodes.find((n) => n.id === focusNodeId);
    if (focus) {
      lines.push(`Focus node: ${focus.title} (${focus.id}) [status: ${focus.status}]`);
    }
  }

  const activeNodes: string[] = [];
  const rejectedNodes: string[] = [];
  for (const node of projection.nodes) {
    let desc = `- [${node.status}] ${node.title} (\`${node.id}\`)`;
    if (node.summary) desc += `: ${node.summary}`;
    if (node.evidence) desc += ` | evidence: ${node.evidence}`;
    if (node.fileRef) desc += ` | ref: ${node.fileRef}`;
    if (node.status === 'rejected') {
      const reason = [...node.history].reverse().find((h) => h.reason)?.reason;
      if (reason) desc += ` | rejected reason: ${reason}`;
      rejectedNodes.push(desc);
    } else {
      activeNodes.push(desc);
    }
  }

  if (activeNodes.length > 0) {
    lines.push(`Known nodes up to Step ${fromSeq}:`, ...activeNodes);
  }
  if (rejectedNodes.length > 0) {
    lines.push(`Already ruled-out / rejected paths up to Step ${fromSeq}:`, ...rejectedNodes);
  }

  if (projection.edges.length > 0) {
    lines.push('Known relations:');
    for (const edge of projection.edges) {
      const lbl = edge.label ? ` (${edge.label})` : '';
      lines.push(`- ${edge.from} --[${edge.kind}]--> ${edge.to}${lbl}`);
    }
  }

  lines.push(
    `Instruction: Continue exploring this forked direction from Step ${fromSeq} (do not assume any unverified conclusions beyond Step ${fromSeq}). Append incremental updates via canvas_graph_patch with artifactId="${projection.artifactId}" and branchId="${newBranch.branchId}".`,
  );
  if (userDirection.trim()) {
    lines.push(`New branch goal: ${userDirection.trim()}`);
  }
  return lines.join('\n');
}

/**
 * Create a new fork branch inside an in-memory `GraphArtifactSnapshot` (used by standalone browser preview).
 */
export function createPreviewForkBranchInSnapshot(
  snapshot: GraphArtifactSnapshot,
  params: {
    fromBranch: string;
    fromSeq: number;
    focusNodeId?: string | null;
    title: string;
    sourceSessionId?: string | null;
    direction?: string;
  },
): {
  nextSnapshot: GraphArtifactSnapshot;
  branch: GraphBranchMeta;
  truncatedContext: string;
} {
  const existingIds = new Set(snapshot.branches.map((b) => b.branchId));
  let idx = 1;
  while (existingIds.has(`fork-${idx}`)) {
    idx += 1;
  }
  const branchId = `fork-${idx}`;
  const now = Date.now();
  const truncatedProjection = projectGraphAtStep(snapshot, params.fromBranch, params.fromSeq);
  const clampedSeq = Math.min(params.fromSeq, truncatedProjection.totalSteps);

  const branch: GraphBranchMeta = {
    branchId,
    title: params.title.trim() || branchId,
    forkedFromBranch: params.fromBranch,
    forkedFromSeq: clampedSeq,
    forkedFromNodeId: params.focusNodeId ?? null,
    sourceSessionId: params.sourceSessionId ?? null,
    createdAt: now,
  };

  const truncatedContext = buildPreviewTruncatedForkContext(
    truncatedProjection,
    branch,
    params.focusNodeId,
    params.direction ?? '',
  );

  // Seed a clean initial exploring step on the new fork branch in preview mode so users can
  // immediately compare `main` vs `fork-N` in browser preview & E2E verification.
  const firstForkSeq = clampedSeq + 1;
  const forkNodeId = `fork-start-${branchId}`;
  const initialForkOps: GraphOpRecord[] = [
    {
      seq: firstForkSeq,
      branchId,
      parentSeq: clampedSeq > 0 ? clampedSeq : null,
      ts: now,
      sessionId: params.sourceSessionId ?? null,
      actor: branch.title,
      note: params.direction?.trim() || branch.title,
      op: {
        op: 'add_node',
        id: forkNodeId,
        title: branch.title,
        summary: params.direction?.trim() || null,
        status: 'active',
        groupId:
          truncatedProjection.nodes.find((n) => n.id === params.focusNodeId)?.groupId ??
          truncatedProjection.groups[truncatedProjection.groups.length - 1]?.id ??
          null,
        sessionId: params.sourceSessionId ?? null,
        tags: [branchId],
      },
    },
  ];

  const anchorNodeId =
    params.focusNodeId && truncatedProjection.nodes.some((n) => n.id === params.focusNodeId)
      ? params.focusNodeId
      : truncatedProjection.nodes[truncatedProjection.nodes.length - 1]?.id ?? null;

  if (anchorNodeId) {
    initialForkOps.push({
      seq: firstForkSeq + 1,
      branchId,
      parentSeq: firstForkSeq,
      ts: now,
      sessionId: params.sourceSessionId ?? null,
      actor: branch.title,
      note: `${branch.title}`,
      op: {
        op: 'add_edge',
        from: anchorNodeId,
        to: forkNodeId,
        kind: 'evolves_to',
        label: branchId,
      },
    });
  }

  const nextBranches = [...snapshot.branches, branch];
  const nextOpsByBranch: Record<string, GraphOpRecord[]> = {
    ...snapshot.opsByBranch,
    [branchId]: initialForkOps,
  };
  const nextProjection = projectGraphAtStep(
    {
      artifactId: snapshot.artifactId,
      branches: nextBranches,
      opsByBranch: nextOpsByBranch,
    },
    branchId,
  );

  return {
    nextSnapshot: {
      artifactId: snapshot.artifactId,
      activeBranchId: branchId,
      branches: nextBranches,
      opsByBranch: nextOpsByBranch,
      projection: nextProjection,
    },
    branch,
    truncatedContext,
  };
}
