import type {
  AcpSessionCardRecord,
  AcpSessionStatus,
  BusEvent,
  CanvasLayoutItem,
  RenderedBox,
} from '@contracts';
import type { WidgetBundleDto } from '../engine/canvasSync';
import type { DesignTokens } from '@shared/theme/tokens';
import {
  buildLineageLayoutPlan,
  compareLineageVisualPriority,
  computeLineageFlowPhaseOffset,
  computeLineageRevealProgress,
  isActiveVisibleAcpSession,
  LINEAGE_FLOW_CYCLE_MS,
  sampleLineagePath,
  traceLineagePathPartial,
  traceLineageSegments,
  type LineageEdgeInput,
  type LineageEdgeKind,
  type RoutedLineageEdge,
} from '@features/agent';
import {
  ACP_DRAWER_SESSION_ID,
  computeAcpCardRenderedBox,
  computeRenderedBox,
} from '../engine/cardGeometry';
import { isLayoutVisibleOnCanvas } from '../engine/canvasSync';
import {
  clampPinnedPosition,
  type PinnedSafeInsets,
  type ViewportDimensions,
} from '../engine/pinnedLayout';
import type { ViewportState } from '../engine/Viewport';
import {
  clamp01,
  computePulseFrameState,
  drawFiberOpticPulseBeam,
  easeOutCubic,
  evaluateCubicBezier as evaluateCubicBezierPoints,
  MAX_CONCURRENT_PULSES as BEAM_MAX_CONCURRENT_PULSES,
  parseColorToRgb,
  PULSE_ARRIVAL_DURATION_MS,
  PULSE_TOTAL_DURATION_MS,
  type PulseFrameState,
} from './pulseBeam';

export const PULSE_DURATION_MS = PULSE_TOTAL_DURATION_MS;
export const REDUCED_MOTION_PULSE_DURATION_MS = PULSE_ARRIVAL_DURATION_MS;
export const PULSE_COALESCE_WINDOW_MS = 250;
export const MAX_CONCURRENT_PULSES = BEAM_MAX_CONCURRENT_PULSES;
export const MAX_CONCURRENT_ARRIVALS_PER_CARD = 1;
export const PULSE_TOPOLOGY_PREF_KEY = 'pulse-hub:pulse-topology-enabled';

export type PulseEdgeKind = 'widget-to-widget' | 'hub-to-widget';

export interface Point2D {
  x: number;
  y: number;
}

export interface VisibleWidgetNode {
  widgetId: string;
  topics: readonly string[];
  sourceTopics: readonly string[];
  box: RenderedBox;
  pinned?: boolean;
}

export interface DerivedPulseEdge {
  key: string;
  kind: PulseEdgeKind;
  topic: string;
  source: string;
  sourceWidgetId: string | null;
  targetWidgetId: string;
  ts: number;
}

export interface StaticTopologyEdge {
  key: string;
  kind: PulseEdgeKind;
  topic: string;
  sourceWidgetId: string | null;
  targetWidgetId: string;
}

export interface StaticLineageEdge {
  key: string;
  parentSessionId: string;
  childSessionId: string;
  edgeKind?: LineageEdgeKind;
  highlighted: boolean;
  /** Smooth 0..1 highlight intensity; defaults to 1 when highlighted is true and 0 otherwise. */
  highlightIntensity?: number;
  /** Live child ACP session status driving semantic stroke color and running flow overlay. */
  childStatus?: AcpSessionStatus;
  /** Timestamp (`performance.now()` ms) when a newly spawned child began its reveal animation. */
  spawnedAtMs?: number;
  /** Precomputed 0..1 reveal progress (overrides `spawnedAtMs` when explicitly provided). */
  revealProgress?: number;
}

export interface LayoutOverride {
  x?: number;
  y?: number;
  dx?: number;
  dy?: number;
  w?: number;
  h?: number;
}

export interface ActivePulseAnimation {
  id: number;
  key: string;
  kind: PulseEdgeKind;
  topic: string;
  sourceWidgetId: string | null;
  targetWidgetId: string;
  color: string;
  startedAtMs: number;
  durationMs: number;
}

export interface CubicBezierGeometry {
  start: Point2D;
  cp1: Point2D;
  cp2: Point2D;
  end: Point2D;
}

/**
 * Load persisted preference for live Event Bus topology pulse lines (defaults to enabled).
 */
export function loadPulseTopologyEnabled(): boolean {
  if (typeof window === 'undefined') return true;
  try {
    const raw = window.localStorage.getItem(PULSE_TOPOLOGY_PREF_KEY);
    if (raw === 'false' || raw === '0') {
      return false;
    }
    return true;
  } catch {
    return true;
  }
}

/**
 * Persist preference for live Event Bus topology pulse lines in local storage.
 */
export function savePulseTopologyEnabled(enabled: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(PULSE_TOPOLOGY_PREF_KEY, enabled ? 'true' : 'false');
  } catch {
    // Ignore storage quota or sandbox restrictions
  }
}

/**
 * Collect visible widget nodes on the active canvas with optional in-flight drag/resize overrides.
 */
export function collectVisibleWidgetNodes(
  bundles: readonly WidgetBundleDto[],
  activeCanvasId: string,
  overridesByWidgetId?: ReadonlyMap<string, LayoutOverride>,
  pinnedBounds?: { viewportSize: ViewportDimensions; insets?: Partial<PinnedSafeInsets> },
): VisibleWidgetNode[] {
  const nodes: VisibleWidgetNode[] = [];
  for (const bundle of bundles) {
    if (!isLayoutVisibleOnCanvas(bundle.layout, activeCanvasId)) {
      continue;
    }
    const base = bundle.layout as CanvasLayoutItem;
    const pinned = Boolean(base.pinned);
    const id = bundle.package.manifest.id;
    const override = overridesByWidgetId?.get(id);
    const effectiveLayout = override
      ? {
          x: (override.x ?? base.x) + (override.dx ?? 0),
          y: (override.y ?? base.y) + (override.dy ?? 0),
          w: override.w ?? base.w,
          h: override.h ?? base.h,
        }
      : base;

    let box = computeRenderedBox(effectiveLayout, bundle.package);
    if (pinned && pinnedBounds) {
      const clamped = clampPinnedPosition(
        box.x,
        box.y,
        box.width,
        box.height,
        pinnedBounds.viewportSize,
        pinnedBounds.insets,
      );
      box = { ...box, x: clamped.x, y: clamped.y };
    }

    nodes.push({
      widgetId: id,
      topics: bundle.package.manifest.topics ?? [],
      sourceTopics: (bundle.package.manifest.sources ?? []).map((src) => src.topic),
      box,
      pinned,
    });
  }
  return nodes;
}

/**
 * Convert visible ACP session cards on the active canvas into `VisibleWidgetNode` targets
 * so routed rule delivery events (`hub.notification.routed`) can animate pulse beams onto them.
 */
export function collectVisibleAcpNodes(
  sessions: readonly AcpSessionCardRecord[],
  activeCanvasId: string,
  overridesBySessionId?: ReadonlyMap<string, LayoutOverride>,
  pinnedBounds?: { viewportSize: ViewportDimensions; insets?: Partial<PinnedSafeInsets> },
): VisibleWidgetNode[] {
  const nodes: VisibleWidgetNode[] = [];
  for (const session of sessions) {
    if (
      !isActiveVisibleAcpSession(session) ||
      session.sessionId === ACP_DRAWER_SESSION_ID ||
      (session.canvasId || 'default') !== activeCanvasId
    ) {
      continue;
    }
    const pinned = Boolean(session.pinned);
    const override = overridesBySessionId?.get(session.sessionId);
    const x = (override?.x ?? session.x) + (override?.dx ?? 0);
    const y = (override?.y ?? session.y) + (override?.dy ?? 0);
    const w = override?.w ?? session.w;
    const h = override?.h ?? session.h;
    let box: RenderedBox = computeAcpCardRenderedBox({ x, y, w, h });
    if (pinned && pinnedBounds) {
      const clamped = clampPinnedPosition(
        box.x,
        box.y,
        box.width,
        box.height,
        pinnedBounds.viewportSize,
        pinnedBounds.insets,
      );
      box = { ...box, x: clamped.x, y: clamped.y };
    }
    nodes.push({
      widgetId: session.sessionId,
      topics: [],
      sourceTopics: [],
      box,
      pinned,
    });
  }
  return nodes;
}

/**
 * Extract an emitting widget ID from `BusEvent.source` when the event originates from a widget
 * (`widget:<id>`, `action:<id>`, or direct `<id>`). Hub/bus sources (`system:*`, `pull:*`, `cmd:*`,
 * `push:*`, `mcp:*`, `preview:*`) return `null` so they animate from the Hub origin.
 */
export function extractSourceWidgetId(
  source: string,
  knownWidgetIds?: ReadonlySet<string>,
): string | null {
  const trimmed = source.trim();
  if (!trimmed) return null;

  if (knownWidgetIds?.has(trimmed)) {
    return trimmed;
  }

  for (const prefix of ['widget:', 'action:']) {
    if (!trimmed.startsWith(prefix)) continue;
    const rest = trimmed.slice(prefix.length).trim();
    if (!rest) return null;

    if (knownWidgetIds?.has(rest)) {
      return rest;
    }

    if (knownWidgetIds) {
      for (const id of knownWidgetIds) {
        if (rest.startsWith(`${id}:`)) {
          return id;
        }
      }
    }

    const colonIdx = rest.indexOf(':');
    return colonIdx > 0 ? rest.slice(0, colonIdx).trim() || null : rest;
  }

  return null;
}

/**
 * Derive automatic pulse edges from a BusEvent against widgets visible on the active canvas.
 * Filters out hidden/other-canvas targets and falls back to Hub origin when a source widget is off-canvas.
 */
export function derivePulseEdges(
  event: BusEvent,
  visibleNodes: readonly VisibleWidgetNode[],
  knownWidgetIds?: ReadonlySet<string>,
): DerivedPulseEdge[] {
  if (!event.topic) {
    return [];
  }

  const visibleById = new Map<string, VisibleWidgetNode>();
  const allKnownIds = new Set<string>(knownWidgetIds ?? []);
  for (const node of visibleNodes) {
    visibleById.set(node.widgetId, node);
    allKnownIds.add(node.widgetId);
  }

function deriveTargetedSessionPulseEdge(
  event: BusEvent,
  visibleById: ReadonlyMap<string, VisibleWidgetNode>,
  allKnownIds: ReadonlySet<string>,
): DerivedPulseEdge[] {
  const payload =
    event.payload && typeof event.payload === 'object'
      ? (event.payload as Record<string, unknown>)
      : null;
  const targetSessionId =
    payload && typeof payload.targetSessionId === 'string'
      ? payload.targetSessionId.trim()
      : '';
  if (!targetSessionId || !visibleById.has(targetSessionId)) {
    return [];
  }
  const explicitSourceId =
    payload &&
    (typeof payload.sourceSessionId === 'string' && payload.sourceSessionId.trim()
      ? payload.sourceSessionId.trim()
      : typeof payload.sourceWidgetId === 'string'
        ? payload.sourceWidgetId.trim()
        : '');
  const parsedSourceWidgetId =
    explicitSourceId || extractSourceWidgetId(event.source ?? '', allKnownIds);
  const visibleSourceId =
    parsedSourceWidgetId &&
    parsedSourceWidgetId !== targetSessionId &&
    visibleById.has(parsedSourceWidgetId)
      ? parsedSourceWidgetId
      : null;
  const kind: PulseEdgeKind = visibleSourceId ? 'widget-to-widget' : 'hub-to-widget';
  return [
    {
      key: `${kind}:${visibleSourceId ?? 'hub'}->${targetSessionId}:${event.topic}`,
      kind,
      topic: event.topic,
      source: event.source,
      sourceWidgetId: visibleSourceId,
      targetWidgetId: targetSessionId,
      ts: event.ts,
    },
  ];
}

  if (event.topic === 'hub.notification.routed' || event.topic === 'hub.acp.dispatched') {
    return deriveTargetedSessionPulseEdge(event, visibleById, allKnownIds);
  }

  if (event.topic.startsWith('hub.')) {
    return [];
  }

  const parsedSourceWidgetId = extractSourceWidgetId(event.source ?? '', allKnownIds);
  const visibleSourceId =
    parsedSourceWidgetId && visibleById.has(parsedSourceWidgetId) ? parsedSourceWidgetId : null;

  const edges: DerivedPulseEdge[] = [];
  for (const target of visibleNodes) {
    if (!target.topics.includes(event.topic)) {
      continue;
    }
    if (visibleSourceId && target.widgetId === visibleSourceId) {
      continue;
    }
    const kind: PulseEdgeKind = visibleSourceId ? 'widget-to-widget' : 'hub-to-widget';
    edges.push({
      key: `${kind}:${visibleSourceId ?? 'hub'}->${target.widgetId}:${event.topic}`,
      kind,
      topic: event.topic,
      source: event.source,
      sourceWidgetId: visibleSourceId,
      targetWidgetId: target.widgetId,
      ts: event.ts,
    });
  }
  return edges;
}

/**
 * Derive ultra-faint static topology links for hovering a card without keeping any RAF loop alive.
 */
export function deriveStaticHoverEdges(
  hoveredWidgetId: string,
  visibleNodes: readonly VisibleWidgetNode[],
): StaticTopologyEdge[] {
  const hovered = visibleNodes.find((n) => n.widgetId === hoveredWidgetId);
  if (!hovered) return [];

  const edges: StaticTopologyEdge[] = [];
  const hoveredSubSet = new Set(hovered.topics);
  const hoveredSrcSet = new Set(hovered.sourceTopics);

  for (const other of visibleNodes) {
    if (other.widgetId === hoveredWidgetId) continue;

    const srcToOther = other.topics.find((t) => hoveredSrcSet.has(t));
    if (srcToOther) {
      edges.push({
        key: `hover:${hoveredWidgetId}->${other.widgetId}:${srcToOther}`,
        kind: 'widget-to-widget',
        topic: srcToOther,
        sourceWidgetId: hoveredWidgetId,
        targetWidgetId: other.widgetId,
      });
      continue;
    }

    const otherToHovered = other.sourceTopics.find((t) => hoveredSubSet.has(t));
    if (otherToHovered) {
      edges.push({
        key: `hover:${other.widgetId}->${hoveredWidgetId}:${otherToHovered}`,
        kind: 'widget-to-widget',
        topic: otherToHovered,
        sourceWidgetId: other.widgetId,
        targetWidgetId: hoveredWidgetId,
      });
      continue;
    }

    const shared = hovered.topics.find((t) => other.topics.includes(t));
    if (shared) {
      edges.push({
        key: `hover:${hoveredWidgetId}<->${other.widgetId}:${shared}`,
        kind: 'widget-to-widget',
        topic: shared,
        sourceWidgetId: hoveredWidgetId,
        targetWidgetId: other.widgetId,
      });
    }
  }

  if (hovered.topics.length > 0 || hovered.sourceTopics.length > 0) {
    edges.push({
      key: `hover:hub->${hoveredWidgetId}`,
      kind: 'hub-to-widget',
      topic: hovered.topics[0] ?? hovered.sourceTopics[0] ?? '',
      sourceWidgetId: null,
      targetWidgetId: hoveredWidgetId,
    });
  }

  return edges;
}

/**
 * Throttles high-frequency topic bursts per edge key within a fixed coalescing window (default 250ms).
 */
export class PulseBurstCoalescer {
  private lastTriggeredAt = new Map<string, number>();

  constructor(private readonly windowMs = PULSE_COALESCE_WINDOW_MS) {}

  filter(edges: readonly DerivedPulseEdge[], nowMs: number): DerivedPulseEdge[] {
    if (edges.length === 0) return [];
    const accepted: DerivedPulseEdge[] = [];

    for (const edge of edges) {
      const prev = this.lastTriggeredAt.get(edge.key);
      if (prev !== undefined && nowMs - prev < this.windowMs) {
        continue;
      }
      this.lastTriggeredAt.set(edge.key, nowMs);
      accepted.push(edge);
    }

    if (this.lastTriggeredAt.size > 128) {
      const cutoff = nowMs - this.windowMs * 4;
      for (const [k, ts] of this.lastTriggeredAt) {
        if (ts < cutoff) {
          this.lastTriggeredAt.delete(k);
        }
      }
    }

    return accepted;
  }

  reset(): void {
    this.lastTriggeredAt.clear();
  }
}

/**
 * Append incoming pulses while pruning completed ones and enforcing the concurrent pulse cap.
 */
export function enqueueBoundedPulses(
  existing: readonly ActivePulseAnimation[],
  incoming: readonly ActivePulseAnimation[],
  nowMs: number,
  maxConcurrent = MAX_CONCURRENT_PULSES,
): ActivePulseAnimation[] {
  const live = existing.filter((p) => nowMs - p.startedAtMs < p.durationMs);
  const combined = [...live, ...incoming];
  if (combined.length <= maxConcurrent) {
    return combined;
  }
  return combined.slice(combined.length - maxConcurrent);
}

/**
 * Resolve semantic theme token color for a given Event Bus topic.
 */
export function resolvePulseColor(topic: string, tokens: DesignTokens): string {
  const lower = topic.toLowerCase();
  if (lower === 'hub.notification.routed' || lower === 'hub.acp.dispatched') {
    return tokens.colors.accent;
  }
  if (lower.startsWith('alerts.') || lower.includes('.alert') || lower.includes('.error')) {
    return tokens.colors.warning;
  }
  if (lower.startsWith('ci.') || lower.startsWith('deploy.') || lower === 'bus.health') {
    return tokens.colors.success;
  }
  return tokens.colors.accent;
}

/**
 * Project a canvas-space card outer `RenderedBox` into screen CSS pixels matching `toCssTransform(viewport)`.
 */
export function projectRenderedBoxToScreen(
  box: RenderedBox,
  viewport: ViewportState,
  stageOrigin: Point2D = { x: 0, y: 0 },
): RenderedBox {
  const safeScale = viewport.scale > 0 ? viewport.scale : 1;
  return {
    x: stageOrigin.x + viewport.offsetX + box.x * safeScale,
    y: stageOrigin.y + viewport.offsetY + box.y * safeScale,
    width: box.width * safeScale,
    height: box.height * safeScale,
  };
}

/**
 * Compute the ray-perimeter anchor point on a card outer box pointing toward a remote origin/target.
 */
export function computeBoxEdgeAnchor(
  box: RenderedBox,
  toward: Point2D,
  insetPx = 1,
): Point2D {
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  const dx = toward.x - cx;
  const dy = toward.y - cy;

  if (Math.abs(dx) < 1e-3 && Math.abs(dy) < 1e-3) {
    return { x: cx, y: box.y + insetPx };
  }

  const hw = Math.max(1, box.width / 2 - insetPx);
  const hh = Math.max(1, box.height / 2 - insetPx);
  const scaleX = Math.abs(dx) > 1e-6 ? hw / Math.abs(dx) : Number.POSITIVE_INFINITY;
  const scaleY = Math.abs(dy) > 1e-6 ? hh / Math.abs(dy) : Number.POSITIVE_INFINITY;
  const t = Math.min(scaleX, scaleY);

  return {
    x: cx + dx * t,
    y: cy + dy * t,
  };
}

/**
 * Compute smooth cubic Bezier curve endpoints and control points between Hub/Card and target Card.
 */
export function computePulseBezierGeometry(
  kind: PulseEdgeKind,
  sourceScreenBox: RenderedBox | null,
  targetScreenBox: RenderedBox,
  hubOrigin: Point2D,
): CubicBezierGeometry {
  if (kind === 'hub-to-widget' || !sourceScreenBox) {
    const start = { x: hubOrigin.x, y: hubOrigin.y };
    const end = computeBoxEdgeAnchor(targetScreenBox, start);
    const dy = end.y - start.y;
    const signY = dy >= 0 ? 1 : -1;
    const bendY = Math.max(44, Math.abs(dy) * 0.48);
    return {
      start,
      cp1: { x: start.x, y: start.y + signY * bendY },
      cp2: { x: end.x, y: end.y - signY * Math.min(bendY, Math.max(24, Math.abs(dy) * 0.45)) },
      end,
    };
  }

  const srcCenter = {
    x: sourceScreenBox.x + sourceScreenBox.width / 2,
    y: sourceScreenBox.y + sourceScreenBox.height / 2,
  };
  const dstCenter = {
    x: targetScreenBox.x + targetScreenBox.width / 2,
    y: targetScreenBox.y + targetScreenBox.height / 2,
  };

  const start = computeBoxEdgeAnchor(sourceScreenBox, dstCenter);
  const end = computeBoxEdgeAnchor(targetScreenBox, srcCenter);
  const dx = end.x - start.x;
  const dy = end.y - start.y;

  if (Math.abs(dx) >= Math.abs(dy)) {
    const dirX = dx >= 0 ? 1 : -1;
    const bend = Math.max(46, Math.abs(dx) * 0.42);
    const arcOffset =
      Math.abs(dy) < 28 ? -Math.min(44, Math.max(20, Math.abs(dx) * 0.14)) : 0;
    return {
      start,
      cp1: { x: start.x + dirX * bend, y: start.y + arcOffset },
      cp2: { x: end.x - dirX * bend, y: end.y + arcOffset },
      end,
    };
  }

  const dirY = dy >= 0 ? 1 : -1;
  const bend = Math.max(46, Math.abs(dy) * 0.42);
  const arcOffset =
    Math.abs(dx) < 28 ? Math.min(40, Math.max(18, Math.abs(dy) * 0.14)) : 0;
  return {
    start,
    cp1: { x: start.x + arcOffset, y: start.y + dirY * bend },
    cp2: { x: end.x + arcOffset, y: end.y - dirY * bend },
    end,
  };
}

export function easeInOutCubic(t: number): number {
  const clamped = Math.min(1, Math.max(0, t));
  return clamped < 0.5
    ? 2 * clamped * clamped
    : 1 - Math.pow(-2 * clamped + 2, 2) / 2;
}

export { easeOutCubic };

export function evaluateCubicBezier(geom: CubicBezierGeometry, t: number): Point2D {
  return evaluateCubicBezierPoints(geom.start, geom.cp1, geom.cp2, geom.end, t);
}

/**
 * Coalesce concurrent arrival sweeps targeting the same card so rapid multi-topic or multi-source
 * bursts smoothly restart/extend from the newest contact point without stacking duplicate strokes.
 */
export function coalesceCardArrivalPulses(
  activePulses: readonly ActivePulseAnimation[],
  nowMs: number,
): Map<string, { pulse: ActivePulseAnimation; frameState: PulseFrameState }> {
  const winners = new Map<string, { pulse: ActivePulseAnimation; frameState: PulseFrameState }>();
  for (const pulse of activePulses) {
    const elapsedMs = Math.max(0, nowMs - pulse.startedAtMs);
    const frameState = computePulseFrameState(elapsedMs, { totalDurationMs: pulse.durationMs });
    if (!frameState.active || !frameState.isArriving) continue;

    const existing = winners.get(pulse.targetWidgetId);
    if (
      !existing ||
      pulse.startedAtMs > existing.pulse.startedAtMs ||
      (pulse.startedAtMs === existing.pulse.startedAtMs && pulse.id > existing.pulse.id)
    ) {
      winners.set(pulse.targetWidgetId, { pulse, frameState });
    }
  }
  return winners;
}

function strokeBezierPath(ctx: CanvasRenderingContext2D, geom: CubicBezierGeometry): void {
  ctx.beginPath();
  ctx.moveTo(geom.start.x, geom.start.y);
  ctx.bezierCurveTo(geom.cp1.x, geom.cp1.y, geom.cp2.x, geom.cp2.y, geom.end.x, geom.end.y);
  ctx.stroke();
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
  const accentRgb = parseColorToRgb(tokens.colors.accent);
  const successRgb = parseColorToRgb(tokens.colors.success);
  const secondaryRgb = parseColorToRgb(tokens.colors.textSecondary);
  const warningRgb = parseColorToRgb(tokens.colors.warning);
  const dangerRgb = parseColorToRgb(tokens.colors.danger);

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

function drawStaticLineageEdges(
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

  // 1. Orthogonal rounded bus groups (draw low-priority groups before highlighted groups)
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

    // 1a. Soft glow layer underneath main bus strokes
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

    // 1b. Crisp static bus strokes (zero alpha-stacking on shared trunk)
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

    // 1c. Mid-spawn growing edges (progress 0 -> 1 along orthogonal smooth-step path)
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

    // 1d. Parent output port dot / diamond (single unified port per parent+direction+kind bus)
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

    // 1e. Child directional arrowheads + running flow comet (session edges only; artifacts stay 0 FPS)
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

  // 2. Graceful fallback Bezier edges (overlapping or tight-contact cards without channel gap)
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

export interface RenderPulseCanvasParams {
  ctx: CanvasRenderingContext2D;
  width: number;
  height: number;
  dpr: number;
  activePulses: readonly ActivePulseAnimation[];
  hoverEdges: readonly StaticTopologyEdge[];
  lineageEdges?: readonly StaticLineageEdge[];
  visibleNodes: readonly VisibleWidgetNode[];
  viewport: ViewportState;
  stageOrigin: Point2D;
  hubOrigin: Point2D;
  tokens: DesignTokens;
  nowMs: number;
  reducedMotion: boolean;
  screenBoxOverrides?: ReadonlyMap<string, RenderedBox>;
}

/**
 * Render persistent ACP parent-child lineage curves, optional idle hover guide lines,
 * and active Event Bus Bezier pulses onto `global-pulse-canvas`.
 */
export function renderPulseTopologyCanvas(params: RenderPulseCanvasParams): void {
  const {
    ctx,
    width,
    height,
    dpr,
    activePulses,
    hoverEdges,
    lineageEdges = [],
    visibleNodes,
    viewport,
    stageOrigin,
    hubOrigin,
    tokens,
    nowMs,
    reducedMotion,
    screenBoxOverrides,
  } = params;

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, width, height);

  if (activePulses.length === 0 && hoverEdges.length === 0 && lineageEdges.length === 0) {
    return;
  }

  const screenBoxById = new Map<string, RenderedBox>();
  const nodeById = new Map<string, VisibleWidgetNode>();
  for (const node of visibleNodes) {
    nodeById.set(node.widgetId, node);
    screenBoxById.set(
      node.widgetId,
      screenBoxOverrides?.get(node.widgetId) ??
        (node.pinned
          ? {
              x: stageOrigin.x + node.box.x,
              y: stageOrigin.y + node.box.y,
              width: node.box.width,
              height: node.box.height,
            }
          : projectRenderedBoxToScreen(node.box, viewport, stageOrigin)),
    );
  }

  const isLight = tokens.mode === 'light';
  const lightBoost = isLight ? 1.25 : 1;

  // 0. Orthogonal rounded-corner parent-child ACP lineage tree with status semantics & flow
  drawStaticLineageEdges(ctx, lineageEdges, screenBoxById, tokens, nowMs, reducedMotion);

  // 1. Optional ultra-faint static topology lines on card hover
  if (hoverEdges.length > 0) {
    ctx.save();
    ctx.strokeStyle = tokens.colors.accent;
    ctx.fillStyle = tokens.colors.accent;
    ctx.lineWidth = 1.15;
    ctx.setLineDash([4, 5]);
    ctx.globalAlpha = Math.min(0.32, 0.18 * lightBoost);

    for (const edge of hoverEdges) {
      const targetBox = screenBoxById.get(edge.targetWidgetId);
      if (!targetBox) continue;
      const sourceBox = edge.sourceWidgetId ? screenBoxById.get(edge.sourceWidgetId) ?? null : null;
      if (edge.kind === 'widget-to-widget' && !sourceBox) continue;

      const geom = computePulseBezierGeometry(edge.kind, sourceBox, targetBox, hubOrigin);
      strokeBezierPath(ctx, geom);

      ctx.beginPath();
      ctx.arc(geom.end.x, geom.end.y, 2.5, 0, Math.PI * 2);
      ctx.fill();
      if (edge.kind === 'widget-to-widget') {
        ctx.beginPath();
        ctx.arc(geom.start.x, geom.start.y, 2.5, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.restore();
  }

  // 2. Active Event Bus fiber-optic pulses (skipped under prefers-reduced-motion)
  if (reducedMotion) {
    return;
  }

  const safeScale = viewport.scale > 0 ? viewport.scale : 1;
  const winningArrivals = coalesceCardArrivalPulses(activePulses, nowMs);

  for (const pulse of activePulses) {
    const elapsedMs = Math.max(0, nowMs - pulse.startedAtMs);
    const frameState = computePulseFrameState(elapsedMs, { totalDurationMs: pulse.durationMs });
    if (!frameState.active) continue;

    const targetBox = screenBoxById.get(pulse.targetWidgetId);
    if (!targetBox) continue;
    const sourceBox = pulse.sourceWidgetId ? screenBoxById.get(pulse.sourceWidgetId) ?? null : null;
    if (pulse.kind === 'widget-to-widget' && !sourceBox) continue;

    const targetScale = nodeById.get(pulse.targetWidgetId)?.pinned ? 1 : safeScale;
    const targetBorderRadius = tokens.radii.md * targetScale;
    const geom = computePulseBezierGeometry(pulse.kind, sourceBox, targetBox, hubOrigin);
    const arrivalWinner = winningArrivals.get(pulse.targetWidgetId);
    drawFiberOpticPulseBeam(ctx, {
      curve: [geom.start, geom.cp1, geom.cp2, geom.end],
      frameState,
      cardRect: {
        left: targetBox.x,
        top: targetBox.y,
        width: targetBox.width,
        height: targetBox.height,
      },
      scale: targetScale,
      borderRadius: targetBorderRadius,
      accentColor: pulse.color,
      mode: tokens.mode,
      includePerimeterSpread: !frameState.isArriving || arrivalWinner?.pulse.id === pulse.id,
    });
  }
}
