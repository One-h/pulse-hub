import type { AcpSessionCardRecord, AcpSessionStatus, RenderedBox } from '@contracts';
import {
  canvasGeometry,
  type CanvasOverlayDefinition,
} from '@features/canvas';

type CanvasOverlayPaintEnv = Parameters<CanvasOverlayDefinition['paint']>[0];
type CanvasOverlayAnimationNeed = ReturnType<
  NonNullable<CanvasOverlayDefinition['getAnimationNeed']>
>;
const LINEAGE_HIGHLIGHT_TRANSITION_MS = 140;
import { clamp01, type Point2D } from '@shared/lib/math';
import type { DesignTokens } from '@shared/theme/tokens';
import type { AcpRuntimeStore } from '../../session/model/acpRuntimeStore';
import type { AcpSessionRuntimeState } from '../../timeline/model/acpSessionTimeline';
import {
  resolveHighlightedLineage,
  type AcpLineageGraph,
  type LineageEdgeKind,
} from './acpLineage';
import {
  buildLineageLayoutPlan,
  compareLineageVisualPriority,
  computeLineageFlowPhaseOffset,
  computeLineageRevealProgress,
  LINEAGE_FLOW_CYCLE_MS,
  LINEAGE_FLOW_FRAME_INTERVAL_MS,
  LINEAGE_SPAWN_REVEAL_MS,
  sampleLineagePath,
  traceLineagePathPartial,
  traceLineageSegments,
  type LineageEdgeInput,
  type RoutedLineageEdge,
} from './acpLineageGeometry';

export const ACP_LINEAGE_OVERLAY_ID = 'acp-lineage';

export interface StaticLineageEdge {
  key: string;
  parentSessionId: string;
  childSessionId: string;
  edgeKind?: LineageEdgeKind;
  highlighted: boolean;
  highlightIntensity?: number;
  childStatus?: AcpSessionStatus;
  spawnedAtMs?: number;
  revealProgress?: number;
}

export interface ResolvedLineageEdgeStyle {
  rgb: { r: number; g: number; b: number };
  strokeAlpha: number;
  lineWidth: number;
  glowAlpha: number;
  glowWidth: number;
  endpointHaloAlpha: number;
  lineDash: readonly number[];
  portShape: 'circle' | 'diamond';
}

export interface AcpLineageOverlayContext {
  acpLineageGraph?: AcpLineageGraph;
  lineageSpawnedAtByKey?: ReadonlyMap<string, number>;
  acpSessions?: readonly AcpSessionCardRecord[];
  acpRuntimeById?: Readonly<Record<string, AcpSessionRuntimeState | undefined>>;
  acpRuntimeStore?: AcpRuntimeStore | null;
}

interface EdgeHighlightTransitionState {
  current: number;
  from: number;
  target: number;
  startMs: number;
}

function mixRgb(
  a: { r: number; g: number; b: number },
  b: { r: number; g: number; b: number },
  t: number,
): { r: number; g: number; b: number } {
  const k = clamp01(t);
  return {
    r: Math.round(a.r + (b.r - a.r) * k),
    g: Math.round(a.g + (b.g - a.g) * k),
    b: Math.round(a.b + (b.b - a.b) * k),
  };
}

/**
 * Resolve theme-aware semantic color, opacity, line width, dash pattern, and port shape
 * for an ACP session lineage edge or artifact delivery connector.
 */
export function resolveLineageEdgeStyle(
  status: AcpSessionStatus,
  tokens: DesignTokens,
  highlightIntensity: number,
  spotlightDimmed = false,
  edgeKind: LineageEdgeKind = 'session',
): ResolvedLineageEdgeStyle {
  const intensity = clamp01(highlightIntensity);
  const isLight = tokens.mode === 'light';
  const accentRgb = canvasGeometry.parseColorToRgb(tokens.colors.accent);
  const successRgb = canvasGeometry.parseColorToRgb(tokens.colors.success);
  const secondaryRgb = canvasGeometry.parseColorToRgb(tokens.colors.textSecondary);
  const warningRgb = canvasGeometry.parseColorToRgb(tokens.colors.warning);
  const dangerRgb = canvasGeometry.parseColorToRgb(tokens.colors.danger);

  if (edgeKind === 'artifact') {
    const deliveryRgb = mixRgb(successRgb, accentRgb, 0.32);
    const dimScale = spotlightDimmed && intensity < 0.05 ? 0.44 : 1;
    const baseAlpha = isLight ? 0.56 : 0.52;
    const hiAlpha = isLight ? 0.95 : 0.92;
    const strokeAlpha = (baseAlpha + (hiAlpha - baseAlpha) * intensity) * dimScale;
    const glowAlpha = (0.04 + 0.2 * intensity) * (dimScale < 1 ? 0 : 1);
    return {
      rgb: deliveryRgb,
      strokeAlpha,
      lineWidth: 1.65 + 0.7 * intensity,
      glowAlpha,
      glowWidth: 4.8 + 1.4 * intensity,
      endpointHaloAlpha: 0,
      lineDash: [6, 4],
      portShape: 'diamond',
    };
  }

  let rgb: { r: number; g: number; b: number };
  let baseAlpha: number;
  let hiAlpha: number;
  let baseWidth: number;
  let hiWidthBoost: number;
  let baseGlow: number;
  let hiGlowBoost: number;
  let endpointHaloAlpha = 0;

  switch (status) {
    case 'running':
      rgb = accentRgb;
      baseAlpha = isLight ? 0.68 : 0.62;
      hiAlpha = isLight ? 0.96 : 0.94;
      baseWidth = 1.8;
      hiWidthBoost = 0.7;
      baseGlow = 0.12;
      hiGlowBoost = 0.16;
      break;
    case 'waiting':
      rgb = warningRgb;
      baseAlpha = isLight ? 0.78 : 0.72;
      hiAlpha = isLight ? 0.98 : 0.96;
      baseWidth = 1.85;
      hiWidthBoost = 0.65;
      baseGlow = 0.12;
      hiGlowBoost = 0.16;
      endpointHaloAlpha = isLight ? 0.28 + 0.14 * intensity : 0.24 + 0.14 * intensity;
      break;
    case 'error':
      rgb = dangerRgb;
      baseAlpha = isLight ? 0.74 : 0.68;
      hiAlpha = isLight ? 0.96 : 0.95;
      baseWidth = 1.8;
      hiWidthBoost = 0.65;
      baseGlow = 0.08;
      hiGlowBoost = 0.16;
      break;
    case 'done':
      rgb = mixRgb(mixRgb(secondaryRgb, accentRgb, 0.35), accentRgb, intensity);
      baseAlpha = isLight ? 0.36 : 0.32;
      hiAlpha = isLight ? 0.88 : 0.84;
      baseWidth = 1.6;
      hiWidthBoost = 0.75;
      baseGlow = 0;
      hiGlowBoost = 0.22;
      break;
    case 'idle':
    default:
      rgb = mixRgb(mixRgb(secondaryRgb, accentRgb, 0.48), accentRgb, intensity);
      baseAlpha = isLight ? 0.4 : 0.35;
      hiAlpha = isLight ? 0.92 : 0.88;
      baseWidth = 1.65;
      hiWidthBoost = 0.75;
      baseGlow = 0;
      hiGlowBoost = 0.22;
      break;
  }

  const dimScale = spotlightDimmed && intensity < 0.05 ? 0.48 : 1;
  const strokeAlpha = (baseAlpha + (hiAlpha - baseAlpha) * intensity) * dimScale;
  const glowAlpha = (baseGlow + hiGlowBoost * intensity) * (dimScale < 1 ? 0 : 1);

  return {
    rgb,
    strokeAlpha,
    lineWidth: baseWidth + hiWidthBoost * intensity,
    glowAlpha,
    glowWidth: 5.0 + 1.4 * intensity,
    endpointHaloAlpha: endpointHaloAlpha * dimScale,
    lineDash: [],
    portShape: 'circle',
  };
}

function drawLineageParentPort(
  ctx: CanvasRenderingContext2D,
  center: Point2D,
  style: ResolvedLineageEdgeStyle,
  tokens: DesignTokens,
  highlightIntensity: number,
  revealProgress: number,
): void {
  const scale = clamp01(revealProgress / 0.22);
  if (scale <= 0.01) return;

  const { rgb, strokeAlpha, portShape } = style;
  const outerRadius = (3.6 + 0.75 * highlightIntensity) * scale;
  const innerRadius = (1.6 + 0.35 * highlightIntensity) * scale;

  ctx.save();
  ctx.setLineDash([]);
  if (portShape === 'diamond') {
    const rOuter = (4.3 + 0.85 * highlightIntensity) * scale;
    const rInner = (1.85 + 0.35 * highlightIntensity) * scale;
    ctx.beginPath();
    ctx.moveTo(center.x, center.y - rOuter);
    ctx.lineTo(center.x + rOuter, center.y);
    ctx.lineTo(center.x, center.y + rOuter);
    ctx.lineTo(center.x - rOuter, center.y);
    ctx.closePath();
    ctx.fillStyle = tokens.colors.canvasBg;
    ctx.fill();
    ctx.strokeStyle = `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${Math.min(0.96, strokeAlpha + 0.22).toFixed(3)})`;
    ctx.lineWidth = 1.45 + 0.3 * highlightIntensity;
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(center.x, center.y - rInner);
    ctx.lineTo(center.x + rInner, center.y);
    ctx.lineTo(center.x, center.y + rInner);
    ctx.lineTo(center.x - rInner, center.y);
    ctx.closePath();
    ctx.fillStyle = `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${Math.min(0.98, strokeAlpha + 0.32).toFixed(3)})`;
    ctx.fill();
    ctx.restore();
    return;
  }

  ctx.beginPath();
  ctx.arc(center.x, center.y, outerRadius, 0, Math.PI * 2);
  ctx.fillStyle = tokens.colors.canvasBg;
  ctx.fill();
  ctx.strokeStyle = `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${Math.min(0.96, strokeAlpha + 0.22).toFixed(3)})`;
  ctx.lineWidth = 1.45 + 0.3 * highlightIntensity;
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(center.x, center.y, innerRadius, 0, Math.PI * 2);
  ctx.fillStyle = `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${Math.min(0.98, strokeAlpha + 0.32).toFixed(3)})`;
  ctx.fill();
  ctx.restore();
}

function drawLineageChildArrow(
  ctx: CanvasRenderingContext2D,
  tip: Point2D,
  angle: number,
  style: ResolvedLineageEdgeStyle,
  highlightIntensity: number,
  revealProgress: number,
): void {
  const arrowScale = clamp01((revealProgress - 0.76) / 0.24);
  if (arrowScale <= 0.01) return;

  const { rgb, strokeAlpha, endpointHaloAlpha } = style;
  const tipLen = (6.8 + 1.8 * highlightIntensity) * arrowScale;
  const spread = 0.5;
  const notchLen = tipLen * 0.74;

  ctx.save();
  ctx.setLineDash([]);

  if (endpointHaloAlpha > 0.01) {
    const haloCenter = {
      x: tip.x - Math.cos(angle) * (tipLen * 0.45),
      y: tip.y - Math.sin(angle) * (tipLen * 0.45),
    };
    const haloRadius = (7.0 + 1.6 * highlightIntensity) * arrowScale;
    ctx.beginPath();
    ctx.arc(haloCenter.x, haloCenter.y, haloRadius, 0, Math.PI * 2);
    ctx.fillStyle = `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${endpointHaloAlpha.toFixed(3)})`;
    ctx.fill();
  }

  ctx.fillStyle = `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${Math.min(0.98, strokeAlpha + 0.22).toFixed(3)})`;
  ctx.beginPath();
  ctx.moveTo(tip.x, tip.y);
  ctx.lineTo(
    tip.x - Math.cos(angle - spread) * tipLen,
    tip.y - Math.sin(angle - spread) * tipLen,
  );
  ctx.lineTo(tip.x - Math.cos(angle) * notchLen, tip.y - Math.sin(angle) * notchLen);
  ctx.lineTo(
    tip.x - Math.cos(angle + spread) * tipLen,
    tip.y - Math.sin(angle + spread) * tipLen,
  );
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function drawRunningLineageFlow(
  ctx: CanvasRenderingContext2D,
  edge: RoutedLineageEdge,
  style: ResolvedLineageEdgeStyle,
  nowMs: number,
  isLight: boolean,
): void {
  if (edge.path.totalLength < 10 || edge.revealProgress < 0.96) return;

  const phaseOffset = computeLineageFlowPhaseOffset(edge.key);
  const headU = ((nowMs / LINEAGE_FLOW_CYCLE_MS) + phaseOffset) % 1;
  const edgeFade = Math.min(1, headU / 0.1, (1 - headU) / 0.1);
  if (edgeFade <= 0.01) return;

  const { rgb } = style;
  const tailSpan = Math.min(0.24, Math.max(0.08, 46 / Math.max(46, edge.path.totalLength)));
  const tailStart = Math.max(0, headU - tailSpan);
  const steps = 6;

  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.setLineDash([]);

  let prev = sampleLineagePath(edge.path, tailStart).point;
  for (let i = 1; i <= steps; i += 1) {
    const frac = i / steps;
    const sampleU = tailStart + (headU - tailStart) * frac;
    const cur = sampleLineagePath(edge.path, sampleU).point;
    const alpha = (isLight ? 0.65 : 0.72) * frac * frac * edgeFade;
    ctx.strokeStyle = `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${alpha.toFixed(3)})`;
    ctx.lineWidth = (1.6 + 1.4 * frac) + 0.5 * edge.highlightIntensity;
    ctx.beginPath();
    ctx.moveTo(prev.x, prev.y);
    ctx.lineTo(cur.x, cur.y);
    ctx.stroke();
    prev = cur;
  }

  const head = sampleLineagePath(edge.path, headU).point;
  const haloRadius = 5.4 + 1.4 * edge.highlightIntensity;
  ctx.beginPath();
  ctx.arc(head.x, head.y, haloRadius, 0, Math.PI * 2);
  ctx.fillStyle = `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${((isLight ? 0.24 : 0.3) * edgeFade).toFixed(3)})`;
  ctx.fill();

  const coreRadius = 2.4 + 0.6 * edge.highlightIntensity;
  ctx.beginPath();
  ctx.arc(head.x, head.y, coreRadius, 0, Math.PI * 2);
  ctx.fillStyle = isLight
    ? `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${(0.95 * edgeFade).toFixed(3)})`
    : `rgba(255, 255, 255, ${(0.92 * edgeFade).toFixed(3)})`;
  ctx.fill();

  ctx.restore();
}

export function drawStaticLineageEdges(
  ctx: CanvasRenderingContext2D,
  lineageEdges: readonly StaticLineageEdge[],
  screenBoxById: ReadonlyMap<string, RenderedBox>,
  tokens: DesignTokens,
  nowMs: number,
  reducedMotion: boolean,
): void {
  if (lineageEdges.length === 0) {
    return;
  }

  const inputs: LineageEdgeInput[] = [];
  let spotlightActive = false;

  for (const edge of lineageEdges) {
    const parentBox = screenBoxById.get(edge.parentSessionId);
    const childBox = screenBoxById.get(edge.childSessionId);
    if (!parentBox || !childBox) continue;

    const highlightIntensity = clamp01(edge.highlightIntensity ?? (edge.highlighted ? 1 : 0));
    if (highlightIntensity > 0.05) {
      spotlightActive = true;
    }
    const revealProgress =
      edge.revealProgress !== undefined
        ? clamp01(edge.revealProgress)
        : computeLineageRevealProgress(edge.spawnedAtMs, nowMs, reducedMotion);

    inputs.push({
      key: edge.key,
      parentSessionId: edge.parentSessionId,
      childSessionId: edge.childSessionId,
      edgeKind: edge.edgeKind ?? 'session',
      parentBox,
      childBox,
      childStatus: edge.childStatus ?? 'idle',
      highlightIntensity,
      revealProgress,
    });
  }

  if (inputs.length === 0) {
    return;
  }

  const plan = buildLineageLayoutPlan(inputs);
  const isLight = tokens.mode === 'light';

  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.setLineDash([]);

  const orderedGroups = [...plan.busGroups].sort(
    (a, b) => a.maxHighlightIntensity - b.maxHighlightIntensity,
  );

  for (const group of orderedGroups) {
    const orderedPieces = [...group.staticPieces].sort((a, b) =>
      compareLineageVisualPriority(
        {
          key: a.winnerEdgeKey,
          childStatus: a.childStatus,
          highlightIntensity: a.highlightIntensity,
        },
        {
          key: b.winnerEdgeKey,
          childStatus: b.childStatus,
          highlightIntensity: b.highlightIntensity,
        },
      ),
    );

    for (const piece of orderedPieces) {
      const style = resolveLineageEdgeStyle(
        piece.childStatus,
        tokens,
        piece.highlightIntensity,
        spotlightActive,
        piece.edgeKind,
      );
      if (style.glowAlpha <= 0.005) continue;
      if (traceLineageSegments(ctx, piece.segments)) {
        ctx.setLineDash([]);
        ctx.strokeStyle = `rgba(${style.rgb.r}, ${style.rgb.g}, ${style.rgb.b}, ${style.glowAlpha.toFixed(3)})`;
        ctx.lineWidth = style.glowWidth;
        ctx.stroke();
      }
    }

    for (const piece of orderedPieces) {
      const style = resolveLineageEdgeStyle(
        piece.childStatus,
        tokens,
        piece.highlightIntensity,
        spotlightActive,
        piece.edgeKind,
      );
      if (traceLineageSegments(ctx, piece.segments)) {
        ctx.setLineDash([...style.lineDash]);
        ctx.strokeStyle = `rgba(${style.rgb.r}, ${style.rgb.g}, ${style.rgb.b}, ${style.strokeAlpha.toFixed(3)})`;
        ctx.lineWidth = style.lineWidth;
        ctx.stroke();
      }
    }

    for (const edge of group.edges) {
      if (edge.revealProgress >= 0.999 || edge.revealProgress <= 0.001) continue;
      const style = resolveLineageEdgeStyle(
        edge.childStatus,
        tokens,
        edge.highlightIntensity,
        spotlightActive,
        edge.edgeKind,
      );
      if (style.glowAlpha > 0.005 && traceLineagePathPartial(ctx, edge.path, edge.revealProgress)) {
        ctx.setLineDash([]);
        ctx.strokeStyle = `rgba(${style.rgb.r}, ${style.rgb.g}, ${style.rgb.b}, ${style.glowAlpha.toFixed(3)})`;
        ctx.lineWidth = style.glowWidth;
        ctx.stroke();
      }
      if (traceLineagePathPartial(ctx, edge.path, edge.revealProgress)) {
        ctx.setLineDash([...style.lineDash]);
        ctx.strokeStyle = `rgba(${style.rgb.r}, ${style.rgb.g}, ${style.rgb.b}, ${style.strokeAlpha.toFixed(3)})`;
        ctx.lineWidth = style.lineWidth;
        ctx.stroke();
      }
    }

    const portStyle = resolveLineageEdgeStyle(
      group.topPriorityStatus,
      tokens,
      group.maxHighlightIntensity,
      spotlightActive,
      group.edgeKind,
    );
    drawLineageParentPort(
      ctx,
      group.parentPort,
      portStyle,
      tokens,
      group.maxHighlightIntensity,
      group.maxRevealProgress,
    );

    for (const edge of group.edges) {
      const style = resolveLineageEdgeStyle(
        edge.childStatus,
        tokens,
        edge.highlightIntensity,
        spotlightActive,
        edge.edgeKind,
      );
      if (!reducedMotion && edge.edgeKind !== 'artifact' && edge.childStatus === 'running') {
        drawRunningLineageFlow(ctx, edge, style, nowMs, isLight);
      }
      drawLineageChildArrow(
        ctx,
        edge.childAnchor,
        edge.endAngle,
        style,
        edge.highlightIntensity,
        edge.revealProgress,
      );
    }
  }

  const orderedFallbacks = [...plan.fallbackEdges].sort(compareLineageVisualPriority);
  for (const edge of orderedFallbacks) {
    const style = resolveLineageEdgeStyle(
      edge.childStatus,
      tokens,
      edge.highlightIntensity,
      spotlightActive,
      edge.edgeKind,
    );
    if (style.glowAlpha > 0.005 && traceLineagePathPartial(ctx, edge.path, edge.revealProgress)) {
      ctx.setLineDash([]);
      ctx.strokeStyle = `rgba(${style.rgb.r}, ${style.rgb.g}, ${style.rgb.b}, ${style.glowAlpha.toFixed(3)})`;
      ctx.lineWidth = style.glowWidth;
      ctx.stroke();
    }
    if (traceLineagePathPartial(ctx, edge.path, edge.revealProgress)) {
      ctx.setLineDash([...style.lineDash]);
      ctx.strokeStyle = `rgba(${style.rgb.r}, ${style.rgb.g}, ${style.rgb.b}, ${style.strokeAlpha.toFixed(3)})`;
      ctx.lineWidth = style.lineWidth;
      ctx.stroke();
    }
    drawLineageParentPort(
      ctx,
      edge.parentPort,
      style,
      tokens,
      edge.highlightIntensity,
      edge.revealProgress,
    );
    if (!reducedMotion && edge.edgeKind !== 'artifact' && edge.childStatus === 'running') {
      drawRunningLineageFlow(ctx, edge, style, nowMs, isLight);
    }
    drawLineageChildArrow(
      ctx,
      edge.childAnchor,
      edge.endAngle,
      style,
      edge.highlightIntensity,
      edge.revealProgress,
    );
  }

  ctx.restore();
}

function buildLineageEvaluation(
  env: Omit<CanvasOverlayPaintEnv, 'ctx' | 'screenBoxById'>,
  edgeHighlightState: Map<string, EdgeHighlightTransitionState>,
): {
  lineageEdges: StaticLineageEdge[];
  hasTransitioningHighlight: boolean;
  hasActiveSpawnReveal: boolean;
  hasRunningLineageEdge: boolean;
} {
  const ctx = (env.runtimeContext ?? {}) as AcpLineageOverlayContext;
  const graph = ctx.acpLineageGraph;
  if (!graph || graph.edges.length === 0) {
    edgeHighlightState.clear();
    return {
      lineageEdges: [],
      hasTransitioningHighlight: false,
      hasActiveSpawnReveal: false,
      hasRunningLineageEdge: false,
    };
  }

  const sessionById = new Map<string, AcpSessionCardRecord>();
  if (ctx.acpSessions) {
    for (const session of ctx.acpSessions) {
      sessionById.set(session.sessionId, session);
    }
  } else {
    for (const card of env.cards) {
      if (card.kind === 'acp' && card.raw && typeof card.raw === 'object') {
        sessionById.set(card.id, card.raw as AcpSessionCardRecord);
      }
    }
  }

  const runtimeMap = ctx.acpRuntimeById ?? ctx.acpRuntimeStore?.getSnapshot();
  const spawnedMap = ctx.lineageSpawnedAtByKey;
  const focusIds: string[] = [];
  if (env.hoveredCardId) {
    focusIds.push(env.hoveredCardId);
  }
  for (const selectedId of env.selectedCardIds) {
    if (selectedId !== env.hoveredCardId) {
      focusIds.push(selectedId);
    }
  }
  const targetHighlightedEdgeKeys = resolveHighlightedLineage(graph, focusIds).highlightedEdgeKeys;

  const activeEdgeKeys = new Set<string>();
  let hasTransitioningHighlight = false;
  let hasActiveSpawnReveal = false;
  let hasRunningLineageEdge = false;

  const lineageEdges: StaticLineageEdge[] = graph.edges.map((edge) => {
    activeEdgeKeys.add(edge.key);
    const desired = targetHighlightedEdgeKeys.has(edge.key) ? 1 : 0;
    let entry = edgeHighlightState.get(edge.key);
    if (!entry) {
      entry = {
        current: desired,
        from: desired,
        target: desired,
        startMs: env.nowMs,
      };
      edgeHighlightState.set(edge.key, entry);
    } else if (entry.target !== desired) {
      entry.from = entry.current;
      entry.target = desired;
      entry.startMs = env.nowMs;
    }

    if (env.reducedMotion) {
      entry.current = entry.target;
      entry.from = entry.target;
    } else if (Math.abs(entry.current - entry.target) > 0.005) {
      const elapsed = Math.max(0, env.nowMs - entry.startMs);
      const t = Math.min(1, elapsed / LINEAGE_HIGHLIGHT_TRANSITION_MS);
      const eased = 1 - Math.pow(1 - t, 3);
      entry.current = entry.from + (entry.target - entry.from) * eased;
      if (t >= 1 || Math.abs(entry.current - entry.target) <= 0.005) {
        entry.current = entry.target;
      } else {
        hasTransitioningHighlight = true;
      }
    } else {
      entry.current = entry.target;
    }

    const isArtifactEdge = edge.edgeKind === 'artifact';
    const childStatus = isArtifactEdge
      ? 'done'
      : (runtimeMap?.[edge.childSessionId]?.status ??
        sessionById.get(edge.childSessionId)?.status ??
        'idle');
    if (!isArtifactEdge && childStatus === 'running') {
      hasRunningLineageEdge = true;
    }

    const spawnedAtMs = spawnedMap?.get(edge.key);
    const revealProgress = computeLineageRevealProgress(
      spawnedAtMs,
      env.nowMs,
      env.reducedMotion,
      LINEAGE_SPAWN_REVEAL_MS,
    );
    if (!env.reducedMotion && revealProgress < 0.999) {
      hasActiveSpawnReveal = true;
    }

    return {
      key: edge.key,
      parentSessionId: edge.parentSessionId,
      childSessionId: edge.childSessionId,
      edgeKind: edge.edgeKind ?? 'session',
      highlighted: desired > 0.5,
      highlightIntensity: entry.current,
      childStatus,
      spawnedAtMs,
      revealProgress,
    };
  });

  for (const key of edgeHighlightState.keys()) {
    if (!activeEdgeKeys.has(key)) {
      edgeHighlightState.delete(key);
    }
  }

  return {
    lineageEdges,
    hasTransitioningHighlight,
    hasActiveSpawnReveal,
    hasRunningLineageEdge,
  };
}

export function createAcpLineageOverlay(): CanvasOverlayDefinition {
  const edgeHighlightState = new Map<string, EdgeHighlightTransitionState>();

  return {
    id: ACP_LINEAGE_OVERLAY_ID,
    paint: (env) => {
      const { lineageEdges } = buildLineageEvaluation(env, edgeHighlightState);
      if (lineageEdges.length === 0) return;
      drawStaticLineageEdges(
        env.ctx,
        lineageEdges,
        env.screenBoxById,
        env.tokens,
        env.nowMs,
        env.reducedMotion,
      );
    },
    getAnimationNeed: (env): CanvasOverlayAnimationNeed => {
      const { hasTransitioningHighlight, hasActiveSpawnReveal, hasRunningLineageEdge } =
        buildLineageEvaluation(env, edgeHighlightState);
      return {
        highFreq: hasTransitioningHighlight || hasActiveSpawnReveal,
        throttledIntervalMs:
          !env.reducedMotion && hasRunningLineageEdge ? LINEAGE_FLOW_FRAME_INTERVAL_MS : undefined,
      };
    },
    subscribe: (onInvalidate, runtimeContext) => {
      const ctx = runtimeContext as AcpLineageOverlayContext | undefined;
      return ctx?.acpRuntimeStore?.subscribeStatus(onInvalidate);
    },
    reset: () => {
      edgeHighlightState.clear();
    },
  };
}
