import { describe, expect, it } from 'vitest';
import {
  clampGraphScrollViewport,
  computeGraphFitTransform,
  computeGraphLayout,
  computeGraphReadableScrollTransform,
  findLatestGraphFocusNode,
  GRAPH_READABLE_MIN_SCALE,
  projectGraphAtStep,
  shouldDefaultToReadableGraphMode,
} from '@features/artifacts/graph/model/artifactGraph';
import {
  computeSketchDisplayLayout,
  computeSketchPngExportSize,
  MAX_SKETCH_COORD,
  MAX_SKETCH_HEIGHT,
  MAX_SKETCH_PNG_EDGE_PX,
  MAX_SKETCH_SHAPES,
  MIN_READABLE_SKETCH_SCALE,
  normalizeSketchBlock,
} from '../src/features/widgets/renderers/schemaBlocks';
import type { GraphOpRecord } from '@contracts';

function buildDense12NodeOps(): GraphOpRecord[] {
  const ops: GraphOpRecord[] = [
    {
      seq: 1,
      branchId: 'main',
      ts: 1700000001000,
      op: { op: 'upsert_group', id: 'g-1', title: 'Phase 1 · Intake', tone: 'info' },
    },
    {
      seq: 2,
      branchId: 'main',
      ts: 1700000002000,
      op: { op: 'upsert_group', id: 'g-2', title: 'Phase 2 · Diagnosis', tone: 'accent' },
    },
    {
      seq: 3,
      branchId: 'main',
      ts: 1700000003000,
      op: { op: 'upsert_group', id: 'g-3', title: 'Phase 3 · Verification', tone: 'warning' },
    },
    {
      seq: 4,
      branchId: 'main',
      ts: 1700000004000,
      op: { op: 'upsert_group', id: 'g-4', title: 'Phase 4 · Release', tone: 'success' },
    },
  ];

  let seq = 5;
  for (let i = 1; i <= 12; i += 1) {
    const groupIdx = Math.min(4, Math.ceil(i / 3));
    const status = i === 12 ? 'active' : i >= 10 ? 'decided' : 'verified';
    ops.push({
      seq: seq++,
      branchId: 'main',
      ts: 1700000000000 + seq * 1000,
      op: {
        op: 'add_node',
        id: `n-${i}`,
        title: `Step ${i}: Node Title`,
        summary: `Detailed checkpoint ${i}`,
        status,
        groupId: `g-${groupIdx}`,
      },
    });
    if (i > 1) {
      ops.push({
        seq: seq++,
        branchId: 'main',
        ts: 1700000000000 + seq * 1000,
        op: {
          op: 'add_edge',
          from: `n-${i - 1}`,
          to: `n-${i}`,
          kind: 'leads_to',
        },
      });
    }
  }
  return ops;
}

describe('L1: Vertical Scroll Reading for Living Graph & Sketch Whiteboard (#327)', () => {
  it('enforces Living Graph readable scale floor (>= 0.85) for dense graphs while Fit computes full-graph overview', () => {
    const ops = buildDense12NodeOps();
    const projection = projectGraphAtStep(
      {
        artifactId: 'dense-12-graph',
        branches: [{ branchId: 'main', title: 'main', createdAt: 1700000000000 }],
        opsByBranch: { main: ops },
      },
      'main',
    );

    const tbLayout = computeGraphLayout(projection, { direction: 'TB', compact: true });
    const lrLayout = computeGraphLayout(projection, { direction: 'LR', compact: true });
    const containerW = 540;
    const containerH = 400;

    const fullFit = computeGraphFitTransform(
      containerW,
      containerH,
      lrLayout.width,
      lrLayout.height,
      { padding: 14 },
    );
    expect(fullFit.scale).toBeLessThan(0.5);
    expect(
      shouldDefaultToReadableGraphMode({
        visibleNodeCount: (projection.nodes ?? []).length,
        fitScale: fullFit.scale,
      }),
    ).toBe(true);

    // Compact 5-node graphs still use normal Auto-Fit
    expect(
      shouldDefaultToReadableGraphMode({
        visibleNodeCount: 5,
        fitScale: 0.64,
      }),
    ).toBe(false);

    // Readable scroll transform keeps scale >= 0.85 and starts at top
    const topReadable = computeGraphReadableScrollTransform(
      containerW,
      containerH,
      tbLayout.width,
      tbLayout.height,
      { padding: 14, focusTarget: 'top' },
    );
    expect(topReadable.scale).toBeGreaterThanOrEqual(GRAPH_READABLE_MIN_SCALE);
    expect(topReadable.scale).toBeLessThanOrEqual(1);
    expect(topReadable.y).toBe(14);

    // Jump to latest focuses the latest active node inside viewport bounds
    const latestNode = findLatestGraphFocusNode(tbLayout);
    expect(latestNode?.node.id).toBe('n-12');
    const latestReadable = computeGraphReadableScrollTransform(
      containerW,
      containerH,
      tbLayout.width,
      tbLayout.height,
      { padding: 14, focusTarget: 'latest', targetNode: latestNode },
    );
    expect(latestReadable.scale).toBe(topReadable.scale);
    expect(latestReadable.y).toBeLessThan(topReadable.y);

    // Scroll clamping never drifts past top or bottom bounds
    const clampedTop = clampGraphScrollViewport(
      { scale: topReadable.scale, x: topReadable.x, y: 999 },
      containerW,
      containerH,
      tbLayout.width,
      tbLayout.height,
      14,
    );
    expect(clampedTop.y).toBe(14);

    const clampedBottom = clampGraphScrollViewport(
      { scale: topReadable.scale, x: topReadable.x, y: -99999 },
      containerW,
      containerH,
      tbLayout.width,
      tbLayout.height,
      14,
    );
    const minY = Math.round(containerH - tbLayout.height * topReadable.scale - 14);
    expect(clampedBottom.y).toBe(minY);
  });

  it('wraps ungrouped TB Living Graph ranks cleanly at 3 nodes per row for vertical reading', () => {
    const ops: GraphOpRecord[] = Array.from({ length: 8 }, (_, idx) => ({
      seq: idx + 1,
      branchId: 'main',
      ts: 1700000001000 + idx * 1000,
      op: {
        op: 'add_node',
        id: `u-${idx + 1}`,
        title: `Task ${idx + 1}`,
        status: 'verified',
      },
    }));
    const projection = projectGraphAtStep(
      {
        artifactId: 'ungrouped-8',
        branches: [{ branchId: 'main', title: 'main', createdAt: 1700000000000 }],
        opsByBranch: { main: ops },
      },
      'main',
    );
    const tb = computeGraphLayout(projection, { direction: 'TB', compact: true });
    // 8 nodes wrapped at 3 per row should stay <= 720px wide instead of 1700+px
    expect(tb.width).toBeLessThanOrEqual(720);
    expect(tb.height).toBeGreaterThan(320);
  });

  it('supports vertical scroll sketch up to 6000px & 300 shapes, readable width floor, and PNG 8192px safety cap', () => {
    expect(MAX_SKETCH_HEIGHT).toBe(6000);
    expect(MAX_SKETCH_SHAPES).toBe(300);
    expect(MAX_SKETCH_COORD).toBeGreaterThanOrEqual(6400);

    const shapes = Array.from({ length: 220 }, (_, i) => ({
      id: `item-${i}`,
      kind: 'rect' as const,
      x: 24,
      y: 24 + i * 16,
      w: 560,
      h: 40,
      text: `条目 ${i}`,
      color: 'blue' as const,
    }));
    const norm = normalizeSketchBlock({
      type: 'sketch',
      width: 620,
      height: 3600,
      shapes,
    });
    expect(norm.width).toBe(620);
    expect(norm.height).toBe(3600);
    expect(norm.shapes).toHaveLength(220);

    // 1. Vertical strip (width <= stageWidth && height > containerHeight) stays 1:1
    const vertical1x = computeSketchDisplayLayout({
      sceneWidth: 620,
      sceneHeight: 2400,
      stageWidth: 760,
      containerHeight: 640,
    });
    expect(vertical1x.mode).toBe('vertical-1x');
    expect(vertical1x.scale).toBe(1);
    expect(vertical1x.displayWidth).toBe(620);
    expect(vertical1x.displayHeight).toBe(2400);
    expect(vertical1x.isVerticalScroll).toBe(true);
    expect(vertical1x.needsHorizontalScroll).toBe(false);
    expect(vertical1x.canToggleZoom).toBe(false);

    // 2. Ultra-wide sketch (fitScale < 0.72) enforces readable floor with horizontal micro-scroll + toggle
    const wideFloored = computeSketchDisplayLayout({
      sceneWidth: 1200,
      sceneHeight: 600,
      stageWidth: 440,
      containerHeight: 380,
      zoomPref: 'auto',
    });
    expect(wideFloored.mode).toBe('readable-floor');
    expect(wideFloored.scale).toBe(MIN_READABLE_SKETCH_SCALE);
    expect(wideFloored.displayWidth).toBe(864);
    expect(wideFloored.needsHorizontalScroll).toBe(true);
    expect(wideFloored.canToggleZoom).toBe(true);

    const wideFit = computeSketchDisplayLayout({
      sceneWidth: 1200,
      sceneHeight: 600,
      stageWidth: 440,
      containerHeight: 380,
      zoomPref: 'fit',
    });
    expect(wideFit.mode).toBe('fit');
    expect(wideFit.displayWidth).toBe(440);
    expect(wideFit.needsHorizontalScroll).toBe(false);

    const wideFull = computeSketchDisplayLayout({
      sceneWidth: 1200,
      sceneHeight: 600,
      stageWidth: 440,
      containerHeight: 380,
      zoomPref: 'full',
    });
    expect(wideFull.mode).toBe('full');
    expect(wideFull.scale).toBe(1);
    expect(wideFull.displayWidth).toBe(1200);
    expect(wideFull.needsHorizontalScroll).toBe(true);

    // 3. PNG export safety dimension cap (<= 8192px per side)
    const normalPng = computeSketchPngExportSize(640, 360, 2);
    expect(normalPng).toEqual({
      scale: 2,
      pixelWidth: 1280,
      pixelHeight: 720,
      wasClamped: false,
    });

    const tallPng = computeSketchPngExportSize(620, 6000, 2);
    expect(tallPng.wasClamped).toBe(true);
    expect(tallPng.pixelHeight).toBe(MAX_SKETCH_PNG_EDGE_PX);
    expect(tallPng.pixelWidth).toBe(Math.round((620 * MAX_SKETCH_PNG_EDGE_PX) / 6000));
    expect(tallPng.pixelHeight).toBeLessThanOrEqual(MAX_SKETCH_PNG_EDGE_PX);
    expect(tallPng.pixelWidth).toBeLessThanOrEqual(MAX_SKETCH_PNG_EDGE_PX);
  });
});
