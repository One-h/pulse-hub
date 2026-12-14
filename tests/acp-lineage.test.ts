import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  collectFamilyRenderedBoxes,
  countActiveChildSessions,
  deriveAcpLineageGraph,
  formatParentLineageBadgeCopy,
  resolveHighlightedLineage,
  resolveParentCardInfo,
} from '@features/agent/lineage/model/acpLineage';
import { AcpSessionCard } from '@features/agent/session/components/AcpSessionCard';
import { createInitialAcpRuntimeState } from '@features/agent/timeline/model/acp-timeline/hydration';
import { computeNextAcpCardLayout } from '@features/agent/timeline/model/acp-timeline/layout';
import { computeAcpCardRenderedBox } from '../src/features/agent/session/model/acpCardGeometry';
import {
  collectVisibleCardNodes,
  derivePulseEdges,
  renderPulseTopologyCanvas,
  resolvePulseColor,
} from '../src/features/canvas/effects/pulseTopology';
import { drawStaticLineageEdges } from '../src/features/agent/lineage/model/acpLineageOverlay';
import { resolveCardDescriptors } from '../src/features/canvas';
import { registerWorkspaceCardKinds } from '../src/app/workspace/registerWorkspaceCardKinds';
import { computeCenterOnBoxViewport, DEFAULT_VIEWPORT } from '../src/features/canvas/engine/Viewport';
import type { AcpSessionCardRecord, BusEvent, CanvasInfo, WidgetBundle } from '@contracts';
import { I18nProvider } from '@shared/i18n';
import { THEMES } from '@shared/theme/tokens';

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

function makeWidgetBundle(
  id: string,
  x: number,
  y: number,
  w = 320,
  h = 220,
  canvasId = 'default',
): WidgetBundle {
  return {
    package: {
      manifest: {
        schemaVersion: '1.0',
        id,
        name: id,
        version: '0.1.0',
        author: 'test',
        renderer: 'schema',
        defaultSize: { w, h },
        topics: [],
        sources: [],
        permissions: {
          network: [],
        },
        configSchema: {},
        actions: [],
        notificationPresets: [],
      },
      viewJs: 'export function render() { return false; }',
    },
    layout: {
      canvasId,
      widgetId: id,
      x,
      y,
      w,
      h,
      visible: true,
      zIndex: 1,
      pinned: false,
    },
    allowAiRead: true,
  };
}

function createMockCanvas2DContext() {
  const strokes: Array<{ strokeStyle: string | CanvasGradient | CanvasPattern; lineWidth: number }> =
    [];
  const state = {
    strokeStyle: '' as string | CanvasGradient | CanvasPattern,
    fillStyle: '' as string | CanvasGradient | CanvasPattern,
    lineWidth: 1,
  };
  const ctx = {
    get strokeStyle() {
      return state.strokeStyle;
    },
    set strokeStyle(v: string | CanvasGradient | CanvasPattern) {
      state.strokeStyle = v;
    },
    get fillStyle() {
      return state.fillStyle;
    },
    set fillStyle(v: string | CanvasGradient | CanvasPattern) {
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
    quadraticCurveTo: vi.fn(),
    bezierCurveTo: vi.fn(),
    arc: vi.fn(),
    closePath: vi.fn(),
    fill: vi.fn(),
    stroke: vi.fn(() => {
      strokes.push({
        strokeStyle: state.strokeStyle,
        lineWidth: state.lineWidth,
      });
    }),
  } as unknown as CanvasRenderingContext2D;
  return { ctx, strokes };
}

describe('ACP parent-child lineage graph, placement, pulses, and card UI', () => {
  it('derives connected same-canvas lineage graph and highlights entire parent-child family on hover or select', () => {
    const sessions: AcpSessionCardRecord[] = [
      makeSession('parent-1', { title: 'Coordinator' }),
      makeSession('child-1', { title: 'Researcher', parentSessionId: 'parent-1', x: 460, y: 80 }),
      makeSession('child-2', { title: 'Tester', parentSessionId: 'parent-1', x: 460, y: 420 }),
      makeSession('cross-child', {
        canvasId: 'ops',
        parentSessionId: 'parent-1',
        title: 'Ops Worker',
      }),
      makeSession('archived-child', {
        parentSessionId: 'parent-1',
        visible: false,
        archived: true,
        archivedAt: 100,
      }),
      makeSession('unrelated', { title: 'Solo Agent', x: 60, y: 420 }),
    ];

    const graph = deriveAcpLineageGraph(sessions, 'default');
    expect(graph.edges.map((e) => e.key)).toEqual([
      'lineage:parent-1->child-1',
      'lineage:parent-1->child-2',
    ]);

    // Hovering a single child highlights parent + sibling + all connected edges
    const fromChild = resolveHighlightedLineage(graph, 'child-1');
    expect([...fromChild.highlightedSessionIds].sort()).toEqual([
      'child-1',
      'child-2',
      'parent-1',
    ]);
    expect([...fromChild.highlightedEdgeKeys].sort()).toEqual([
      'lineage:parent-1->child-1',
      'lineage:parent-1->child-2',
    ]);

    // Hovering unrelated card highlights nothing
    const fromUnrelated = resolveHighlightedLineage(graph, ['unrelated']);
    expect(fromUnrelated.highlightedSessionIds.size).toBe(0);
    expect(fromUnrelated.highlightedEdgeKeys.size).toBe(0);

    // Count active child sessions across canvases while excluding archived cards
    const counts = countActiveChildSessions(sessions);
    expect(counts.get('parent-1')).toBe(3);

    // Collect same-canvas rendered boxes for family zoom-to-fit
    const familyBoxes = collectFamilyRenderedBoxes(
      'parent-1',
      sessions,
      'default',
      computeAcpCardRenderedBox,
    );
    expect(familyBoxes).toHaveLength(3);
  });

  it('resolves same-canvas, cross-canvas, archived, and missing parent metadata with bilingual copy', () => {
    const canvases: CanvasInfo[] = [
      { id: 'default', name: '默认画布', sortOrder: 0 },
      { id: 'ops', name: 'Ops Board', sortOrder: 1 },
    ];
    const sessions: AcpSessionCardRecord[] = [
      makeSession('parent-main', { title: 'Lead Architect', canvasId: 'default' }),
      makeSession('parent-archived', {
        title: 'Old Planner',
        visible: false,
        archived: true,
        archivedAt: 123,
      }),
      makeSession('child-same', { parentSessionId: 'parent-main', canvasId: 'default' }),
      makeSession('child-cross', { parentSessionId: 'parent-main', canvasId: 'ops' }),
      makeSession('child-from-arch', { parentSessionId: 'parent-archived', canvasId: 'default' }),
      makeSession('child-missing', { parentSessionId: 'parent-gone', canvasId: 'default' }),
    ];

    const sameInfo = resolveParentCardInfo(sessions[2], sessions, canvases, 'default', 'zh-CN');
    expect(sameInfo?.status).toBe('same-canvas');
    expect(sameInfo?.clickable).toBe(true);
    expect(formatParentLineageBadgeCopy(sameInfo!, 'zh-CN').label).toBe('↳ 来自 · Lead Architect');
    expect(formatParentLineageBadgeCopy(sameInfo!, 'en-US').label).toBe('↳ From · Lead Architect');

    const crossInfo = resolveParentCardInfo(sessions[3], sessions, canvases, 'ops', 'en-US');
    expect(crossInfo?.status).toBe('cross-canvas');
    expect(crossInfo?.clickable).toBe(true);
    expect(formatParentLineageBadgeCopy(crossInfo!, 'en-US').label).toBe(
      '↳ From · Lead Architect (Default Canvas)',
    );

    const archInfo = resolveParentCardInfo(sessions[4], sessions, canvases, 'default', 'zh-CN');
    expect(archInfo?.status).toBe('archived');
    expect(archInfo?.clickable).toBe(false);
    expect(formatParentLineageBadgeCopy(archInfo!, 'zh-CN').label).toBe(
      '↳ 来自 · Old Planner (已归档)',
    );
    expect(formatParentLineageBadgeCopy(archInfo!, 'en-US').label).toBe(
      '↳ From · Old Planner (Archived)',
    );

    const missingInfo = resolveParentCardInfo(sessions[5], sessions, canvases, 'default', 'en-US');
    expect(missingInfo?.status).toBe('missing');
    expect(missingInfo?.clickable).toBe(false);
    expect(formatParentLineageBadgeCopy(missingInfo!, 'en-US').label).toContain('Removed');
  });

  it('places child sessions adjacent to parent (right cascade, below fallback, ring fallback) without renderedBox overlap', () => {
    const parent = makeSession('parent-1', { x: 60, y: 80, w: 360, h: 280 });
    const cards: AcpSessionCardRecord[] = [parent];

    // 1st child -> directly right of parent
    const c1Slot = computeNextAcpCardLayout([], cards, 'default', 360, 280, 'parent-1');
    expect(c1Slot.x).toBe(460);
    expect(c1Slot.y).toBe(80);
    cards.push(makeSession('child-1', { ...c1Slot, parentSessionId: 'parent-1' }));

    // 2nd child -> cascades downward aligned under 1st child
    const c2Slot = computeNextAcpCardLayout([], cards, 'default', 360, 280, 'parent-1');
    expect(c2Slot.x).toBe(460);
    expect(c2Slot.y).toBe(420);

    // Right slot blocked by unrelated widget -> falls back directly below parent
    const opsParent = makeSession('ops-parent', { canvasId: 'ops', x: 60, y: 80, w: 360, h: 280 });
    const blocker = makeWidgetBundle('ops-widget', 460, 80, 320, 220, 'ops');
    const opsChildSlot = computeNextAcpCardLayout(
      [blocker],
      [opsParent],
      'ops',
      360,
      280,
      'ops-parent',
    );
    expect(opsChildSlot.x).toBe(60);
    expect(opsChildSlot.y).toBe(420);

    // Cross-canvas parent does not pull child to parent coords on another canvas
    const crossSlot = computeNextAcpCardLayout(
      [],
      [parent],
      'other-canvas',
      360,
      280,
      'parent-1',
    );
    expect(crossSlot.x).toBe(60);
    expect(crossSlot.y).toBe(80);
  });

  it('derives widget-to-widget dispatch pulses for same-canvas hub.acp.dispatched and renders static Bezier lineage curves', () => {
    const parent = makeSession('parent-1', { x: 60, y: 80, w: 360, h: 280 });
    const child = makeSession('child-1', {
      x: 460,
      y: 80,
      w: 360,
      h: 280,
      parentSessionId: 'parent-1',
    });
    const archived = makeSession('arch-1', { visible: false, archived: true, archivedAt: 1 });

    registerWorkspaceCardKinds();
    const visibleNodes = collectVisibleCardNodes(
      resolveCardDescriptors([parent, child, archived], { canvasId: 'default' }),
    );
    expect(visibleNodes).toHaveLength(2);
    expect(visibleNodes[0].box).toEqual({ x: 60, y: 80, width: 362, height: 312 });

    const sameCanvasDispatch: BusEvent = {
      topic: 'hub.acp.dispatched',
      source: 'acp:parent-1',
      payload: {
        action: 'acp_spawn',
        sourceSessionId: 'parent-1',
        targetSessionId: 'child-1',
        canvasId: 'default',
      },
      ts: 1000,
    };
    const edges = derivePulseEdges(sameCanvasDispatch, visibleNodes);
    expect(edges).toHaveLength(1);
    expect(edges[0].kind).toBe('widget-to-widget');
    expect(edges[0].sourceWidgetId).toBe('parent-1');
    expect(edges[0].targetWidgetId).toBe('child-1');

    // Off-canvas source falls back cleanly to hub-to-widget
    const offCanvasDispatch: BusEvent = {
      topic: 'hub.acp.dispatched',
      source: 'acp:other-canvas-parent',
      payload: {
        action: 'acp_send',
        sourceSessionId: 'other-canvas-parent',
        targetSessionId: 'child-1',
      },
      ts: 1001,
    };
    const fallbackEdges = derivePulseEdges(offCanvasDispatch, visibleNodes);
    expect(fallbackEdges).toHaveLength(1);
    expect(fallbackEdges[0].kind).toBe('hub-to-widget');
    expect(fallbackEdges[0].sourceWidgetId).toBeNull();
    expect(resolvePulseColor('hub.acp.dispatched', THEMES.obsidian)).toBe(
      THEMES.obsidian.colors.accent,
    );

    // Canvas drawing: empty draws zero strokes; lineage draws base low-alpha curve & highlighted brightens
    const emptyMock = createMockCanvas2DContext();
    renderPulseTopologyCanvas({
      ctx: emptyMock.ctx,
      width: 1280,
      height: 800,
      dpr: 1,
      activePulses: [],
      hoverEdges: [],
      overlayPainters: [
        (screenBoxById) =>
          drawStaticLineageEdges(emptyMock.ctx, [], screenBoxById, THEMES.obsidian, 100, false),
      ],
      visibleNodes,
      viewport: DEFAULT_VIEWPORT,
      stageOrigin: { x: 0, y: 0 },
      hubOrigin: { x: 640, y: 44 },
      tokens: THEMES.obsidian,
      nowMs: 100,
      reducedMotion: false,
    });
    expect(emptyMock.strokes).toHaveLength(0);

    const restMock = createMockCanvas2DContext();
    renderPulseTopologyCanvas({
      ctx: restMock.ctx,
      width: 1280,
      height: 800,
      dpr: 1,
      activePulses: [],
      hoverEdges: [],
      overlayPainters: [
        (screenBoxById) =>
          drawStaticLineageEdges(
            restMock.ctx,
            [
              {
                key: 'lineage:parent-1->child-1',
                parentSessionId: 'parent-1',
                childSessionId: 'child-1',
                highlighted: false,
                highlightIntensity: 0,
              },
            ],
            screenBoxById,
            THEMES.obsidian,
            100,
            false,
          ),
      ],
      visibleNodes,
      viewport: DEFAULT_VIEWPORT,
      stageOrigin: { x: 0, y: 0 },
      hubOrigin: { x: 640, y: 44 },
      tokens: THEMES.obsidian,
      nowMs: 100,
      reducedMotion: false,
    });
    // Orthogonal resting edge stroke (~1.65px, readable alpha 0.350) + parent output port ring stroke
    expect(restMock.strokes.length).toBeGreaterThanOrEqual(2);
    expect(restMock.strokes.some((s) => String(s.strokeStyle).includes('0.350'))).toBe(true);
    expect(restMock.strokes[0].lineWidth).toBeGreaterThanOrEqual(1.6);

    const hiMock = createMockCanvas2DContext();
    renderPulseTopologyCanvas({
      ctx: hiMock.ctx,
      width: 1280,
      height: 800,
      dpr: 1,
      activePulses: [],
      hoverEdges: [],
      overlayPainters: [
        (screenBoxById) =>
          drawStaticLineageEdges(
            hiMock.ctx,
            [
              {
                key: 'lineage:parent-1->child-1',
                parentSessionId: 'parent-1',
                childSessionId: 'child-1',
                highlighted: true,
                highlightIntensity: 1,
              },
            ],
            screenBoxById,
            THEMES.obsidian,
            100,
            false,
          ),
      ],
      visibleNodes,
      viewport: DEFAULT_VIEWPORT,
      stageOrigin: { x: 0, y: 0 },
      hubOrigin: { x: 640, y: 44 },
      tokens: THEMES.obsidian,
      nowMs: 100,
      reducedMotion: false,
    });
    expect(hiMock.strokes.length).toBeGreaterThanOrEqual(3);
    expect(hiMock.strokes.some((s) => String(s.strokeStyle).includes('0.880'))).toBe(true);
  });

  it('centers target card box cleanly inside safe viewport margins', () => {
    const vp = computeCenterOnBoxViewport(
      { x: 1400, y: 900, width: 362, height: 312 },
      { width: 1280, height: 800 },
      { offsetX: 0, offsetY: 0, scale: 1 },
    );
    const screenCenterX = (1400 + 181) * vp.scale + vp.offsetX;
    expect(vp.scale).toBe(1);
    expect(Math.abs(screenCenterX - 640)).toBeLessThanOrEqual(1);
  });

  it('renders bilingual clickable parent lineage links, archived notes, and sub-session counts in AcpSessionCard', () => {
    const parent = makeSession('parent-1', { title: 'Master Orchestrator' });
    const child = makeSession('child-1', {
      title: 'Worker Alpha',
      parentSessionId: 'parent-1',
      x: 460,
      y: 80,
    });
    const archivedParentInfo = resolveParentCardInfo(
      { parentSessionId: 'arch-parent' },
      [
        makeSession('arch-parent', {
          title: 'Archived Root',
          visible: false,
          archived: true,
          archivedAt: 1,
        }),
      ],
      [{ id: 'default', name: '默认画布', sortOrder: 0 }],
      'default',
      'en-US',
    );
    const sameParentInfo = resolveParentCardInfo(
      child,
      [parent, child],
      [{ id: 'default', name: '默认画布', sortOrder: 0 }],
      'default',
      'zh-CN',
    );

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

    const parentHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'zh-CN' },
        React.createElement(AcpSessionCard, {
          session: parent,
          runtime: createInitialAcpRuntimeState(),
          isSelected: false,
          isLineageHighlighted: true,
          childCount: 2,
          dragPreview: null,
          resizingPreview: null,
          ...baseHandlers,
        }),
      ),
    );
    expect(parentHtml).toContain('acp-lineage-highlighted');
    expect(parentHtml).toContain('data-lineage-highlighted="true"');
    expect(parentHtml).toContain('子会话 2');

    const childHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'zh-CN' },
        React.createElement(AcpSessionCard, {
          session: child,
          runtime: createInitialAcpRuntimeState(),
          isSelected: false,
          parentInfo: sameParentInfo,
          dragPreview: null,
          resizingPreview: null,
          onFocusParentSession: vi.fn(),
          ...baseHandlers,
        }),
      ),
    );
    expect(childHtml).toContain('<button');
    expect(childHtml).toContain('data-testid="acp-lineage-parent-link"');
    expect(childHtml).toContain('↳ 来自 · Master Orchestrator');

    const archChildHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'en-US' },
        React.createElement(AcpSessionCard, {
          session: { ...child, parentSessionId: 'arch-parent' },
          runtime: createInitialAcpRuntimeState(),
          isSelected: false,
          parentInfo: archivedParentInfo,
          dragPreview: null,
          resizingPreview: null,
          ...baseHandlers,
        }),
      ),
    );
    expect(archChildHtml).toContain('<span class="acp-lineage-parent-link acp-lineage-parent-link--muted"');
    expect(archChildHtml).toContain('↳ From · Archived Root (Archived)');
  });
});
