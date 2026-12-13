import { describe, expect, it } from 'vitest';
import {
  computeArrivalGlowIntensity,
  computePerimeterSpreadBounds,
  computePulseCurvePoints,
  computePulseFrameState,
  computePulseScreenEndpoints,
  computeRoundedRectMetrics,
  DEFAULT_CARD_CORNER_RADIUS_PX,
  drawCardPerimeterSpread,
  drawFiberOpticPulseBeam,
  easeOutCubic,
  enqueueActivePulse,
  evaluateCubicBezier,
  evaluateRoundedRectPerimeter,
  MAX_CONCURRENT_PULSES,
  normalizePerimeterDistance,
  projectPointToRoundedRectPerimeter,
  PULSE_ARRIVAL_DURATION_MS,
  PULSE_COMET_SPAN,
  PULSE_TOTAL_DURATION_MS,
  PULSE_TRAVEL_DURATION_MS,
  resolvePulsePalette,
  sampleCubicBezierSegment,
  sampleRoundedRectPerimeterArc,
  type PulseCanvas2DContext,
  type PulseGradientLike,
} from '../src/features/canvas/effects/pulseBeam';
import { WIDGET_FRAME_BORDER_PX } from '../src/features/canvas/engine/cardGeometry';
import { THEMES, THEME_LIST } from '@shared/theme/tokens';

interface RecordedStroke {
  strokeStyle: string | CanvasGradient | CanvasPattern;
  lineWidth: number;
  ops: Array<{ op: string; args: number[] }>;
}

interface RecordedFill {
  fillStyle: string | CanvasGradient | CanvasPattern;
  arcs: Array<{ x: number; y: number; r: number }>;
}

function createMockCanvasContext(): {
  ctx: PulseCanvas2DContext;
  strokes: RecordedStroke[];
  fills: RecordedFill[];
  bezierCalls: number[][];
} {
  let currentOps: Array<{ op: string; args: number[] }> = [];
  let currentArcs: Array<{ x: number; y: number; r: number }> = [];
  const strokes: RecordedStroke[] = [];
  const fills: RecordedFill[] = [];
  const bezierCalls: number[][] = [];

  const makeGradient = (): PulseGradientLike => ({
    addColorStop: () => {},
  });

  const ctx: PulseCanvas2DContext = {
    strokeStyle: '',
    fillStyle: '',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    globalAlpha: 1,
    save: () => {},
    restore: () => {},
    beginPath: () => {
      currentOps = [];
      currentArcs = [];
    },
    closePath: () => {},
    moveTo: (x, y) => {
      currentOps.push({ op: 'moveTo', args: [x, y] });
    },
    lineTo: (x, y) => {
      currentOps.push({ op: 'lineTo', args: [x, y] });
    },
    bezierCurveTo: (cp1x, cp1y, cp2x, cp2y, x, y) => {
      bezierCalls.push([cp1x, cp1y, cp2x, cp2y, x, y]);
      currentOps.push({ op: 'bezierCurveTo', args: [cp1x, cp1y, cp2x, cp2y, x, y] });
    },
    arc: (x, y, radius) => {
      currentArcs.push({ x, y, r: radius });
    },
    stroke: () => {
      strokes.push({
        strokeStyle: ctx.strokeStyle,
        lineWidth: ctx.lineWidth,
        ops: [...currentOps],
      });
    },
    fill: () => {
      fills.push({
        fillStyle: ctx.fillStyle,
        arcs: [...currentArcs],
      });
    },
    clearRect: () => {},
    setTransform: () => {},
    createLinearGradient: makeGradient,
    createRadialGradient: makeGradient,
  };

  return { ctx, strokes, fills, bezierCalls };
}

describe('L1: Cubic Bezier Fiber-Optic Pulse Math & Rendering Primitive', () => {
  it('evaluateCubicBezier returns exact endpoints at t=0 and t=1 and clamps out-of-range inputs', () => {
    const p0 = { x: 640, y: 34 };
    const p1 = { x: 640, y: 200 };
    const p2 = { x: 200, y: 200 };
    const p3 = { x: 200, y: 366 };

    expect(evaluateCubicBezier(p0, p1, p2, p3, 0)).toEqual(p0);
    expect(evaluateCubicBezier(p0, p1, p2, p3, 1)).toEqual(p3);
    expect(evaluateCubicBezier(p0, p1, p2, p3, -0.5)).toEqual(p0);
    expect(evaluateCubicBezier(p0, p1, p2, p3, 1.5)).toEqual(p3);
  });

  it('evaluateCubicBezier deviates from the linear chord on S-curves (fixing the straight-line dot bug)', () => {
    // Symmetric HUD-to-card S-curve: chord crosses inflection at t=0.5, while t=0.25 and t=0.75 bow away
    const symP0 = { x: 640, y: 34 };
    const symP1 = { x: 640, y: 217 };
    const symP2 = { x: 200, y: 217 };
    const symP3 = { x: 200, y: 400 };

    const q1 = evaluateCubicBezier(symP0, symP1, symP2, symP3, 0.25);
    const chordQ1 = {
      x: symP0.x + (symP3.x - symP0.x) * 0.25,
      y: symP0.y + (symP3.y - symP0.y) * 0.25,
    };
    const distQ1 = Math.hypot(q1.x - chordQ1.x, q1.y - chordQ1.y);
    expect(distQ1).toBeGreaterThan(35);

    const q3 = evaluateCubicBezier(symP0, symP1, symP2, symP3, 0.75);
    const chordQ3 = {
      x: symP0.x + (symP3.x - symP0.x) * 0.75,
      y: symP0.y + (symP3.y - symP0.y) * 0.75,
    };
    expect(Math.hypot(q3.x - chordQ3.x, q3.y - chordQ3.y)).toBeGreaterThan(35);

    // Asymmetric S-curve: even the t=0.5 midpoint deviates strongly from the linear chord midpoint
    const asymP0 = { x: 0, y: 0 };
    const asymP1 = { x: 0, y: 220 };
    const asymP2 = { x: 120, y: 0 };
    const asymP3 = { x: 300, y: 120 };
    const midBezier = evaluateCubicBezier(asymP0, asymP1, asymP2, asymP3, 0.5);
    const midChord = { x: (asymP0.x + asymP3.x) / 2, y: (asymP0.y + asymP3.y) / 2 };
    expect(Math.hypot(midBezier.x - midChord.x, midBezier.y - midChord.y)).toBeGreaterThan(50);
  });

  it('sampleCubicBezierSegment preserves exact bounds, step count, and monotonicity on monotonic S-curves', () => {
    // Left-to-right descending S-curve
    const p0 = { x: 100, y: 40 };
    const p1 = { x: 100, y: 200 };
    const p2 = { x: 420, y: 200 };
    const p3 = { x: 420, y: 360 };

    const seg = sampleCubicBezierSegment(p0, p1, p2, p3, 0.2, 0.4, 16);
    expect(seg).toHaveLength(17);
    expect(seg[0]).toEqual(evaluateCubicBezier(p0, p1, p2, p3, 0.2));
    expect(seg[16]).toEqual(evaluateCubicBezier(p0, p1, p2, p3, 0.4));

    for (let i = 0; i < seg.length; i += 1) {
      expect(seg[i].x).toBeGreaterThanOrEqual(p0.x);
      expect(seg[i].x).toBeLessThanOrEqual(p3.x);
      expect(seg[i].y).toBeGreaterThanOrEqual(p0.y);
      expect(seg[i].y).toBeLessThanOrEqual(p3.y);
      if (i > 0) {
        expect(seg[i].x).toBeGreaterThanOrEqual(seg[i - 1].x);
        expect(seg[i].y).toBeGreaterThanOrEqual(seg[i - 1].y);
      }
    }

    // Right-to-left descending S-curve (monotonic decreasing x, monotonic increasing y)
    const revP0 = { x: 640, y: 34 };
    const revP1 = { x: 640, y: 217 };
    const revP2 = { x: 200, y: 217 };
    const revP3 = { x: 200, y: 400 };
    const revSeg = sampleCubicBezierSegment(revP0, revP1, revP2, revP3, 0.15, 0.85, 20);
    expect(revSeg).toHaveLength(21);
    for (let i = 1; i < revSeg.length; i += 1) {
      expect(revSeg[i].x).toBeLessThanOrEqual(revSeg[i - 1].x);
      expect(revSeg[i].y).toBeGreaterThanOrEqual(revSeg[i - 1].y);
    }

    // Degenerate/inverted range & clamping edge cases
    expect(sampleCubicBezierSegment(p0, p1, p2, p3, 0.5, 0.5, 10)).toEqual([
      evaluateCubicBezier(p0, p1, p2, p3, 0.5),
    ]);
    expect(sampleCubicBezierSegment(p0, p1, p2, p3, 0.7, 0.2, 10)).toEqual([
      evaluateCubicBezier(p0, p1, p2, p3, 0.7),
    ]);
    const clampedSeg = sampleCubicBezierSegment(p0, p1, p2, p3, -1, 2, 0);
    expect(clampedSeg).toEqual([p0, p3]);
  });

  it('transitions cleanly through easeOutCubic travel, ~300ms arrival glow, and 0 FPS completion', () => {
    expect(easeOutCubic(0)).toBe(0);
    expect(easeOutCubic(0.5)).toBeCloseTo(0.875, 6);
    expect(easeOutCubic(1)).toBe(1);

    const startFrame = computePulseFrameState(0);
    expect(startFrame.active).toBe(true);
    expect(startFrame.phase).toBe('travel');
    expect(startFrame.headT).toBe(0);
    expect(startFrame.isArriving).toBe(false);

    const midTravel = computePulseFrameState(PULSE_TRAVEL_DURATION_MS * 0.5);
    expect(midTravel.phase).toBe('travel');
    expect(midTravel.headT).toBeCloseTo(0.875, 5);
    expect(midTravel.headT - midTravel.tailT).toBeCloseTo(PULSE_COMET_SPAN, 5);
    expect(midTravel.arrivalGlowIntensity).toBe(0);

    const peakArrival = computePulseFrameState(
      PULSE_TRAVEL_DURATION_MS + PULSE_ARRIVAL_DURATION_MS * 0.18,
    );
    expect(peakArrival.active).toBe(true);
    expect(peakArrival.phase).toBe('arrival');
    expect(peakArrival.isArriving).toBe(true);
    expect(peakArrival.arrivalGlowIntensity).toBeCloseTo(1, 4);

    const doneFrame = computePulseFrameState(PULSE_TOTAL_DURATION_MS);
    expect(doneFrame.active).toBe(false);
    expect(doneFrame.phase).toBe('done');
    expect(doneFrame.guideOpacity).toBe(0);
    expect(doneFrame.cometOpacity).toBe(0);
    expect(doneFrame.arrivalGlowIntensity).toBe(0);
    expect(doneFrame.isArriving).toBe(false);

    expect(computeArrivalGlowIntensity(0)).toBe(0);
    expect(computeArrivalGlowIntensity(1)).toBe(0);
    expect(computePulseFrameState(-5).active).toBe(false);
  });

  it('aligns endpoints with outer card top-border center under pan/zoom and coalesces/caps active pulses', () => {
    const layout = { x: 100, y: 120, w: 320, h: 200 };
    const viewport = { offsetX: 40, offsetY: -20, scale: 1.5 };
    const { start, end, cardRect } = computePulseScreenEndpoints(layout, viewport, 1280);

    expect(start).toEqual({ x: 640, y: 34 });
    expect(cardRect.left).toBe(40 + 100 * 1.5);
    expect(cardRect.top).toBe(-20 + 120 * 1.5);
    expect(cardRect.width).toBe((320 + WIDGET_FRAME_BORDER_PX) * 1.5);
    expect(end.x).toBeCloseTo(cardRect.left + cardRect.width / 2, 6);
    expect(end.y).toBeCloseTo(cardRect.top, 6);

    const curve = computePulseCurvePoints(start, end);
    expect(curve[0]).toEqual(start);
    expect(curve[3]).toEqual(end);

    // Coalescing within 90ms replaces previous trigger for same widget
    let q = enqueueActivePulse([], { widgetId: 'w1', color: '#7c8cf8', startedAt: 100 });
    q = enqueueActivePulse(q, { widgetId: 'w1', color: '#7c8cf8', startedAt: 140 });
    expect(q).toHaveLength(1);
    expect(q[0].startedAt).toBe(140);

    // Enforces MAX_CONCURRENT_PULSES cap
    for (let i = 0; i < MAX_CONCURRENT_PULSES + 5; i += 1) {
      q = enqueueActivePulse(q, {
        widgetId: `other-${i}`,
        color: '#7c8cf8',
        startedAt: 200 + i * 10,
      });
    }
    expect(q).toHaveLength(MAX_CONCURRENT_PULSES);
  });

  it('harmonizes pulse palette across all 4 themes and renders comet strictly at evaluated Bezier coordinates', () => {
    for (const theme of THEME_LIST) {
      const palette = resolvePulsePalette(theme.colors.accent, theme.mode);
      expect(palette.guideAlpha).toBeGreaterThanOrEqual(0.1);
      expect(palette.guideAlpha).toBeLessThanOrEqual(0.15);
    }

    const curve = computePulseCurvePoints({ x: 640, y: 34 }, { x: 200, y: 400 });
    const frameState = computePulseFrameState(120);
    const expectedHead = evaluateCubicBezier(
      curve[0],
      curve[1],
      curve[2],
      curve[3],
      frameState.headT,
    );
    const linearChordHead = {
      x: curve[0].x + (curve[3].x - curve[0].x) * frameState.headT,
      y: curve[0].y + (curve[3].y - curve[0].y) * frameState.headT,
    };
    expect(Math.hypot(expectedHead.x - linearChordHead.x, expectedHead.y - linearChordHead.y)).toBeGreaterThan(20);

    const { ctx, strokes, fills, bezierCalls } = createMockCanvasContext();
    drawFiberOpticPulseBeam(ctx, {
      curve,
      frameState,
      cardRect: { left: 40, top: 400, width: 320, height: 232 },
      scale: 1,
      accentColor: THEMES.obsidian.colors.accent,
      mode: 'dark',
    });

    // Faint 1px guide track was drawn along exact Bezier control points
    expect(bezierCalls).toHaveLength(1);
    expect(strokes[0].lineWidth).toBe(1);
    expect(String(strokes[0].strokeStyle)).toContain('rgba(124, 140, 248,');

    // Comet head bloom and optical tip are centered on the evaluated Bezier head, NOT the chord
    const headTipArc = fills.flatMap((f) => f.arcs).find((a) => Math.abs(a.r - 1.6) < 0.01);
    expect(headTipArc).toBeDefined();
    expect(headTipArc!.x).toBeCloseTo(expectedHead.x, 4);
    expect(headTipArc!.y).toBeCloseTo(expectedHead.y, 4);

    // Arrival phase draws dual-layer bi-directional perimeter spread without shadowBlur
    const arrivalMock = createMockCanvasContext();
    const arrivalFrame = computePulseFrameState(PULSE_TRAVEL_DURATION_MS + 70);
    drawFiberOpticPulseBeam(arrivalMock.ctx, {
      curve,
      frameState: arrivalFrame,
      cardRect: { left: 40, top: 400, width: 320, height: 232 },
      scale: 1,
      borderRadius: 13,
      accentColor: THEMES.paper.colors.accent,
      mode: 'light',
    });
    const coreStrokes = arrivalMock.strokes.filter((s) => Math.abs(s.lineWidth - 1.85) < 0.01);
    const haloStrokes = arrivalMock.strokes.filter((s) => Math.abs(s.lineWidth - 3.8) < 0.01);
    expect(coreStrokes.length).toBeGreaterThan(0);
    expect(haloStrokes.length).toBeGreaterThan(0);
    expect('shadowBlur' in arrivalMock.ctx).toBe(false);
    // Entry point on top border sits near cardRect.top - 1.0 outset
    expect(coreStrokes[0].ops[0].args[1]).toBeCloseTo(399, 2);

    // Inactive frame emits zero canvas commands
    const idleMock = createMockCanvasContext();
    drawFiberOpticPulseBeam(idleMock.ctx, {
      curve,
      frameState: computePulseFrameState(PULSE_TOTAL_DURATION_MS + 50),
      cardRect: { left: 40, top: 400, width: 320, height: 232 },
      scale: 1,
      accentColor: THEMES.amber.colors.accent,
      mode: 'dark',
    });
    expect(idleMock.strokes).toHaveLength(0);
    expect(idleMock.fills).toHaveLength(0);
  });

  it('parameterizes rounded-rectangle perimeters accurately across all edges, corners, and wrap-around boundaries', () => {
    const rect = { left: 100, top: 200, width: 320, height: 220 };
    const radius = DEFAULT_CARD_CORNER_RADIUS_PX;
    const metrics = computeRoundedRectMetrics(rect, radius);

    expect(metrics.radius).toBe(radius);
    expect(metrics.straightW).toBe(320 - 2 * radius);
    expect(metrics.straightH).toBe(220 - 2 * radius);
    expect(metrics.cornerArc).toBeCloseTo((Math.PI / 2) * radius, 6);
    expect(metrics.perimeter).toBeCloseTo(2 * (320 - 26) + 2 * (220 - 26) + 2 * Math.PI * 13, 6);

    // Exact wrap-around and cardinal perimeter anchor coordinates
    expect(normalizePerimeterDistance(-10, metrics.perimeter)).toBeCloseTo(
      metrics.perimeter - 10,
      6,
    );
    expect(normalizePerimeterDistance(metrics.perimeter, metrics.perimeter)).toBe(0);

    expect(evaluateRoundedRectPerimeter(metrics, 0)).toEqual({ x: 113, y: 200 });
    const rightMidS = metrics.straightW + metrics.cornerArc + metrics.straightH / 2;
    expect(evaluateRoundedRectPerimeter(metrics, rightMidS).x).toBeCloseTo(420, 4);
    expect(evaluateRoundedRectPerimeter(metrics, rightMidS).y).toBeCloseTo(310, 4);

    const bottomMidS =
      metrics.straightW + metrics.cornerArc * 2 + metrics.straightH + metrics.straightW / 2;
    expect(evaluateRoundedRectPerimeter(metrics, bottomMidS).x).toBeCloseTo(260, 4);
    expect(evaluateRoundedRectPerimeter(metrics, bottomMidS).y).toBeCloseTo(420, 4);

    const leftMidS =
      metrics.straightW * 2 + metrics.cornerArc * 3 + metrics.straightH + metrics.straightH / 2;
    expect(evaluateRoundedRectPerimeter(metrics, leftMidS).x).toBeCloseTo(100, 4);
    expect(evaluateRoundedRectPerimeter(metrics, leftMidS).y).toBeCloseTo(310, 4);

    // Contact point projection across all 4 straight edges and all 4 rounded corners
    const testContacts = [
      { x: 260, y: 200 }, // top center
      { x: 420, y: 310 }, // right center
      { x: 260, y: 420 }, // bottom center
      { x: 100, y: 310 }, // left center
      { x: 100, y: 200 }, // outer sharp TL -> projects onto exact 45deg TL rounded arc
      { x: 420, y: 200 }, // outer sharp TR -> projects onto exact 45deg TR rounded arc
      { x: 420, y: 420 }, // outer sharp BR -> projects onto exact 45deg BR rounded arc
      { x: 100, y: 420 }, // outer sharp BL -> projects onto exact 45deg BL rounded arc
    ];
    for (const contact of testContacts) {
      const s = projectPointToRoundedRectPerimeter(metrics, contact);
      const projected = evaluateRoundedRectPerimeter(metrics, s);
      // Projected point lies strictly on the rounded-rect boundary (never outside rounded corners)
      expect(projected.x).toBeGreaterThanOrEqual(rect.left - 1e-4);
      expect(projected.x).toBeLessThanOrEqual(rect.left + rect.width + 1e-4);
      expect(projected.y).toBeGreaterThanOrEqual(rect.top - 1e-4);
      expect(projected.y).toBeLessThanOrEqual(rect.top + rect.height + 1e-4);
    }

    // Diagonal outer corner projection places point at exact corner radius distance from corner center
    const tlProjected = evaluateRoundedRectPerimeter(
      metrics,
      projectPointToRoundedRectPerimeter(metrics, { x: 100, y: 200 }),
    );
    expect(Math.hypot(tlProjected.x - 113, tlProjected.y - 213)).toBeCloseTo(13, 4);

    // Clamps oversized radius down to half of shortest edge (pill/circle limit)
    const pill = computeRoundedRectMetrics({ left: 0, top: 0, width: 40, height: 20 }, 50);
    expect(pill.radius).toBe(10);
    expect(pill.straightH).toBe(0);
    expect(pill.straightW).toBe(20);
  });

  it('samples symmetric CW/CCW rounded-rect spread arcs crossing s=0 and converges at opposite edge', () => {
    const rect = { left: 40, top: 100, width: 300, height: 200 };
    const metrics = computeRoundedRectMetrics(rect, 13);
    const topMidS = metrics.straightW / 2;

    // Symmetric CW and CCW arcs starting from top center produce mirrored x coordinates
    const cwPts = sampleRoundedRectPerimeterArc(metrics, topMidS, 0, metrics.perimeter * 0.4, 1);
    const ccwPts = sampleRoundedRectPerimeterArc(metrics, topMidS, 0, metrics.perimeter * 0.4, -1);
    expect(cwPts.length).toBeGreaterThan(6);
    expect(ccwPts.length).toBe(cwPts.length);
    for (let i = 0; i < cwPts.length; i += 1) {
      const mirrorX = rect.left + rect.width - (cwPts[i].x - rect.left);
      expect(ccwPts[i].x).toBeCloseTo(mirrorX, 4);
      expect(ccwPts[i].y).toBeCloseTo(cwPts[i].y, 4);
    }

    // Wrap-around across s = 0 in CCW direction preserves exact corner radius along TL corner
    const nearStartEntry = 8;
    const crossZeroCcw = sampleRoundedRectPerimeterArc(metrics, nearStartEntry, 0, 50, -1, 8);
    expect(crossZeroCcw[0]).toEqual(evaluateRoundedRectPerimeter(metrics, nearStartEntry));
    const endPoint = crossZeroCcw[crossZeroCcw.length - 1];
    const expectedEnd = evaluateRoundedRectPerimeter(metrics, nearStartEntry - 50);
    expect(endPoint.x).toBeCloseTo(expectedEnd.x, 4);
    expect(endPoint.y).toBeCloseTo(expectedEnd.y, 4);

    // Timing & spread progression: duration within 320-420ms, easeOutCubic wavefront meets at P/2
    expect(PULSE_ARRIVAL_DURATION_MS).toBeGreaterThanOrEqual(320);
    expect(PULSE_ARRIVAL_DURATION_MS).toBeLessThanOrEqual(420);

    const earlyBounds = computePerimeterSpreadBounds(0.15, metrics.perimeter);
    const midBounds = computePerimeterSpreadBounds(0.5, metrics.perimeter);
    const lateBounds = computePerimeterSpreadBounds(0.95, metrics.perimeter);
    const doneBounds = computePerimeterSpreadBounds(1, metrics.perimeter);

    expect(earlyBounds.active).toBe(true);
    expect(midBounds.headDist).toBeCloseTo((metrics.perimeter / 2) * easeOutCubic(0.5), 4);
    expect(midBounds.headDist).toBeGreaterThan(earlyBounds.headDist);
    expect(lateBounds.headDist).toBeGreaterThan(midBounds.headDist);
    expect(lateBounds.headDist).toBeLessThanOrEqual(metrics.perimeter / 2);
    expect(lateBounds.intensity).toBeLessThan(midBounds.intensity);
    expect(doneBounds.active).toBe(false);
    expect(doneBounds.intensity).toBe(0);

    // Draw full spread near convergence -> strokes reach opposite bottom edge across all 4 themes
    for (const theme of THEME_LIST) {
      const mock = createMockCanvasContext();
      const nearEndState = computePulseFrameState(
        PULSE_TRAVEL_DURATION_MS + PULSE_ARRIVAL_DURATION_MS * 0.84,
      );
      drawCardPerimeterSpread(
        mock.ctx,
        rect,
        { x: rect.left + rect.width / 2, y: rect.top },
        nearEndState,
        resolvePulsePalette(theme.colors.accent, theme.mode),
        1.25,
        theme.radii.md * 1.25,
      );
      const allY = mock.strokes.flatMap((s) => s.ops.map((op) => op.args[1]));
      expect(Math.max(...allY)).toBeCloseTo(rect.top + rect.height + 1.0, 1);
      expect(mock.strokes.every((s) => s.lineWidth >= 1.5 && s.lineWidth <= 4)).toBe(true);
    }
  });
});
