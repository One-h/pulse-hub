import {
  totalChromeHeight,
  WIDGET_ACTION_BAR_HEIGHT,
  WIDGET_FRAME_BORDER_PX,
  WIDGET_HEADER_HEIGHT,
} from './cardGeometry';
import type { Point } from './canvasInteraction';
import { computeCanvasBackingSize, type ViewportState } from './Viewport';

export type CubicBezierPoints = readonly [Point, Point, Point, Point];

export type PulseThemeMode = 'dark' | 'light';

export type PulsePhase = 'travel' | 'arrival' | 'done';

export interface CardScreenRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface RgbColor {
  r: number;
  g: number;
  b: number;
}

export interface PulsePalette {
  accentRgb: RgbColor;
  coreTailRgb: RgbColor;
  coreHeadRgb: RgbColor;
  bloomRgb: RgbColor;
  shimmerCoreRgb: RgbColor;
  guideAlpha: number;
  sheathAlpha: number;
  bloomAlpha: number;
}

export interface PulseFrameState {
  active: boolean;
  phase: PulsePhase;
  guideOpacity: number;
  headT: number;
  tailT: number;
  cometOpacity: number;
  arrivalProgress: number;
  arrivalGlowIntensity: number;
  isArriving: boolean;
}

export interface ActivePulseBeam {
  widgetId: string;
  color: string;
  startedAt: number;
}

export interface PulseGradientLike {
  addColorStop(offset: number, color: string): void;
}

export interface PulseCanvas2DContext {
  strokeStyle: string | CanvasGradient | CanvasPattern;
  fillStyle: string | CanvasGradient | CanvasPattern;
  lineWidth: number;
  lineCap: CanvasLineCap;
  lineJoin: CanvasLineJoin;
  globalAlpha: number;
  save(): void;
  restore(): void;
  beginPath(): void;
  closePath(): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  bezierCurveTo(cp1x: number, cp1y: number, cp2x: number, cp2y: number, x: number, y: number): void;
  arc(x: number, y: number, radius: number, startAngle: number, endAngle: number): void;
  stroke(): void;
  fill(): void;
  clearRect(x: number, y: number, w: number, h: number): void;
  setTransform(a: number, b: number, c: number, d: number, e: number, f: number): void;
  createLinearGradient(x0: number, y0: number, x1: number, y1: number): PulseGradientLike;
  createRadialGradient(
    x0: number,
    y0: number,
    r0: number,
    x1: number,
    y1: number,
    r1: number,
  ): PulseGradientLike;
}

export interface DrawFiberOpticPulseBeamParams {
  curve: CubicBezierPoints;
  frameState: PulseFrameState;
  cardRect: CardScreenRect;
  scale: number;
  accentColor: string;
  mode: PulseThemeMode;
  steps?: number;
}

export const PULSE_TRAVEL_DURATION_MS = 460;
export const PULSE_ARRIVAL_DURATION_MS = 300;
export const PULSE_TOTAL_DURATION_MS = PULSE_TRAVEL_DURATION_MS + PULSE_ARRIVAL_DURATION_MS;
export const PULSE_COMET_SPAN = 0.2;
export const PULSE_CURVE_STEPS = 20;
export const MAX_CONCURRENT_PULSES = 12;
export const PULSE_WIDGET_COALESCE_MS = 90;

const DEFAULT_HUB_ORIGIN_Y = 34;
const DEFAULT_ACCENT_RGB: RgbColor = { r: 124, g: 140, b: 248 };

/**
 * Clamp a numeric value into `[0, 1]`, treating non-finite inputs as `0`.
 */
export function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  if (value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
}

/**
 * Cubic ease-out timing curve used for fiber-optic beam travel along the Bezier path.
 */
export function easeOutCubic(t: number): number {
  const clamped = clamp01(t);
  const inv = 1 - clamped;
  return 1 - inv * inv * inv;
}

/**
 * Quadratic ease-out timing curve used for soft track fade-out after arrival.
 */
export function easeOutQuad(t: number): number {
  const clamped = clamp01(t);
  return 1 - (1 - clamped) * (1 - clamped);
}

/**
 * Evaluate a cubic Bezier curve `B(t)` for `t` in `[0, 1]`.
 */
export function evaluateCubicBezier(
  p0: Point,
  p1: Point,
  p2: Point,
  p3: Point,
  t: number,
): Point {
  const clamped = clamp01(t);
  const u = 1 - clamped;
  const uu = u * u;
  const tt = clamped * clamped;
  const uuu = uu * u;
  const ttt = tt * clamped;
  const threeUuT = 3 * uu * clamped;
  const threeUTt = 3 * u * tt;

  return {
    x: uuu * p0.x + threeUuT * p1.x + threeUTt * p2.x + ttt * p3.x,
    y: uuu * p0.y + threeUuT * p1.y + threeUTt * p2.y + ttt * p3.y,
  };
}

/**
 * Sample points strictly on the cubic Bezier sub-arc `[tStart, tEnd]`.
 */
export function sampleCubicBezierSegment(
  p0: Point,
  p1: Point,
  p2: Point,
  p3: Point,
  tStart: number,
  tEnd: number,
  steps = PULSE_CURVE_STEPS,
): Point[] {
  const start = clamp01(tStart);
  const end = clamp01(tEnd);
  if (end <= start) {
    return [evaluateCubicBezier(p0, p1, p2, p3, start)];
  }

  const safeSteps = Number.isFinite(steps) ? Math.max(1, Math.floor(steps)) : PULSE_CURVE_STEPS;
  const points: Point[] = [];
  for (let i = 0; i <= safeSteps; i += 1) {
    const t = i === safeSteps ? end : start + ((end - start) * i) / safeSteps;
    points.push(evaluateCubicBezier(p0, p1, p2, p3, t));
  }
  return points;
}

/**
 * Compute smooth vertical-tangent cubic Bezier control points from hub origin to card entry.
 */
export function computePulseCurvePoints(start: Point, end: Point): CubicBezierPoints {
  const dy = end.y - start.y;
  const controlOffset = dy >= 72 ? dy * 0.5 : Math.max(36, Math.abs(dy) * 0.45);
  return [
    { x: start.x, y: start.y },
    { x: start.x, y: start.y + controlOffset },
    { x: end.x, y: end.y - controlOffset },
    { x: end.x, y: end.y },
  ];
}

/**
 * Map a card's canvas-space layout into screen-space bounding metrics matching `.widget-frame`.
 */
export function computeCardScreenRect(
  layout: { x: number; y: number; w: number; h: number },
  viewport: ViewportState,
  hasActions = false,
): CardScreenRect {
  const totalHeight =
    layout.h +
    totalChromeHeight({
      headerHeight: WIDGET_HEADER_HEIGHT,
      actionBarHeight: hasActions ? WIDGET_ACTION_BAR_HEIGHT : 0,
      borderPx: WIDGET_FRAME_BORDER_PX,
    });
  return {
    left: viewport.offsetX + layout.x * viewport.scale,
    top: viewport.offsetY + layout.y * viewport.scale,
    width: (layout.w + WIDGET_FRAME_BORDER_PX) * viewport.scale,
    height: totalHeight * viewport.scale,
  };
}

/**
 * Derive screen-space pulse origin, target top-border entry point, and card screen bounds.
 */
export function computePulseScreenEndpoints(
  layout: { x: number; y: number; w: number; h: number },
  viewport: ViewportState,
  viewportWidth: number,
  hubOrigin?: Point,
  hasActions = false,
): { start: Point; end: Point; cardRect: CardScreenRect } {
  const cardRect = computeCardScreenRect(layout, viewport, hasActions);
  const start: Point = hubOrigin
    ? { x: hubOrigin.x, y: hubOrigin.y }
    : { x: viewportWidth / 2, y: DEFAULT_HUB_ORIGIN_Y };
  const end: Point = {
    x: cardRect.left + cardRect.width / 2,
    y: cardRect.top,
  };
  return { start, end, cardRect };
}

/**
 * Compute smooth attack/decay intensity for the ~300ms card arrival glow.
 */
export function computeArrivalGlowIntensity(arrivalProgress: number): number {
  const t = clamp01(arrivalProgress);
  if (t <= 0 || t >= 1) return 0;
  const attack = 0.18;
  if (t < attack) {
    return easeOutCubic(t / attack);
  }
  const decay = (t - attack) / (1 - attack);
  return (1 - decay) * (1 - decay);
}

/**
 * Evaluate the pulse beam state machine at `elapsedMs` since trigger.
 */
export function computePulseFrameState(
  elapsedMs: number,
  options?: {
    travelDurationMs?: number;
    arrivalDurationMs?: number;
    totalDurationMs?: number;
    cometSpan?: number;
  },
): PulseFrameState {
  const defaultTotal = PULSE_TRAVEL_DURATION_MS + PULSE_ARRIVAL_DURATION_MS;
  let travelDurationMs = options?.travelDurationMs ?? PULSE_TRAVEL_DURATION_MS;
  let arrivalDurationMs = options?.arrivalDurationMs ?? PULSE_ARRIVAL_DURATION_MS;
  if (
    options?.totalDurationMs !== undefined &&
    options.travelDurationMs === undefined &&
    options.arrivalDurationMs === undefined &&
    Number.isFinite(options.totalDurationMs) &&
    options.totalDurationMs > 0
  ) {
    const ratio = options.totalDurationMs / defaultTotal;
    travelDurationMs = PULSE_TRAVEL_DURATION_MS * ratio;
    arrivalDurationMs = PULSE_ARRIVAL_DURATION_MS * ratio;
  }
  const cometSpan = options?.cometSpan ?? PULSE_COMET_SPAN;
  const totalDurationMs = travelDurationMs + arrivalDurationMs;

  if (!Number.isFinite(elapsedMs) || elapsedMs < 0 || elapsedMs >= totalDurationMs) {
    return {
      active: false,
      phase: 'done',
      guideOpacity: 0,
      headT: 1,
      tailT: 1,
      cometOpacity: 0,
      arrivalProgress: 1,
      arrivalGlowIntensity: 0,
      isArriving: false,
    };
  }

  if (elapsedMs < travelDurationMs) {
    const rawTravel = clamp01(elapsedMs / travelDurationMs);
    const headT = easeOutCubic(rawTravel);
    const tailT = Math.max(0, headT - cometSpan);
    return {
      active: true,
      phase: 'travel',
      guideOpacity: clamp01(elapsedMs / 80),
      headT,
      tailT,
      cometOpacity: clamp01(elapsedMs / 45),
      arrivalProgress: 0,
      arrivalGlowIntensity: 0,
      isArriving: false,
    };
  }

  const arrivalElapsed = elapsedMs - travelDurationMs;
  const arrivalProgress = clamp01(arrivalElapsed / arrivalDurationMs);
  const absorbRatio = clamp01(arrivalProgress / 0.35);

  return {
    active: true,
    phase: 'arrival',
    guideOpacity: 1 - easeOutQuad(arrivalProgress),
    headT: 1,
    tailT: Math.max(0, 1 - cometSpan * (1 - absorbRatio)),
    cometOpacity: 1 - absorbRatio,
    arrivalProgress,
    arrivalGlowIntensity: computeArrivalGlowIntensity(arrivalProgress),
    isArriving: true,
  };
}

/**
 * Enqueue a pulse beam while coalescing rapid triggers on the same widget and capping concurrency.
 */
export function enqueueActivePulse(
  queue: readonly ActivePulseBeam[],
  next: ActivePulseBeam,
  options?: {
    maxConcurrent?: number;
    coalesceMs?: number;
  },
): ActivePulseBeam[] {
  const maxConcurrent = Math.max(1, options?.maxConcurrent ?? MAX_CONCURRENT_PULSES);
  const coalesceMs = Math.max(0, options?.coalesceMs ?? PULSE_WIDGET_COALESCE_MS);

  const filtered = queue.filter((item) => {
    if (item.widgetId !== next.widgetId) return true;
    return next.startedAt - item.startedAt > coalesceMs;
  });

  const combined = [...filtered, next];
  if (combined.length <= maxConcurrent) {
    return combined;
  }
  return combined.slice(combined.length - maxConcurrent);
}

/**
 * Check whether the host environment requests reduced motion.
 */
export function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/**
 * Parse `#rgb`, `#rrggbb`, `#rrggbbaa`, or `rgb(...)` / `rgba(...)` into RGB components.
 */
export function parseColorToRgb(color: string, fallback: RgbColor = DEFAULT_ACCENT_RGB): RgbColor {
  const trimmed = color.trim();
  const hexMatch = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.exec(trimmed);
  if (hexMatch) {
    const hex = hexMatch[1];
    if (hex.length === 3) {
      return {
        r: parseInt(hex[0] + hex[0], 16),
        g: parseInt(hex[1] + hex[1], 16),
        b: parseInt(hex[2] + hex[2], 16),
      };
    }
    return {
      r: parseInt(hex.slice(0, 2), 16),
      g: parseInt(hex.slice(2, 4), 16),
      b: parseInt(hex.slice(4, 6), 16),
    };
  }

  const rgbMatch = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/i.exec(trimmed);
  if (rgbMatch) {
    return {
      r: Math.min(255, Math.max(0, Math.round(Number(rgbMatch[1])))),
      g: Math.min(255, Math.max(0, Math.round(Number(rgbMatch[2])))),
      b: Math.min(255, Math.max(0, Math.round(Number(rgbMatch[3])))),
    };
  }

  return fallback;
}

function mixRgb(a: RgbColor, b: RgbColor, ratio: number): RgbColor {
  const t = clamp01(ratio);
  return {
    r: Math.round(a.r + (b.r - a.r) * t),
    g: Math.round(a.g + (b.g - a.g) * t),
    b: Math.round(a.b + (b.b - a.b) * t),
  };
}

function rgbaString(rgb: RgbColor, alpha: number): string {
  const clampedAlpha = Math.round(clamp01(alpha) * 1000) / 1000;
  return `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${clampedAlpha})`;
}

/**
 * Derive balanced fiber-optic colors and opacities across dark and light Design Token themes.
 */
export function resolvePulsePalette(accentColor: string, mode: PulseThemeMode): PulsePalette {
  const accentRgb = parseColorToRgb(accentColor);
  const white: RgbColor = { r: 255, g: 255, b: 255 };

  if (mode === 'light') {
    return {
      accentRgb,
      coreTailRgb: accentRgb,
      coreHeadRgb: mixRgb(accentRgb, white, 0.18),
      bloomRgb: accentRgb,
      shimmerCoreRgb: mixRgb(accentRgb, white, 0.24),
      guideAlpha: 0.14,
      sheathAlpha: 0.2,
      bloomAlpha: 0.26,
    };
  }

  return {
    accentRgb,
    coreTailRgb: accentRgb,
    coreHeadRgb: mixRgb(accentRgb, white, 0.48),
    bloomRgb: mixRgb(accentRgb, white, 0.25),
    shimmerCoreRgb: mixRgb(accentRgb, white, 0.56),
    guideAlpha: 0.13,
    sheathAlpha: 0.24,
    bloomAlpha: 0.38,
  };
}

function computePolylineNormals(points: readonly Point[]): Point[] {
  const n = points.length;
  const normals: Point[] = new Array<Point>(n);
  let lastValid: Point = { x: 0, y: -1 };
  for (let i = 0; i < n; i += 1) {
    const prev = points[Math.max(0, i - 1)];
    const next = points[Math.min(n - 1, i + 1)];
    const dx = next.x - prev.x;
    const dy = next.y - prev.y;
    const len = Math.hypot(dx, dy);
    if (len > 1e-4) {
      lastValid = { x: -dy / len, y: dx / len };
    }
    normals[i] = lastValid;
  }
  return normals;
}

function traceTaperedRibbon(
  ctx: PulseCanvas2DContext,
  points: readonly Point[],
  normals: readonly Point[],
  minHalfWidth: number,
  maxHalfWidth: number,
  widthExponent: number,
): void {
  const n = points.length;
  if (n < 2) return;

  ctx.beginPath();
  for (let i = 0; i < n; i += 1) {
    const u = i / (n - 1);
    const hw = minHalfWidth + (maxHalfWidth - minHalfWidth) * Math.pow(u, widthExponent);
    const px = points[i].x + normals[i].x * hw;
    const py = points[i].y + normals[i].y * hw;
    if (i === 0) {
      ctx.moveTo(px, py);
    } else {
      ctx.lineTo(px, py);
    }
  }
  for (let i = n - 1; i >= 0; i -= 1) {
    const u = i / (n - 1);
    const hw = minHalfWidth + (maxHalfWidth - minHalfWidth) * Math.pow(u, widthExponent);
    const px = points[i].x - normals[i].x * hw;
    const py = points[i].y - normals[i].y * hw;
    ctx.lineTo(px, py);
  }
  ctx.closePath();
}

/**
 * Draw the ultra-subtle 1px Bezier guide track (~10%–15% opacity).
 */
export function drawFiberOpticGuideTrack(
  ctx: PulseCanvas2DContext,
  curve: CubicBezierPoints,
  palette: PulsePalette,
  guideOpacity: number,
): void {
  const alpha = palette.guideAlpha * clamp01(guideOpacity);
  if (alpha <= 0.002) return;

  const [p0, p1, p2, p3] = curve;
  ctx.strokeStyle = rgbaString(palette.accentRgb, alpha);
  ctx.lineWidth = 1;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(p0.x, p0.y);
  ctx.bezierCurveTo(p1.x, p1.y, p2.x, p2.y, p3.x, p3.y);
  ctx.stroke();
}

/**
 * Draw the tapered gradient fiber-optic comet strictly along the cubic Bezier segment.
 */
export function drawFiberOpticComet(
  ctx: PulseCanvas2DContext,
  curve: CubicBezierPoints,
  frameState: PulseFrameState,
  palette: PulsePalette,
  steps = PULSE_CURVE_STEPS,
): void {
  const cometOpacity = clamp01(frameState.cometOpacity);
  if (cometOpacity <= 0.005) return;

  const [p0, p1, p2, p3] = curve;
  const samples = sampleCubicBezierSegment(
    p0,
    p1,
    p2,
    p3,
    frameState.tailT,
    frameState.headT,
    steps,
  );
  const head = samples[samples.length - 1];
  const tail = samples[0];
  const chordLen = Math.hypot(head.x - tail.x, head.y - tail.y);

  if (samples.length >= 2 && chordLen >= 1) {
    const normals = computePolylineNormals(samples);

    // Outer optical sheath
    const sheathGrad = ctx.createLinearGradient(tail.x, tail.y, head.x, head.y);
    sheathGrad.addColorStop(0, rgbaString(palette.accentRgb, 0));
    sheathGrad.addColorStop(0.5, rgbaString(palette.accentRgb, palette.sheathAlpha * 0.45 * cometOpacity));
    sheathGrad.addColorStop(1, rgbaString(palette.bloomRgb, palette.sheathAlpha * cometOpacity));
    ctx.fillStyle = sheathGrad as CanvasGradient;
    traceTaperedRibbon(ctx, samples, normals, 0.25, 3.0, 1.45);
    ctx.fill();

    // Inner bright core
    const coreMidRgb = mixRgb(palette.coreTailRgb, palette.coreHeadRgb, 0.55);
    const coreGrad = ctx.createLinearGradient(tail.x, tail.y, head.x, head.y);
    coreGrad.addColorStop(0, rgbaString(palette.coreTailRgb, 0));
    coreGrad.addColorStop(0.45, rgbaString(palette.coreTailRgb, 0.36 * cometOpacity));
    coreGrad.addColorStop(0.82, rgbaString(coreMidRgb, 0.85 * cometOpacity));
    coreGrad.addColorStop(1, rgbaString(palette.coreHeadRgb, 0.96 * cometOpacity));
    ctx.fillStyle = coreGrad as CanvasGradient;
    traceTaperedRibbon(ctx, samples, normals, 0.12, 1.25, 1.3);
    ctx.fill();
  }

  // Soft head bloom + luminous optical tip strictly at evaluated Bezier head point
  const bloomRadius = 11;
  const bloomGrad = ctx.createRadialGradient(head.x, head.y, 0, head.x, head.y, bloomRadius);
  bloomGrad.addColorStop(0, rgbaString(palette.bloomRgb, palette.bloomAlpha * cometOpacity));
  bloomGrad.addColorStop(0.45, rgbaString(palette.accentRgb, palette.bloomAlpha * 0.32 * cometOpacity));
  bloomGrad.addColorStop(1, rgbaString(palette.accentRgb, 0));
  ctx.fillStyle = bloomGrad as CanvasGradient;
  ctx.beginPath();
  ctx.arc(head.x, head.y, bloomRadius, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = rgbaString(palette.coreHeadRgb, 0.96 * cometOpacity);
  ctx.beginPath();
  ctx.arc(head.x, head.y, 1.6, 0, Math.PI * 2);
  ctx.fill();
}

/**
 * Draw the ~300ms perimeter arrival shimmer and localized entry bloom on the target card.
 */
export function drawCardArrivalGlow(
  ctx: PulseCanvas2DContext,
  cardRect: CardScreenRect,
  entryPoint: number | Point,
  frameState: PulseFrameState,
  palette: PulsePalette,
  scale: number,
): void {
  const intensity = clamp01(frameState.arrivalGlowIntensity);
  if (intensity <= 0.005 || cardRect.width <= 4 || cardRect.height <= 4) return;

  const safeScale = Number.isFinite(scale) && scale > 0 ? scale : 1;
  const pt: Point =
    typeof entryPoint === 'number'
      ? { x: entryPoint, y: cardRect.top }
      : entryPoint;

  const distTop = Math.abs(pt.y - cardRect.top);
  const distBottom = Math.abs(pt.y - (cardRect.top + cardRect.height));
  const distLeft = Math.abs(pt.x - cardRect.left);
  const distRight = Math.abs(pt.x - (cardRect.left + cardRect.width));
  const isHorizontalEdge = Math.min(distTop, distBottom) <= Math.min(distLeft, distRight);

  if (isHorizontalEdge) {
    const inset = Math.min(cardRect.width * 0.15, Math.max(4, 12 * safeScale));
    const leftEdge = cardRect.left + inset;
    const rightEdge = cardRect.left + cardRect.width - inset;
    if (rightEdge - leftEdge < 4) return;

    const clampedEntryX = Math.min(rightEdge, Math.max(leftEdge, pt.x));
    const edgeY = distTop <= distBottom ? cardRect.top + 0.5 : cardRect.top + cardRect.height - 0.5;
    const usableHalf = Math.max(12, (rightEdge - leftEdge) / 2);
    const shimmerHalfSpan = usableHalf * (0.42 + 0.58 * easeOutCubic(frameState.arrivalProgress));
    const x0 = Math.max(leftEdge, clampedEntryX - shimmerHalfSpan);
    const x1 = Math.min(rightEdge, clampedEntryX + shimmerHalfSpan);

    if (x1 - x0 >= 2) {
      const stopCenter = clamp01((clampedEntryX - x0) / (x1 - x0));
      const stopLeft = Math.max(0, stopCenter * 0.65);
      const stopRight = Math.min(1, stopCenter + (1 - stopCenter) * 0.35);

      const haloGrad = ctx.createLinearGradient(x0, edgeY, x1, edgeY);
      haloGrad.addColorStop(0, rgbaString(palette.accentRgb, 0));
      haloGrad.addColorStop(stopCenter, rgbaString(palette.accentRgb, 0.34 * intensity));
      haloGrad.addColorStop(1, rgbaString(palette.accentRgb, 0));
      ctx.strokeStyle = haloGrad as CanvasGradient;
      ctx.lineWidth = 4.5;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(x0, edgeY);
      ctx.lineTo(x1, edgeY);
      ctx.stroke();

      const lineGrad = ctx.createLinearGradient(x0, edgeY, x1, edgeY);
      lineGrad.addColorStop(0, rgbaString(palette.accentRgb, 0));
      lineGrad.addColorStop(stopLeft, rgbaString(palette.accentRgb, 0.52 * intensity));
      lineGrad.addColorStop(stopCenter, rgbaString(palette.shimmerCoreRgb, 0.95 * intensity));
      lineGrad.addColorStop(stopRight, rgbaString(palette.accentRgb, 0.52 * intensity));
      lineGrad.addColorStop(1, rgbaString(palette.accentRgb, 0));
      ctx.strokeStyle = lineGrad as CanvasGradient;
      ctx.lineWidth = 2;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(x0, edgeY);
      ctx.lineTo(x1, edgeY);
      ctx.stroke();
    }

    const entryBloomRadius = Math.min(34, Math.max(18, 26 * safeScale));
    const entryBloom = ctx.createRadialGradient(
      clampedEntryX,
      edgeY,
      0,
      clampedEntryX,
      edgeY,
      entryBloomRadius,
    );
    entryBloom.addColorStop(0, rgbaString(palette.shimmerCoreRgb, 0.36 * intensity));
    entryBloom.addColorStop(0.45, rgbaString(palette.accentRgb, 0.16 * intensity));
    entryBloom.addColorStop(1, rgbaString(palette.accentRgb, 0));
    ctx.fillStyle = entryBloom as CanvasGradient;
    ctx.beginPath();
    ctx.arc(clampedEntryX, edgeY, entryBloomRadius, 0, Math.PI * 2);
    ctx.fill();
    return;
  }

  const inset = Math.min(cardRect.height * 0.15, Math.max(4, 12 * safeScale));
  const topEdge = cardRect.top + inset;
  const bottomEdge = cardRect.top + cardRect.height - inset;
  if (bottomEdge - topEdge < 4) return;

  const clampedEntryY = Math.min(bottomEdge, Math.max(topEdge, pt.y));
  const edgeX = distLeft <= distRight ? cardRect.left + 0.5 : cardRect.left + cardRect.width - 0.5;
  const usableHalf = Math.max(12, (bottomEdge - topEdge) / 2);
  const shimmerHalfSpan = usableHalf * (0.42 + 0.58 * easeOutCubic(frameState.arrivalProgress));
  const y0 = Math.max(topEdge, clampedEntryY - shimmerHalfSpan);
  const y1 = Math.min(bottomEdge, clampedEntryY + shimmerHalfSpan);

  if (y1 - y0 >= 2) {
    const stopCenter = clamp01((clampedEntryY - y0) / (y1 - y0));
    const stopTop = Math.max(0, stopCenter * 0.65);
    const stopBottom = Math.min(1, stopCenter + (1 - stopCenter) * 0.35);

    const lineGrad = ctx.createLinearGradient(edgeX, y0, edgeX, y1);
    lineGrad.addColorStop(0, rgbaString(palette.accentRgb, 0));
    lineGrad.addColorStop(stopTop, rgbaString(palette.accentRgb, 0.52 * intensity));
    lineGrad.addColorStop(stopCenter, rgbaString(palette.shimmerCoreRgb, 0.95 * intensity));
    lineGrad.addColorStop(stopBottom, rgbaString(palette.accentRgb, 0.52 * intensity));
    lineGrad.addColorStop(1, rgbaString(palette.accentRgb, 0));
    ctx.strokeStyle = lineGrad as CanvasGradient;
    ctx.lineWidth = 2;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(edgeX, y0);
    ctx.lineTo(edgeX, y1);
    ctx.stroke();
  }

  const entryBloomRadius = Math.min(34, Math.max(18, 26 * safeScale));
  const entryBloom = ctx.createRadialGradient(
    edgeX,
    clampedEntryY,
    0,
    edgeX,
    clampedEntryY,
    entryBloomRadius,
  );
  entryBloom.addColorStop(0, rgbaString(palette.shimmerCoreRgb, 0.36 * intensity));
  entryBloom.addColorStop(0.45, rgbaString(palette.accentRgb, 0.16 * intensity));
  entryBloom.addColorStop(1, rgbaString(palette.accentRgb, 0));
  ctx.fillStyle = entryBloom as CanvasGradient;
  ctx.beginPath();
  ctx.arc(edgeX, clampedEntryY, entryBloomRadius, 0, Math.PI * 2);
  ctx.fill();
}

/**
 * Render the complete fiber-optic pulse beam: faint guide track + tapered comet + arrival glow.
 */
export function drawFiberOpticPulseBeam(
  ctx: PulseCanvas2DContext,
  params: DrawFiberOpticPulseBeamParams,
): void {
  if (!params.frameState.active) return;

  const palette = resolvePulsePalette(params.accentColor, params.mode);
  ctx.save();
  try {
    ctx.globalAlpha = 1;
    drawFiberOpticGuideTrack(ctx, params.curve, palette, params.frameState.guideOpacity);
    drawFiberOpticComet(ctx, params.curve, params.frameState, palette, params.steps);
    drawCardArrivalGlow(
      ctx,
      params.cardRect,
      params.curve[3],
      params.frameState,
      palette,
      params.scale,
    );
  } finally {
    ctx.restore();
  }
}

/**
 * Sync an offscreen or global canvas element's backing store only when logical size or DPR changes.
 */
export function ensureCanvasBackingSize(
  canvas: { width: number; height: number },
  cssWidth: number,
  cssHeight: number,
  dpr: number,
): { cssWidth: number; cssHeight: number; dpr: number; pixelWidth: number; pixelHeight: number } {
  const sizing = computeCanvasBackingSize(cssWidth, cssHeight, dpr);
  if (canvas.width !== sizing.pixelWidth || canvas.height !== sizing.pixelHeight) {
    canvas.width = sizing.pixelWidth;
    canvas.height = sizing.pixelHeight;
  }
  return sizing;
}
