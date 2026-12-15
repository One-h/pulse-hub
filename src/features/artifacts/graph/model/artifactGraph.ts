import { widgetSchemaHelpers } from '@features/widgets';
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
  RichBlock,
  RichSketchBlock,
  RichTableColumn,
} from '@contracts';
import { getCurrentLocale, getDictionary, type ResolvedLocale } from '@shared/i18n';
import type { Point2D } from '@shared/lib/math';
import {
  computeGestureZoomFactor,
  computeWheelZoomFactor,
  isWebKitGestureDedupActive,
  normalizeWheelDelta,
  WEBKIT_GESTURE_DEDUP_WINDOW_MS,
  type WheelPageSize,
} from '@shared/lib/wheel';

export {
  computeGestureZoomFactor,
  computeWheelZoomFactor,
  isWebKitGestureDedupActive,
  normalizeWheelDelta,
  WEBKIT_GESTURE_DEDUP_WINDOW_MS,
};

export const DEFAULT_GRAPH_BRANCH_ID = 'main';
export const GRAPH_MIN_ZOOM = 0.28;
export const GRAPH_MAX_ZOOM = 2.0;
export const GRAPH_READABLE_MIN_SCALE = 0.85;
export const GRAPH_READABLE_SCROLL_MIN_NODES = 7;

export type GraphLayoutDirection = 'LR' | 'TB';
export type GraphLayoutDirectionPreference = 'auto' | GraphLayoutDirection;
export type GraphViewMode = 'fit' | 'readable' | 'manual';
export type GraphViewModePreference = 'auto' | GraphViewMode;

export interface GraphViewportTransform {
  scale: number;
  x: number;
  y: number;
}

export interface GraphCausalChain {
  focusNodeId: string;
  upstreamNodeIds: Set<string>;
  downstreamNodeIds: Set<string>;
  highlightedNodeIds: Set<string>;
  highlightedEdgeIds: Set<string>;
}

export interface GraphStepMotionMeta {
  stepSeq: number;
  addedNodeIds: string[];
  statusChangedNodeIds: string[];
  addedGroupIds: string[];
  addedEdgeKeys: string[];
  changedEdgeKeys: string[];
  isMilestoneStep: boolean;
  activeMilestone: GraphMilestone | null;
}

export interface ComputeGraphLayoutOptions {
  hideRejected?: boolean;
  compact?: boolean;
  defaultGroupTitle?: string;
  direction?: GraphLayoutDirection;
  previousProjection?: GraphProjection | null;
  motionMeta?: GraphStepMotionMeta | null;
}

export interface GraphNodeLayout {
  node: GraphNode;
  x: number;
  y: number;
  w: number;
  h: number;
  column: number;
  row: number;
  isChanged: boolean;
  isAdded: boolean;
  isStatusChanged: boolean;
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
  isAdded: boolean;
  isFallback?: boolean;
}

export interface GraphEdgeLayout {
  edge: GraphEdge;
  path: string;
  labelX: number;
  labelY: number;
  isChanged: boolean;
  isAdded: boolean;
}

export interface GraphSceneLayout {
  direction: GraphLayoutDirection;
  width: number;
  height: number;
  groups: GraphGroupZoneLayout[];
  nodes: GraphNodeLayout[];
  edges: GraphEdgeLayout[];
  motion: GraphStepMotionMeta;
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

function dedupeStrings(values: Iterable<string>): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const val of values) {
    if (!seen.has(val)) {
      seen.add(val);
      result.push(val);
    }
  }
  return result;
}

function hasNodeStatusChangedAtStep(
  node: GraphNode,
  stepSeq: number,
  lastStep?: GraphOpRecord | null,
): boolean {
  if (node.createdSeq >= stepSeq || node.updatedSeq !== stepSeq) {
    return false;
  }

  let statusAtStep: GraphNodeStatus | null = null;
  let statusBeforeStep: GraphNodeStatus | null = null;

  const history = node.history ?? [];
  for (const entry of history) {
    if (entry.status == null) continue;
    if (entry.seq < stepSeq) {
      statusBeforeStep = entry.status;
    } else if (entry.seq === stepSeq) {
      statusAtStep = entry.status;
    }
  }

  if (statusAtStep != null && statusBeforeStep != null) {
    return statusAtStep !== statusBeforeStep;
  }

  if (history.length === 0 && lastStep && lastStep.seq === stepSeq) {
    if (
      (lastStep.op.op === 'update_node' || lastStep.op.op === 'add_node') &&
      lastStep.op.id === node.id &&
      lastStep.op.status != null
    ) {
      return true;
    }
  }

  return false;
}

/**
 * Pure deterministic classifier that distinguishes newly added nodes/groups/edges,
 * status transitions on existing nodes, changed edges, and milestone arrivals for
 * both single-step inspection and multi-op forward deltas.
 */
export function computeGraphStepMotionMeta(
  projection: GraphProjection | null | undefined,
  previousProjection?: GraphProjection | null,
): GraphStepMotionMeta {
  if (!projection || projection.stepSeq <= 0) {
    return {
      stepSeq: projection?.stepSeq ?? 0,
      addedNodeIds: [],
      statusChangedNodeIds: [],
      addedGroupIds: [],
      addedEdgeKeys: [],
      changedEdgeKeys: [],
      isMilestoneStep: false,
      activeMilestone: null,
    };
  }

  const stepSeq = projection.stepSeq;
  const isForwardDelta = Boolean(
    previousProjection &&
      previousProjection.branchId === projection.branchId &&
      previousProjection.stepSeq < stepSeq,
  );

  const projGroups = projection.groups ?? [];
  const projNodes = projection.nodes ?? [];
  const projEdges = projection.edges ?? [];
  const projMilestones = projection.milestones ?? [];
  const projChangedEdgeIds = projection.changedEdgeIds ?? [];

  if (isForwardDelta && previousProjection) {
    const prevGroupIds = new Set((previousProjection.groups ?? []).map((g) => g.id));
    const prevNodeStatusById = new Map<string, GraphNodeStatus>(
      (previousProjection.nodes ?? []).map((n) => [n.id, n.status]),
    );
    const prevEdgeIds = new Set((previousProjection.edges ?? []).map((e) => e.id));

    const addedGroupIds = projGroups
      .filter((g) => !prevGroupIds.has(g.id))
      .map((g) => g.id);

    const addedNodeIds: string[] = [];
    const statusChangedNodeIds: string[] = [];
    for (const node of projNodes) {
      const prevStatus = prevNodeStatusById.get(node.id);
      if (prevStatus === undefined) {
        addedNodeIds.push(node.id);
      } else if (prevStatus !== node.status) {
        statusChangedNodeIds.push(node.id);
      }
    }

    const addedEdgeKeys = projEdges
      .filter((e) => !prevEdgeIds.has(e.id))
      .map((e) => e.id);

    const edgeIdSet = new Set(projEdges.map((e) => e.id));
    const changedEdgeKeys = dedupeStrings([
      ...addedEdgeKeys,
      ...projChangedEdgeIds.filter((id) => edgeIdSet.has(id)),
    ]);

    const reachedMilestones = projMilestones.filter(
      (m) => m.seq > previousProjection.stepSeq && m.seq <= stepSeq,
    );
    const activeMilestone =
      reachedMilestones.length > 0 ? reachedMilestones[reachedMilestones.length - 1] : null;
    const isMilestoneStep =
      Boolean(activeMilestone) || projection.lastStep?.op.op === 'mark_milestone';

    return {
      stepSeq,
      addedNodeIds,
      statusChangedNodeIds,
      addedGroupIds,
      addedEdgeKeys,
      changedEdgeKeys,
      isMilestoneStep,
      activeMilestone,
    };
  }

  const addedGroupIds = projGroups
    .filter((g) => g.createdSeq === stepSeq)
    .map((g) => g.id);
  const addedNodeIds = projNodes
    .filter((n) => n.createdSeq === stepSeq)
    .map((n) => n.id);
  const statusChangedNodeIds = projNodes
    .filter((n) => hasNodeStatusChangedAtStep(n, stepSeq, projection.lastStep))
    .map((n) => n.id);
  const addedEdgeKeys = projEdges
    .filter((e) => e.createdSeq === stepSeq)
    .map((e) => e.id);
  const edgeIdSet = new Set(projEdges.map((e) => e.id));
  const changedEdgeKeys = dedupeStrings([
    ...addedEdgeKeys,
    ...projChangedEdgeIds.filter((id) => edgeIdSet.has(id)),
  ]);

  const stepMilestones = projMilestones.filter((m) => m.seq === stepSeq);
  const activeMilestone =
    stepMilestones.length > 0 ? stepMilestones[stepMilestones.length - 1] : null;
  const isMilestoneStep =
    Boolean(activeMilestone) || projection.lastStep?.op.op === 'mark_milestone';

  return {
    stepSeq,
    addedNodeIds,
    statusChangedNodeIds,
    addedGroupIds,
    addedEdgeKeys,
    changedEdgeKeys,
    isMilestoneStep,
    activeMilestone,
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
  const allOps = resolveBranchOps(snapshot.branches ?? [], snapshot.opsByBranch ?? {}, branchId);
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
        const opBlocks = Array.isArray(op.blocks) ? [...op.blocks] : [];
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
          ...(opBlocks.length > 0 ? { blocks: opBlocks } : {}),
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
          if (opBlocks.length > 0) existing.blocks = opBlocks;
          existing.updatedSeq = record.seq;
          (existing.history ??= []).push(histEntry);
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
            ...(opBlocks.length > 0 ? { blocks: opBlocks } : {}),
            createdSeq: record.seq,
            updatedSeq: record.seq,
            history: [histEntry],
          });
        }
        changedNodeIds.push(op.id);
        break;
      }
      case 'update_node': {
        const hasBlocksUpdate = Array.isArray(op.blocks);
        const updatedBlocks = hasBlocksUpdate ? [...op.blocks!] : null;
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
          ...(hasBlocksUpdate ? { blocks: updatedBlocks } : {}),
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
          if (hasBlocksUpdate) existing.blocks = updatedBlocks ?? [];
          existing.updatedSeq = record.seq;
          (existing.history ??= []).push(histEntry);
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
            ...(updatedBlocks && updatedBlocks.length > 0 ? { blocks: updatedBlocks } : {}),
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

function buildRoundedOrthogonalPath(points: ReadonlyArray<Point2D>, radius = 12): string {
  if (points.length === 0) return '';
  if (points.length === 1) return `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)}`;
  if (points.length === 2) {
    return `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)} L ${points[1].x.toFixed(1)} ${points[1].y.toFixed(1)}`;
  }

  const cmds: string[] = [`M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)}`];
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
      cmds.push(`L ${curr.x.toFixed(1)} ${curr.y.toFixed(1)}`);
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

function buildSmoothCubicPath(p0: Point2D, p1: Point2D, p2: Point2D, p3: Point2D): string {
  return `M ${p0.x.toFixed(1)} ${p0.y.toFixed(1)} C ${p1.x.toFixed(1)} ${p1.y.toFixed(1)}, ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}, ${p3.x.toFixed(1)} ${p3.y.toFixed(1)}`;
}

function evaluateCubicBezier(p0: Point2D, p1: Point2D, p2: Point2D, p3: Point2D, t = 0.5): Point2D {
  const mt = 1 - t;
  const mt2 = mt * mt;
  const t2 = t * t;
  return {
    x: mt2 * mt * p0.x + 3 * mt2 * t * p1.x + 3 * mt * t2 * p2.x + t2 * t * p3.x,
    y: mt2 * mt * p0.y + 3 * mt2 * t * p1.y + 3 * mt * t2 * p2.y + t2 * t * p3.y,
  };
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
  if (queue.length === 0 && nodes.length > 0) {
    // Cyclic graph with no zero-indegree root: seed from the earliest node so layers remain readable.
    rank.set(nodes[0].id, 0);
    queue.push(nodes[0].id);
  }

  let head = 0;
  const visited = new Set<string>(queue);
  while (head < queue.length) {
    const cur = queue[head++];
    const curRank = rank.get(cur) ?? 0;
    for (const nxt of adj.get(cur) ?? []) {
      if (visited.has(nxt)) continue;
      const nextRank = Math.max(rank.get(nxt) ?? 0, curRank + 1);
      rank.set(nxt, nextRank);
      const deg = (inDegree.get(nxt) ?? 1) - 1;
      inDegree.set(nxt, deg);
      if (deg <= 0) {
        visited.add(nxt);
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
 * Compute Auto-Fit scale & centered translation for a graph scene within a container viewport.
 */
export function computeGraphFitTransform(
  containerWidth: number,
  containerHeight: number,
  sceneWidth: number,
  sceneHeight: number,
  options: { padding?: number; maxScale?: number; minScale?: number } = {},
): GraphViewportTransform {
  const padding = options.padding ?? 16;
  const minScale = options.minScale ?? GRAPH_MIN_ZOOM;
  const maxScale = options.maxScale ?? 1;

  if (
    !Number.isFinite(containerWidth) ||
    !Number.isFinite(containerHeight) ||
    !Number.isFinite(sceneWidth) ||
    !Number.isFinite(sceneHeight) ||
    containerWidth <= 0 ||
    containerHeight <= 0 ||
    sceneWidth <= 0 ||
    sceneHeight <= 0
  ) {
    return { scale: 1, x: 0, y: 0 };
  }

  const availW = Math.max(40, containerWidth - padding * 2);
  const availH = Math.max(40, containerHeight - padding * 2);
  const rawScale = Math.min(maxScale, availW / sceneWidth, availH / sceneHeight);
  const clamped = Math.max(minScale, Math.min(maxScale, rawScale));
  const scale = Math.round(clamped * 1000) / 1000;

  const scaledW = sceneWidth * scale;
  const scaledH = sceneHeight * scale;
  const x = scaledW <= containerWidth ? Math.round((containerWidth - scaledW) / 2) : padding;
  const y = scaledH <= containerHeight ? Math.round((containerHeight - scaledH) / 2) : padding;

  return { scale, x, y };
}

export interface GraphReadableScrollOptions {
  padding?: number;
  minScale?: number;
  maxScale?: number;
  focusTarget?: 'top' | 'latest';
  targetNode?: { x: number; y: number; w: number; h: number } | null;
}

/**
 * Determine whether a Living Graph should default to Readable Vertical Scroll Mode
 * instead of shrinking the entire graph below readable font sizes.
 */
export function shouldDefaultToReadableGraphMode(params: {
  visibleNodeCount: number;
  fitScale: number;
}): boolean {
  return (
    params.visibleNodeCount >= GRAPH_READABLE_SCROLL_MIN_NODES &&
    Number.isFinite(params.fitScale) &&
    params.fitScale < GRAPH_READABLE_MIN_SCALE
  );
}

/**
 * Compute a readable viewport transform with a strict minimum scale floor (`>= 0.85`),
 * fitting horizontally when possible and anchoring vertically either at the top or around
 * the target latest/milestone node for smooth vertical scrolling.
 */
export function computeGraphReadableScrollTransform(
  containerWidth: number,
  containerHeight: number,
  sceneWidth: number,
  sceneHeight: number,
  options: GraphReadableScrollOptions = {},
): GraphViewportTransform {
  const padding = options.padding ?? 16;
  const minScale = options.minScale ?? GRAPH_READABLE_MIN_SCALE;
  const maxScale = options.maxScale ?? 1;

  if (
    !Number.isFinite(containerWidth) ||
    !Number.isFinite(containerHeight) ||
    !Number.isFinite(sceneWidth) ||
    !Number.isFinite(sceneHeight) ||
    containerWidth <= 0 ||
    containerHeight <= 0 ||
    sceneWidth <= 0 ||
    sceneHeight <= 0
  ) {
    return { scale: 1, x: 0, y: 0 };
  }

  const availW = Math.max(40, containerWidth - padding * 2);
  const rawWidthScale = availW / sceneWidth;
  const clamped = Math.max(minScale, Math.min(maxScale, rawWidthScale));
  const scale = Math.round(clamped * 1000) / 1000;

  const scaledW = sceneWidth * scale;
  const scaledH = sceneHeight * scale;

  let x: number;
  if (scaledW <= containerWidth) {
    x = Math.round((containerWidth - scaledW) / 2);
  } else if (options.targetNode) {
    const nodeCenterX = (options.targetNode.x + options.targetNode.w / 2) * scale;
    const minX = containerWidth - scaledW - padding;
    const maxX = padding;
    x = Math.round(Math.max(minX, Math.min(maxX, containerWidth / 2 - nodeCenterX)));
  } else {
    x = padding;
  }

  let y: number;
  if (scaledH <= containerHeight) {
    y = Math.round((containerHeight - scaledH) / 2);
  } else if (options.focusTarget === 'latest' && options.targetNode) {
    const nodeCenterY = (options.targetNode.y + options.targetNode.h / 2) * scale;
    const minY = containerHeight - scaledH - padding;
    const maxY = padding;
    y = Math.round(Math.max(minY, Math.min(maxY, containerHeight * 0.52 - nodeCenterY)));
  } else {
    y = padding;
  }

  return { scale, x, y };
}

/**
 * Clamp a readable-scroll viewport transform within safe horizontal & vertical scroll bounds.
 */
export function clampGraphScrollViewport(
  viewport: GraphViewportTransform,
  containerWidth: number,
  containerHeight: number,
  sceneWidth: number,
  sceneHeight: number,
  padding = 16,
): GraphViewportTransform {
  if (
    containerWidth <= 0 ||
    containerHeight <= 0 ||
    sceneWidth <= 0 ||
    sceneHeight <= 0 ||
    !Number.isFinite(viewport.scale) ||
    viewport.scale <= 0
  ) {
    return viewport;
  }
  const scaledW = sceneWidth * viewport.scale;
  const scaledH = sceneHeight * viewport.scale;

  const x =
    scaledW <= containerWidth
      ? Math.round((containerWidth - scaledW) / 2)
      : Math.round(
          Math.max(containerWidth - scaledW - padding, Math.min(padding, viewport.x)),
        );
  const y =
    scaledH <= containerHeight
      ? Math.round((containerHeight - scaledH) / 2)
      : Math.round(
          Math.max(containerHeight - scaledH - padding, Math.min(padding, viewport.y)),
        );

  return { scale: viewport.scale, x, y };
}

/**
 * Select the most relevant latest / active / milestone node to focus when jumping to latest.
 */
export function findLatestGraphFocusNode(
  layout: GraphSceneLayout | null | undefined,
): GraphNodeLayout | null {
  if (!layout || layout.nodes.length === 0) return null;

  const byId = new Map<string, GraphNodeLayout>(layout.nodes.map((nl) => [nl.node.id, nl]));
  for (let i = layout.motion.addedNodeIds.length - 1; i >= 0; i -= 1) {
    const match = byId.get(layout.motion.addedNodeIds[i]);
    if (match) return match;
  }
  for (let i = layout.motion.statusChangedNodeIds.length - 1; i >= 0; i -= 1) {
    const match = byId.get(layout.motion.statusChangedNodeIds[i]);
    if (match) return match;
  }

  const pickBest = (candidates: readonly GraphNodeLayout[]): GraphNodeLayout | null => {
    if (candidates.length === 0) return null;
    let best = candidates[0];
    for (let i = 1; i < candidates.length; i += 1) {
      const cand = candidates[i];
      if (
        cand.node.updatedSeq > best.node.updatedSeq ||
        (cand.node.updatedSeq === best.node.updatedSeq &&
          (cand.y + cand.h > best.y + best.h ||
            (cand.y + cand.h === best.y + best.h && cand.x + cand.w > best.x + best.w)))
      ) {
        best = cand;
      }
    }
    return best;
  };

  const priority = layout.nodes.filter(
    (nl) => nl.node.status === 'active' || nl.node.status === 'blocked' || nl.node.status === 'decided',
  );
  return pickBest(priority) ?? pickBest(layout.nodes);
}

/**
 * Clamp a manual zoom scale to safe visual bounds.
 */
export function clampGraphZoom(scale: number): number {
  if (!Number.isFinite(scale)) return 1;
  return Math.round(Math.max(GRAPH_MIN_ZOOM, Math.min(GRAPH_MAX_ZOOM, scale)) * 1000) / 1000;
}

/**
 * Translate a Living Graph viewport by normalized `(dx, dy)` screen-space deltas.
 * Returns the exact same reference on zero or non-finite deltas for 0-work idle rendering.
 */
export function panGraphViewport(
  viewport: GraphViewportTransform,
  dx: number,
  dy: number,
): GraphViewportTransform {
  const safeDx = Number.isFinite(dx) ? dx : 0;
  const safeDy = Number.isFinite(dy) ? dy : 0;
  if (
    (safeDx === 0 && safeDy === 0) ||
    !Number.isFinite(viewport.x) ||
    !Number.isFinite(viewport.y) ||
    !Number.isFinite(viewport.scale)
  ) {
    return viewport;
  }
  const nextX = viewport.x + safeDx;
  const nextY = viewport.y + safeDy;
  return {
    scale: viewport.scale,
    x: nextX === 0 ? 0 : nextX,
    y: nextY === 0 ? 0 : nextY,
  };
}

/**
 * Zoom a Living Graph viewport by `factor` anchored at stage-local `(anchorX, anchorY)`,
 * keeping the underlying graph point stationary under the pointer and clamping scale
 * strictly within `[minScale, maxScale]` (defaulting to `[GRAPH_MIN_ZOOM, GRAPH_MAX_ZOOM]`).
 */
export function zoomGraphViewportAt(
  viewport: GraphViewportTransform,
  factor: number,
  anchorX: number,
  anchorY: number,
  minScale = GRAPH_MIN_ZOOM,
  maxScale = GRAPH_MAX_ZOOM,
): GraphViewportTransform {
  if (
    !Number.isFinite(factor) ||
    factor <= 0 ||
    factor === 1 ||
    !Number.isFinite(anchorX) ||
    !Number.isFinite(anchorY) ||
    !Number.isFinite(viewport.scale) ||
    viewport.scale <= 0 ||
    !Number.isFinite(viewport.x) ||
    !Number.isFinite(viewport.y)
  ) {
    return viewport;
  }
  const rawMin = Number.isFinite(minScale) && minScale > 0 ? minScale : GRAPH_MIN_ZOOM;
  const rawMax = Number.isFinite(maxScale) && maxScale > 0 ? maxScale : GRAPH_MAX_ZOOM;
  const safeMin = Math.min(rawMin, rawMax);
  const safeMax = Math.max(rawMin, rawMax);
  const nextScale = Math.max(safeMin, Math.min(safeMax, viewport.scale * factor));
  if (Math.abs(nextScale - viewport.scale) < 1e-9) {
    return viewport;
  }
  const ratio = nextScale / viewport.scale;
  const nextX = anchorX - (anchorX - viewport.x) * ratio;
  const nextY = anchorY - (anchorY - viewport.y) * ratio;
  return {
    scale: nextScale,
    x: nextX === 0 ? 0 : nextX,
    y: nextY === 0 ? 0 : nextY,
  };
}

/**
 * Normalize a wheel event into CSS pixel scroll deltas for graph panning,
 * mapping `Shift + vertical wheel` into horizontal pan when the platform does not swap axes.
 */
export function resolveGraphWheelPanDelta(
  deltaX: number,
  deltaY: number,
  deltaMode = 0,
  options?: { shiftKey?: boolean; pageSize?: WheelPageSize },
): { dx: number; dy: number } {
  const { dx, dy } = normalizeWheelDelta(deltaX, deltaY, deltaMode, options?.pageSize);
  if (options?.shiftKey && dx === 0 && dy !== 0) {
    return { dx: dy, dy: 0 };
  }
  return { dx, dy };
}

/**
 * Resolve the effective layout direction (`LR` or `TB`), choosing the direction that yields
 * a significantly higher Auto-Fit scale when preference is `'auto'` and container bounds exist.
 */
export function resolveGraphLayoutDirection(
  projection: GraphProjection | null | undefined,
  options: {
    hideRejected?: boolean;
    compact?: boolean;
    defaultGroupTitle?: string;
    containerWidth?: number;
    containerHeight?: number;
    preference?: GraphLayoutDirectionPreference;
  } = {},
): GraphLayoutDirection {
  if (options.preference === 'LR' || options.preference === 'TB') {
    return options.preference;
  }
  if (!projection || (projection.nodes ?? []).length === 0) {
    return 'LR';
  }
  const cw = options.containerWidth ?? 0;
  const ch = options.containerHeight ?? 0;
  if (cw <= 0 || ch <= 0) {
    return 'LR';
  }
  const lr = computeGraphLayout(projection, {
    hideRejected: options.hideRejected,
    compact: options.compact,
    defaultGroupTitle: options.defaultGroupTitle,
    direction: 'LR',
  });
  const tb = computeGraphLayout(projection, {
    hideRejected: options.hideRejected,
    compact: options.compact,
    defaultGroupTitle: options.defaultGroupTitle,
    direction: 'TB',
  });
  const pad = options.compact ? 14 : 24;
  const fitLR = computeGraphFitTransform(cw, ch, lr.width, lr.height, { padding: pad });
  const fitTB = computeGraphFitTransform(cw, ch, tb.width, tb.height, { padding: pad });

  // Slight hysteresis in favor of LR to avoid oscillation on near-square viewports.
  return fitTB.scale > fitLR.scale * 1.12 ? 'TB' : 'LR';
}

/**
 * Compute all upstream ancestors, downstream descendants, and causal edges connected to `focusNodeId`.
 * Cycle-safe and diamond-DAG accurate.
 */
export function computeGraphCausalChain(
  nodes: readonly GraphNode[],
  edges: readonly GraphEdge[],
  focusNodeId: string | null | undefined,
): GraphCausalChain | null {
  if (!focusNodeId) return null;
  const nodeIds = new Set(nodes.map((n) => n.id));
  if (!nodeIds.has(focusNodeId)) return null;

  const forwardAdj = new Map<string, Array<{ to: string; edgeId: string }>>();
  const reverseAdj = new Map<string, Array<{ from: string; edgeId: string }>>();
  for (const id of nodeIds) {
    forwardAdj.set(id, []);
    reverseAdj.set(id, []);
  }
  for (const edge of edges) {
    if (!nodeIds.has(edge.from) || !nodeIds.has(edge.to)) continue;
    forwardAdj.get(edge.from)!.push({ to: edge.to, edgeId: edge.id });
    reverseAdj.get(edge.to)!.push({ from: edge.from, edgeId: edge.id });
  }

  const upstreamNodeIds = new Set<string>();
  const downstreamNodeIds = new Set<string>();
  const highlightedEdgeIds = new Set<string>();

  // Traverse upstream (reverse edges)
  const upVisited = new Set<string>([focusNodeId]);
  const upQueue: string[] = [focusNodeId];
  let upHead = 0;
  while (upHead < upQueue.length) {
    const cur = upQueue[upHead++];
    for (const incoming of reverseAdj.get(cur) ?? []) {
      highlightedEdgeIds.add(incoming.edgeId);
      if (!upVisited.has(incoming.from)) {
        upVisited.add(incoming.from);
        upstreamNodeIds.add(incoming.from);
        upQueue.push(incoming.from);
      }
    }
  }

  // Traverse downstream (forward edges)
  const downVisited = new Set<string>([focusNodeId]);
  const downQueue: string[] = [focusNodeId];
  let downHead = 0;
  while (downHead < downQueue.length) {
    const cur = downQueue[downHead++];
    for (const outgoing of forwardAdj.get(cur) ?? []) {
      highlightedEdgeIds.add(outgoing.edgeId);
      if (!downVisited.has(outgoing.to)) {
        downVisited.add(outgoing.to);
        downstreamNodeIds.add(outgoing.to);
        downQueue.push(outgoing.to);
      }
    }
  }

  const highlightedNodeIds = new Set<string>([
    focusNodeId,
    ...upstreamNodeIds,
    ...downstreamNodeIds,
  ]);

  return {
    focusNodeId,
    upstreamNodeIds,
    downstreamNodeIds,
    highlightedNodeIds,
    highlightedEdgeIds,
  };
}

/**
 * Format a `fileRef` path into a compact chip label (preserving basename and line number).
 */
export function formatCompactFileRef(fileRef: string): string {
  const trimmed = fileRef.trim();
  if (!trimmed) return '';
  const parts = trimmed.replace(/\\/g, '/').split('/').filter(Boolean);
  if (parts.length <= 1) return trimmed;
  const tail = parts[parts.length - 1];
  const parent = parts[parts.length - 2];
  const twoSegments = `${parent}/${tail}`;
  return twoSegments.length <= 26 ? twoSegments : tail;
}

/**
 * Estimate SVG pill width for an edge label so capsule backgrounds fit both CJK and Latin text.
 */
export function estimateEdgeLabelPillWidth(label: string): number {
  let units = 0;
  for (const ch of label) {
    units += /[\u3000-\u9fff\uff00-\uffef]/.test(ch) ? 10.5 : 6.2;
  }
  return Math.max(36, Math.ceil(units + 16));
}

const RICH_NODE_MAX_ESTIMATE_DEPTH = 4;

export interface GraphNodeSize {
  w: number;
  h: number;
}

function estimateCompactTextUnits(raw: unknown): number {
  if (typeof raw !== 'string') return 0;
  let units = 0;
  for (const ch of raw) {
    units += /[\u3000-\u9fff\uff00-\uffef]/.test(ch) ? 1.7 : 1;
  }
  return units;
}

function estimateSingleBlockSize(
  rawBlock: RichBlock | unknown,
  compact: boolean,
  depth = 0,
): { w: number; h: number } {
  if (!isRecord(rawBlock) || typeof rawBlock.type !== 'string' || depth > RICH_NODE_MAX_ESTIMATE_DEPTH) {
    return { w: compact ? 200 : 228, h: compact ? 32 : 36 };
  }

  const minRichW = compact ? 220 : 252;
  const maxRichW = compact ? 396 : 456;
  const clampW = (val: number) => Math.max(minRichW, Math.min(maxRichW, Math.round(val)));

  switch (rawBlock.type) {
    case 'kpi': {
      if (Array.isArray(rawBlock.items) && rawBlock.items.length > 0) {
        const cols = Math.max(
          1,
          Math.min(
            4,
            Math.round(
              typeof rawBlock.columns === 'number'
                ? rawBlock.columns
                : Math.min(3, rawBlock.items.length),
            ),
          ),
        );
        const rows = Math.max(1, Math.ceil(rawBlock.items.length / cols));
        const hasLabel = typeof rawBlock.label === 'string' && rawBlock.label.trim().length > 0;
        const w = clampW(cols * (compact ? 116 : 132) + 18);
        const h = (hasLabel ? 16 : 0) + rows * (compact ? 46 : 54) + Math.max(0, rows - 1) * 6;
        return { w, h };
      }
      const hasHint = typeof rawBlock.hint === 'string' && rawBlock.hint.trim().length > 0;
      const valUnits = estimateCompactTextUnits(String(rawBlock.value ?? ''));
      const lblUnits = estimateCompactTextUnits(rawBlock.label);
      const w = Math.max(compact ? 116 : 132, Math.min(220, Math.max(valUnits * 10, lblUnits * 6.5) + 34));
      const h = (compact ? 46 : 54) + (hasHint ? 13 : 0);
      return { w, h };
    }
    case 'progress':
      return { w: compact ? 228 : 260, h: compact ? 32 : 36 };
    case 'sparkline': {
      const hasHeader = Boolean(rawBlock.label || rawBlock.valueLabel);
      const rawH = typeof rawBlock.height === 'number' && Number.isFinite(rawBlock.height) ? rawBlock.height : 34;
      const chartH = Math.max(24, Math.min(compact ? 36 : 48, rawH));
      return { w: compact ? 236 : 268, h: (hasHeader ? 18 : 0) + chartH + 14 };
    }
    case 'bar_chart': {
      const items = Array.isArray(rawBlock.items) ? rawBlock.items : [];
      const count = Math.max(1, Math.min(items.length, 6));
      const hasCompare = items.some((it) => isRecord(it) && typeof it.compareValue === 'number');
      const hasLabel = typeof rawBlock.label === 'string' && rawBlock.label.trim().length > 0;
      if (rawBlock.orientation === 'vertical') {
        const w = clampW(Math.max(compact ? 248 : 284, count * (compact ? 52 : 60) + 36));
        return { w, h: (hasLabel ? 18 : 0) + (compact ? 108 : 124) };
      }
      const w = clampW((compact ? 268 : 308) + (hasCompare ? 38 : 0));
      const h = (hasLabel ? 18 : 0) + count * (compact ? 24 : 28) + 16;
      return { w, h };
    }
    case 'status_grid': {
      const cols = Math.max(1, Math.min(4, Math.round(typeof rawBlock.columns === 'number' ? rawBlock.columns : 2)));
      const items = Array.isArray(rawBlock.items) ? rawBlock.items : [];
      const rows = Math.max(1, Math.min(4, Math.ceil(items.length / cols)));
      const hasLabel = typeof rawBlock.label === 'string' && rawBlock.label.trim().length > 0;
      const w = clampW(cols * (compact ? 116 : 132) + 18);
      const h = (hasLabel ? 16 : 0) + rows * (compact ? 26 : 30) + 12;
      return { w, h };
    }
    case 'table': {
      const cols = Array.isArray(rawBlock.columns)
        ? (rawBlock.columns as RichTableColumn[])
        : [];
      const rows = Array.isArray(rawBlock.rows) ? rawBlock.rows : [];
      const colCount = Math.max(1, cols.length);
      const hasLabel = typeof rawBlock.label === 'string' && rawBlock.label.trim().length > 0;
      let colUnitsSum = 0;
      for (const col of cols) {
        colUnitsSum += Math.max(6, Math.min(18, estimateCompactTextUnits(col?.label)));
      }
      const estW = Math.max(
        colCount * (compact ? 74 : 84) + 22,
        colUnitsSum * (compact ? 7.2 : 8.2) + colCount * 16 + 18,
      );
      const visibleRows = Math.min(rows.length, 6);
      const overflowExtra = rows.length > 6 ? 20 : 0;
      const h =
        (hasLabel ? 16 : 0) +
        (compact ? 24 : 28) +
        visibleRows * (compact ? 22 : 25) +
        overflowExtra +
        10;
      return { w: clampW(estW), h };
    }
    case 'callout': {
      const detail = typeof rawBlock.detail === 'string' ? rawBlock.detail.trim() : '';
      const detailLines = detail ? Math.min(3, Math.max(1, Math.ceil(estimateCompactTextUnits(detail) / 36))) : 0;
      const w = clampW(detail ? (compact ? 264 : 304) : (compact ? 236 : 272));
      const h = (compact ? 32 : 38) + detailLines * (compact ? 14 : 16);
      return { w, h };
    }
    case 'checklist': {
      const items = Array.isArray(rawBlock.items) ? rawBlock.items : [];
      const count = Math.max(1, Math.min(items.length, 6));
      const hasHeader = Boolean(rawBlock.label || items.length > 0);
      return {
        w: clampW(compact ? 248 : 282),
        h: (hasHeader ? 20 : 0) + count * (compact ? 21 : 24) + 12,
      };
    }
    case 'timeline': {
      const items = Array.isArray(rawBlock.items) ? rawBlock.items : [];
      const count = Math.max(1, Math.min(items.length, 5));
      const hasLabel = typeof rawBlock.label === 'string' && rawBlock.label.trim().length > 0;
      return {
        w: clampW(compact ? 260 : 298),
        h: (hasLabel ? 18 : 0) + count * (compact ? 32 : 36) + 12,
      };
    }
    case 'log': {
      const entries = Array.isArray(rawBlock.entries) ? rawBlock.entries : [];
      const visible = Math.max(1, Math.min(entries.length, 6));
      const rawMaxH = typeof rawBlock.maxHeight === 'number' && Number.isFinite(rawBlock.maxHeight) ? rawBlock.maxHeight : 96;
      const bodyH = Math.min(compact ? 96 : 128, Math.min(rawMaxH, visible * 16 + 16));
      return { w: clampW(compact ? 276 : 316), h: 24 + bodyH };
    }
    case 'markdown': {
      const content = typeof rawBlock.content === 'string' ? rawBlock.content.trim() : '';
      const hasMdTable = content.includes('|') && content.includes('---');
      const rawLines = content ? content.split(/\r?\n/) : [];
      let lineCount = 0;
      for (const line of rawLines) {
        lineCount += Math.max(1, Math.ceil(estimateCompactTextUnits(line) / 38));
      }
      const clampedLines = Math.max(1, Math.min(lineCount, 7));
      return {
        w: clampW(hasMdTable ? (compact ? 320 : 368) : (compact ? 256 : 292)),
        h: clampedLines * (compact ? 15 : 17) + 10,
      };
    }
    case 'image': {
      const rawH = typeof rawBlock.height === 'number' && Number.isFinite(rawBlock.height) ? rawBlock.height : 96;
      const imgH = Math.max(52, Math.min(compact ? 116 : 144, rawH));
      const hasCaption = typeof rawBlock.caption === 'string' && rawBlock.caption.trim().length > 0;
      return { w: clampW(compact ? 252 : 288), h: imgH + (hasCaption ? 18 : 0) + 10 };
    }
    case 'media_compare': {
      const hasLabel = typeof rawBlock.label === 'string' && rawBlock.label.trim().length > 0;
      const isGallery = rawBlock.mode === 'gallery' || (!rawBlock.before && !rawBlock.after && Array.isArray(rawBlock.items));
      return {
        w: clampW(compact ? 304 : 352),
        h: (hasLabel ? 18 : 0) + (isGallery ? (compact ? 102 : 118) : (compact ? 114 : 132)),
      };
    }
    case 'flow':
    case 'diagram': {
      const hasLabel = typeof rawBlock.label === 'string' && rawBlock.label.trim().length > 0;
      return { w: clampW(compact ? 296 : 344), h: (hasLabel ? 18 : 0) + (compact ? 104 : 122) };
    }
    case 'sketch': {
      const normalized = widgetSchemaHelpers.layoutSketchBlock(
        rawBlock as unknown as RichSketchBlock,
      );
      const w = clampW(compact ? 320 : 372);
      const aspectH = Math.round(((w - 16) * normalized.height) / Math.max(120, normalized.width));
      const maxSketchH = normalized.layout === 'stack' ? (compact ? 250 : 320) : (compact ? 196 : 236);
      return {
        w,
        h: 26 + Math.max(96, Math.min(maxSketchH, aspectH)),
      };
    }
    case 'row': {
      const children = Array.isArray(rawBlock.children)
        ? rawBlock.children
        : Array.isArray(rawBlock.blocks)
          ? rawBlock.blocks
          : [];
      if (children.length === 0) return { w: minRichW, h: 40 };
      const childSizes = children.map((c) => estimateSingleBlockSize(c, compact, depth + 1));
      const gap = compact ? 5 : 8;
      const sumW = childSizes.reduce((acc, s) => acc + s.w, 0) + Math.max(0, childSizes.length - 1) * gap;
      const maxH = childSizes.reduce((acc, s) => Math.max(acc, s.h), 36);
      return { w: clampW(sumW), h: maxH };
    }
    case 'grid': {
      const children = Array.isArray(rawBlock.children)
        ? rawBlock.children
        : Array.isArray(rawBlock.blocks)
          ? rawBlock.blocks
          : [];
      const cols = Math.max(1, Math.min(4, Math.round(typeof rawBlock.columns === 'number' ? rawBlock.columns : 2)));
      if (children.length === 0) return { w: minRichW, h: 40 };
      const childSizes = children.map((c) => estimateSingleBlockSize(c, compact, depth + 1));
      const gap = compact ? 5 : 8;
      const maxCellW = childSizes.reduce((acc, s) => Math.max(acc, Math.min(s.w, 210)), compact ? 116 : 132);
      const rowCount = Math.ceil(childSizes.length / cols);
      let totalH = 0;
      for (let r = 0; r < rowCount; r += 1) {
        let rowMaxH = 0;
        for (let c = 0; c < cols; c += 1) {
          const item = childSizes[r * cols + c];
          if (item) rowMaxH = Math.max(rowMaxH, item.h);
        }
        totalH += rowMaxH + (r > 0 ? gap : 0);
      }
      return { w: clampW(cols * maxCellW + (cols - 1) * gap), h: totalH };
    }
    case 'tabs': {
      const tabs = Array.isArray(rawBlock.tabs) ? rawBlock.tabs : [];
      let tabBarW = 16;
      let maxPanelW = minRichW;
      let maxPanelH = 44;
      for (const tab of tabs) {
        if (!isRecord(tab)) continue;
        tabBarW += estimateCompactTextUnits(tab.label) * 7.5 + 24;
        const tabBlocks = Array.isArray(tab.blocks) ? tab.blocks : [];
        let panelW = minRichW;
        let panelH = 0;
        tabBlocks.forEach((tb, idx) => {
          const sz = estimateSingleBlockSize(tb, compact, depth + 1);
          panelW = Math.max(panelW, sz.w);
          panelH += sz.h + (idx > 0 ? (compact ? 5 : 7) : 0);
        });
        maxPanelW = Math.max(maxPanelW, panelW);
        maxPanelH = Math.max(maxPanelH, panelH);
      }
      return {
        w: clampW(Math.max(tabBarW, maxPanelW)),
        h: (compact ? 30 : 34) + maxPanelH,
      };
    }
    default:
      return { w: minRichW, h: compact ? 36 : 42 };
  }
}

/**
 * Compute deterministic dynamic `{ w, h }` bounds for a Living Graph node.
 * - Plain nodes without `blocks` preserve the exact legacy compact dimensions (100% backward compatible).
 * - Rich nodes with `blocks` scale elastically within safe min/max bounds based on block composition.
 */
export function estimateGraphNodeSize(node: GraphNode, compact = false): GraphNodeSize {
  const defaultW = compact ? 196 : 224;
  const baseNodeH = compact ? 86 : 96;
  const fileRefExtraH = compact ? 22 : 24;
  const blocks = Array.isArray(node.blocks) ? node.blocks : [];

  if (blocks.length === 0) {
    return {
      w: defaultW,
      h: node.fileRef?.trim() ? baseNodeH + fileRefExtraH : baseNodeH,
    };
  }

  const minRichNodeW = compact ? 244 : 276;
  const maxRichNodeW = compact ? 420 : 480;
  const maxBlocksBodyH = compact ? 256 : 316;
  const minBlocksBodyH = compact ? 52 : 60;
  const blockGap = compact ? 5 : 7;

  let contentW = minRichNodeW - 24;
  let contentH = 0;
  blocks.forEach((block, idx) => {
    const est = estimateSingleBlockSize(block, compact, 0);
    contentW = Math.max(contentW, est.w);
    contentH += est.h + (idx > 0 ? blockGap : 0);
  });

  const w = Math.max(minRichNodeW, Math.min(maxRichNodeW, Math.round(contentW + 25)));
  const clampedBodyH = Math.max(minBlocksBodyH, Math.min(maxBlocksBodyH, Math.round(contentH + 10)));

  const hasSummary = Boolean(node.summary?.trim());
  const headerAndTitleH = compact ? 54 : 60;
  const summaryH = hasSummary ? (compact ? 18 : 20) : 0;
  const footerH = node.fileRef?.trim() ? fileRefExtraH : 0;
  const h = Math.round(headerAndTitleH + summaryH + clampedBodyH + footerH);

  return { w, h };
}

/**
 * Pure deterministic layout engine: supports horizontal (`LR`) and vertical (`TB`) flow,
 * dynamically sized rich nodes, places semantic group zones cleanly with zero overlaps,
 * and routes smooth Bézier / rounded-corner SVG edges.
 */
export function computeGraphLayout(
  projection: GraphProjection,
  options: ComputeGraphLayoutOptions = {},
): GraphSceneLayout {
  const hideRejected = Boolean(options.hideRejected);
  const compact = Boolean(options.compact);
  const direction: GraphLayoutDirection = options.direction === 'TB' ? 'TB' : 'LR';

  const defaultNodeW = compact ? 196 : 224;
  const baseNodeH = compact ? 86 : 96;

  const stagePad = compact ? 18 : 28;
  const groupPadX = compact ? 14 : 18;
  const groupHeaderH = compact ? 30 : 34;
  const groupPadBottom = compact ? 14 : 18;
  const colGap = compact ? 64 : 82;
  const rowGap = compact ? 16 : 20;
  const groupGap = compact ? 56 : 72;
  const tbRowGap = compact ? 50 : 62;
  const tbNodeGapX = compact ? 20 : 26;
  const tbGroupGap = compact ? 46 : 58;
  const tbRichRowMaxW = compact ? 860 : 1040;

  const projNodes = projection.nodes ?? [];
  const projEdges = projection.edges ?? [];
  const projGroups = projection.groups ?? [];

  const rejectedTotalCount = projNodes.filter((n) => n.status === 'rejected').length;
  const visibleNodes = hideRejected
    ? projNodes.filter((n) => n.status !== 'rejected')
    : projNodes;
  const rejectedHiddenCount = hideRejected ? rejectedTotalCount : 0;

  const nodeSizeById = new Map<string, GraphNodeSize>();
  for (const node of visibleNodes) {
    nodeSizeById.set(node.id, estimateGraphNodeSize(node, compact));
  }
  const getNodeSize = (node: GraphNode): GraphNodeSize =>
    nodeSizeById.get(node.id) ?? { w: defaultNodeW, h: baseNodeH };

  const visibleNodeIds = new Set(visibleNodes.map((n) => n.id));
  const visibleEdges = projEdges.filter(
    (e) => visibleNodeIds.has(e.from) && visibleNodeIds.has(e.to),
  );

  const motion =
    options.motionMeta ?? computeGraphStepMotionMeta(projection, options.previousProjection);
  const addedNodeSet = new Set(motion.addedNodeIds);
  const statusChangedNodeSet = new Set(motion.statusChangedNodeIds);
  const addedGroupSet = new Set(motion.addedGroupIds);
  const addedEdgeSet = new Set(motion.addedEdgeKeys);

  const changedNodeSet = new Set([
    ...(projection.changedNodeIds ?? []),
    ...motion.addedNodeIds,
    ...motion.statusChangedNodeIds,
  ]);
  const changedEdgeSet = new Set([...(projection.changedEdgeIds ?? []), ...motion.changedEdgeKeys]);
  const changedGroupSet = new Set([...(projection.changedGroupIds ?? []), ...motion.addedGroupIds]);

  const nodeLayouts: GraphNodeLayout[] = [];
  const groupZones: GraphGroupZoneLayout[] = [];
  const nodeBoxById = new Map<string, GraphNodeLayout>();

  const hasExplicitGroups = projGroups.length > 0;
  const topoRank = computeTopologicalColumns(visibleNodes, visibleEdges);

  if (!hasExplicitGroups) {
    if (direction === 'TB') {
      // Top-to-bottom rank-based DAG layout without groups (wraps wide ranks at 3 nodes/row for readable scrolling)
      const byRank = new Map<number, GraphNode[]>();
      let maxRank = 0;
      for (const node of visibleNodes) {
        const rank = topoRank.get(node.id) ?? 0;
        maxRank = Math.max(maxRank, rank);
        const list = byRank.get(rank) ?? [];
        list.push(node);
        byRank.set(rank, list);
      }

      const maxNodesPerRow = 3;
      const tbRows: GraphNode[][] = [];
      for (let r = 0; r <= maxRank; r += 1) {
        const bucket = byRank.get(r) ?? [];
        if (bucket.length === 0) continue;
        const hasRichInBucket = bucket.some((n) => Array.isArray(n.blocks) && n.blocks.length > 0);
        if (!hasRichInBucket) {
          for (let i = 0; i < bucket.length; i += maxNodesPerRow) {
            tbRows.push(bucket.slice(i, i + maxNodesPerRow));
          }
        } else {
          let currentRow: GraphNode[] = [];
          let currentW = 0;
          for (const node of bucket) {
            const nw = getNodeSize(node).w;
            const candidateW = currentRow.length === 0 ? nw : currentW + tbNodeGapX + nw;
            if (
              currentRow.length > 0 &&
              (currentRow.length >= maxNodesPerRow || candidateW > tbRichRowMaxW)
            ) {
              tbRows.push(currentRow);
              currentRow = [node];
              currentW = nw;
            } else {
              currentRow.push(node);
              currentW = candidateW;
            }
          }
          if (currentRow.length > 0) {
            tbRows.push(currentRow);
          }
        }
      }

      const measureRowWidth = (list: readonly GraphNode[]) =>
        list.reduce((sum, n) => sum + getNodeSize(n).w, 0) +
        Math.max(0, list.length - 1) * tbNodeGapX;

      let maxRowW = defaultNodeW;
      for (const rowList of tbRows) {
        maxRowW = Math.max(maxRowW, measureRowWidth(rowList));
      }

      let yCursor = stagePad;
      tbRows.forEach((list, rowIdx) => {
        const rowW = measureRowWidth(list);
        let xCursor = stagePad + Math.round((maxRowW - rowW) / 2);
        let rowMaxH = baseNodeH;
        list.forEach((node, colIdx) => {
          const { w, h } = getNodeSize(node);
          rowMaxH = Math.max(rowMaxH, h);
          const layout: GraphNodeLayout = {
            node,
            x: xCursor,
            y: yCursor,
            w,
            h,
            column: colIdx,
            row: rowIdx,
            isChanged: changedNodeSet.has(node.id),
            isAdded: addedNodeSet.has(node.id),
            isStatusChanged: statusChangedNodeSet.has(node.id),
          };
          nodeLayouts.push(layout);
          nodeBoxById.set(node.id, layout);
          xCursor += w + tbNodeGapX;
        });
        yCursor += rowMaxH + tbRowGap;
      });

      const totalW = Math.max(compact ? 300 : 420, stagePad * 2 + maxRowW);
      const totalH = Math.max(
        compact ? 220 : 300,
        visibleNodes.length > 0 ? yCursor - tbRowGap + stagePad : stagePad * 2 + baseNodeH,
      );
      const edgeLayouts = routeGraphEdges(
        visibleEdges,
        nodeBoxById,
        changedEdgeSet,
        addedEdgeSet,
        direction,
      );
      return {
        direction,
        width: totalW,
        height: totalH,
        groups: [],
        nodes: nodeLayouts,
        edges: edgeLayouts,
        motion,
        rejectedTotalCount,
        rejectedHiddenCount,
      };
    }

    // Left-to-right column-based DAG layout without group containers (variable column widths)
    const byCol = new Map<number, GraphNode[]>();
    let maxCol = 0;
    for (const node of visibleNodes) {
      const col = topoRank.get(node.id) ?? 0;
      maxCol = Math.max(maxCol, col);
      const list = byCol.get(col) ?? [];
      list.push(node);
      byCol.set(col, list);
    }

    const colWidths: number[] = [];
    const colXs: number[] = [];
    let colCursorX = stagePad;
    for (let col = 0; col <= maxCol; col += 1) {
      const list = byCol.get(col) ?? [];
      const colW =
        list.length > 0
          ? list.reduce((maxW, n) => Math.max(maxW, getNodeSize(n).w), defaultNodeW)
          : defaultNodeW;
      colWidths.push(colW);
      colXs.push(colCursorX);
      colCursorX += colW + colGap;
    }

    let maxBottom = stagePad + baseNodeH;
    for (let col = 0; col <= maxCol; col += 1) {
      const list = byCol.get(col) ?? [];
      const colX = colXs[col] ?? stagePad;
      const colW = colWidths[col] ?? defaultNodeW;
      let yCursor = stagePad;
      list.forEach((node, row) => {
        const { w, h } = getNodeSize(node);
        const x = colX + Math.round((colW - w) / 2);
        const y = yCursor;
        const layout: GraphNodeLayout = {
          node,
          x,
          y,
          w,
          h,
          column: col,
          row,
          isChanged: changedNodeSet.has(node.id),
          isAdded: addedNodeSet.has(node.id),
          isStatusChanged: statusChangedNodeSet.has(node.id),
        };
        nodeLayouts.push(layout);
        nodeBoxById.set(node.id, layout);
        yCursor += h + rowGap;
      });
      if (list.length > 0) {
        maxBottom = Math.max(maxBottom, yCursor - rowGap);
      }
    }

    const contentRight =
      colXs.length > 0
        ? (colXs[colXs.length - 1] ?? stagePad) + (colWidths[colWidths.length - 1] ?? defaultNodeW)
        : stagePad + defaultNodeW;
    const totalW = Math.max(compact ? 360 : 540, contentRight + stagePad);
    const totalH = Math.max(compact ? 200 : 280, maxBottom + stagePad);

    const edgeLayouts = routeGraphEdges(
      visibleEdges,
      nodeBoxById,
      changedEdgeSet,
      addedEdgeSet,
      direction,
    );
    return {
      direction,
      width: totalW,
      height: totalH,
      groups: [],
      nodes: nodeLayouts,
      edges: edgeLayouts,
      motion,
      rejectedTotalCount,
      rejectedHiddenCount,
    };
  }

  // Group-zone layout: collect nodes by declared semantic group
  const declaredGroupIds = new Set(projGroups.map((g) => g.id));
  const nodesByGroup = new Map<string, GraphNode[]>();
  for (const g of projGroups) {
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
  }> = projGroups.map((g) => ({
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

  if (direction === 'TB') {
    // Top-to-bottom horizontal swimlanes for semantic groups (variable node widths & heights)
    const maxNodesPerRow = 3;
    const measureRowWidth = (list: readonly GraphNode[]) =>
      list.reduce((sum, n) => sum + getNodeSize(n).w, 0) +
      Math.max(0, list.length - 1) * tbNodeGapX;

    const preparedGroups = orderedGroups.map((grp) => {
      const grpNodes = grp.nodes;
      const minRank = grpNodes.reduce(
        (min, n) => Math.min(min, topoRank.get(n.id) ?? 0),
        grpNodes.length > 0 ? Number.POSITIVE_INFINITY : 0,
      );
      const localRowsMap = new Map<number, GraphNode[]>();
      let maxLocalRow = 0;
      for (const n of grpNodes) {
        const relRow = Math.min(2, Math.max(0, (topoRank.get(n.id) ?? 0) - minRank));
        maxLocalRow = Math.max(maxLocalRow, relRow);
        const list = localRowsMap.get(relRow) ?? [];
        list.push(n);
        localRowsMap.set(relRow, list);
      }

      const rows: GraphNode[][] = [];
      for (let lr = 0; lr <= maxLocalRow; lr += 1) {
        const bucket = localRowsMap.get(lr) ?? [];
        const hasAnyRichInBucket = bucket.some(
          (n) => Array.isArray(n.blocks) && n.blocks.length > 0,
        );
        if (!hasAnyRichInBucket) {
          for (let i = 0; i < bucket.length; i += maxNodesPerRow) {
            rows.push(bucket.slice(i, i + maxNodesPerRow));
          }
        } else {
          let currentRow: GraphNode[] = [];
          let currentW = 0;
          for (const node of bucket) {
            const nw = getNodeSize(node).w;
            const candidateW = currentRow.length === 0 ? nw : currentW + tbNodeGapX + nw;
            if (
              currentRow.length > 0 &&
              (currentRow.length >= maxNodesPerRow || candidateW > tbRichRowMaxW)
            ) {
              rows.push(currentRow);
              currentRow = [node];
              currentW = nw;
            } else {
              currentRow.push(node);
              currentW = candidateW;
            }
          }
          if (currentRow.length > 0) {
            rows.push(currentRow);
          }
        }
      }

      const widestRowW = rows.reduce((m, r) => Math.max(m, measureRowWidth(r)), defaultNodeW);
      const intrinsicW = groupPadX * 2 + widestRowW;
      return { grp, rows, intrinsicW };
    });

    const unifiedGroupW = Math.max(
      groupPadX * 2 + defaultNodeW,
      ...preparedGroups.map((p) => p.intrinsicW),
    );
    const innerAvailW = unifiedGroupW - groupPadX * 2;

    let cursorY = stagePad;
    let globalRowIndex = 0;

    for (const { grp, rows } of preparedGroups) {
      let yInGroup = cursorY + groupHeaderH;
      if (rows.length === 0) {
        yInGroup += Math.round(baseNodeH * 0.72);
      } else {
        rows.forEach((rowNodes, rIdx) => {
          const rowW = measureRowWidth(rowNodes);
          let xCursor = stagePad + groupPadX + Math.round((innerAvailW - rowW) / 2);
          let rowMaxH = baseNodeH;
          rowNodes.forEach((node, cIdx) => {
            const { w, h } = getNodeSize(node);
            rowMaxH = Math.max(rowMaxH, h);
            const layout: GraphNodeLayout = {
              node,
              x: xCursor,
              y: yInGroup,
              w,
              h,
              column: cIdx,
              row: globalRowIndex + rIdx,
              isChanged: changedNodeSet.has(node.id),
              isAdded: addedNodeSet.has(node.id),
              isStatusChanged: statusChangedNodeSet.has(node.id),
            };
            nodeLayouts.push(layout);
            nodeBoxById.set(node.id, layout);
            xCursor += w + tbNodeGapX;
          });
          yInGroup += rowMaxH + (rIdx < rows.length - 1 ? rowGap : 0);
        });
      }

      const groupH = yInGroup - cursorY + groupPadBottom;
      groupZones.push({
        id: grp.id,
        title: grp.title,
        tone: grp.tone,
        x: stagePad,
        y: cursorY,
        w: unifiedGroupW,
        h: groupH,
        isChanged: changedGroupSet.has(grp.id),
        isAdded: addedGroupSet.has(grp.id),
        isFallback: grp.isFallback,
      });

      cursorY += groupH + tbGroupGap;
      globalRowIndex += Math.max(1, rows.length);
    }

    const totalW = Math.max(compact ? 320 : 460, stagePad * 2 + unifiedGroupW);
    const totalH = Math.max(compact ? 240 : 320, cursorY - tbGroupGap + stagePad);
    const edgeLayouts = routeGraphEdges(
      visibleEdges,
      nodeBoxById,
      changedEdgeSet,
      addedEdgeSet,
      direction,
    );

    return {
      direction,
      width: totalW,
      height: totalH,
      groups: groupZones,
      nodes: nodeLayouts,
      edges: edgeLayouts,
      motion,
      rejectedTotalCount,
      rejectedHiddenCount,
    };
  }

  // Left-to-right group lanes (variable sub-column widths & node heights)
  let cursorX = stagePad;
  let maxBottom = stagePad + 160;
  let globalColIndex = 0;

  for (const grp of orderedGroups) {
    const grpNodes = grp.nodes;
    const minRank = grpNodes.reduce(
      (min, n) => Math.min(min, topoRank.get(n.id) ?? 0),
      grpNodes.length > 0 ? Number.POSITIVE_INFINITY : 0,
    );
    const localCols = new Map<number, GraphNode[]>();
    let maxLocalCol = 0;
    for (const n of grpNodes) {
      const relCol = Math.max(0, (topoRank.get(n.id) ?? 0) - minRank);
      const clampedCol = Math.min(relCol, 1);
      maxLocalCol = Math.max(maxLocalCol, clampedCol);
      const list = localCols.get(clampedCol) ?? [];
      list.push(n);
      localCols.set(clampedCol, list);
    }

    const subColCount = Math.max(1, maxLocalCol + 1);
    const innerColGap = compact ? 60 : 76;
    const subColWidths: number[] = [];
    const subColXs: number[] = [];
    let subCursorX = cursorX + groupPadX;
    for (let sc = 0; sc < subColCount; sc += 1) {
      const colNodes = localCols.get(sc) ?? [];
      const scW =
        colNodes.length > 0
          ? colNodes.reduce((maxW, n) => Math.max(maxW, getNodeSize(n).w), defaultNodeW)
          : defaultNodeW;
      subColWidths.push(scW);
      subColXs.push(subCursorX);
      subCursorX += scW + innerColGap;
    }

    const groupW =
      groupPadX * 2 +
      subColWidths.reduce((sum, w) => sum + w, 0) +
      Math.max(0, subColCount - 1) * innerColGap;

    let maxColContentBottom = stagePad + groupHeaderH + Math.round(baseNodeH * 0.72);
    for (let sc = 0; sc < subColCount; sc += 1) {
      const colNodes = localCols.get(sc) ?? [];
      const scX = subColXs[sc] ?? cursorX + groupPadX;
      const scW = subColWidths[sc] ?? defaultNodeW;
      let yCursor = stagePad + groupHeaderH;
      colNodes.forEach((node, row) => {
        const { w, h } = getNodeSize(node);
        const x = scX + Math.round((scW - w) / 2);
        const y = yCursor;
        const layout: GraphNodeLayout = {
          node,
          x,
          y,
          w,
          h,
          column: globalColIndex + sc,
          row,
          isChanged: changedNodeSet.has(node.id),
          isAdded: addedNodeSet.has(node.id),
          isStatusChanged: statusChangedNodeSet.has(node.id),
        };
        nodeLayouts.push(layout);
        nodeBoxById.set(node.id, layout);
        yCursor += h + rowGap;
      });
      if (colNodes.length > 0) {
        maxColContentBottom = Math.max(maxColContentBottom, yCursor - rowGap);
      }
    }

    const groupH = maxColContentBottom - stagePad + groupPadBottom;

    groupZones.push({
      id: grp.id,
      title: grp.title,
      tone: grp.tone,
      x: cursorX,
      y: stagePad,
      w: groupW,
      h: groupH,
      isChanged: changedGroupSet.has(grp.id),
      isAdded: addedGroupSet.has(grp.id),
      isFallback: grp.isFallback,
    });

    cursorX += groupW + groupGap;
    maxBottom = Math.max(maxBottom, stagePad + groupH);
    globalColIndex += subColCount;
  }

  const totalW = Math.max(compact ? 380 : 580, cursorX - groupGap + stagePad);
  const totalH = Math.max(compact ? 210 : 300, maxBottom + stagePad);
  const edgeLayouts = routeGraphEdges(
    visibleEdges,
    nodeBoxById,
    changedEdgeSet,
    addedEdgeSet,
    direction,
  );

  return {
    direction,
    width: totalW,
    height: totalH,
    groups: groupZones,
    nodes: nodeLayouts,
    edges: edgeLayouts,
    motion,
    rejectedTotalCount,
    rejectedHiddenCount,
  };
}

function computePortOffset(index: number, count: number, maxSpan: number): number {
  if (count <= 1) return 0;
  const span = Math.min(maxSpan, (count - 1) * 14);
  return (index / (count - 1) - 0.5) * span;
}

function routeGraphEdges(
  edges: readonly GraphEdge[],
  nodeBoxById: ReadonlyMap<string, GraphNodeLayout>,
  changedEdgeSet: ReadonlySet<string>,
  addedEdgeSet: ReadonlySet<string>,
  direction: GraphLayoutDirection,
): GraphEdgeLayout[] {
  const layouts: GraphEdgeLayout[] = [];

  const validEdges = edges.filter((e) => nodeBoxById.has(e.from) && nodeBoxById.has(e.to));
  const outCounts = new Map<string, number>();
  const inCounts = new Map<string, number>();
  for (const e of validEdges) {
    outCounts.set(e.from, (outCounts.get(e.from) ?? 0) + 1);
    inCounts.set(e.to, (inCounts.get(e.to) ?? 0) + 1);
  }
  const outSeen = new Map<string, number>();
  const inSeen = new Map<string, number>();

  validEdges.forEach((edge, idx) => {
    const src = nodeBoxById.get(edge.from)!;
    const dst = nodeBoxById.get(edge.to)!;

    const outIdx = outSeen.get(edge.from) ?? 0;
    outSeen.set(edge.from, outIdx + 1);
    const inIdx = inSeen.get(edge.to) ?? 0;
    inSeen.set(edge.to, inIdx + 1);

    const outTotal = outCounts.get(edge.from) ?? 1;
    const inTotal = inCounts.get(edge.to) ?? 1;

    const srcRight = src.x + src.w;
    const srcBottom = src.y + src.h;
    const srcCx = src.x + src.w / 2;
    const srcCy = src.y + src.h / 2;
    const dstLeft = dst.x;
    const dstTop = dst.y;
    const dstRight = dst.x + dst.w;
    const dstBottom = dst.y + dst.h;
    const dstCx = dst.x + dst.w / 2;
    const dstCy = dst.y + dst.h / 2;

    let path: string;
    let labelX: number;
    let labelY: number;

    if (direction === 'TB') {
      if (dstTop >= srcBottom + 6) {
        // Primary TB downward smooth cubic Bézier
        const outOff = computePortOffset(outIdx, outTotal, Math.min(src.w * 0.44, 110));
        const inOff = computePortOffset(inIdx, inTotal, Math.min(dst.w * 0.44, 110));
        const p0: Point2D = { x: srcCx + outOff, y: srcBottom };
        const p3: Point2D = { x: dstCx + inOff, y: dstTop };
        const dy = p3.y - p0.y;
        const cp = Math.max(26, Math.min(110, dy * 0.48));
        const p1: Point2D = { x: p0.x, y: p0.y + cp };
        const p2: Point2D = { x: p3.x, y: p3.y - cp };
        path = buildSmoothCubicPath(p0, p1, p2, p3);
        const mid = evaluateCubicBezier(p0, p1, p2, p3, 0.5);
        labelX = mid.x;
        labelY = mid.y;
      } else if (
        Math.abs(srcCy - dstCy) < Math.max(src.h, dst.h) * 0.55 &&
        dstLeft >= srcRight + 4
      ) {
        // Same-row rightward smooth cubic Bézier
        const p0: Point2D = { x: srcRight, y: srcCy };
        const p3: Point2D = { x: dstLeft, y: dstCy };
        const cp = Math.max(18, Math.min(72, (p3.x - p0.x) * 0.46));
        const p1: Point2D = { x: p0.x + cp, y: p0.y };
        const p2: Point2D = { x: p3.x - cp, y: p3.y };
        path = buildSmoothCubicPath(p0, p1, p2, p3);
        const mid = evaluateCubicBezier(p0, p1, p2, p3, 0.5);
        labelX = mid.x;
        labelY = mid.y - 2;
      } else if (Math.abs(srcCy - dstCy) < 4) {
        // Same-row leftward back-edge: route smoothly beneath nodes
        const bottomY = Math.max(srcBottom, dstBottom) + 20 + (idx % 3) * 10;
        const pts: Point2D[] = [
          { x: srcCx, y: srcBottom },
          { x: srcCx, y: bottomY },
          { x: dstCx, y: bottomY },
          { x: dstCx, y: dstBottom },
        ];
        path = buildRoundedOrthogonalPath(pts, 12);
        labelX = (srcCx + dstCx) / 2;
        labelY = bottomY;
      } else {
        // Upward / reverse detour via clean right gutter
        const gutterX = Math.max(srcRight, dstRight) + 20 + (idx % 3) * 10;
        const pts: Point2D[] = [
          { x: srcRight, y: srcCy },
          { x: gutterX, y: srcCy },
          { x: gutterX, y: dstCy },
          { x: dstRight, y: dstCy },
        ];
        path = buildRoundedOrthogonalPath(pts, 12);
        labelX = gutterX;
        labelY = (srcCy + dstCy) / 2;
      }
    } else if (dstLeft >= srcRight + 8) {
      // Primary LR forward smooth cubic Bézier
      const outOff = computePortOffset(outIdx, outTotal, Math.min(src.h * 0.42, 76));
      const inOff = computePortOffset(inIdx, inTotal, Math.min(dst.h * 0.42, 76));
      const p0: Point2D = { x: srcRight, y: srcCy + outOff };
      const p3: Point2D = { x: dstLeft, y: dstCy + inOff };
      const dx = p3.x - p0.x;
      const cp = Math.max(30, Math.min(120, dx * 0.48));
      const p1: Point2D = { x: p0.x + cp, y: p0.y };
      const p2: Point2D = { x: p3.x - cp, y: p3.y };
      path = buildSmoothCubicPath(p0, p1, p2, p3);
      const mid = evaluateCubicBezier(p0, p1, p2, p3, 0.5);
      labelX = mid.x;
      labelY = mid.y;
    } else if (Math.abs(srcCx - dstCx) < Math.max(src.w, dst.w) * 0.55 && dstTop >= srcBottom + 2) {
      // Same-column downward smooth vertical Bézier
      const outOff = computePortOffset(outIdx, outTotal, Math.min(src.w * 0.3, 72));
      const inOff = computePortOffset(inIdx, inTotal, Math.min(dst.w * 0.3, 72));
      const p0: Point2D = { x: srcCx + outOff, y: srcBottom };
      const p3: Point2D = { x: dstCx + inOff, y: dstTop };
      const cp = Math.max(16, Math.min(64, (p3.y - p0.y) * 0.5));
      const p1: Point2D = { x: p0.x, y: p0.y + cp };
      const p2: Point2D = { x: p3.x, y: p3.y - cp };
      path = buildSmoothCubicPath(p0, p1, p2, p3);
      const mid = evaluateCubicBezier(p0, p1, p2, p3, 0.5);
      labelX = mid.x;
      labelY = mid.y;
    } else if (Math.abs(srcCx - dstCx) < Math.max(src.w, dst.w) * 0.55 && src.y >= dstBottom + 2) {
      // Same-column upward link via smooth right gutter
      const gutterX = Math.max(srcRight, dstRight) + 18 + (idx % 3) * 8;
      const pts: Point2D[] = [
        { x: srcRight, y: srcCy },
        { x: gutterX, y: srcCy },
        { x: gutterX, y: dstCy },
        { x: dstRight, y: dstCy },
      ];
      path = buildRoundedOrthogonalPath(pts, 12);
      labelX = gutterX;
      labelY = (srcCy + dstCy) / 2;
    } else {
      // Back-edge or cross-lane edge routed cleanly beneath nodes
      const bottomY = Math.max(srcBottom, dstBottom) + 20 + (idx % 3) * 10;
      const pts: Point2D[] = [
        { x: srcCx, y: srcBottom },
        { x: srcCx, y: bottomY },
        { x: dstCx, y: bottomY },
        { x: dstCx, y: dstBottom },
      ];
      path = buildRoundedOrthogonalPath(pts, 12);
      labelX = (srcCx + dstCx) / 2;
      labelY = bottomY;
    }

    layouts.push({
      edge,
      path,
      labelX: Math.round(labelX * 10) / 10,
      labelY: Math.round(labelY * 10) / 10,
      isChanged: changedEdgeSet.has(edge.id),
      isAdded: addedEdgeSet.has(edge.id),
    });
  });

  // Light collision-avoidance pass so nearby capsule labels never stack directly on top of each other.
  for (let i = 0; i < layouts.length; i += 1) {
    for (let j = 0; j < i; j += 1) {
      const prev = layouts[j];
      const curr = layouts[i];
      if (Math.abs(curr.labelX - prev.labelX) < 54 && Math.abs(curr.labelY - prev.labelY) < 19) {
        curr.labelY = Math.round((curr.labelY + 20) * 10) / 10;
      }
    }
  }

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

  const projNodes = proj.nodes ?? [];
  const projMilestones = proj.milestones ?? [];
  if (projNodes.length > 0) {
    lines.push('');
    for (const node of projNodes) {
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

  if (projMilestones.length > 0) {
    lines.push('');
    for (const ms of projMilestones) {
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
  const nodes = projection.nodes ?? [];
  const edges = projection.edges ?? [];

  if (focusNodeId) {
    const focus = nodes.find((n) => n.id === focusNodeId);
    if (focus) {
      lines.push(`Focus node: ${focus.title} (${focus.id}) [status: ${focus.status}]`);
    }
  }

  const activeNodes: string[] = [];
  const rejectedNodes: string[] = [];
  for (const node of nodes) {
    let desc = `- [${node.status}] ${node.title} (\`${node.id}\`)`;
    if (node.summary) desc += `: ${node.summary}`;
    if (node.evidence) desc += ` | evidence: ${node.evidence}`;
    if (node.fileRef) desc += ` | ref: ${node.fileRef}`;
    if (Array.isArray(node.blocks) && node.blocks.length > 0) {
      const types = node.blocks
        .map((b) =>
          b && typeof b === 'object' && 'type' in b && typeof (b as Record<string, unknown>).type === 'string'
            ? String((b as Record<string, unknown>).type)
            : 'block',
        )
        .join(', ');
      desc += ` | blocks: ${node.blocks.length} (${types})`;
    }
    if (node.status === 'rejected') {
      const reason = [...(node.history ?? [])].reverse().find((h) => h.reason)?.reason;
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

  if (edges.length > 0) {
    lines.push('Known relations:');
    for (const edge of edges) {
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
  const existingIds = new Set((snapshot.branches ?? []).map((b) => b.branchId));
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
          (truncatedProjection.nodes ?? []).find((n) => n.id === params.focusNodeId)?.groupId ??
          (truncatedProjection.groups ?? [])[(truncatedProjection.groups ?? []).length - 1]?.id ??
          null,
        sessionId: params.sourceSessionId ?? null,
        tags: [branchId],
      },
    },
  ];

  const projNodes = truncatedProjection.nodes ?? [];
  const anchorNodeId =
    params.focusNodeId && projNodes.some((n) => n.id === params.focusNodeId)
      ? params.focusNodeId
      : projNodes[projNodes.length - 1]?.id ?? null;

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

  const nextBranches = [...(snapshot.branches ?? []), branch];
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
