import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  applyCanvasWheelToViewport,
  computeGestureZoomFactor,
  computeWheelZoomFactor,
  GESTURE_MAX_STEP_RATIO,
  GESTURE_MIN_STEP_RATIO,
  MAX_SCALE,
  MIN_SCALE,
  normalizeWheelDelta,
  panViewport,
  WHEEL_DEFAULT_PAGE_SIZE_PX,
  WHEEL_LINE_HEIGHT_PX,
  WHEEL_ZOOM_MAX_ABS_DELTA,
  WHEEL_ZOOM_SENSITIVITY,
  zoomViewportAt,
  type ViewportState,
} from '../src/features/canvas/engine/Viewport';

describe('L1: macOS Trackpad Two-Finger Pan, Smooth Pinch Zoom & WebKit Gesture Math (Issue #142)', () => {
  it('normalizes wheel deltas across pixel, line, and page deltaMode units and sanitizes non-finite / -0 values', () => {
    expect(normalizeWheelDelta(18.5, -24, 0)).toEqual({ dx: 18.5, dy: -24 });
    expect(normalizeWheelDelta(-0, -0, 0)).toEqual({ dx: 0, dy: 0 });
    expect(Object.is(normalizeWheelDelta(-0, 0, 0).dx, 0)).toBe(true);
    expect(normalizeWheelDelta(Number.NaN, Number.POSITIVE_INFINITY, 0)).toEqual({ dx: 0, dy: 0 });

    // DOM_DELTA_LINE (1)
    expect(normalizeWheelDelta(2, -3, 1)).toEqual({
      dx: 2 * WHEEL_LINE_HEIGHT_PX,
      dy: -3 * WHEEL_LINE_HEIGHT_PX,
    });

    // DOM_DELTA_PAGE (2) with explicit page size and fallback page size
    expect(normalizeWheelDelta(0.5, -1, 2, { width: 1200, height: 900 })).toEqual({
      dx: 600,
      dy: -900,
    });
    expect(normalizeWheelDelta(1, -0.5, 2)).toEqual({
      dx: WHEEL_DEFAULT_PAGE_SIZE_PX,
      dy: -0.5 * WHEEL_DEFAULT_PAGE_SIZE_PX,
    });
  });

  it('computes smooth magnitude-sensitive exponential zoom factors, never shrinks on deltaY=0, and clamps spikes', () => {
    // Zero or non-finite deltaY -> exact identity (never shrinks!)
    expect(computeWheelZoomFactor(0)).toBe(1);
    expect(computeWheelZoomFactor(-0)).toBe(1);
    expect(computeWheelZoomFactor(Number.NaN)).toBe(1);

    // Smooth continuous scaling by deltaY magnitude
    const tinyIn = computeWheelZoomFactor(-2);
    const mediumIn = computeWheelZoomFactor(-10);
    const strongIn = computeWheelZoomFactor(-24);
    expect(tinyIn).toBeGreaterThan(1);
    expect(tinyIn).toBeLessThan(1.03);
    expect(mediumIn).toBeGreaterThan(tinyIn);
    expect(strongIn).toBeGreaterThan(mediumIn);

    // Exact mathematical reversibility: zoom in then out by same magnitude yields 1
    expect(computeWheelZoomFactor(-12) * computeWheelZoomFactor(12)).toBeCloseTo(1, 10);

    // Clamping prevents huge mouse wheel / trackpad spikes from jumping excessively
    const clampedIn = computeWheelZoomFactor(-500);
    const clampedOut = computeWheelZoomFactor(500);
    expect(clampedIn).toBeCloseTo(Math.exp(WHEEL_ZOOM_MAX_ABS_DELTA * WHEEL_ZOOM_SENSITIVITY), 10);
    expect(clampedOut).toBeCloseTo(Math.exp(-WHEEL_ZOOM_MAX_ABS_DELTA * WHEEL_ZOOM_SENSITIVITY), 10);
    expect(computeWheelZoomFactor(-120)).toBeCloseTo(clampedIn, 10);
  });

  it('computes incremental WebKit gesturechange zoom factors cleanly and clamps invalid/extreme ratios', () => {
    // Normal progressive pinch gesture: 1.0 -> 1.15 -> 1.38
    const step1 = computeGestureZoomFactor(1.15, 1);
    const step2 = computeGestureZoomFactor(1.38, 1.15);
    expect(step1).toBeCloseTo(1.15, 6);
    expect(step2).toBeCloseTo(1.38 / 1.15, 6);
    expect(step1 * step2).toBeCloseTo(1.38, 6);

    // Pinch-in (zoom out)
    expect(computeGestureZoomFactor(0.82, 1)).toBeCloseTo(0.82, 6);

    // Near-identity noise & invalid inputs -> 1
    expect(computeGestureZoomFactor(1.00001, 1)).toBe(1);
    expect(computeGestureZoomFactor(0, 1)).toBe(1);
    expect(computeGestureZoomFactor(-0.5, 1)).toBe(1);
    expect(computeGestureZoomFactor(Number.NaN, 1)).toBe(1);

    // Extreme single-frame jumps are clamped
    expect(computeGestureZoomFactor(5, 1)).toBe(GESTURE_MAX_STEP_RATIO);
    expect(computeGestureZoomFactor(0.1, 1)).toBe(GESTURE_MIN_STEP_RATIO);
  });

  it('maps plain two-finger wheel to 2D viewport pan without touching scale, including pure horizontal deltaY=0', () => {
    const start: ViewportState = { offsetX: 120, offsetY: -40, scale: 1.25 };

    // Pure horizontal swipe (deltaY === 0): pans horizontally, never shrinks!
    const afterHorizontal = applyCanvasWheelToViewport(start, {
      deltaX: 64,
      deltaY: 0,
      cursorX: 500,
      cursorY: 300,
    });
    expect(afterHorizontal).toEqual({ offsetX: 56, offsetY: -40, scale: 1.25 });

    // Pure vertical swipe
    const afterVertical = applyCanvasWheelToViewport(afterHorizontal, {
      deltaX: 0,
      deltaY: -80,
      cursorX: 500,
      cursorY: 300,
    });
    expect(afterVertical).toEqual({ offsetX: 56, offsetY: 40, scale: 1.25 });

    // Diagonal 2D trackpad pan
    const afterDiagonal = applyCanvasWheelToViewport(afterVertical, {
      deltaX: -30,
      deltaY: 45,
      cursorX: 500,
      cursorY: 300,
    });
    expect(afterDiagonal).toEqual({ offsetX: 86, offsetY: -5, scale: 1.25 });

    // Zero delta returns exact same object reference (zero wasted re-renders)
    const afterZero = applyCanvasWheelToViewport(afterDiagonal, {
      deltaX: 0,
      deltaY: 0,
      cursorX: 500,
      cursorY: 300,
    });
    expect(afterZero).toBe(afterDiagonal);
  });

  it('maps ctrlKey / metaKey wheel to smooth cursor-anchored zoom and ignores deltaY=0', () => {
    const start: ViewportState = { offsetX: 80, offsetY: 40, scale: 1 };
    const cursorX = 640;
    const cursorY = 360;

    // World point under cursor before zoom
    const worldXBefore = (cursorX - start.offsetX) / start.scale;
    const worldYBefore = (cursorY - start.offsetY) / start.scale;

    // Trackpad pinch-out (ctrlKey: true, negative deltaY)
    const afterCtrlZoom = applyCanvasWheelToViewport(start, {
      deltaX: 0,
      deltaY: -12,
      ctrlKey: true,
      cursorX,
      cursorY,
    });
    expect(afterCtrlZoom.scale).toBeCloseTo(computeWheelZoomFactor(-12), 6);
    expect(afterCtrlZoom.scale).toBeGreaterThan(1);

    // Cursor anchor invariant: same world point remains under (cursorX, cursorY)
    expect((cursorX - afterCtrlZoom.offsetX) / afterCtrlZoom.scale).toBeCloseTo(worldXBefore, 6);
    expect((cursorY - afterCtrlZoom.offsetY) / afterCtrlZoom.scale).toBeCloseTo(worldYBefore, 6);

    // Cmd + wheel (metaKey: true, positive deltaY) zooms back out smoothly
    const afterMetaZoomOut = applyCanvasWheelToViewport(afterCtrlZoom, {
      deltaX: 0,
      deltaY: 12,
      metaKey: true,
      cursorX,
      cursorY,
    });
    expect(afterMetaZoomOut.scale).toBeCloseTo(1, 6);
    expect(afterMetaZoomOut.offsetX).toBeCloseTo(start.offsetX, 5);
    expect(afterMetaZoomOut.offsetY).toBeCloseTo(start.offsetY, 5);

    // Horizontal swipe while holding Ctrl/Cmd (deltaY === 0) must not shrink
    const afterCtrlHorizontal = applyCanvasWheelToViewport(start, {
      deltaX: 50,
      deltaY: 0,
      ctrlKey: true,
      cursorX,
      cursorY,
    });
    expect(afterCtrlHorizontal).toBe(start);
  });

  it('preserves viewport identity on no-op pan and at MIN_SCALE/MAX_SCALE bounds (0-work idle)', () => {
    const base: ViewportState = { offsetX: 10, offsetY: 20, scale: 1 };
    expect(panViewport(base, 0, 0)).toBe(base);
    expect(zoomViewportAt(base, 1, 100, 100)).toBe(base);

    const atMin: ViewportState = { offsetX: 0, offsetY: 0, scale: MIN_SCALE };
    expect(zoomViewportAt(atMin, 0.8, 300, 200)).toBe(atMin);

    const atMax: ViewportState = { offsetX: 0, offsetY: 0, scale: MAX_SCALE };
    expect(zoomViewportAt(atMax, 1.2, 300, 200)).toBe(atMax);
  });

  it('registers native non-passive wheel & WebKit gesture listeners without JSX onWheel duplication and blocks overscroll in CSS', () => {
    const gesturesSrc = fs.readFileSync(
      path.join(process.cwd(), 'src/features/canvas/gestures/panZoom.ts'),
      'utf8',
    );
    const hybridCanvasSrc = fs.readFileSync(
      path.join(process.cwd(), 'src/features/canvas/components/HybridCanvas.tsx'),
      'utf8',
    );
    const canvasCss = fs.readFileSync(
      path.join(process.cwd(), 'src/features/canvas/components/canvas.css'),
      'utf8',
    );

    expect(gesturesSrc).toMatch(
      /addEventListener\(\s*'wheel'\s*,\s*\w+\s*,\s*\{\s*passive:\s*false,\s*capture:\s*true\s*\}/,
    );
    expect(gesturesSrc).toMatch(/addEventListener\(\s*'gesturestart'\s*,\s*\w+\s*,\s*\{\s*passive:\s*false\s*\}/);
    expect(gesturesSrc).toMatch(/addEventListener\(\s*'gesturechange'\s*,\s*\w+\s*,\s*\{\s*passive:\s*false\s*\}/);
    expect(gesturesSrc).toMatch(/addEventListener\(\s*'gestureend'\s*,\s*\w+\s*,\s*\{\s*passive:\s*false\s*\}/);

    expect(hybridCanvasSrc).not.toContain('onWheel={gestures.handleWheel}');

    const rootBlock = canvasCss.match(/\.hybrid-canvas-root\s*\{[^}]*\}/)?.[0] ?? '';
    expect(rootBlock).toMatch(/overscroll-behavior:\s*none/);
    expect(rootBlock).toMatch(/touch-action:\s*none/);
  });
});
