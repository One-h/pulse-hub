import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { detectNewlySpawnedLineageEdges } from '@features/agent/lineage/hooks/useAcpLineageEffects';
import {
  buildLineageLayoutPlan,
  classifyParentChildDirections,
  computeLineageRevealProgress,
  LINEAGE_CORNER_RADIUS_PX,
  LINEAGE_SPAWN_REVEAL_MS,
  sampleLineagePath,
  traceLineagePathPartial,
  type LineageEdgeInput,
} from '@features/agent/lineage/model/acpLineageGeometry';
import { AcpSessionCard } from '@features/agent/session/components/AcpSessionCard';
import { createInitialAcpRuntimeState } from '@features/agent/timeline/model/acp-timeline/hydration';
import { parseColorToRgb } from '../src/features/canvas/effects/pulseBeam';
import {
  collectVisibleCardNodes,
  renderPulseTopologyCanvas,
} from '../src/features/canvas/effects/pulseTopology';
import {
  drawStaticLineageEdges,
  resolveLineageEdgeStyle,
  type StaticLineageEdge,
} from '../src/features/agent/lineage/model/acpLineageOverlay';
import { resolveCardDescriptors } from '../src/features/canvas';
import { registerWorkspaceCardKinds } from '../src/app/workspace/registerWorkspaceCardKinds';
import { DEFAULT_VIEWPORT } from '../src/features/canvas/engine/Viewport';
import { WidgetCardFrame } from '../src/features/widgets/frame/WidgetCardFrame';
import type {
  AcpSessionCardRecord,
  AcpSessionStatus,
  CanvasLayoutItem,
  RenderedBox,
  WidgetBundle,
} from '@contracts';
import { I18nProvider } from '@shared/i18n';
import { THEMES } from '@shared/theme/tokens';

function makeBox(x: number, y: number, width = 362, height = 312): RenderedBox {
  return { x, y, width, height };
}

function makeEdgeInput(
  parentSessionId: string,
  childSessionId: string,
  parentBox: RenderedBox,
  childBox: RenderedBox,
  overrides: Partial<LineageEdgeInput> = {},
): LineageEdgeInput {
  return {
    key: `lineage:${parentSessionId}->${childSessionId}`,
    parentSessionId,
    childSessionId,
    parentBox,
    childBox,
    childStatus: 'idle',
    highlightIntensity: 0,
    revealProgress: 1,
    ...overrides,
  };
}

function makeSession(
  sessionId: string,
  overrides: Partial<AcpSessionCardRecord> = {},
): AcpSessionCardRecord {
  return {
    sessionId,
    canvasId: 'default',
    title: sessionId,
    engine: 'codex',
    cwd: '/tmp/workspace/pulse-hub',
    x: 60,
    y: 80,
    w: 360,
    h: 280,
    visible: true,
    zIndex: 1,
    pinned: false,
    status: 'idle',
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

function createTrackingCanvas2D() {
  const strokes: Array<{ strokeStyle: string; lineWidth: number }> = [];
  const fills: Array<{ fillStyle: string }> = [];
  const quadCalls: Array<[number, number, number, number]> = [];
  const cubicCalls: Array<[number, number, number, number, number, number]> = [];
  const arcCalls: Array<[number, number, number]> = [];
  const state = {
    strokeStyle: '',
    fillStyle: '',
    lineWidth: 1,
  };
  const ctx = {
    get strokeStyle() {
      return state.strokeStyle;
    },
    set strokeStyle(v: string) {
      state.strokeStyle = v;
    },
    get fillStyle() {
      return state.fillStyle;
    },
    set fillStyle(v: string) {
      state.fillStyle = v;
    },
    get lineWidth() {
      return state.lineWidth;
    },
    set lineWidth(v: number) {
      state.lineWidth = v;
    },
    globalAlpha: 1,
    lineCap: 'butt' as CanvasLineCap,
    lineJoin: 'miter' as CanvasLineJoin,
    setTransform: vi.fn(),
    clearRect: vi.fn(),
    save: vi.fn(),
    restore: vi.fn(),
    setLineDash: vi.fn(),
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    quadraticCurveTo: vi.fn((cpx: number, cpy: number, x: number, y: number) => {
      quadCalls.push([cpx, cpy, x, y]);
    }),
    bezierCurveTo: vi.fn(
      (cp1x: number, cp1y: number, cp2x: number, cp2y: number, x: number, y: number) => {
        cubicCalls.push([cp1x, cp1y, cp2x, cp2y, x, y]);
      },
    ),
    arc: vi.fn((x: number, y: number, r: number) => {
      arcCalls.push([x, y, r]);
    }),
    closePath: vi.fn(),
    fill: vi.fn(() => {
      fills.push({ fillStyle: state.fillStyle });
    }),
    stroke: vi.fn(() => {
      strokes.push({ strokeStyle: state.strokeStyle, lineWidth: state.lineWidth });
    }),
  } as unknown as CanvasRenderingContext2D;

  return { ctx, strokes, fills, quadCalls, cubicCalls, arcCalls };
}

describe('ACP orthogonal lineage bus geometry, status semantics, reveal & spotlight', () => {
  it('groups 1-to-5 cascaded right-column children into one shared orthogonal rounded bus trunk', () => {
    const parent = makeBox(60, 80, 362, 312); // right edge = 422
    const children = [0, 1, 2, 3, 4].map((idx) =>
      makeEdgeInput(
        'parent',
        `child-${idx}`,
        parent,
        makeBox(460, 80 + idx * 340, 362, 312), // left edge = 460 -> gap = 38px -> trunkX = 441
        {
          childStatus: (['running', 'waiting', 'done', 'error', 'idle'] as AcpSessionStatus[])[idx],
        },
      ),
    );

    const plan = buildLineageLayoutPlan(children);
    expect(plan.fallbackEdges).toHaveLength(0);
    expect(plan.busGroups).toHaveLength(1);

    const group = plan.busGroups[0];
    expect(group.direction).toBe('right');
    expect(group.edges).toHaveLength(5);
    expect(group.trunkCoord).toBeCloseTo(441, 4);
    expect(group.topPriorityStatus).toBe('running');

    // Every child shares the exact trunkX = 441 and uses smooth 11px rounded corners for offset branches
    for (const edge of group.edges) {
      expect(edge.mode).toBe('orthogonal-bus');
      expect(edge.trunkCoord).toBeCloseTo(441, 4);
      expect(edge.endAngle).toBeCloseTo(0, 4);
      expect(edge.path.totalLength).toBeGreaterThan(30);
    }

    // Offset children (idx 1..4) have smooth quadratic rounded corners of ~11px
    for (let idx = 1; idx < group.edges.length; idx += 1) {
      const edge = group.edges[idx];
      expect(edge.cornerRadius).toBeCloseTo(LINEAGE_CORNER_RADIUS_PX, 2);
      const quadCount = edge.path.segments.filter((s) => s.kind === 'quad').length;
      expect(quadCount).toBe(2);
    }

    // Shared bus staticPieces avoid duplicating the parent stem (only 1 piece starts at parentRight)
    const piecesFromParent = group.staticPieces.filter(
      (piece) => Math.abs(piece.segments[0].from.x - 422) < 0.5,
    );
    expect(piecesFromParent).toHaveLength(1);
    expect(piecesFromParent[0].childStatus).toBe('running');
  });

  it('supports symmetric orthogonal trunks for bottom, left, and top child layouts', () => {
    const parent = makeBox(500, 500, 362, 312); // x: 500..862, y: 500..812

    // Bottom row (3 children sharing y = 860 -> gap = 48 -> trunkY = 836)
    const bottomEdges = [
      makeEdgeInput('p', 'b1', parent, makeBox(100, 860, 362, 312)),
      makeEdgeInput('p', 'b2', parent, makeBox(500, 860, 362, 312)),
      makeEdgeInput('p', 'b3', parent, makeBox(900, 860, 362, 312)),
    ];
    const bottomPlan = buildLineageLayoutPlan(bottomEdges);
    expect(bottomPlan.busGroups).toHaveLength(1);
    expect(bottomPlan.busGroups[0].direction).toBe('bottom');
    expect(bottomPlan.busGroups[0].trunkCoord).toBeCloseTo(836, 4);
    expect(bottomPlan.busGroups[0].edges.every((e) => Math.abs(e.endAngle - Math.PI / 2) < 1e-4)).toBe(
      true,
    );

    // Left column (2 children sharing x = 100 -> right edge = 462 -> gap = 38 -> trunkX = 481)
    const leftEdges = [
      makeEdgeInput('p', 'l1', parent, makeBox(100, 500, 362, 312)),
      makeEdgeInput('p', 'l2', parent, makeBox(100, 860, 362, 312)),
    ];
    const leftPlan = buildLineageLayoutPlan(leftEdges);
    expect(leftPlan.busGroups).toHaveLength(1);
    expect(leftPlan.busGroups[0].direction).toBe('left');
    expect(leftPlan.busGroups[0].trunkCoord).toBeCloseTo(481, 4);
    expect(
      leftPlan.busGroups[0].edges.every((e) => Math.abs(Math.abs(e.endAngle) - Math.PI) < 1e-4),
    ).toBe(true);

    // Top row (2 children sharing y = 120 -> bottom edge = 432 -> gap = 68 -> trunkY = 466)
    const topEdges = [
      makeEdgeInput('p', 't1', parent, makeBox(500, 120, 362, 312)),
      makeEdgeInput('p', 't2', parent, makeBox(900, 120, 362, 312)),
    ];
    const topPlan = buildLineageLayoutPlan(topEdges);
    expect(topPlan.busGroups).toHaveLength(1);
    expect(topPlan.busGroups[0].direction).toBe('top');
    expect(topPlan.busGroups[0].trunkCoord).toBeCloseTo(466, 4);
    expect(topPlan.busGroups[0].edges.every((e) => Math.abs(e.endAngle + Math.PI / 2) < 1e-4)).toBe(
      true,
    );

    // Sibling-aware direction classifier keeps column & row siblings unified
    const dirs = classifyParentChildDirections(parent, [
      { key: 'b1', childBox: makeBox(100, 860) },
      { key: 'b2', childBox: makeBox(500, 860) },
      { key: 'b3', childBox: makeBox(900, 860) },
    ]);
    expect([...dirs.values()]).toEqual(['bottom', 'bottom', 'bottom']);
  });

  it('falls back gracefully to smooth Bezier without spikes when cards overlap or touch tightly', () => {
    const parent = makeBox(100, 100, 362, 312);
    const overlapping = makeEdgeInput('p', 'overlap', parent, makeBox(220, 180, 362, 312));
    const tight = makeEdgeInput('p', 'tight', parent, makeBox(466, 100, 362, 312)); // 4px gap < 12px
    const coincident = makeEdgeInput('p', 'same', parent, makeBox(100, 100, 362, 312));
    const clean = makeEdgeInput('p', 'clean', parent, makeBox(520, 100, 362, 312)); // 58px gap

    const plan = buildLineageLayoutPlan([overlapping, tight, coincident, clean]);
    expect(plan.fallbackEdges).toHaveLength(3);
    expect(plan.busGroups).toHaveLength(1);
    expect(plan.busGroups[0].edges.map((e) => e.childSessionId)).toEqual(['clean']);
    expect(plan.busGroups[0].trunkCoord).toBeCloseTo(491, 4);

    for (const fb of plan.fallbackEdges) {
      expect(fb.mode).toBe('fallback-bezier');
      expect(fb.trunkCoord).toBeNull();
      expect(Number.isFinite(fb.endAngle)).toBe(true);
      expect(Number.isFinite(fb.path.totalLength)).toBe(true);
      expect(fb.path.totalLength).toBeGreaterThan(0);
      expect(fb.path.segments[0].kind).toBe('cubic');
    }
  });

  it('samples arc-length positions and traces exact De Casteljau partial reveal prefixes', () => {
    const parent = makeBox(60, 80, 362, 312);
    const child = makeBox(460, 420, 362, 312);
    const plan = buildLineageLayoutPlan([makeEdgeInput('p', 'c', parent, child)]);
    const edge = plan.allEdges[0];

    const startSample = sampleLineagePath(edge.path, 0);
    const midSample = sampleLineagePath(edge.path, 0.5);
    const endSample = sampleLineagePath(edge.path, 1);

    expect(startSample.point.x).toBeCloseTo(edge.path.start.x, 2);
    expect(startSample.point.y).toBeCloseTo(edge.path.start.y, 2);
    expect(endSample.point.x).toBeCloseTo(edge.path.end.x, 2);
    expect(endSample.point.y).toBeCloseTo(edge.path.end.y, 2);
    expect(midSample.point.x).toBeCloseTo(441, 2); // Midway sits right on the vertical trunk
    expect(midSample.point.y).toBeGreaterThan(startSample.point.y);
    expect(midSample.point.y).toBeLessThan(endSample.point.y);

    const mock0 = createTrackingCanvas2D();
    expect(traceLineagePathPartial(mock0.ctx, edge.path, 0)).toBe(false);

    const mockHalf = createTrackingCanvas2D();
    expect(traceLineagePathPartial(mockHalf.ctx, edge.path, 0.5)).toBe(true);
    expect(mockHalf.quadCalls.length).toBeGreaterThanOrEqual(1);

    // Reveal progress easing & reduced-motion bypass
    expect(computeLineageRevealProgress(1000, 1000, false)).toBe(0);
    const midProgress = computeLineageRevealProgress(1000, 1000 + LINEAGE_SPAWN_REVEAL_MS / 2, false);
    expect(midProgress).toBeGreaterThan(0.5);
    expect(midProgress).toBeLessThan(1);
    expect(computeLineageRevealProgress(1000, 1000 + LINEAGE_SPAWN_REVEAL_MS, false)).toBe(1);
    expect(computeLineageRevealProgress(1000, 1010, true)).toBe(1);
  });

  it('resolves distinct status colors across dark/light themes, draws flow only for running, and freezes under reduced-motion', () => {
    const dark = THEMES.obsidian;
    const light = THEMES.paper;

    const runningStyle = resolveLineageEdgeStyle('running', dark, 0);
    const waitingStyle = resolveLineageEdgeStyle('waiting', dark, 0);
    const errorStyle = resolveLineageEdgeStyle('error', dark, 0);
    const doneDark = resolveLineageEdgeStyle('done', dark, 0);
    const doneLight = resolveLineageEdgeStyle('done', light, 0);
    const dimmedRunning = resolveLineageEdgeStyle('running', dark, 0, true);

    expect(runningStyle.rgb).toEqual(parseColorToRgb(dark.colors.accent));
    expect(waitingStyle.rgb).toEqual(parseColorToRgb(dark.colors.warning));
    expect(waitingStyle.endpointHaloAlpha).toBeGreaterThan(0.15);
    expect(errorStyle.rgb).toEqual(parseColorToRgb(dark.colors.danger));
    expect(doneDark.glowAlpha).toBe(0);
    expect(doneLight.strokeAlpha).toBeGreaterThan(doneDark.strokeAlpha);
    expect(dimmedRunning.strokeAlpha).toBeCloseTo(runningStyle.strokeAlpha * 0.48, 3);

    // Render running edge with reducedMotion = false vs true -> flow comet strokes/arcs only when animated
    const parent = makeSession('p', { x: 60, y: 80 });
    const child = makeSession('c', { x: 460, y: 420, parentSessionId: 'p', status: 'running' });
    registerWorkspaceCardKinds();
    const visibleNodes = collectVisibleCardNodes(
      resolveCardDescriptors([parent, child], { canvasId: 'default' }),
    );
    const edge: StaticLineageEdge = {
      key: 'lineage:p->c',
      parentSessionId: 'p',
      childSessionId: 'c',
      highlighted: false,
      highlightIntensity: 0,
      childStatus: 'running',
    };

    const animatedMock = createTrackingCanvas2D();
    renderPulseTopologyCanvas({
      ctx: animatedMock.ctx,
      width: 1280,
      height: 800,
      dpr: 1,
      activePulses: [],
      hoverEdges: [],
      overlayPainters: [
        (screenBoxById) =>
          drawStaticLineageEdges(animatedMock.ctx, [edge], screenBoxById, dark, 850, false),
      ],
      visibleNodes,
      viewport: DEFAULT_VIEWPORT,
      stageOrigin: { x: 0, y: 0 },
      hubOrigin: { x: 640, y: 44 },
      tokens: dark,
      nowMs: 850,
      reducedMotion: false,
    });

    const reducedMock = createTrackingCanvas2D();
    renderPulseTopologyCanvas({
      ctx: reducedMock.ctx,
      width: 1280,
      height: 800,
      dpr: 1,
      activePulses: [],
      hoverEdges: [],
      overlayPainters: [
        (screenBoxById) =>
          drawStaticLineageEdges(reducedMock.ctx, [edge], screenBoxById, dark, 850, true),
      ],
      visibleNodes,
      viewport: DEFAULT_VIEWPORT,
      stageOrigin: { x: 0, y: 0 },
      hubOrigin: { x: 640, y: 44 },
      tokens: dark,
      nowMs: 850,
      reducedMotion: true,
    });

    // Animated running edge adds tapered comet strokes + head arcs; reduced-motion renders clean static path only
    expect(animatedMock.strokes.length).toBeGreaterThan(reducedMock.strokes.length);
    expect(animatedMock.arcCalls.length).toBeGreaterThan(reducedMock.arcCalls.length);
    // Even under reduced-motion, rounded corners, parent port ring (2 arcs), and directional arrow fill are drawn
    expect(reducedMock.quadCalls.length).toBeGreaterThanOrEqual(2);
    expect(reducedMock.arcCalls).toHaveLength(2);
    expect(reducedMock.fills.length).toBeGreaterThanOrEqual(3);
  });

  it('detects newly spawned child edges only when parent was already on canvas and applies dim/spawn classes to cards', () => {
    const edges = [
      { key: 'lineage:p->c1', parentSessionId: 'p', childSessionId: 'c1' },
      { key: 'lineage:p->c2', parentSessionId: 'p', childSessionId: 'c2' },
    ];

    // Initial hydration (parent not previously known) -> no spurious reveal
    expect(detectNewlySpawnedLineageEdges(new Set(), edges)).toEqual([]);
    // Parent + c1 already known, c2 newly added -> only c2 triggers reveal
    expect(detectNewlySpawnedLineageEdges(new Set(['p', 'c1']), edges)).toEqual([edges[1]]);

    const baseHandlers = {
      onShiftSelectPointerDown: vi.fn(),
      onDragStart: vi.fn(),
      onResizeStart: vi.fn(),
      onOpenFocus: vi.fn(),
      onDelete: vi.fn(),
      onSendPrompt: vi.fn(),
      onCancelTurn: vi.fn(),
      onRespondPermission: vi.fn(),
      onRemoveQueuedPrompt: vi.fn(),
    };

    const dimmedAcpHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'en-US' },
        React.createElement(AcpSessionCard, {
          session: makeSession('solo'),
          runtime: createInitialAcpRuntimeState(),
          isSelected: false,
          isLineageDimmed: true,
          dragPreview: null,
          resizingPreview: null,
          ...baseHandlers,
        }),
      ),
    );
    expect(dimmedAcpHtml).toContain('acp-lineage-dimmed');
    expect(dimmedAcpHtml).toContain('data-lineage-dimmed="true"');

    const spawningAcpHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'en-US' },
        React.createElement(AcpSessionCard, {
          session: makeSession('fresh-child', { parentSessionId: 'p' }),
          runtime: createInitialAcpRuntimeState(),
          isSelected: false,
          isLineageSpawning: true,
          dragPreview: null,
          resizingPreview: null,
          ...baseHandlers,
        }),
      ),
    );
    expect(spawningAcpHtml).toContain('acp-lineage-spawning');
    expect(spawningAcpHtml).toContain('data-lineage-spawning="true"');

    const widgetLayout: CanvasLayoutItem = {
      canvasId: 'default',
      widgetId: 'w-1',
      x: 80,
      y: 440,
      w: 300,
      h: 200,
      visible: true,
      zIndex: 1,
      pinned: false,
    };
    const widgetBundle: WidgetBundle & { layout: CanvasLayoutItem } = {
      package: {
        manifest: {
          schemaVersion: '1.0',
          id: 'w-1',
          name: 'Status Card',
          version: '0.1.0',
          author: 'test',
          renderer: 'schema',
          defaultSize: { w: 300, h: 200 },
          topics: [],
          sources: [],
          permissions: { network: [] },
          configSchema: {},
          actions: [],
          notificationPresets: [],
        },
        viewJs: 'export function render() { return false; }',
      },
      layout: widgetLayout,
      allowAiRead: true,
    };

    const dimmedWidgetHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'en-US' },
        React.createElement(WidgetCardFrame, {
          bundle: widgetBundle,
          widgetState: {},
          widgetConfig: null,
          secretKeySet: new Set<string>(),
          tokens: THEMES.obsidian,
          windowHidden: false,
          lowPower: false,
          cardPointerEventsEnabled: true,
          isSelected: false,
          isLineageDimmed: true,
          dragPreview: null,
          resizingPreview: null,
          runningActionKey: null,
          lastActionOutcome: null,
          registerFrameRef: vi.fn(),
          onHoverWidget: vi.fn(),
          onShiftSelectPointerDown: vi.fn(),
          onDragStart: vi.fn(),
          onResizeStart: vi.fn(),
          onOpenConfig: vi.fn(),
          onTriggerAction: vi.fn(),
          onTriggerActionById: vi.fn(() => ({ ok: true })),
          onSandboxStateUpdate: vi.fn(),
          onRemixWidget: vi.fn(),
          onRemoveFromCanvas: vi.fn(),
          onExportWidget: vi.fn(),
          onDeleteWidget: vi.fn(),
        }),
      ),
    );
    expect(dimmedWidgetHtml).toContain('acp-lineage-dimmed');
    expect(dimmedWidgetHtml).toContain('data-lineage-dimmed="true"');
  });
});
