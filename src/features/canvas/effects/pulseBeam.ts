import {
  WIDGET_ACTION_BAR_HEIGHT,
  WIDGET_FRAME_BORDER_PX,
  WIDGET_HEADER_HEIGHT,
} from '@contracts';
import { totalChromeHeight } from '../engine/cardGeometry';
import type { Point } from '../engine/canvasInteraction';
import { computeCanvasBackingSize, type ViewportState } from '../engine/Viewport';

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
  borderRadius?: number;
  includePerimeterSpread?: boolean;
}

export interface RoundedRectMetrics {
  left: number;
  top: number;
  width: number;
  height: number;
  radius: number;
  straightW: number;
  straightH: number;
  cornerArc: number;
  perimeter: number;
}

export interface PerimeterSpreadBounds {
  active: boolean;
  spreadProgress: number;
  tailDist: number;
  headDist: number;
  intensity: number;
}

export const PULSE_TRAVEL_DURATION_MS = 460;
export const PULSE_ARRIVAL_DURATION_MS = 380;
export const PULSE_TOTAL_DURATION_MS = PULSE_TRAVEL_DURATION_MS + PULSE_ARRIVAL_DURATION_MS;
export const PULSE_COMET_SPAN = 0.2;
export const PULSE_CURVE_STEPS = 20;
export const MAX_CONCURRENT_PULSES = 12;
export const PULSE_WIDGET_COALESCE_MS = 90;
export const DEFAULT_CARD_CORNER_RADIUS_PX = 13;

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

const PERIMETER_SPREAD_OUTSET_PX = 1.0;
const PERIMETER_CORNER_STEPS = 6;
const PERIMETER_CORE_BANDS = 7;
const PERIMETER_HALO_BANDS = 5;
const PERIMETER_CORE_LINE_WIDTH = 1.85;
const PERIMETER_HALO_LINE_WIDTH = 3.8;

/**
 * Compute clamped corner radius and clockwise segment lengths for a rounded-rectangle perimeter.
 */
export function computeRoundedRectMetrics(
  rect: CardScreenRect,
  borderRadius = DEFAULT_CARD_CORNER_RADIUS_PX,
): RoundedRectMetrics {
  const width = Number.isFinite(rect.width) ? Math.max(0, rect.width) : 0;
  const height = Number.isFinite(rect.height) ? Math.max(0, rect.height) : 0;
  const rawRadius = Number.isFinite(borderRadius) ? Math.max(0, borderRadius) : 0;
  const radius = Math.min(rawRadius, width / 2, height / 2);
  const straightW = Math.max(0, width - 2 * radius);
  const straightH = Math.max(0, height - 2 * radius);
  const cornerArc = (Math.PI / 2) * radius;
  const perimeter = 2 * straightW + 2 * straightH + 4 * cornerArc;

  return {
    left: Number.isFinite(rect.left) ? rect.left : 0,
    top: Number.isFinite(rect.top) ? rect.top : 0,
    width,
    height,
    radius,
    straightW,
    straightH,
    cornerArc,
    perimeter,
  };
}

/**
 * Wrap any perimeter arc-length coordinate cleanly into `[0, perimeter)`.
 */
export function normalizePerimeterDistance(distance: number, perimeter: number): number {
  if (!Number.isFinite(distance) || !Number.isFinite(perimeter) || perimeter <= 0) {
    return 0;
  }
  const wrapped = ((distance % perimeter) + perimeter) % perimeter;
  return wrapped >= perimeter || wrapped === 0 ? 0 : wrapped;
}

/**
 * Evaluate exact screen coordinates on a rounded-rectangle perimeter at clockwise arc-length `distance`.
 * Arc length `0` begins at `(left + radius, top)` and proceeds clockwise.
 */
export function evaluateRoundedRectPerimeter(
  metrics: RoundedRectMetrics,
  distance: number,
): Point {
  const { left, top, width, height, radius, straightW, straightH, cornerArc, perimeter } =
    metrics;
  if (perimeter <= 0) {
    return { x: left, y: top };
  }

  let d = normalizePerimeterDistance(distance, perimeter);
  const right = left + width;
  const bottom = top + height;

  // 1. Top straight
  if (d <= straightW) {
    return { x: left + radius + d, y: top };
  }
  d -= straightW;

  // 2. Top-right corner arc (-pi/2 -> 0)
  if (d <= cornerArc && radius > 0) {
    const theta = -Math.PI / 2 + d / radius;
    return {
      x: right - radius + radius * Math.cos(theta),
      y: top + radius + radius * Math.sin(theta),
    };
  }
  d -= cornerArc;

  // 3. Right straight
  if (d <= straightH) {
    return { x: right, y: top + radius + d };
  }
  d -= straightH;

  // 4. Bottom-right corner arc (0 -> pi/2)
  if (d <= cornerArc && radius > 0) {
    const theta = d / radius;
    return {
      x: right - radius + radius * Math.cos(theta),
      y: bottom - radius + radius * Math.sin(theta),
    };
  }
  d -= cornerArc;

  // 5. Bottom straight
  if (d <= straightW) {
    return { x: right - radius - d, y: bottom };
  }
  d -= straightW;

  // 6. Bottom-left corner arc (pi/2 -> pi)
  if (d <= cornerArc && radius > 0) {
    const theta = Math.PI / 2 + d / radius;
    return {
      x: left + radius + radius * Math.cos(theta),
      y: bottom - radius + radius * Math.sin(theta),
    };
  }
  d -= cornerArc;

  // 7. Left straight
  if (d <= straightH) {
    return { x: left, y: bottom - radius - d };
  }
  d -= straightH;

  // 8. Top-left corner arc (pi -> 3pi/2)
  if (radius > 0) {
    const theta = Math.PI + Math.min(cornerArc, d) / radius;
    return {
      x: left + radius + radius * Math.cos(theta),
      y: top + radius + radius * Math.sin(theta),
    };
  }
  return { x: left + radius, y: top };
}

/**
 * Project an arbitrary contact point `(entryX, entryY)` onto its closest clockwise arc-length
 * parameter `s` in `[0, perimeter)` along the card's rounded-rectangle boundary.
 */
export function projectPointToRoundedRectPerimeter(
  metrics: RoundedRectMetrics,
  point: Point,
): number {
  const { left, top, width, height, radius, straightW, straightH, cornerArc, perimeter } =
    metrics;
  if (perimeter <= 0) return 0;

  const right = left + width;
  const bottom = top + height;
  const ix0 = left + radius;
  const ix1 = right - radius;
  const iy0 = top + radius;
  const iy1 = bottom - radius;

  const qx = Math.min(ix1, Math.max(ix0, point.x));
  const qy = Math.min(iy1, Math.max(iy0, point.y));
  const dx = point.x - qx;
  const dy = point.y - qy;

  const l1 = straightW;
  const l2 = l1 + cornerArc;
  const l3 = l2 + straightH;
  const l4 = l3 + cornerArc;
  const l5 = l4 + straightW;
  const l6 = l5 + cornerArc;
  const l7 = l6 + straightH;

  if (Math.abs(dx) > 1e-6 || Math.abs(dy) > 1e-6) {
    if (Math.abs(dx) > 1e-6 && Math.abs(dy) > 1e-6) {
      if (radius <= 0) {
        if (dx > 0 && dy < 0) return l1;
        if (dx > 0 && dy > 0) return l3;
        if (dx < 0 && dy > 0) return l5;
        return 0;
      }
      const theta = Math.atan2(dy, dx);
      if (dx > 0 && dy < 0) {
        const local = Math.min(cornerArc, Math.max(0, (theta + Math.PI / 2) * radius));
        return normalizePerimeterDistance(l1 + local, perimeter);
      }
      if (dx > 0 && dy > 0) {
        const local = Math.min(cornerArc, Math.max(0, theta * radius));
        return normalizePerimeterDistance(l3 + local, perimeter);
      }
      if (dx < 0 && dy > 0) {
        const local = Math.min(cornerArc, Math.max(0, (theta - Math.PI / 2) * radius));
        return normalizePerimeterDistance(l5 + local, perimeter);
      }
      const local = Math.min(cornerArc, Math.max(0, (theta + Math.PI) * radius));
      return normalizePerimeterDistance(l7 + local, perimeter);
    }

    if (dy < 0) {
      return normalizePerimeterDistance(qx - ix0, perimeter);
    }
    if (dx > 0) {
      return normalizePerimeterDistance(l2 + (qy - iy0), perimeter);
    }
    if (dy > 0) {
      return normalizePerimeterDistance(l4 + (ix1 - qx), perimeter);
    }
    return normalizePerimeterDistance(l6 + (iy1 - qy), perimeter);
  }

  // Interior fallback: snap to nearest straight edge
  const distTop = Math.abs(point.y - top);
  const distRight = Math.abs(right - point.x);
  const distBottom = Math.abs(bottom - point.y);
  const distLeft = Math.abs(point.x - left);
  const minDist = Math.min(distTop, distRight, distBottom, distLeft);

  if (minDist === distTop) {
    return normalizePerimeterDistance(qx - ix0, perimeter);
  }
  if (minDist === distRight) {
    return normalizePerimeterDistance(l2 + (qy - iy0), perimeter);
  }
  if (minDist === distBottom) {
    return normalizePerimeterDistance(l4 + (ix1 - qx), perimeter);
  }
  return normalizePerimeterDistance(l6 + (iy1 - qy), perimeter);
}

/**
 * Sample ordered polyline vertices along a clockwise (`+1`) or counter-clockwise (`-1`) sub-arc
 * `[startOffset, endOffset]` measured from `entryDistance` on the rounded-rectangle perimeter.
 */
export function sampleRoundedRectPerimeterArc(
  metrics: RoundedRectMetrics,
  entryDistance: number,
  startOffset: number,
  endOffset: number,
  direction: 1 | -1,
  cornerSteps = PERIMETER_CORNER_STEPS,
): Point[] {
  const { straightW, straightH, cornerArc, perimeter } = metrics;
  if (perimeter <= 0) {
    return [{ x: metrics.left, y: metrics.top }];
  }

  const a = Math.max(0, Math.min(startOffset, endOffset));
  const b = Math.min(perimeter, Math.max(startOffset, endOffset));
  if (b - a <= 1e-4) {
    return [evaluateRoundedRectPerimeter(metrics, entryDistance + direction * a)];
  }

  const safeCornerSteps = Number.isFinite(cornerSteps)
    ? Math.max(1, Math.floor(cornerSteps))
    : PERIMETER_CORNER_STEPS;

  const l1 = straightW;
  const l2 = l1 + cornerArc;
  const l3 = l2 + straightH;
  const l4 = l3 + cornerArc;
  const l5 = l4 + straightW;
  const l6 = l5 + cornerArc;
  const l7 = l6 + straightH;
  const l8 = perimeter;

  const stops: number[] = [0, l1, l2, l3, l4, l5, l6, l7];
  if (cornerArc > 1e-4) {
    const cornerRanges: ReadonlyArray<readonly [number, number]> = [
      [l1, l2],
      [l3, l4],
      [l5, l6],
      [l7, l8],
    ];
    for (const [cStart, cEnd] of cornerRanges) {
      for (let step = 1; step < safeCornerSteps; step += 1) {
        stops.push(cStart + ((cEnd - cStart) * step) / safeCornerSteps);
      }
    }
  }

  const normalizedEntry = normalizePerimeterDistance(entryDistance, perimeter);
  const offsets: number[] = [a, b];
  for (const k of [-1, 0, 1, 2]) {
    for (const stop of stops) {
      const u = direction * (stop + k * perimeter - normalizedEntry);
      if (u > a + 1e-4 && u < b - 1e-4) {
        offsets.push(u);
      }
    }
  }

  offsets.sort((u0, u1) => u0 - u1);
  const points: Point[] = [];
  let prevOffset = -Infinity;
  for (const offset of offsets) {
    if (offset - prevOffset <= 1e-4) continue;
    prevOffset = offset;
    points.push(evaluateRoundedRectPerimeter(metrics, normalizedEntry + direction * offset));
  }
  return points;
}

/**
 * Compute bi-directional perimeter spread distances and smooth alpha envelope over `arrivalProgress`.
 */
export function computePerimeterSpreadBounds(
  arrivalProgress: number,
  perimeter: number,
): PerimeterSpreadBounds {
  const p = clamp01(arrivalProgress);
  if (p <= 0 || p >= 1 || !Number.isFinite(perimeter) || perimeter <= 0) {
    return {
      active: false,
      spreadProgress: p >= 1 ? 1 : 0,
      tailDist: 0,
      headDist: 0,
      intensity: 0,
    };
  }

  const spreadProgress = easeOutCubic(p);
  const halfPerimeter = perimeter / 2;
  const headDist = halfPerimeter * spreadProgress;
  const tailRatio = p <= 0.14 ? 0 : Math.pow((p - 0.14) / 0.86, 1.5) * 0.94;
  const tailDist = Math.min(headDist, halfPerimeter * tailRatio);

  let intensity = 0;
  if (p <= 0.14) {
    intensity = easeOutCubic(p / 0.14);
  } else {
    const decay = (p - 0.14) / 0.86;
    intensity = Math.max(0, 1 - decay * decay);
  }

  return {
    active: intensity > 0.004 && headDist - tailDist > 0.5,
    spreadProgress,
    tailDist,
    headDist,
    intensity,
  };
}

function strokePerimeterPolyline(
  ctx: PulseCanvas2DContext,
  points: readonly Point[],
  strokeStyle: string,
  lineWidth: number,
  lineCap: CanvasLineCap,
): void {
  if (points.length < 2) return;
  ctx.strokeStyle = strokeStyle;
  ctx.lineWidth = lineWidth;
  ctx.lineCap = lineCap;
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(points[0].x, points[0].y);
  for (let i = 1; i < points.length; i += 1) {
    ctx.lineTo(points[i].x, points[i].y);
  }
  ctx.stroke();
}

function drawPerimeterSpreadPass(
  ctx: PulseCanvas2DContext,
  metrics: RoundedRectMetrics,
  entryDistance: number,
  bounds: PerimeterSpreadBounds,
  options: {
    bands: number;
    lineWidth: number;
    baseAlpha: number;
    alphaExponent: number;
    colorExponent: number;
    tailRgb: RgbColor;
    headRgb: RgbColor;
  },
): void {
  const span = bounds.headDist - bounds.tailDist;
  for (const dir of [1, -1] as const) {
    for (let k = 0; k < options.bands; k += 1) {
      const u0 = k / options.bands;
      const u1 = (k + 1) / options.bands;
      const uMid = (u0 + u1) / 2;
      const alpha = options.baseAlpha * bounds.intensity * Math.pow(uMid, options.alphaExponent);
      if (alpha <= 0.005) continue;

      const pts = sampleRoundedRectPerimeterArc(
        metrics,
        entryDistance,
        bounds.tailDist + span * u0,
        bounds.tailDist + span * u1,
        dir,
      );
      const color = mixRgb(options.tailRgb, options.headRgb, Math.pow(uMid, options.colorExponent));
      strokePerimeterPolyline(
        ctx,
        pts,
        rgbaString(color, alpha),
        options.lineWidth,
        k === options.bands - 1 ? 'round' : 'butt',
      );
    }
  }
}

/**
 * Draw the point-outward bi-directional rounded-rectangle perimeter spread on arrival (`t = 1`).
 * Uses crisp dual-layer strokes (1.85px core + 3.8px soft outer halo) with zero per-frame `shadowBlur`.
 */
export function drawCardPerimeterSpread(
  ctx: PulseCanvas2DContext,
  cardRect: CardScreenRect,
  entryPoint: number | Point,
  frameState: PulseFrameState,
  palette: PulsePalette,
  scale: number,
  borderRadius?: number,
): void {
  if (!frameState.active || !frameState.isArriving || cardRect.width <= 4 || cardRect.height <= 4) {
    return;
  }

  const safeScale = Number.isFinite(scale) && scale > 0 ? scale : 1;
  const baseRadius =
    borderRadius !== undefined && Number.isFinite(borderRadius)
      ? Math.max(0, borderRadius)
      : DEFAULT_CARD_CORNER_RADIUS_PX * safeScale;

  // Hug the exterior edge of `.widget-frame` cleanly behind `.hybrid-canvas-stage`
  const spreadRect: CardScreenRect = {
    left: cardRect.left - PERIMETER_SPREAD_OUTSET_PX,
    top: cardRect.top - PERIMETER_SPREAD_OUTSET_PX,
    width: cardRect.width + PERIMETER_SPREAD_OUTSET_PX * 2,
    height: cardRect.height + PERIMETER_SPREAD_OUTSET_PX * 2,
  };
  const metrics = computeRoundedRectMetrics(spreadRect, baseRadius + PERIMETER_SPREAD_OUTSET_PX);
  const bounds = computePerimeterSpreadBounds(frameState.arrivalProgress, metrics.perimeter);
  if (!bounds.active) return;

  const rawEntry: Point =
    typeof entryPoint === 'number'
      ? { x: entryPoint, y: cardRect.top }
      : entryPoint;
  const entryDistance = projectPointToRoundedRectPerimeter(metrics, rawEntry);
  const isLight = palette.bloomAlpha < 0.3;

  // 1. Soft 3.8px outer halo pass (low alpha, no shadowBlur)
  drawPerimeterSpreadPass(ctx, metrics, entryDistance, bounds, {
    bands: PERIMETER_HALO_BANDS,
    lineWidth: PERIMETER_HALO_LINE_WIDTH,
    baseAlpha: isLight ? 0.36 : 0.34,
    alphaExponent: 1.25,
    colorExponent: 1.2,
    tailRgb: palette.accentRgb,
    headRgb: palette.bloomRgb,
  });

  // 2. Crisp 1.85px inner optical core pass
  drawPerimeterSpreadPass(ctx, metrics, entryDistance, bounds, {
    bands: PERIMETER_CORE_BANDS,
    lineWidth: PERIMETER_CORE_LINE_WIDTH,
    baseAlpha: isLight ? 0.94 : 0.96,
    alphaExponent: 1.1,
    colorExponent: 1.25,
    tailRgb: palette.accentRgb,
    headRgb: palette.shimmerCoreRgb,
  });

  // 3. Subtle contact spark at (entryX, entryY) during initial handoff (first 45% of arrival)
  if (frameState.arrivalProgress < 0.45) {
    const contactPt = evaluateRoundedRectPerimeter(metrics, entryDistance);
    const sparkDecay = 1 - frameState.arrivalProgress / 0.45;
    const sparkAlpha = sparkDecay * sparkDecay * bounds.intensity;
    if (sparkAlpha > 0.01) {
      const sparkRadius = Math.min(20, Math.max(10, 14 * safeScale));
      const sparkGrad = ctx.createRadialGradient(
        contactPt.x,
        contactPt.y,
        0,
        contactPt.x,
        contactPt.y,
        sparkRadius,
      );
      sparkGrad.addColorStop(0, rgbaString(palette.shimmerCoreRgb, 0.42 * sparkAlpha));
      sparkGrad.addColorStop(0.5, rgbaString(palette.accentRgb, 0.18 * sparkAlpha));
      sparkGrad.addColorStop(1, rgbaString(palette.accentRgb, 0));
      ctx.fillStyle = sparkGrad as CanvasGradient;
      ctx.beginPath();
      ctx.arc(contactPt.x, contactPt.y, sparkRadius, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // 4. Subtle convergence kiss when both wavefronts meet at the antipodal edge
  if (bounds.spreadProgress >= 0.88) {
    const meetRamp = clamp01((bounds.spreadProgress - 0.88) / 0.12);
    const meetAlpha = meetRamp * bounds.intensity;
    if (meetAlpha > 0.01) {
      const oppositePt = evaluateRoundedRectPerimeter(
        metrics,
        entryDistance + metrics.perimeter / 2,
      );
      const meetRadius = Math.min(16, Math.max(8, 11 * safeScale));
      const meetGrad = ctx.createRadialGradient(
        oppositePt.x,
        oppositePt.y,
        0,
        oppositePt.x,
        oppositePt.y,
        meetRadius,
      );
      meetGrad.addColorStop(0, rgbaString(palette.shimmerCoreRgb, 0.42 * meetAlpha));
      meetGrad.addColorStop(0.55, rgbaString(palette.accentRgb, 0.18 * meetAlpha));
      meetGrad.addColorStop(1, rgbaString(palette.accentRgb, 0));
      ctx.fillStyle = meetGrad as CanvasGradient;
      ctx.beginPath();
      ctx.arc(oppositePt.x, oppositePt.y, meetRadius, 0, Math.PI * 2);
      ctx.fill();
    }
  }
}

/**
 * Render the complete fiber-optic pulse beam: faint guide track + tapered comet + perimeter spread.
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
    if (params.includePerimeterSpread !== false) {
      drawCardPerimeterSpread(
        ctx,
        params.cardRect,
        params.curve[3],
        params.frameState,
        palette,
        params.scale,
        params.borderRadius,
      );
    }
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
