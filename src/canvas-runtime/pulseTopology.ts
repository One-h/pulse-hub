import type {
  BusEvent,
  CanvasLayoutItem,
  RenderedBox,
  WidgetBundleDto,
} from '../generated/protocol';
import type { DesignTokens } from '../theme/tokens';
import { computeRenderedBox } from './cardGeometry';
import { isLayoutVisibleOnCanvas } from './canvasSync';
import type { ViewportState } from './Viewport';

export const PULSE_DURATION_MS = 660;
export const REDUCED_MOTION_PULSE_DURATION_MS = 450;
export const PULSE_COALESCE_WINDOW_MS = 250;
export const MAX_CONCURRENT_PULSES = 12;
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
): VisibleWidgetNode[] {
  const nodes: VisibleWidgetNode[] = [];
  for (const bundle of bundles) {
    if (!isLayoutVisibleOnCanvas(bundle.layout, activeCanvasId)) {
      continue;
    }
    const base = bundle.layout as CanvasLayoutItem;
    const id = bundle.package.manifest.id;
    const override = overridesByWidgetId?.get(id);
    const effectiveLayout = override
      ? {
          x: base.x + (override.dx ?? 0),
          y: base.y + (override.dy ?? 0),
          w: override.w ?? base.w,
          h: override.h ?? base.h,
        }
      : base;

    nodes.push({
      widgetId: id,
      topics: bundle.package.manifest.topics ?? [],
      sourceTopics: (bundle.package.manifest.sources ?? []).map((src) => src.topic),
      box: computeRenderedBox(effectiveLayout, bundle.package),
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
  if (!event.topic || event.topic.startsWith('hub.')) {
    return [];
  }

  const visibleById = new Map<string, VisibleWidgetNode>();
  const allKnownIds = new Set<string>(knownWidgetIds ?? []);
  for (const node of visibleNodes) {
    visibleById.set(node.widgetId, node);
    allKnownIds.add(node.widgetId);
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

export function evaluateCubicBezier(geom: CubicBezierGeometry, t: number): Point2D {
  const u = Math.min(1, Math.max(0, t));
  const inv = 1 - u;
  const inv2 = inv * inv;
  const u2 = u * u;
  return {
    x:
      inv2 * inv * geom.start.x +
      3 * inv2 * u * geom.cp1.x +
      3 * inv * u2 * geom.cp2.x +
      u2 * u * geom.end.x,
    y:
      inv2 * inv * geom.start.y +
      3 * inv2 * u * geom.cp1.y +
      3 * inv * u2 * geom.cp2.y +
      u2 * u * geom.end.y,
  };
}

function hexToRgba(color: string, alpha: number): string {
  const hex = color.trim();
  const match = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex);
  if (!match) {
    return alpha <= 0 ? 'transparent' : color;
  }
  const raw = match[1];
  const full =
    raw.length === 3
      ? raw[0] + raw[0] + raw[1] + raw[1] + raw[2] + raw[2]
      : raw;
  const r = Number.parseInt(full.slice(0, 2), 16);
  const g = Number.parseInt(full.slice(2, 4), 16);
  const b = Number.parseInt(full.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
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
}

/**
 * Render active Event Bus Bezier pulses and optional idle hover guide lines onto `global-pulse-canvas`.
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
  } = params;

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, width, height);

  if (activePulses.length === 0 && hoverEdges.length === 0) {
    return;
  }

  const screenBoxById = new Map<string, RenderedBox>();
  for (const node of visibleNodes) {
    screenBoxById.set(
      node.widgetId,
      projectRenderedBoxToScreen(node.box, viewport, stageOrigin),
    );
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

  // 2. Active Event Bus pulses
  for (const pulse of activePulses) {
    const progress = Math.min(1, Math.max(0, (nowMs - pulse.startedAtMs) / pulse.durationMs));
    if (progress >= 1) continue;

    const targetBox = screenBoxById.get(pulse.targetWidgetId);
    if (!targetBox) continue;
    const sourceBox = pulse.sourceWidgetId ? screenBoxById.get(pulse.sourceWidgetId) ?? null : null;
    if (pulse.kind === 'widget-to-widget' && !sourceBox) continue;

    const geom = computePulseBezierGeometry(pulse.kind, sourceBox, targetBox, hubOrigin);
    const fadeIn = Math.min(1, progress / 0.12);
    const fadeOut = progress > 0.76 ? Math.max(0, (1 - progress) / 0.24) : 1;
    const envelope = fadeIn * fadeOut;

    ctx.save();

    if (reducedMotion) {
      // Static calm connection highlight with zero traveling motion
      ctx.strokeStyle = pulse.color;
      ctx.lineWidth = 1.6;
      ctx.globalAlpha = Math.min(0.45, 0.32 * lightBoost);
      strokeBezierPath(ctx, geom);

      ctx.fillStyle = pulse.color;
      ctx.globalAlpha = Math.min(0.65, 0.48 * lightBoost);
      ctx.beginPath();
      ctx.arc(geom.end.x, geom.end.y, 3.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      continue;
    }

    // Subtle full-path hairline
    ctx.strokeStyle = pulse.color;
    ctx.lineWidth = 1.45;
    ctx.globalAlpha = Math.min(0.42, 0.28 * lightBoost * envelope);
    strokeBezierPath(ctx, geom);

    // Fading Bezier trail behind the traveling light dot
    const eased = easeInOutCubic(progress);
    const tailT = Math.max(0, eased - 0.38);
    const headPt = evaluateCubicBezier(geom, eased);
    const tailPt = evaluateCubicBezier(geom, tailT);
    const trailSpan = Math.hypot(headPt.x - tailPt.x, headPt.y - tailPt.y);

    if (trailSpan > 1) {
      const grad = ctx.createLinearGradient(tailPt.x, tailPt.y, headPt.x, headPt.y);
      grad.addColorStop(0, hexToRgba(pulse.color, 0));
      grad.addColorStop(1, pulse.color);

      ctx.strokeStyle = grad;
      ctx.lineWidth = 2.6;
      ctx.lineCap = 'round';
      ctx.globalAlpha = Math.min(0.95, 0.86 * lightBoost * envelope);
      ctx.beginPath();
      const steps = 12;
      for (let i = 0; i <= steps; i++) {
        const pt = evaluateCubicBezier(geom, tailT + ((eased - tailT) * i) / steps);
        if (i === 0) ctx.moveTo(pt.x, pt.y);
        else ctx.lineTo(pt.x, pt.y);
      }
      ctx.stroke();
    }

    // Traveling light dot (concentric halo avoids slow shadowBlur)
    ctx.fillStyle = pulse.color;
    ctx.globalAlpha = Math.min(0.38, 0.28 * lightBoost * envelope);
    ctx.beginPath();
    ctx.arc(headPt.x, headPt.y, 8.5, 0, Math.PI * 2);
    ctx.fill();

    ctx.globalAlpha = Math.min(0.98, 0.96 * envelope);
    ctx.beginPath();
    ctx.arc(headPt.x, headPt.y, 3.6, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = '#ffffff';
    ctx.globalAlpha = (isLight ? 0.55 : 0.8) * envelope;
    ctx.beginPath();
    ctx.arc(headPt.x, headPt.y, 1.4, 0, Math.PI * 2);
    ctx.fill();

    // Subtle arrival ripple on receiving card edge
    if (progress > 0.7) {
      const rippleP = (progress - 0.7) / 0.3;
      ctx.strokeStyle = pulse.color;
      ctx.lineWidth = 1.5;
      ctx.globalAlpha = Math.max(0, (1 - rippleP) * 0.56 * lightBoost);
      ctx.beginPath();
      ctx.arc(geom.end.x, geom.end.y, 3.5 + rippleP * 8, 0, Math.PI * 2);
      ctx.stroke();
    }

    ctx.restore();
  }
}
