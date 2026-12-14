import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  WEBKIT_GESTURE_DEDUP_WINDOW_MS,
  computeGestureZoomFactor,
  computeWheelZoomFactor,
  isWebKitGestureDedupActive,
} from '@shared/lib/wheel';
import {
  GRAPH_MAX_ZOOM,
  GRAPH_MIN_ZOOM,
  panGraphViewport,
  resolveGraphWheelPanDelta,
  zoomGraphViewportAt,
  type GraphViewportTransform,
} from '@features/artifacts/graph/model/artifactGraph';
import { WHEEL_DEFAULT_PAGE_SIZE_PX, WHEEL_LINE_HEIGHT_PX } from '../src/features/canvas/engine/Viewport';

describe('L1: Living Graph Wheel Pan, Cursor-Anchored Pinch Zoom & WebKit Gesture Math (Issue #281)', () => {
  it('pans graph viewport accurately and preserves identity on zero or non-finite deltas', () => {
    const start: GraphViewportTransform = { scale: 0.75, x: 40, y: -25 };

    expect(panGraphViewport(start, -60, 35)).toEqual({ scale: 0.75, x: -20, y: 10 });
    expect(panGraphViewport(start, 12.5, -8.25)).toEqual({ scale: 0.75, x: 52.5, y: -33.25 });

    // Zero / -0 / non-finite deltas return exact same object reference (0-work idle)
    expect(panGraphViewport(start, 0, 0)).toBe(start);
    expect(panGraphViewport(start, -0, -0)).toBe(start);
    expect(panGraphViewport(start, Number.NaN, Number.POSITIVE_INFINITY)).toBe(start);

    // Partial non-finite delta only applies the valid axis
    expect(panGraphViewport(start, Number.NaN, 15)).toEqual({ scale: 0.75, x: 40, y: -10 });
    expect(panGraphViewport(start, -40, Number.NEGATIVE_INFINITY)).toEqual({
      scale: 0.75,
      x: 0,
      y: -25,
    });
    expect(Object.is(panGraphViewport(start, -40, 0).x, 0)).toBe(true);

    // Invalid viewport state is returned untouched without throwing
    const invalidViewport: GraphViewportTransform = { scale: Number.NaN, x: 0, y: 0 };
    expect(panGraphViewport(invalidViewport, 10, 10)).toBe(invalidViewport);
  });

  it('zooms graph viewport around an arbitrary pointer anchor while keeping the world point stationary', () => {
    const start: GraphViewportTransform = { scale: 0.65, x: 34, y: 52 };
    const anchorX = 312;
    const anchorY = 186;

    const worldXBefore = (anchorX - start.x) / start.scale;
    const worldYBefore = (anchorY - start.y) / start.scale;

    // Step 1: zoom in
    const zoomedIn = zoomGraphViewportAt(start, 1.32, anchorX, anchorY);
    expect(zoomedIn.scale).toBeCloseTo(start.scale * 1.32, 8);
    expect((anchorX - zoomedIn.x) / zoomedIn.scale).toBeCloseTo(worldXBefore, 8);
    expect((anchorY - zoomedIn.y) / zoomedIn.scale).toBeCloseTo(worldYBefore, 8);

    // Step 2: zoom in again with wheel zoom factor
    const wheelFactor = computeWheelZoomFactor(-18);
    const zoomedMore = zoomGraphViewportAt(zoomedIn, wheelFactor, anchorX, anchorY);
    expect(zoomedMore.scale).toBeGreaterThan(zoomedIn.scale);
    expect((anchorX - zoomedMore.x) / zoomedMore.scale).toBeCloseTo(worldXBefore, 8);
    expect((anchorY - zoomedMore.y) / zoomedMore.scale).toBeCloseTo(worldYBefore, 8);

    // Step 3: zoom back out by exact reciprocal restores original viewport
    const restored = zoomGraphViewportAt(zoomedIn, 1 / 1.32, anchorX, anchorY);
    expect(restored.scale).toBeCloseTo(start.scale, 8);
    expect(restored.x).toBeCloseTo(start.x, 8);
    expect(restored.y).toBeCloseTo(start.y, 8);
  });

  it('clamps scale strictly within [GRAPH_MIN_ZOOM, GRAPH_MAX_ZOOM] and preserves anchor and identity at bounds', () => {
    const start: GraphViewportTransform = { scale: 0.4, x: 20, y: 10 };
    const anchorX = 240;
    const anchorY = 160;
    const worldXBefore = (anchorX - start.x) / start.scale;
    const worldYBefore = (anchorY - start.y) / start.scale;

    // Overshoot below GRAPH_MIN_ZOOM clamps cleanly and preserves anchor point
    const clampedMin = zoomGraphViewportAt(start, 0.2, anchorX, anchorY);
    expect(clampedMin.scale).toBe(GRAPH_MIN_ZOOM);
    expect((anchorX - clampedMin.x) / clampedMin.scale).toBeCloseTo(worldXBefore, 8);
    expect((anchorY - clampedMin.y) / clampedMin.scale).toBeCloseTo(worldYBefore, 8);

    // Further zoom out at min bound returns exact same reference
    expect(zoomGraphViewportAt(clampedMin, 0.7, anchorX, anchorY)).toBe(clampedMin);

    // Overshoot above GRAPH_MAX_ZOOM clamps cleanly and preserves anchor point
    const clampedMax = zoomGraphViewportAt(start, 10, anchorX, anchorY);
    expect(clampedMax.scale).toBe(GRAPH_MAX_ZOOM);
    expect((anchorX - clampedMax.x) / clampedMax.scale).toBeCloseTo(worldXBefore, 8);
    expect((anchorY - clampedMax.y) / clampedMax.scale).toBeCloseTo(worldYBefore, 8);

    // Further zoom in at max bound returns exact same reference
    expect(zoomGraphViewportAt(clampedMax, 1.4, anchorX, anchorY)).toBe(clampedMax);

    // Custom min/max bounds (and swapped bounds safety)
    const customClamped = zoomGraphViewportAt(
      { scale: 1, x: 0, y: 0 },
      2,
      100,
      100,
      1.5,
      0.5,
    );
    expect(customClamped.scale).toBe(1.5);
  });

  it('guards zoomGraphViewportAt against invalid factors, anchors, and corrupted viewport state', () => {
    const base: GraphViewportTransform = { scale: 1, x: 12, y: 24 };

    expect(zoomGraphViewportAt(base, 1, 100, 100)).toBe(base);
    expect(zoomGraphViewportAt(base, 0, 100, 100)).toBe(base);
    expect(zoomGraphViewportAt(base, -1.5, 100, 100)).toBe(base);
    expect(zoomGraphViewportAt(base, Number.NaN, 100, 100)).toBe(base);
    expect(zoomGraphViewportAt(base, Number.POSITIVE_INFINITY, 100, 100)).toBe(base);
    expect(zoomGraphViewportAt(base, 1.2, Number.NaN, 100)).toBe(base);
    expect(zoomGraphViewportAt(base, 1.2, 100, Number.POSITIVE_INFINITY)).toBe(base);

    const zeroScale: GraphViewportTransform = { scale: 0, x: 10, y: 20 };
    expect(zoomGraphViewportAt(zeroScale, 1.2, 100, 100)).toBe(zeroScale);
    const nanViewport: GraphViewportTransform = { scale: 1, x: Number.NaN, y: 20 };
    expect(zoomGraphViewportAt(nanViewport, 1.2, 100, 100)).toBe(nanViewport);
  });

  it('normalizes wheel pan deltas across deltaModes and maps Shift+wheel to horizontal pan', () => {
    expect(resolveGraphWheelPanDelta(18, -32, 0)).toEqual({ dx: 18, dy: -32 });
    expect(resolveGraphWheelPanDelta(2, -3, 1)).toEqual({
      dx: 2 * WHEEL_LINE_HEIGHT_PX,
      dy: -3 * WHEEL_LINE_HEIGHT_PX,
    });
    expect(resolveGraphWheelPanDelta(0, 1, 2, { pageSize: { width: 640, height: 400 } })).toEqual({
      dx: 0,
      dy: 400,
    });
    expect(resolveGraphWheelPanDelta(0, 1, 2)).toEqual({
      dx: 0,
      dy: WHEEL_DEFAULT_PAGE_SIZE_PX,
    });

    // Shift + vertical wheel maps to horizontal delta when deltaX === 0
    expect(resolveGraphWheelPanDelta(0, 90, 0, { shiftKey: true })).toEqual({ dx: 90, dy: 0 });
    // When OS already converted Shift + wheel into deltaX, preserve deltaX
    expect(resolveGraphWheelPanDelta(-75, 0, 0, { shiftKey: true })).toEqual({ dx: -75, dy: 0 });
  });

  it('enforces WebKit gesture deduplication window cleanly and computes incremental pinch ratios', () => {
    expect(WEBKIT_GESTURE_DEDUP_WINDOW_MS).toBe(1000);
    expect(isWebKitGestureDedupActive({ active: true, lastTs: 5000 }, 5400)).toBe(true);
    expect(isWebKitGestureDedupActive({ active: true, lastTs: 5000 }, 5999)).toBe(true);
    expect(isWebKitGestureDedupActive({ active: true, lastTs: 5000 }, 6000)).toBe(false);
    expect(isWebKitGestureDedupActive({ active: false, lastTs: 5000 }, 5100)).toBe(false);
    expect(isWebKitGestureDedupActive({ active: true, lastTs: 5000 }, 4900)).toBe(false);
    expect(isWebKitGestureDedupActive({ active: true, lastTs: Number.NaN }, 5100)).toBe(false);

    // Progressive WebKit pinch ratios
    const f1 = computeGestureZoomFactor(1.15, 1);
    const f2 = computeGestureZoomFactor(1.38, 1.15);
    expect(f1 * f2).toBeCloseTo(1.38, 6);
  });

  it('binds native non-passive wheel and WebKit gesture listeners with 0-FPS idle compliance and overscroll CSS guards', () => {
    const hookSrc = fs.readFileSync(
      path.join(process.cwd(), 'src/features/artifacts/graph/hooks/useGraphStageGestures.ts'),
      'utf8',
    );
    const graphCss = fs.readFileSync(
      path.join(process.cwd(), 'src/features/artifacts/graph/components/artifact-graph.css'),
      'utf8',
    );

    expect(hookSrc).toMatch(/addEventListener\(\s*'wheel'\s*,\s*\w+\s*,\s*\{\s*passive:\s*false\s*\}/);
    expect(hookSrc).toMatch(
      /addEventListener\(\s*'gesturestart'\s*,\s*\w+\s*,\s*\{\s*passive:\s*false\s*\}/,
    );
    expect(hookSrc).toMatch(
      /addEventListener\(\s*'gesturechange'\s*,\s*\w+\s*,\s*\{\s*passive:\s*false\s*\}/,
    );
    expect(hookSrc).toMatch(
      /addEventListener\(\s*'gestureend'\s*,\s*\w+\s*,\s*\{\s*passive:\s*false\s*\}/,
    );
    // Strict 0-FPS idle guardrail: no persistent requestAnimationFrame loop in gesture hook
    expect(hookSrc).not.toContain('requestAnimationFrame');

    const stageBlock = graphCss.match(/\.artifact-graph-stage-wrap\s*\{[^}]*\}/)?.[0] ?? '';
    expect(stageBlock).toMatch(/touch-action:\s*none/);
    expect(stageBlock).toMatch(/overscroll-behavior:\s*none/);

    const detailBodyBlock = graphCss.match(/\.artifact-graph-detail-body\s*\{[^}]*\}/)?.[0] ?? '';
    expect(detailBodyBlock).toMatch(/overscroll-behavior:\s*contain/);
  });
});
