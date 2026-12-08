import type {
  GraphArtifactSnapshot,
  GraphEdgeKind,
  GraphMilestone,
  GraphNodeStatus,
  GraphOpRecord,
  GraphProjection,
} from '../generated/protocol';
import { getCurrentLocale, getDictionary, type ResolvedLocale } from '../i18n';
import { THEMES, type DesignTokens, type ThemeId } from '../theme/tokens';
import {
  computeGraphFitTransform,
  computeGraphLayout,
  DEFAULT_GRAPH_BRANCH_ID,
  formatCompactFileRef,
  formatGraphStepCaption,
  projectGraphAtStep,
  resolveBranchOps,
  resolveGraphLayoutDirection,
  type GraphEdgeLayout,
  type GraphGroupZoneLayout,
  type GraphLayoutDirection,
  type GraphLayoutDirectionPreference,
  type GraphNodeLayout,
  type GraphSceneLayout,
} from './artifactGraph';

export type GraphVideoSpeed = 1 | 1.5 | 2;
export type GraphVideoExtension = 'mp4' | 'webm';

export interface SupportedVideoFormat {
  mimeType: string;
  extension: GraphVideoExtension;
}

export interface GraphVideoThemePalette {
  mode: 'dark' | 'light';
  canvasBg: string;
  surface: string;
  surfaceElevated: string;
  border: string;
  borderStrong: string;
  textPrimary: string;
  textSecondary: string;
  textMuted: string;
  accent: string;
  accentSoft: string;
  success: string;
  warning: string;
  danger: string;
  exploring: string;
  evolves: string;
  decidedAmber: string;
  fontSans: string;
  fontMono: string;
}

export interface GraphVideoWorldBounds {
  width: number;
  height: number;
  direction: GraphLayoutDirection;
}

export interface GraphVideoKeyframe {
  index: number;
  stepSeq: number;
  startSeq: number;
  endSeq: number;
  totalSteps: number;
  projection: GraphProjection;
  layout: GraphSceneLayout;
  changedNodeIds: string[];
  changedEdgeIds: string[];
  changedGroupIds: string[];
  hasStatusTransition: boolean;
  milestone: GraphMilestone | null;
  caption: string;
  holdMs: number;
  transitionMs: number;
}

export interface GraphVideoPlan {
  artifactId: string;
  branchId: string;
  branchLabel: string;
  title: string;
  totalSteps: number;
  speed: GraphVideoSpeed;
  worldBounds: GraphVideoWorldBounds;
  keyframes: GraphVideoKeyframe[];
  totalDurationMs: number;
}

export interface PlanGraphVideoOptions {
  branchId?: string;
  branchLabel?: string;
  title?: string;
  speed?: GraphVideoSpeed;
  hideRejected?: boolean;
  direction?: GraphLayoutDirectionPreference;
  locale?: ResolvedLocale;
  stageWidth?: number;
  stageHeight?: number;
  batchWindowMs?: number;
  maxBatchSize?: number;
  endFreezeMs?: number;
}

export interface RenderGraphVideoFrameOptions {
  logicalWidth?: number;
  logicalHeight?: number;
  pixelRatio?: number;
  /** 0..1 animation progress inside the current keyframe (fade-in / highlight / progress bar). */
  transitionProgress?: number;
  /** Progress ratio (0..1) of the previous keyframe for smooth timeline bar interpolation. */
  prevProgressRatio?: number;
  locale?: ResolvedLocale;
}

export interface ExportGraphVideoProgress {
  currentFrame: number;
  totalFrames: number;
  stepSeq: number;
  totalSteps: number;
}

export interface ExportGraphReplayVideoOptions {
  plan: GraphVideoPlan;
  palette: GraphVideoThemePalette;
  locale?: ResolvedLocale;
  logicalWidth?: number;
  logicalHeight?: number;
  pixelRatio?: number;
  fps?: number;
  videoBitsPerSecond?: number;
  signal?: AbortSignal;
  onProgress?: (progress: ExportGraphVideoProgress) => void;
  /** Test seam for deterministic timing or format selection. */
  formatOverride?: SupportedVideoFormat;
  /** Optional scale factor for frame timing (defaults to 1). */
  timingScale?: number;
}

export interface ExportGraphReplayVideoResult {
  blob: Blob;
  mimeType: string;
  extension: GraphVideoExtension;
  filename: string;
  width: number;
  height: number;
  keyframeCount: number;
  durationMs: number;
}

export class GraphVideoExportCancelledError extends Error {
  constructor() {
    super('Graph video export cancelled');
    this.name = 'GraphVideoExportCancelledError';
  }
}

export class GraphVideoUnsupportedFormatError extends Error {
  constructor() {
    super('No supported video MIME type found');
    this.name = 'GraphVideoUnsupportedFormatError';
  }
}

/**
 * Default 16:9 HD logical canvas geometry rendered at 2x DPR (1920x1080 physical pixels).
 */
export const DEFAULT_VIDEO_LOGICAL_WIDTH = 960;
export const DEFAULT_VIDEO_LOGICAL_HEIGHT = 540;
export const DEFAULT_VIDEO_PIXEL_RATIO = 2;
export const DEFAULT_VIDEO_HEADER_HEIGHT = 48;
export const DEFAULT_VIDEO_FOOTER_HEIGHT = 60;
export const DEFAULT_VIDEO_FPS = 24;
export const DEFAULT_VIDEO_END_FREEZE_MS = 1200;

const VIDEO_MIME_CANDIDATES: ReadonlyArray<SupportedVideoFormat> = [
  { mimeType: 'video/mp4;codecs=avc1.42E01E', extension: 'mp4' },
  { mimeType: 'video/mp4', extension: 'mp4' },
  { mimeType: 'video/webm;codecs=vp9', extension: 'webm' },
  { mimeType: 'video/webm;codecs=vp8', extension: 'webm' },
  { mimeType: 'video/webm', extension: 'webm' },
];

const BASE_HOLD_MS = 620;
const STATUS_TRANSITION_HOLD_MS = 960;
const MILESTONE_HOLD_MS = 1320;
const BASE_TRANSITION_MS = 220;
const DEFAULT_BATCH_WINDOW_MS = 60;
const DEFAULT_MAX_BATCH_SIZE = 4;

const STATUS_ICONS: Record<GraphNodeStatus, string> = {
  exploring: '◌',
  active: '●',
  verified: '✓',
  rejected: '✕',
  blocked: '!',
  decided: '★',
};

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
 * Pure MIME type probe following deterministic MP4-first, WebM-fallback priority.
 */
export function pickSupportedVideoMimeType(
  isTypeSupported?: (mimeType: string) => boolean,
): SupportedVideoFormat | null {
  let checker: ((mimeType: string) => boolean) | null = null;
  if (typeof isTypeSupported === 'function') {
    checker = isTypeSupported;
  } else if (
    typeof MediaRecorder !== 'undefined' &&
    typeof MediaRecorder.isTypeSupported === 'function'
  ) {
    checker = (mimeType: string) => {
      try {
        return MediaRecorder.isTypeSupported(mimeType);
      } catch {
        return false;
      }
    };
  }

  if (!checker) {
    return null;
  }

  for (const candidate of VIDEO_MIME_CANDIDATES) {
    if (checker(candidate.mimeType)) {
      return candidate;
    }
  }
  return null;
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

function collectBatchChangedIds(
  batch: readonly GraphOpRecord[],
): {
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
 * - Locks a single unified final world bounding box across all keyframes to avoid camera jumps
 * - Holds the final completed graph for ~1.2s (scaled gently by speed)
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

  const branchMeta = snapshot.branches.find((b) => b.branchId === branchId);
  const branchLabel =
    options.branchLabel?.trim() ||
    (branchId === DEFAULT_GRAPH_BRANCH_ID
      ? `${dict.branchMainLabel} (main)`
      : branchMeta?.title
        ? `${branchMeta.title} (${branchId})`
        : branchId);
  const title = options.title?.trim() || snapshot.artifactId;

  const allOps = resolveBranchOps(snapshot.branches, snapshot.opsByBranch, branchId);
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

    const hasStatusTransition = batch.some(isStatusTransitionOp);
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

    const scaledHold = Math.max(240, Math.round(baseHold / speed));
    const isLast = idx === batches.length - 1;
    const finalFreeze = Math.max(600, Math.round(endFreezeMs / speed));
    const holdMs = isLast ? Math.max(scaledHold, finalFreeze) : scaledHold;
    const transitionMs = Math.min(
      Math.round(holdMs * 0.45),
      Math.max(100, Math.round(BASE_TRANSITION_MS / speed)),
    );

    return {
      index: idx,
      stepSeq: endSeq,
      startSeq,
      endSeq,
      totalSteps,
      projection,
      layout,
      changedNodeIds,
      changedEdgeIds,
      changedGroupIds,
      hasStatusTransition,
      milestone,
      caption: buildBatchCaption(batch, milestone, locale),
      holdMs,
      transitionMs,
    };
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

// ---------------------------------------------------------------------------
// Canvas 2D High-DPI Vector Renderer (Zero DOM screenshot / zero dependencies)
// ---------------------------------------------------------------------------

function easeOutCubic(t: number): number {
  const clamped = Math.max(0, Math.min(1, t));
  const inv = 1 - clamped;
  return 1 - inv * inv * inv;
}

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const radius = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function truncateTextToWidth(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
): string {
  if (!text || maxWidth <= 0) return '';
  if (ctx.measureText(text).width <= maxWidth) return text;
  const ellipsis = '…';
  const ellipsisW = ctx.measureText(ellipsis).width;
  if (ellipsisW >= maxWidth) return ellipsis;

  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (ctx.measureText(text.slice(0, mid)).width + ellipsisW <= maxWidth) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  return `${text.slice(0, lo).trimEnd()}${ellipsis}`;
}

function wrapTextLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines: number,
): string[] {
  const cleaned = text.replace(/\s+/g, ' ').trim();
  if (!cleaned || maxWidth <= 0 || maxLines <= 0) return [];
  if (maxLines === 1) {
    return [truncateTextToWidth(ctx, cleaned, maxWidth)];
  }

  const lines: string[] = [];
  let remaining = cleaned;

  while (remaining.length > 0 && lines.length < maxLines) {
    if (lines.length === maxLines - 1) {
      lines.push(truncateTextToWidth(ctx, remaining, maxWidth));
      break;
    }
    if (ctx.measureText(remaining).width <= maxWidth) {
      lines.push(remaining);
      break;
    }

    // Binary search longest prefix that fits
    let lo = 1;
    let hi = remaining.length;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (ctx.measureText(remaining.slice(0, mid)).width <= maxWidth) {
        lo = mid;
      } else {
        hi = mid - 1;
      }
    }

    let cut = lo;
    // Prefer breaking on whitespace for Latin text when reasonably close to line end
    const lastSpace = remaining.lastIndexOf(' ', cut);
    if (lastSpace > Math.floor(cut * 0.55)) {
      cut = lastSpace;
    }

    lines.push(remaining.slice(0, cut).trimEnd());
    remaining = remaining.slice(cut).trimStart();
  }

  return lines;
}

interface ParsedSvgSegment {
  cmd: 'M' | 'L' | 'C' | 'Q';
  nums: number[];
}

interface ParsedSvgPath {
  segments: ParsedSvgSegment[];
  endX: number;
  endY: number;
  endAngle: number;
}

function parseSvgPathData(d: string): ParsedSvgPath {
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

function getGroupToneColor(tone: string, palette: GraphVideoThemePalette): string | null {
  switch (tone) {
    case 'accent':
    case 'info':
      return palette.accent;
    case 'success':
      return palette.success;
    case 'warning':
      return palette.warning;
    case 'danger':
      return palette.danger;
    default:
      return null;
  }
}

function getEdgeColor(kind: GraphEdgeKind, palette: GraphVideoThemePalette): string {
  switch (kind) {
    case 'supports':
      return palette.success;
    case 'refutes':
      return palette.danger;
    case 'spawns':
      return palette.warning;
    case 'evolves_to':
      return palette.evolves;
    default:
      return palette.accent;
  }
}

function getStatusColor(status: GraphNodeStatus, palette: GraphVideoThemePalette): string {
  switch (status) {
    case 'exploring':
      return palette.exploring;
    case 'active':
      return palette.accent;
    case 'verified':
      return palette.success;
    case 'rejected':
      return palette.danger;
    case 'blocked':
      return palette.danger;
    case 'decided':
      return palette.success;
  }
}

function drawGroupZone(
  ctx: CanvasRenderingContext2D,
  group: GraphGroupZoneLayout,
  palette: GraphVideoThemePalette,
  eased: number,
): void {
  const toneColor = getGroupToneColor(group.tone, palette);
  const alpha = group.isChanged ? 0.25 + 0.75 * eased : 1;

  ctx.save();
  ctx.globalAlpha = alpha;

  // Tinted zone background
  drawRoundedRectPath(ctx, group.x, group.y, group.w, group.h, 14);
  ctx.fillStyle = palette.surfaceElevated;
  ctx.globalAlpha = alpha * (palette.mode === 'light' ? 0.65 : 0.56);
  ctx.fill();

  if (toneColor) {
    ctx.fillStyle = toneColor;
    ctx.globalAlpha = alpha * (palette.mode === 'light' ? 0.055 : 0.07);
    ctx.fill();
  }

  // Border (dashed normally, solid accent highlight when changed in current keyframe)
  ctx.globalAlpha = alpha * (group.isChanged ? 0.85 : 0.65);
  ctx.lineWidth = group.isChanged ? 1.6 : 1.1;
  ctx.strokeStyle = group.isChanged ? palette.accent : (toneColor ?? palette.borderStrong);
  ctx.setLineDash(group.isChanged ? [] : [5, 4]);
  ctx.stroke();
  ctx.setLineDash([]);

  // Header label
  ctx.globalAlpha = alpha;
  ctx.font = `700 11px ${palette.fontSans}`;
  ctx.fillStyle = palette.textSecondary;
  ctx.textBaseline = 'top';
  ctx.textAlign = 'left';
  ctx.fillText(
    truncateTextToWidth(ctx, group.title, Math.max(40, group.w - 24)),
    group.x + 12,
    group.y + 8,
  );

  ctx.restore();
}

function drawEdge(
  ctx: CanvasRenderingContext2D,
  edgeLayout: GraphEdgeLayout,
  palette: GraphVideoThemePalette,
  edgeLabels: Record<GraphEdgeKind, string>,
  eased: number,
): void {
  const { edge } = edgeLayout;
  const parsed = parseSvgPathData(edgeLayout.path);
  if (parsed.segments.length < 2) return;

  const color = getEdgeColor(edge.kind, palette);
  const alpha = edgeLayout.isChanged ? 0.2 + 0.8 * eased : 0.88;

  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.strokeStyle = color;
  ctx.lineWidth = edgeLayout.isChanged ? 2.6 : edge.kind === 'evolves_to' ? 2.1 : 1.8;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  if (edge.kind === 'refutes') {
    ctx.setLineDash([5, 4]);
  } else if (edge.kind === 'spawns') {
    ctx.setLineDash([3, 3]);
  }

  if (edgeLayout.isChanged) {
    ctx.shadowColor = color;
    ctx.shadowBlur = 7;
  }

  ctx.beginPath();
  for (const seg of parsed.segments) {
    if (seg.cmd === 'M') {
      ctx.moveTo(seg.nums[0], seg.nums[1]);
    } else if (seg.cmd === 'L') {
      ctx.lineTo(seg.nums[0], seg.nums[1]);
    } else if (seg.cmd === 'Q') {
      ctx.quadraticCurveTo(seg.nums[0], seg.nums[1], seg.nums[2], seg.nums[3]);
    } else if (seg.cmd === 'C') {
      ctx.bezierCurveTo(
        seg.nums[0],
        seg.nums[1],
        seg.nums[2],
        seg.nums[3],
        seg.nums[4],
        seg.nums[5],
      );
    }
  }
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.shadowBlur = 0;

  // Arrowhead at path end
  const arrowLen = edgeLayout.isChanged ? 8.5 : 7.5;
  const arrowHalfW = 3.6;
  ctx.save();
  ctx.translate(parsed.endX, parsed.endY);
  ctx.rotate(parsed.endAngle);
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(-arrowLen, -arrowHalfW);
  ctx.lineTo(-arrowLen * 0.82, 0);
  ctx.lineTo(-arrowLen, arrowHalfW);
  ctx.closePath();
  ctx.fill();
  ctx.restore();

  // Key edge label capsule
  const showLabel = Boolean(edge.label?.trim()) || edge.kind === 'refutes' || edgeLayout.isChanged;
  if (showLabel) {
    const labelText = edge.label?.trim() || edgeLabels[edge.kind];
    ctx.font = `600 9.5px ${palette.fontSans}`;
    const textW = ctx.measureText(labelText).width;
    const pillW = Math.max(34, Math.ceil(textW + 14));
    const pillH = 18;
    const px = edgeLayout.labelX - pillW / 2;
    const py = edgeLayout.labelY - pillH / 2;

    drawRoundedRectPath(ctx, px, py, pillW, pillH, 9);
    ctx.fillStyle = palette.surfaceElevated;
    ctx.fill();
    ctx.lineWidth = 1;
    ctx.strokeStyle = edgeLayout.isChanged ? color : palette.borderStrong;
    ctx.stroke();

    ctx.fillStyle = edgeLayout.isChanged ? palette.textPrimary : palette.textSecondary;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(labelText, edgeLayout.labelX, edgeLayout.labelY + 0.5);
  }

  ctx.restore();
}

function drawNodeCard(
  ctx: CanvasRenderingContext2D,
  nodeLayout: GraphNodeLayout,
  palette: GraphVideoThemePalette,
  statusLabels: Record<GraphNodeStatus, string>,
  eased: number,
): void {
  const { node } = nodeLayout;
  const statusColor = getStatusColor(node.status, palette);
  const isRejected = node.status === 'rejected';
  const baseAlpha = isRejected ? 0.68 : 1;
  const alpha = nodeLayout.isChanged ? baseAlpha * (0.2 + 0.8 * eased) : baseAlpha;
  const liftY = nodeLayout.isChanged ? (1 - eased) * 5 : 0;

  const x = nodeLayout.x;
  const y = nodeLayout.y + liftY;
  const w = nodeLayout.w;
  const h = nodeLayout.h;
  const r = 10;

  ctx.save();
  ctx.globalAlpha = alpha;

  // Subtle card shadow
  ctx.save();
  ctx.shadowColor = palette.mode === 'light' ? 'rgba(24, 24, 27, 0.12)' : 'rgba(0, 0, 0, 0.32)';
  ctx.shadowBlur = 10;
  ctx.shadowOffsetY = 3;
  drawRoundedRectPath(ctx, x, y, w, h, r);
  ctx.fillStyle = isRejected ? palette.surface : palette.surfaceElevated;
  ctx.fill();
  ctx.restore();

  // Status surface tint
  if (node.status === 'active' || node.status === 'verified' || node.status === 'blocked' || node.status === 'decided') {
    ctx.save();
    drawRoundedRectPath(ctx, x, y, w, h, r);
    ctx.fillStyle = statusColor;
    ctx.globalAlpha = alpha * (node.status === 'decided' ? 0.11 : 0.08);
    ctx.fill();
    ctx.restore();
  }

  // Clipped left status stripe (3.5px)
  ctx.save();
  drawRoundedRectPath(ctx, x, y, w, h, r);
  ctx.clip();
  if (node.status === 'decided') {
    const grad = ctx.createLinearGradient(x, y, x, y + h);
    grad.addColorStop(0, palette.decidedAmber);
    grad.addColorStop(1, palette.success);
    ctx.fillStyle = grad;
  } else {
    ctx.fillStyle = statusColor;
  }
  ctx.fillRect(x, y, 4, h);
  ctx.restore();

  // Card border
  drawRoundedRectPath(ctx, x, y, w, h, r);
  ctx.lineWidth = nodeLayout.isChanged ? 1.8 : 1.1;
  ctx.strokeStyle = nodeLayout.isChanged ? palette.accent : statusColor;
  if (node.status === 'exploring' || isRejected) {
    ctx.setLineDash([4, 3]);
  }
  ctx.globalAlpha = alpha * (nodeLayout.isChanged ? 0.95 : 0.58);
  ctx.stroke();
  ctx.setLineDash([]);

  // Highlight halo for changed / newly created nodes in this step
  if (nodeLayout.isChanged) {
    const haloAlpha = Math.max(0.18, 0.45 * (1 - eased * 0.45));
    drawRoundedRectPath(ctx, x - 2.5, y - 2.5, w + 5, h + 5, r + 2);
    ctx.lineWidth = 2.4;
    ctx.strokeStyle = palette.accent;
    ctx.globalAlpha = alpha * haloAlpha;
    ctx.stroke();
  }

  ctx.globalAlpha = alpha;
  const padL = 13;
  const padR = 10;
  const contentW = w - padL - padR;

  // Row 1: Status pill + #seq
  const statusText = `${STATUS_ICONS[node.status]} ${statusLabels[node.status]}`;
  ctx.font = `700 9.5px ${palette.fontSans}`;
  const pillTextW = ctx.measureText(statusText).width;
  const pillW = Math.min(contentW - 28, Math.ceil(pillTextW + 12));
  const pillH = 16;
  const pillX = x + padL;
  const pillY = y + 8;

  ctx.save();
  drawRoundedRectPath(ctx, pillX, pillY, pillW, pillH, 8);
  ctx.fillStyle = statusColor;
  ctx.globalAlpha = alpha * 0.16;
  ctx.fill();
  ctx.restore();

  ctx.fillStyle = statusColor;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(truncateTextToWidth(ctx, statusText, pillW - 8), pillX + 6, pillY + pillH / 2 + 0.5);

  // Step seq badge on top-right
  ctx.font = `600 9.5px ${palette.fontMono}`;
  ctx.fillStyle = palette.textMuted;
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  ctx.fillText(`#${node.updatedSeq}`, x + w - padR, pillY + pillH / 2 + 0.5);

  // Row 2: Node title
  const titleY = pillY + pillH + 7;
  ctx.font = `600 12px ${palette.fontSans}`;
  ctx.fillStyle = isRejected ? palette.textSecondary : palette.textPrimary;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  const renderedTitle = truncateTextToWidth(ctx, node.title, contentW);
  ctx.fillText(renderedTitle, x + padL, titleY);

  if (isRejected) {
    const tw = ctx.measureText(renderedTitle).width;
    ctx.strokeStyle = palette.textSecondary;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x + padL, titleY + 6.5);
    ctx.lineTo(x + padL + tw, titleY + 6.5);
    ctx.stroke();
  }

  // Row 3: Node summary (up to 2 lines)
  if (node.summary?.trim()) {
    ctx.font = `400 10.5px ${palette.fontSans}`;
    ctx.fillStyle = palette.textSecondary;
    const summaryLines = wrapTextLines(ctx, node.summary, contentW, 2);
    let sy = titleY + 18;
    for (const line of summaryLines) {
      ctx.fillText(line, x + padL, sy);
      sy += 14;
    }
  }

  // Row 4: Compact fileRef chip (if present)
  if (node.fileRef?.trim()) {
    const compactRef = `⌘ ${formatCompactFileRef(node.fileRef)}`;
    ctx.font = `500 9.5px ${palette.fontMono}`;
    const chipText = truncateTextToWidth(ctx, compactRef, contentW - 12);
    const chipW = Math.min(contentW, Math.ceil(ctx.measureText(chipText).width + 12));
    const chipH = 18;
    const chipX = x + padL;
    const chipY = y + h - chipH - 7;

    drawRoundedRectPath(ctx, chipX, chipY, chipW, chipH, 5);
    ctx.fillStyle = palette.surface;
    ctx.fill();
    ctx.lineWidth = 1;
    ctx.strokeStyle = palette.border;
    ctx.stroke();

    ctx.fillStyle = palette.textSecondary;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(chipText, chipX + 6, chipY + chipH / 2 + 0.5);
  }

  ctx.restore();
}

/**
 * Draw a single HD vector frame for `keyframe` onto `ctx` using the locked `plan.worldBounds`.
 */
export function renderGraphVideoFrame(
  ctx: CanvasRenderingContext2D,
  plan: GraphVideoPlan,
  keyframe: GraphVideoKeyframe,
  palette: GraphVideoThemePalette,
  options: RenderGraphVideoFrameOptions = {},
): void {
  const logicalW = options.logicalWidth ?? DEFAULT_VIDEO_LOGICAL_WIDTH;
  const logicalH = options.logicalHeight ?? DEFAULT_VIDEO_LOGICAL_HEIGHT;
  const pixelRatio = options.pixelRatio ?? DEFAULT_VIDEO_PIXEL_RATIO;
  const locale = options.locale ?? getCurrentLocale();
  const dict = getDictionary(locale).artifactGraph;
  const eased = easeOutCubic(options.transitionProgress ?? 1);

  const headerH = DEFAULT_VIDEO_HEADER_HEIGHT;
  const footerH = DEFAULT_VIDEO_FOOTER_HEIGHT;
  const stageY = headerH;
  const stageH = Math.max(120, logicalH - headerH - footerH);

  ctx.save();
  ctx.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);

  // 1. Canvas background
  ctx.fillStyle = palette.surface;
  ctx.fillRect(0, 0, logicalW, logicalH);

  // Subtle dot grid inside main graph stage
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, stageY, logicalW, stageH);
  ctx.clip();
  ctx.fillStyle = palette.textMuted;
  ctx.globalAlpha = palette.mode === 'light' ? 0.22 : 0.18;
  const gridStep = 18;
  for (let gx = 9; gx < logicalW; gx += gridStep) {
    for (let gy = stageY + 9; gy < stageY + stageH; gy += gridStep) {
      ctx.fillRect(gx, gy, 1.2, 1.2);
    }
  }
  ctx.restore();

  // 2. Main Graph Area with locked final worldBounds camera transform
  const fit = computeGraphFitTransform(
    logicalW,
    stageH,
    plan.worldBounds.width,
    plan.worldBounds.height,
    { padding: 24, maxScale: 1.15, minScale: 0.24 },
  );

  ctx.save();
  ctx.beginPath();
  ctx.rect(0, stageY, logicalW, stageH);
  ctx.clip();
  ctx.translate(fit.x, stageY + fit.y);
  ctx.scale(fit.scale, fit.scale);

  // Draw semantic groups -> edges -> nodes
  for (const grp of keyframe.layout.groups) {
    drawGroupZone(ctx, grp, palette, eased);
  }
  for (const edgeLayout of keyframe.layout.edges) {
    drawEdge(ctx, edgeLayout, palette, dict.edgeLabels, eased);
  }
  for (const nodeLayout of keyframe.layout.nodes) {
    drawNodeCard(ctx, nodeLayout, palette, dict.statusLabels, eased);
  }
  ctx.restore();

  // 3. Top Header Bar (Title, Branch Pill, Step Progress)
  ctx.fillStyle = palette.surfaceElevated;
  ctx.fillRect(0, 0, logicalW, headerH);
  ctx.fillStyle = palette.border;
  ctx.fillRect(0, headerH - 1, logicalW, 1);

  // Accent indicator dot
  ctx.save();
  ctx.fillStyle = palette.accent;
  ctx.beginPath();
  ctx.arc(20, headerH / 2, 4.5, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  // Right pills: step counter + branch pill (measure first so title truncates cleanly)
  const stepText = dict.stepCounter(keyframe.stepSeq, plan.totalSteps);
  ctx.font = `600 11.5px ${palette.fontMono}`;
  const stepPillW = Math.ceil(ctx.measureText(stepText).width + 18);
  const stepPillX = logicalW - 16 - stepPillW;
  const pillH = 24;
  const pillY = Math.round((headerH - pillH) / 2);

  drawRoundedRectPath(ctx, stepPillX, pillY, stepPillW, pillH, 12);
  ctx.fillStyle = palette.accentSoft;
  ctx.fill();
  ctx.strokeStyle = palette.accent;
  ctx.lineWidth = 1;
  ctx.stroke();

  ctx.fillStyle = palette.accent;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(stepText, stepPillX + stepPillW / 2, pillY + pillH / 2 + 0.5);

  // Branch pill
  ctx.font = `600 11px ${palette.fontSans}`;
  const branchText = truncateTextToWidth(ctx, plan.branchLabel, 190);
  const branchPillW = Math.ceil(ctx.measureText(branchText).width + 18);
  const branchPillX = stepPillX - 8 - branchPillW;

  drawRoundedRectPath(ctx, branchPillX, pillY, branchPillW, pillH, 12);
  ctx.fillStyle = palette.surface;
  ctx.fill();
  ctx.strokeStyle = palette.borderStrong;
  ctx.lineWidth = 1;
  ctx.stroke();

  ctx.fillStyle = palette.textSecondary;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(branchText, branchPillX + branchPillW / 2, pillY + pillH / 2 + 0.5);

  // Graph title on left
  const maxTitleW = Math.max(120, branchPillX - 44);
  ctx.font = `700 14.5px ${palette.fontSans}`;
  ctx.fillStyle = palette.textPrimary;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(truncateTextToWidth(ctx, plan.title, maxTitleW), 33, headerH / 2 + 0.5);

  // 4. Bottom Replay Subtitle Bar (Progress Track + Milestone/Note Subtitle)
  const footerY = logicalH - footerH;
  ctx.fillStyle = palette.surfaceElevated;
  ctx.fillRect(0, footerY, logicalW, footerH);
  ctx.fillStyle = palette.border;
  ctx.fillRect(0, footerY, logicalW, 1);

  // Progress bar track
  const targetRatio = plan.totalSteps > 0 ? Math.min(1, keyframe.stepSeq / plan.totalSteps) : 0;
  const prevRatio = options.prevProgressRatio ?? targetRatio;
  const progressRatio = prevRatio + (targetRatio - prevRatio) * eased;

  const trackX = 16;
  const trackY = footerY + 10;
  const trackW = logicalW - 32;
  const trackH = 5;

  drawRoundedRectPath(ctx, trackX, trackY, trackW, trackH, 3);
  ctx.fillStyle = palette.borderStrong;
  ctx.fill();

  const fillW = Math.max(trackH, Math.round(trackW * progressRatio));
  drawRoundedRectPath(ctx, trackX, trackY, Math.min(trackW, fillW), trackH, 3);
  ctx.fillStyle = keyframe.milestone ? palette.success : palette.accent;
  ctx.fill();

  // Caption row beneath progress bar
  const captionCenterY = footerY + 38;
  let captionStartX = 16;

  // Speed tag on far right
  const speedText = `${plan.speed}×`;
  ctx.font = `600 10.5px ${palette.fontMono}`;
  const speedW = Math.ceil(ctx.measureText(speedText).width + 14);
  const speedX = logicalW - 16 - speedW;
  drawRoundedRectPath(ctx, speedX, captionCenterY - 10, speedW, 20, 10);
  ctx.fillStyle = palette.surface;
  ctx.fill();
  ctx.strokeStyle = palette.border;
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.fillStyle = palette.textMuted;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(speedText, speedX + speedW / 2, captionCenterY + 0.5);

  // Milestone or Step badge on left
  if (keyframe.milestone) {
    const msBadge = `★ ${dict.milestoneBadge}`;
    ctx.font = `700 11px ${palette.fontSans}`;
    const badgeW = Math.ceil(ctx.measureText(msBadge).width + 16);
    ctx.save();
    drawRoundedRectPath(ctx, captionStartX, captionCenterY - 11, badgeW, 22, 11);
    ctx.fillStyle = palette.success;
    ctx.globalAlpha = 0.18;
    ctx.fill();
    ctx.globalAlpha = 0.72;
    ctx.strokeStyle = palette.success;
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.restore();

    ctx.fillStyle = palette.success;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(msBadge, captionStartX + badgeW / 2, captionCenterY + 0.5);
    captionStartX += badgeW + 10;
  } else {
    const stepBadge = dict.stepPrefix(keyframe.stepSeq);
    ctx.font = `600 10.5px ${palette.fontMono}`;
    const badgeW = Math.ceil(ctx.measureText(stepBadge).width + 14);
    drawRoundedRectPath(ctx, captionStartX, captionCenterY - 10, badgeW, 20, 10);
    ctx.fillStyle = palette.surface;
    ctx.fill();
    ctx.strokeStyle = palette.border;
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.fillStyle = palette.textSecondary;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(stepBadge, captionStartX + badgeW / 2, captionCenterY + 0.5);
    captionStartX += badgeW + 10;
  }

  // Subtitle text
  const maxCaptionW = Math.max(80, speedX - captionStartX - 12);
  ctx.font = `${keyframe.milestone ? '600' : '500'} 12.5px ${palette.fontSans}`;
  ctx.fillStyle = keyframe.milestone ? palette.textPrimary : palette.textSecondary;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(truncateTextToWidth(ctx, keyframe.caption, maxCaptionW), captionStartX, captionCenterY + 0.5);

  ctx.restore();
}

// ---------------------------------------------------------------------------
// Offscreen Canvas MediaRecorder Export Pipeline (0 FPS idle, instant abort)
// ---------------------------------------------------------------------------

function abortableDelay(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(new GraphVideoExportCancelledError());
  }
  return new Promise<void>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, Math.max(0, ms));
    const onAbort = () => {
      window.clearTimeout(timer);
      reject(new GraphVideoExportCancelledError());
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function requestCanvasTrackFrame(stream: MediaStream): void {
  const track = stream.getVideoTracks()[0] as (MediaStreamTrack & { requestFrame?: () => void }) | undefined;
  if (track && typeof track.requestFrame === 'function') {
    try {
      track.requestFrame();
    } catch {
      // Ignore environments where requestFrame is unsupported on captureStream
    }
  }
}

/**
 * Record an entire Living Graph replay into a video Blob using an offscreen 2x HD Canvas
 * and native `MediaRecorder`. Releases all tracks, timers, and canvas backing immediately
 * upon completion or cancellation (strictly 0 FPS when idle).
 */
export async function exportGraphReplayVideo(
  options: ExportGraphReplayVideoOptions,
): Promise<ExportGraphReplayVideoResult> {
  const { plan, palette, signal, onProgress } = options;
  if (signal?.aborted) {
    throw new GraphVideoExportCancelledError();
  }
  if (plan.keyframes.length === 0) {
    throw new Error('Cannot export video for an empty graph plan');
  }

  const format = options.formatOverride ?? pickSupportedVideoMimeType();
  if (!format) {
    throw new GraphVideoUnsupportedFormatError();
  }

  const logicalW = options.logicalWidth ?? DEFAULT_VIDEO_LOGICAL_WIDTH;
  const logicalH = options.logicalHeight ?? DEFAULT_VIDEO_LOGICAL_HEIGHT;
  const pixelRatio = options.pixelRatio ?? DEFAULT_VIDEO_PIXEL_RATIO;
  const fps = Math.max(12, Math.min(60, options.fps ?? DEFAULT_VIDEO_FPS));
  const frameIntervalMs = Math.round(1000 / fps);
  const timingScale =
    typeof options.timingScale === 'number' && options.timingScale > 0
      ? options.timingScale
      : 1;
  const locale = options.locale ?? getCurrentLocale();

  const canvas = document.createElement('canvas');
  canvas.width = Math.round(logicalW * pixelRatio);
  canvas.height = Math.round(logicalH * pixelRatio);

  const ctx = canvas.getContext('2d');
  if (!ctx) {
    canvas.width = 0;
    canvas.height = 0;
    throw new Error('Failed to acquire 2D context for offscreen video export');
  }

  if (typeof canvas.captureStream !== 'function' || typeof MediaRecorder === 'undefined') {
    canvas.width = 0;
    canvas.height = 0;
    throw new GraphVideoUnsupportedFormatError();
  }

  const stream = canvas.captureStream(fps);
  let recorder: MediaRecorder | null = null;
  const chunks: BlobPart[] = [];

  const cleanupResources = () => {
    if (recorder && recorder.state !== 'inactive') {
      try {
        recorder.stop();
      } catch {
        // Ignore recorder stop races on abort
      }
    }
    for (const track of stream.getTracks()) {
      try {
        track.stop();
      } catch {
        // Ignore already-stopped track errors
      }
    }
    // Zero dimensions to immediately release backing store memory
    canvas.width = 0;
    canvas.height = 0;
  };

  try {
    recorder = new MediaRecorder(stream, {
      mimeType: format.mimeType,
      videoBitsPerSecond: options.videoBitsPerSecond ?? 4_500_000,
    });

    const stoppedPromise = new Promise<void>((resolve, reject) => {
      if (!recorder) {
        resolve();
        return;
      }
      recorder.ondataavailable = (evt: BlobEvent) => {
        if (evt.data && evt.data.size > 0) {
          chunks.push(evt.data);
        }
      };
      recorder.onstop = () => resolve();
      recorder.onerror = (evt: Event) => {
        const mediaErr = (evt as Event & { error?: DOMException }).error;
        reject(mediaErr ?? new Error('MediaRecorder encoding failed'));
      };
    });

    const onAbortSignal = () => {
      cleanupResources();
    };
    signal?.addEventListener('abort', onAbortSignal, { once: true });

    try {
      // Paint initial frame before starting MediaRecorder so track has valid pixels immediately
      const firstKf = plan.keyframes[0];
      renderGraphVideoFrame(ctx, plan, firstKf, palette, {
        logicalWidth: logicalW,
        logicalHeight: logicalH,
        pixelRatio,
        transitionProgress: 0.15,
        prevProgressRatio: 0,
        locale,
      });
      requestCanvasTrackFrame(stream);

      recorder.start(250);

      let prevRatio = 0;
      const totalKeyframes = plan.keyframes.length;

      for (let kfIdx = 0; kfIdx < totalKeyframes; kfIdx += 1) {
        if (signal?.aborted) {
          throw new GraphVideoExportCancelledError();
        }
        const kf = plan.keyframes[kfIdx];
        onProgress?.({
          currentFrame: kfIdx + 1,
          totalFrames: totalKeyframes,
          stepSeq: kf.stepSeq,
          totalSteps: plan.totalSteps,
        });

        const scaledHoldMs = Math.max(frameIntervalMs, Math.round(kf.holdMs * timingScale));
        const scaledTransitionMs = Math.max(
          frameIntervalMs,
          Math.round(kf.transitionMs * timingScale),
        );

        // Animate smooth transition phase (fade-in + highlight + progress bar)
        const transFrames = Math.max(2, Math.ceil(scaledTransitionMs / frameIntervalMs));
        for (let f = 1; f <= transFrames; f += 1) {
          if (signal?.aborted) {
            throw new GraphVideoExportCancelledError();
          }
          const progress = f / transFrames;
          renderGraphVideoFrame(ctx, plan, kf, palette, {
            logicalWidth: logicalW,
            logicalHeight: logicalH,
            pixelRatio,
            transitionProgress: progress,
            prevProgressRatio: prevRatio,
            locale,
          });
          requestCanvasTrackFrame(stream);
          await abortableDelay(frameIntervalMs, signal);
        }

        // Hold settled keyframe for remaining dwell time (paint periodically to keep stream fresh)
        const remainingHoldMs = Math.max(0, scaledHoldMs - transFrames * frameIntervalMs);
        if (remainingHoldMs > 0) {
          const holdTickMs = Math.min(120, Math.max(frameIntervalMs, 60));
          let elapsed = 0;
          while (elapsed < remainingHoldMs) {
            if (signal?.aborted) {
              throw new GraphVideoExportCancelledError();
            }
            const slice = Math.min(holdTickMs, remainingHoldMs - elapsed);
            await abortableDelay(slice, signal);
            elapsed += slice;
            renderGraphVideoFrame(ctx, plan, kf, palette, {
              logicalWidth: logicalW,
              logicalHeight: logicalH,
              pixelRatio,
              transitionProgress: 1,
              prevProgressRatio: prevRatio,
              locale,
            });
            requestCanvasTrackFrame(stream);
          }
        }

        prevRatio = plan.totalSteps > 0 ? Math.min(1, kf.stepSeq / plan.totalSteps) : 1;
      }

      if (signal?.aborted) {
        throw new GraphVideoExportCancelledError();
      }

      if (recorder.state === 'recording') {
        try {
          recorder.requestData();
        } catch {
          // requestData is optional on some MediaRecorder implementations
        }
        recorder.stop();
      }

      await stoppedPromise;

      if (signal?.aborted) {
        throw new GraphVideoExportCancelledError();
      }

      const blob = new Blob(chunks, { type: format.mimeType });
      const filename = buildGraphVideoFilename(plan.artifactId, plan.branchId, format.extension);

      return {
        blob,
        mimeType: format.mimeType,
        extension: format.extension,
        filename,
        width: Math.round(logicalW * pixelRatio),
        height: Math.round(logicalH * pixelRatio),
        keyframeCount: totalKeyframes,
        durationMs: plan.totalDurationMs,
      };
    } finally {
      signal?.removeEventListener('abort', onAbortSignal);
    }
  } finally {
    cleanupResources();
  }
}

/**
 * Convert a binary Blob to a pure base64 string (without data-URL prefix) for Tauri IPC.
 */
export function blobToBase64(blob: Blob): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error ?? new Error('Failed to encode video blob'));
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const commaIdx = result.indexOf(',');
      resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
    };
    reader.readAsDataURL(blob);
  });
}

/**
 * Trigger a browser local file download via Blob object URL and revoke it cleanly.
 */
export function triggerBrowserBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  try {
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.rel = 'noopener';
    link.style.display = 'none';
    document.body.appendChild(link);
    link.click();
    link.remove();
  } finally {
    window.setTimeout(() => {
      URL.revokeObjectURL(url);
    }, 1000);
  }
}
