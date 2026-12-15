import {
  isHubTopic,
  type BusEvent,
  type RenderedBox,
} from '@contracts';
import { clamp01, type Point2D } from '@shared/lib/math';
import type { DesignTokens } from '@shared/theme/tokens';
import {
  getRegisteredPulseTopicResolvers,
  measureDescriptorWithOverride,
  type CardDescriptor,
  type PulseTopicResolver,
} from '../model/cardRegistry';
import {
  clampPinnedPosition,
  type PinnedSafeInsets,
  type ViewportDimensions,
} from '../engine/pinnedLayout';
import type { ViewportState } from '../engine/Viewport';
import {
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

export type { Point2D };

export const PULSE_DURATION_MS = PULSE_TOTAL_DURATION_MS;
export const REDUCED_MOTION_PULSE_DURATION_MS = PULSE_ARRIVAL_DURATION_MS;
export const PULSE_COALESCE_WINDOW_MS = 250;
export const MAX_CONCURRENT_PULSES = BEAM_MAX_CONCURRENT_PULSES;
export const MAX_CONCURRENT_ARRIVALS_PER_CARD = 1;
export const PULSE_TOPOLOGY_PREF_KEY = 'pulse-hub:pulse-topology-enabled';

export type PulseEdgeKind = 'widget-to-widget' | 'hub-to-widget';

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
 * Collect visible card nodes on the active canvas from generic `CardDescriptor` items
 * with optional in-flight drag/resize overrides.
 */
export function collectVisibleCardNodes(
  cards: readonly CardDescriptor[],
  overridesById?: ReadonlyMap<string, LayoutOverride>,
  pinnedBounds?: { viewportSize: ViewportDimensions; insets?: Partial<PinnedSafeInsets> },
): VisibleWidgetNode[] {
  const nodes: VisibleWidgetNode[] = [];
  for (const card of cards) {
    if (!card.layout.visible) continue;
    const override = overridesById?.get(card.id);
    let box = override ? measureDescriptorWithOverride(card, override) : card.box;
    if (card.pinned && pinnedBounds) {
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
      widgetId: card.id,
      topics: card.topics,
      sourceTopics: card.sourceTopics,
      box,
      pinned: card.pinned,
    });
  }
  return nodes;
}

/**
 * Extract an emitting card ID from `BusEvent.source` when the event originates from a card
 * (`widget:<id>`, `action:<id>`, or direct `<id>`). Hub/bus sources return `null` so they
 * animate from the Hub origin.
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
 * Derive automatic pulse edges from a BusEvent against cards visible on the active canvas.
 * Delegates `hub.*` targeted routing topics to registered `PulseTopicResolver`s.
 */
export function derivePulseEdges(
  event: BusEvent,
  visibleNodes: readonly VisibleWidgetNode[],
  knownWidgetIds?: ReadonlySet<string>,
  topicResolvers: ReadonlyMap<string, PulseTopicResolver> = getRegisteredPulseTopicResolvers(),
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

  const resolver = topicResolvers.get(event.topic);
  if (resolver) {
    const resolutions = resolver(event, allKnownIds);
    if (resolutions && resolutions.length > 0) {
      const edges: DerivedPulseEdge[] = [];
      for (const res of resolutions) {
        if (!res.targetCardId || !visibleById.has(res.targetCardId)) {
          continue;
        }
        const parsedSource =
          res.sourceCardId || extractSourceWidgetId(event.source ?? '', allKnownIds);
        const visibleSourceId =
          parsedSource && parsedSource !== res.targetCardId && visibleById.has(parsedSource)
            ? parsedSource
            : null;
        const kind: PulseEdgeKind = visibleSourceId ? 'widget-to-widget' : 'hub-to-widget';
        edges.push({
          key: `${kind}:${visibleSourceId ?? 'hub'}->${res.targetCardId}:${event.topic}`,
          kind,
          topic: event.topic,
          source: event.source,
          sourceWidgetId: visibleSourceId,
          targetWidgetId: res.targetCardId,
          ts: event.ts,
        });
      }
      return edges;
    }
  }

  if (isHubTopic(event.topic)) {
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
  if (isHubTopic(lower)) {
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
  const clamped = clamp01(t);
  return clamped < 0.5
    ? 2 * clamped * clamped
    : 1 - Math.pow(-2 * clamped + 2, 2) / 2;
}

export { easeOutCubic, parseColorToRgb };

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

export interface RenderPulseCanvasParams {
  ctx: CanvasRenderingContext2D;
  width: number;
  height: number;
  dpr: number;
  activePulses: readonly ActivePulseAnimation[];
  hoverEdges: readonly StaticTopologyEdge[];
  visibleNodes: readonly VisibleWidgetNode[];
  viewport: ViewportState;
  stageOrigin: Point2D;
  hubOrigin: Point2D;
  tokens: DesignTokens;
  nowMs: number;
  reducedMotion: boolean;
  screenBoxOverrides?: ReadonlyMap<string, RenderedBox>;
  overlayPainters?: readonly ((screenBoxById: ReadonlyMap<string, RenderedBox>) => void)[];
}

/**
 * Render registered overlay layers, optional idle hover guide lines, and active Event Bus
 * Bezier pulses onto `global-pulse-canvas`.
 */
export function renderPulseTopologyCanvas(params: RenderPulseCanvasParams): void {
  const {
    ctx,
    width,
    height,
    dpr,
    activePulses,
    hoverEdges,
    visibleNodes,
    viewport,
    stageOrigin,
    hubOrigin,
    tokens,
    nowMs,
    reducedMotion,
    screenBoxOverrides,
    overlayPainters = [],
  } = params;

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, width, height);

  if (
    activePulses.length === 0 &&
    hoverEdges.length === 0 &&
    overlayPainters.length === 0
  ) {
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

  // 0. Registered feature overlays (e.g. session/deliverable lineage connectors)
  for (const paintOverlay of overlayPainters) {
    paintOverlay(screenBoxById);
  }

  const isLight = tokens.mode === 'light';
  const lightBoost = isLight ? 1.25 : 1;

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
