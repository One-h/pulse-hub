import type {
  GraphArtifactSnapshot,
  GraphMilestone,
  GraphNodeStatus,
  GraphOpRecord,
  GraphProjection,
} from '@contracts';
import { getCurrentLocale, getDictionary, type ResolvedLocale } from '@shared/i18n';
import { THEMES, type DesignTokens, type ThemeId } from '@shared/theme/tokens';
import {
  computeGraphLayout,
  DEFAULT_GRAPH_BRANCH_ID,
  formatGraphStepCaption,
  projectGraphAtStep,
  resolveBranchOps,
  resolveGraphLayoutDirection,
  type GraphSceneLayout,
} from '../../../graph/model/artifactGraph';
import {
  DEFAULT_VIDEO_END_FREEZE_MS,
  DEFAULT_VIDEO_FOOTER_HEIGHT,
  DEFAULT_VIDEO_HEADER_HEIGHT,
  DEFAULT_VIDEO_LOGICAL_HEIGHT,
  DEFAULT_VIDEO_LOGICAL_WIDTH,
  type GraphVideoExtension,
  type GraphVideoKeyframe,
  type GraphVideoPlan,
  type GraphVideoSpeed,
  type GraphVideoThemePalette,
  type PlanGraphVideoOptions,
} from './types';

const BASE_HOLD_MS = 680;
const STATUS_TRANSITION_HOLD_MS = 1020;
const MILESTONE_HOLD_MS = 1380;
const BASE_TRANSITION_MS = 420;
const DEFAULT_BATCH_WINDOW_MS = 60;
const DEFAULT_MAX_BATCH_SIZE = 4;

/**
 * Alias mirroring conceptual `projectGraphBranch(snapshot, branchId, upToSeq)`.
 */
export function projectGraphBranch(
  snapshot: Pick<GraphArtifactSnapshot, 'artifactId' | 'branches' | 'opsByBranch'>,
  branchId: string,
  upToSeq?: number | null,
): GraphProjection {
  return projectGraphAtStep(snapshot, branchId, upToSeq);
}

/**
 * Build a safe, path-traversal-proof replay filename `<slug>-replay.<ext>`.
 */
export function buildGraphVideoFilename(
  artifactId: string,
  branchId: string,
  extension: GraphVideoExtension,
): string {
  const sanitizePart = (raw: string): string =>
    raw
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .replace(/-{2,}/g, '-');

  const baseSlug = sanitizePart(artifactId) || 'living-graph';
  const branchSlug =
    branchId && branchId !== DEFAULT_GRAPH_BRANCH_ID ? sanitizePart(branchId) : '';
  const combined = branchSlug ? `${baseSlug}-${branchSlug}` : baseSlug;
  const trimmed = combined.slice(0, 72).replace(/-+$/g, '') || 'living-graph';
  const stem = trimmed.endsWith('-replay') ? trimmed : `${trimmed}-replay`;
  return `${stem}.${extension}`;
}

/**
 * Resolve concrete canvas drawing palette from `--ph-*` CSS variables with theme token fallback.
 */
export function resolveGraphVideoPalette(
  rootElement?: Element | null,
  fallbackThemeId: ThemeId = 'obsidian',
): GraphVideoThemePalette {
  let themeId: ThemeId = fallbackThemeId;
  const el =
    rootElement === undefined
      ? typeof document !== 'undefined'
        ? document.documentElement
        : null
      : rootElement;

  if (
    typeof HTMLElement !== 'undefined' &&
    el instanceof HTMLElement &&
    el.dataset.theme &&
    el.dataset.theme in THEMES
  ) {
    themeId = el.dataset.theme as ThemeId;
  }
  const base: DesignTokens = THEMES[themeId] ?? THEMES.obsidian;

  let styles: CSSStyleDeclaration | null = null;
  if (el && typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
    try {
      styles = window.getComputedStyle(el);
    } catch {
      styles = null;
    }
  }

  const readVar = (name: string, fallback: string): string => {
    const raw = styles?.getPropertyValue(name)?.trim();
    return raw ? raw : fallback;
  };

  return {
    mode: base.mode,
    canvasBg: readVar('--ph-canvas-bg', base.colors.canvasBg),
    surface: readVar('--ph-surface', base.colors.surface),
    surfaceElevated: readVar('--ph-surface-elevated', base.colors.surfaceElevated),
    border: readVar('--ph-border', base.colors.border),
    borderStrong: readVar('--ph-border-strong', base.colors.borderStrong),
    textPrimary: readVar('--ph-text-primary', base.colors.textPrimary),
    textSecondary: readVar('--ph-text-secondary', base.colors.textSecondary),
    textMuted: readVar('--ph-text-muted', base.colors.textMuted),
    accent: readVar('--ph-accent', base.colors.accent),
    accentSoft: readVar('--ph-accent-soft', base.colors.accentSoft),
    success: readVar('--ph-success', base.colors.success),
    warning: readVar('--ph-warning', base.colors.warning),
    danger: readVar('--ph-danger', base.colors.danger),
    exploring: '#38bdf8',
    evolves: '#a78bfa',
    decidedAmber: '#f59e0b',
    fontSans: readVar('--ph-font-sans', base.typography.fontSans),
    fontMono: readVar('--ph-font-mono', base.typography.fontMono),
  };
}

function isStatusTransitionOp(record: GraphOpRecord): boolean {
  return record.op.op === 'update_node' && record.op.status != null;
}

function isMilestoneOp(record: GraphOpRecord): boolean {
  return record.op.op === 'mark_milestone';
}

function shouldMergeIntoBatch(
  batch: readonly GraphOpRecord[],
  next: GraphOpRecord,
  batchWindowMs: number,
  maxBatchSize: number,
): boolean {
  if (batch.length === 0) return true;
  if (batch.length >= maxBatchSize) return false;

  const prev = batch[batch.length - 1];

  // Never swallow milestones or status transitions into another batch.
  if (isMilestoneOp(prev) || isMilestoneOp(next)) return false;
  if (isStatusTransitionOp(prev) || isStatusTransitionOp(next)) return false;

  // Different timestamps outside batch window represent distinct timeline beats.
  if (Math.abs(next.ts - prev.ts) > batchWindowMs) return false;

  // Preserve distinct step narration notes as separate beats.
  const prevNote = prev.note?.trim() ?? '';
  const nextNote = next.note?.trim() ?? '';
  if (nextNote && nextNote !== prevNote) return false;

  const prevKind = prev.op.op;
  const nextKind = next.op.op;

  // Group declarations batch cleanly together, then break before nodes start appearing.
  if (prevKind === 'upsert_group') {
    return nextKind === 'upsert_group';
  }
  if (nextKind === 'upsert_group') {
    return false;
  }

  // Allow a newly added node to pair with immediate edges or sibling ops in the same millisecond.
  if (prevKind === 'add_node' && nextKind === 'add_edge') {
    return true;
  }
  if (prevKind === 'add_edge' && nextKind === 'add_edge') {
    return true;
  }
  if (prevKind === 'add_node' && nextKind === 'add_node') {
    return batch.length < 2;
  }

  return false;
}

function aggregateOpBatches(
  ops: readonly GraphOpRecord[],
  batchWindowMs: number,
  maxBatchSize: number,
): GraphOpRecord[][] {
  const batches: GraphOpRecord[][] = [];
  let current: GraphOpRecord[] = [];

  for (const op of ops) {
    if (shouldMergeIntoBatch(current, op, batchWindowMs, maxBatchSize)) {
      current.push(op);
    } else {
      if (current.length > 0) {
        batches.push(current);
      }
      current = [op];
    }
  }
  if (current.length > 0) {
    batches.push(current);
  }
  return batches;
}

function collectBatchChangedIds(batch: readonly GraphOpRecord[]): {
  changedNodeIds: string[];
  changedEdgeIds: string[];
  changedGroupIds: string[];
} {
  const nodes = new Set<string>();
  const edges = new Set<string>();
  const groups = new Set<string>();

  for (const record of batch) {
    const op = record.op;
    switch (op.op) {
      case 'upsert_group':
        groups.add(op.id);
        break;
      case 'add_node':
      case 'update_node':
        nodes.add(op.id);
        break;
      case 'add_edge': {
        const edgeId = op.id?.trim() || `edge:${op.from}->${op.to}:${op.kind}`;
        edges.add(edgeId);
        break;
      }
      case 'mark_milestone':
        break;
    }
  }

  return {
    changedNodeIds: Array.from(nodes),
    changedEdgeIds: Array.from(edges),
    changedGroupIds: Array.from(groups),
  };
}

function buildBatchCaption(
  batch: readonly GraphOpRecord[],
  milestone: GraphMilestone | null,
  locale: ResolvedLocale,
): string {
  if (milestone) {
    return milestone.summary?.trim()
      ? `${milestone.title} — ${milestone.summary.trim()}`
      : milestone.title;
  }
  for (let i = batch.length - 1; i >= 0; i -= 1) {
    const rec = batch[i];
    if (rec.note?.trim()) {
      return rec.note.trim();
    }
  }
  const primary =
    batch.find((r) => r.op.op === 'update_node') ??
    batch.find((r) => r.op.op === 'add_node') ??
    batch[batch.length - 1];
  return formatGraphStepCaption(primary, locale);
}

/**
 * Plan deterministic replay keyframes for a Living Graph branch:
 * - Aggregates same-batch consecutive ops while preserving clear growth cadence,
 *   all milestones, and every node status transition pause
 * - Links each keyframe to `prevLayout` / `prevProjection` and exact newly-added / status-changed diffs
 *   for continuous 30 FPS layout morphing, progressive edge draw, pop-in, and status ripples
 * - Computes unified `worldBounds` across all keyframes for global panoramic reveal
 * - Holds the final completed graph for >= 1.2s (scaled gently by speed) with ending Zoom-Out Reveal
 */
export function planGraphVideoKeyframes(
  snapshot: Pick<GraphArtifactSnapshot, 'artifactId' | 'activeBranchId' | 'branches' | 'opsByBranch'>,
  options: PlanGraphVideoOptions = {},
): GraphVideoPlan {
  const locale = options.locale ?? getCurrentLocale();
  const dict = getDictionary(locale).artifactGraph;
  const branchId = options.branchId?.trim() || snapshot.activeBranchId || DEFAULT_GRAPH_BRANCH_ID;
  const speed: GraphVideoSpeed =
    options.speed === 1.5 || options.speed === 2 ? options.speed : 1;
  const hideRejected = Boolean(options.hideRejected);
  const batchWindowMs = options.batchWindowMs ?? DEFAULT_BATCH_WINDOW_MS;
  const maxBatchSize = Math.max(1, options.maxBatchSize ?? DEFAULT_MAX_BATCH_SIZE);
  const endFreezeMs = options.endFreezeMs ?? DEFAULT_VIDEO_END_FREEZE_MS;
  const stageW = options.stageWidth ?? DEFAULT_VIDEO_LOGICAL_WIDTH;
  const stageH =
    options.stageHeight ??
    DEFAULT_VIDEO_LOGICAL_HEIGHT - DEFAULT_VIDEO_HEADER_HEIGHT - DEFAULT_VIDEO_FOOTER_HEIGHT;

  const branches = snapshot.branches ?? [];
  const branchMeta = branches.find((b) => b.branchId === branchId);
  const branchLabel =
    options.branchLabel?.trim() ||
    (branchId === DEFAULT_GRAPH_BRANCH_ID
      ? `${dict.branchMainLabel} (main)`
      : branchMeta?.title
        ? `${branchMeta.title} (${branchId})`
        : branchId);
  const title = options.title?.trim() || snapshot.artifactId;

  const allOps = resolveBranchOps(branches, snapshot.opsByBranch ?? {}, branchId);
  const totalSteps = allOps.length > 0 ? allOps[allOps.length - 1].seq : 0;

  if (allOps.length === 0 || totalSteps === 0) {
    return {
      artifactId: snapshot.artifactId,
      branchId,
      branchLabel,
      title,
      totalSteps: 0,
      speed,
      worldBounds: { width: 580, height: 300, direction: 'LR' },
      keyframes: [],
      totalDurationMs: 0,
    };
  }

  const finalProjection = projectGraphBranch(snapshot, branchId, null);
  const resolvedDirection = resolveGraphLayoutDirection(finalProjection, {
    hideRejected,
    compact: false,
    defaultGroupTitle: dict.defaultGroupTitle,
    containerWidth: stageW,
    containerHeight: stageH,
    preference: options.direction ?? 'auto',
  });

  const finalLayout = computeGraphLayout(finalProjection, {
    hideRejected,
    compact: false,
    defaultGroupTitle: dict.defaultGroupTitle,
    direction: resolvedDirection,
  });

  const batches = aggregateOpBatches(allOps, batchWindowMs, maxBatchSize);

  let maxWorldW = finalLayout.width;
  let maxWorldH = finalLayout.height;

  let prevProjection: GraphProjection | null = null;
  let prevLayout: GraphSceneLayout | null = null;

  const keyframes: GraphVideoKeyframe[] = batches.map((batch, idx) => {
    const startSeq = batch[0].seq;
    const endSeq = batch[batch.length - 1].seq;
    const rawProjection = projectGraphBranch(snapshot, branchId, endSeq);
    const { changedNodeIds, changedEdgeIds, changedGroupIds } = collectBatchChangedIds(batch);

    // Enrich projection changed sets with the full batch so every newly added element highlights cleanly.
    const projection: GraphProjection = {
      ...rawProjection,
      changedNodeIds,
      changedEdgeIds,
      changedGroupIds,
    };

    const layout = computeGraphLayout(projection, {
      hideRejected,
      compact: false,
      defaultGroupTitle: dict.defaultGroupTitle,
      direction: resolvedDirection,
    });

    maxWorldW = Math.max(maxWorldW, layout.width);
    maxWorldH = Math.max(maxWorldH, layout.height);

    // Compute precise structural diffs vs previous keyframe for morphing, pop-in, edge draw, and ripples
    const prevNodeStatusMap = new Map<string, GraphNodeStatus>();
    const prevEdgeIdSet = new Set<string>();
    const prevGroupIdSet = new Set<string>();
    if (prevProjection) {
      for (const n of prevProjection.nodes ?? []) prevNodeStatusMap.set(n.id, n.status);
      for (const e of prevProjection.edges ?? []) prevEdgeIdSet.add(e.id);
      for (const g of prevProjection.groups ?? []) prevGroupIdSet.add(g.id);
    }

    const projNodes = projection.nodes ?? [];
    const projEdges = projection.edges ?? [];
    const projGroups = projection.groups ?? [];
    const newNodeIds = projNodes
      .filter((n) => !prevNodeStatusMap.has(n.id))
      .map((n) => n.id);
    const newEdgeIds = projEdges
      .filter((e) => !prevEdgeIdSet.has(e.id))
      .map((e) => e.id);
    const newGroupIds = projGroups
      .filter((g) => !prevGroupIdSet.has(g.id))
      .map((g) => g.id);
    const statusChangedNodeIds = projNodes
      .filter((n) => {
        const prevStatus = prevNodeStatusMap.get(n.id);
        return prevStatus !== undefined && prevStatus !== n.status;
      })
      .map((n) => n.id);

    const hasStatusTransition =
      batch.some(isStatusTransitionOp) || statusChangedNodeIds.length > 0;
    const milestoneRecord = batch.find(isMilestoneOp);
    const milestone: GraphMilestone | null =
      milestoneRecord && milestoneRecord.op.op === 'mark_milestone'
        ? {
            seq: milestoneRecord.seq,
            branchId: milestoneRecord.branchId,
            ts: milestoneRecord.ts,
            title: milestoneRecord.op.title,
            summary: milestoneRecord.op.summary ?? null,
            actor: milestoneRecord.actor ?? null,
          }
        : null;

    const baseHold = milestone
      ? MILESTONE_HOLD_MS
      : hasStatusTransition
        ? STATUS_TRANSITION_HOLD_MS
        : BASE_HOLD_MS;

    const scaledHold = Math.max(280, Math.round(baseHold / speed));
    const isLast = idx === batches.length - 1;
    const finalFreeze = Math.max(700, Math.round(endFreezeMs / speed));
    const holdMs = isLast ? Math.max(scaledHold, finalFreeze) : scaledHold;
    const transitionMs = Math.min(
      Math.round(holdMs * 0.62),
      Math.max(180, Math.round(BASE_TRANSITION_MS / speed)),
    );

    const kf: GraphVideoKeyframe = {
      index: idx,
      stepSeq: endSeq,
      startSeq,
      endSeq,
      totalSteps,
      projection,
      prevProjection,
      layout,
      prevLayout,
      changedNodeIds,
      changedEdgeIds,
      changedGroupIds,
      newNodeIds,
      newEdgeIds,
      newGroupIds,
      statusChangedNodeIds,
      hasStatusTransition,
      milestone,
      caption: buildBatchCaption(batch, milestone, locale),
      holdMs,
      transitionMs,
    };

    prevProjection = projection;
    prevLayout = layout;
    return kf;
  });

  const totalDurationMs = keyframes.reduce((sum, kf) => sum + kf.holdMs, 0);

  return {
    artifactId: snapshot.artifactId,
    branchId,
    branchLabel,
    title,
    totalSteps,
    speed,
    worldBounds: {
      width: maxWorldW,
      height: maxWorldH,
      direction: resolvedDirection,
    },
    keyframes,
    totalDurationMs,
  };
}
