import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  acpRecordToCanvasLayoutItem,
  computeNextAcpCardLayout,
} from '@features/agent/timeline/model/acp-timeline/layout';
import {
  computeDescriptorAutoLayout,
  computeEdgeAdaptedDescriptorLayout,
} from '../src/features/canvas/engine/AutoLayout';
import { computeGroupDragLayouts } from '../src/features/canvas/engine/canvasInteraction';
import { computeRenderedLayoutEntry } from '../src/features/widgets/model/widgetGeometry';
import {
  canvasToViewportPoint,
  clampPinnedPosition,
  clampPinnedSize,
  PINNED_SAFE_INSETS,
  toggleLayoutPinned,
  viewportToCanvasPoint,
} from '../src/features/canvas/engine/pinnedLayout';
import {
  collectVisibleCardNodes,
  renderPulseTopologyCanvas,
  type ActivePulseAnimation,
} from '../src/features/canvas/effects/pulseTopology';
import { resolveCardDescriptors } from '../src/features/canvas';
import { registerWorkspaceCardKinds } from '../src/app/workspace/registerWorkspaceCardKinds';
import { HybridCanvas } from '../src/app/workspace/HybridCanvas';
import { I18nProvider } from '@shared/i18n';
import { THEMES } from '@shared/theme/tokens';
import {
  computePreviewNextPinnedViewportSlot,
  placeCardInPreviewSnapshot,
} from '@platform/preview/previewPlacement';
import type { AcpSessionCardRecord, CanvasLayoutItem, WidgetBundle } from '@contracts';

function makeBundle(
  id: string,
  layoutOverrides: Partial<CanvasLayoutItem> = {},
  options: { defaultPinned?: boolean; w?: number; h?: number; topics?: string[] } = {},
): WidgetBundle {
  const w = options.w ?? layoutOverrides.w ?? 320;
  const h = options.h ?? layoutOverrides.h ?? 180;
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
        defaultPinned: options.defaultPinned ?? false,
        topics: options.topics ?? ['system.cpu'],
        sources: [],
        permissions: { network: [], commands: [] },
        configSchema: {},
        actions: [],
        notificationPresets: [],
        allowAiRead: true,
      },
      viewJs: 'export default function render() { return false; }',
      viewHtml: null,
    },
    state: null,
    allowAiRead: true,
    layout: {
      canvasId: 'default',
      widgetId: id,
      x: 80,
      y: 100,
      w,
      h,
      visible: true,
      zIndex: 1,
      pinned: false,
      ...layoutOverrides,
    },
  };
}

describe('L1: Pinned Floating Card Coordinate Conversion, Clamping, Auto-Layout & Topology (Issue #96)', () => {
  it('converts bidirectionally between canvas coordinates and viewport coordinates without drift', () => {
    const viewports = [
      { offsetX: 0, offsetY: 0, scale: 1 },
      { offsetX: 140, offsetY: -65, scale: 1.5 },
      { offsetX: -220, offsetY: 90, scale: 0.5 },
      { offsetX: 48, offsetY: 112, scale: 1.75 },
    ];

    for (const vp of viewports) {
      const canvasPt = { x: 240, y: 180 };
      const viewportPt = canvasToViewportPoint(canvasPt.x, canvasPt.y, vp);
      expect(viewportPt.x).toBeCloseTo(vp.offsetX + canvasPt.x * vp.scale, 6);
      expect(viewportPt.y).toBeCloseTo(vp.offsetY + canvasPt.y * vp.scale, 6);

      const roundTripped = viewportToCanvasPoint(viewportPt.x, viewportPt.y, vp);
      expect(roundTripped.x).toBeCloseTo(canvasPt.x, 6);
      expect(roundTripped.y).toBeCloseTo(canvasPt.y, 6);
    }
  });

  it('toggles pinned on and off smoothly at the same screen anchor without visual teleporting', () => {
    const viewport = { offsetX: 120, offsetY: -40, scale: 1.5 };
    const viewportSize = { width: 1440, height: 900 };
    const initial: CanvasLayoutItem = {
      canvasId: 'default',
      widgetId: 'card.alpha',
      x: 100,
      y: 120,
      w: 320,
      h: 180,
      visible: true,
      zIndex: 2,
      pinned: false,
    };

    const pinned = toggleLayoutPinned(initial, viewport, true, viewportSize);
    expect(pinned.pinned).toBe(true);
    // Screen x = 120 + 100*1.5 = 270, Screen y = -40 + 120*1.5 = 140 (already inside safe zone)
    expect(pinned.x).toBeCloseTo(270, 2);
    expect(pinned.y).toBeCloseTo(140, 2);

    // Unpin at a different panned/zoomed canvas viewport -> lands under screen (270, 140)
    const pannedViewport = { offsetX: -180, offsetY: 40, scale: 0.8 };
    const unpinned = toggleLayoutPinned(pinned, pannedViewport, false, viewportSize);
    expect(unpinned.pinned).toBe(false);
    expect(unpinned.x).toBeCloseTo((270 - -180) / 0.8, 2);
    expect(unpinned.y).toBeCloseTo((140 - 40) / 0.8, 2);
  });

  it('clamps pinned position and resize strictly within window safe zone clearing top and bottom docks', () => {
    const viewportSize = { width: 1000, height: 700 };
    const outerW = 322;
    const outerH = 212;

    const topLeftClamped = clampPinnedPosition(-50, 10, outerW, outerH, viewportSize);
    expect(topLeftClamped).toEqual({ x: PINNED_SAFE_INSETS.left, y: PINNED_SAFE_INSETS.top });

    const bottomRightClamped = clampPinnedPosition(950, 680, outerW, outerH, viewportSize);
    expect(bottomRightClamped.x).toBe(viewportSize.width - PINNED_SAFE_INSETS.right - outerW);
    expect(bottomRightClamped.y).toBe(viewportSize.height - PINNED_SAFE_INSETS.bottom - outerH);

    // Window shrink clamping with custom measured dock insets
    const shrunk = clampPinnedPosition(
      850,
      580,
      outerW,
      outerH,
      { width: 640, height: 480 },
      { top: 80, bottom: 76, left: 16, right: 16 },
    );
    expect(shrunk.x).toBe(640 - 16 - outerW);
    expect(shrunk.y).toBe(480 - 76 - outerH);

    // Resize clamp prevents growing behind bottom/right docks while obeying minimum card dimensions
    const resized = clampPinnedSize(
      600,
      400,
      500,
      400,
      viewportSize,
      2,
      32,
      PINNED_SAFE_INSETS,
    );
    expect(600 + resized.w + 2).toBeLessThanOrEqual(viewportSize.width - PINNED_SAFE_INSETS.right);
    expect(400 + resized.h + 32).toBeLessThanOrEqual(viewportSize.height - PINNED_SAFE_INSETS.bottom);
  });

  it('skips pinned cards in standard auto-layout while promoting pinned and ACP cards in edge-adapted layout without overlap (Issue #108)', () => {
    const pinnedBundle = makeBundle('card.pinned', {
      x: 820,
      y: 96,
      w: 440,
      h: 240,
      pinned: true,
      zIndex: 9,
    });
    const stageA = makeBundle('card.a', { x: 400, y: 300, w: 340, h: 180, pinned: false, zIndex: 1 });
    const stageB = makeBundle('card.b', { x: 600, y: 400, w: 300, h: 180, pinned: false, zIndex: 2 });

    registerWorkspaceCardKinds();
    for (const strategy of ['grid', 'masonry', 'focus'] as const) {
      const out = computeDescriptorAutoLayout(
        resolveCardDescriptors([pinnedBundle, stageA, stageB], { canvasId: 'default' }),
        strategy,
        undefined,
        'default',
      ).items.map((e) => e.layout);
      expect(out.map((i) => i.widgetId)).toEqual(['card.a', 'card.b']);
      expect(out.every((i) => i.pinned === false)).toBe(true);
    }

    const acpPinned: AcpSessionCardRecord = {
      sessionId: 'acp-pinned',
      canvasId: 'default',
      title: 'Pinned Session',
      engine: 'claude',
      cwd: '/tmp/pinned',
      x: 500,
      y: 220,
      w: 360,
      h: 280,
      visible: true,
      zIndex: 8,
      pinned: true,
      status: 'idle',
      createdAt: 1,
      updatedAt: 1,
    };
    const acpStage: AcpSessionCardRecord = {
      sessionId: 'acp-stage',
      canvasId: 'default',
      title: 'Stage Session',
      engine: 'codex',
      cwd: '/tmp/stage',
      x: 200,
      y: 350,
      w: 360,
      h: 260,
      visible: true,
      zIndex: 3,
      pinned: false,
      status: 'running',
      createdAt: 2,
      updatedAt: 2,
    };

    const edgeOut = computeEdgeAdaptedDescriptorLayout(
      resolveCardDescriptors([pinnedBundle, stageA, stageB, acpStage, acpPinned], {
        canvasId: 'default',
      }),
      'right',
      480,
      800,
      'default',
    );
    expect(edgeOut.map((i) => i.widgetId)).toEqual([
      'card.pinned',
      'acp-pinned',
      'card.a',
      'acp-stage',
      'card.b',
    ]);
    expect(edgeOut.every((i) => i.pinned === false)).toBe(true);
    expect(pinnedBundle.layout?.pinned).toBe(true);
    expect(acpPinned.pinned).toBe(true);
    expect(new Set(edgeOut.map((i) => i.w)).size).toBe(1);
    for (let i = 1; i < edgeOut.length; i += 1) {
      expect(edgeOut[i].y).toBeGreaterThan(edgeOut[i - 1].y + edgeOut[i - 1].h + 32);
    }

    // Deducts open right Agent drawer footprint so cards stay clear of the drawer
    const withDrawer = computeEdgeAdaptedDescriptorLayout(
      resolveCardDescriptors([pinnedBundle, stageA, stageB, acpStage], { canvasId: 'default' }),
      'right',
      900,
      800,
      'default',
      { rightReservedWidth: 426 },
    );
    for (const item of withDrawer) {
      expect(item.x).toBe(16);
      expect(item.x + item.w + 2).toBeLessThanOrEqual(900 - 426 - 16);
    }

    // Horizontal edge (top/bottom) also promotes pinned cards first and includes ACP cards side-by-side
    const topOut = computeEdgeAdaptedDescriptorLayout(
      resolveCardDescriptors([pinnedBundle, stageA, acpStage], { canvasId: 'default' }),
      'top',
      1000,
      360,
      'default',
      { rightReservedWidth: 426 },
    );
    expect(topOut.map((i) => i.widgetId)).toEqual(['card.pinned', 'acp-stage', 'card.a']);
    expect(topOut.every((i) => i.pinned === false)).toBe(true);
    expect(topOut[1].x).toBeGreaterThan(topOut[0].x + topOut[0].w);
    expect(topOut[2].x).toBeGreaterThan(topOut[1].x + topOut[1].w);
  });

  it('moves pinned widgets and ACP sessions between pinned-cards-layer and stage when toggling edge-adapted mode', () => {
    const pinnedWidget = makeBundle('card.monitor', {
      x: 24,
      y: 76,
      w: 440,
      h: 320,
      pinned: true,
      zIndex: 5,
    });
    const stageWidget = makeBundle('card.metrics', {
      x: 64,
      y: 120,
      w: 320,
      h: 180,
      pinned: false,
      zIndex: 1,
    });
    const acpCard: AcpSessionCardRecord = {
      sessionId: 'acp-edge-1',
      canvasId: 'default',
      title: 'Codex · repo',
      engine: 'codex',
      cwd: '/tmp/repo',
      x: 420,
      y: 160,
      w: 360,
      h: 260,
      visible: true,
      zIndex: 2,
      pinned: false,
      status: 'idle',
      createdAt: 1,
      updatedAt: 1,
    };

    const commonProps = {
      activeCanvasId: 'default',
      activeCanvasName: 'Default',
      bundles: [pinnedWidget, stageWidget],
      acpSessions: [acpCard],
      states: {},
      tokens: THEMES.obsidian,
      viewport: { offsetX: 0, offsetY: 0, scale: 1 },
      spaceHeld: false,
      windowHidden: false,
      lowPower: false,
      runningActionKey: null,
      lastActionOutcome: null,
      onViewportChange: vi.fn(),
      onChangeMarqueeMode: vi.fn(),
      onSpaceHeldChange: vi.fn(),
      onLayoutChange: vi.fn(),
      onOpenConfig: vi.fn(),
      onTriggerAction: vi.fn(),
      onTriggerActionById: vi.fn(() => ({ ok: true })),
      onSandboxStateUpdate: vi.fn(),
      onRemixWidget: vi.fn(),
      onRemoveFromCanvas: vi.fn(),
      onExportWidget: vi.fn(),
      onDeleteWidget: vi.fn(),
    };

    const renderMode = (activeEdge: 'right' | null, edgeAutoAdapt: boolean, acpDrawerOpen: boolean) =>
      renderToStaticMarkup(
        React.createElement(
          I18nProvider,
          { locale: 'en-US' },
          React.createElement(HybridCanvas, {
            ...commonProps,
            activeEdge,
            edgeAutoAdapt,
            acpDrawerOpen,
          }),
        ),
      );

    const standardHtml = renderMode(null, false, false);
    const pinnedLayerStart = standardHtml.indexOf('class="pinned-cards-layer"');
    expect(pinnedLayerStart).toBeGreaterThan(-1);
    const standardStageHtml = standardHtml.slice(0, pinnedLayerStart);
    const standardPinnedHtml = standardHtml.slice(pinnedLayerStart);
    expect(standardPinnedHtml).toContain('data-widget-id="card.monitor"');
    expect(standardPinnedHtml).toContain('data-pinned="true"');
    expect(standardStageHtml).not.toContain('data-widget-id="card.monitor"');
    expect(standardStageHtml).toContain('data-session-id="acp-edge-1"');

    const adaptedHtml = renderMode('right', true, true);
    const adaptedPinnedStart = adaptedHtml.indexOf('class="pinned-cards-layer"');
    const adaptedStageHtml = adaptedHtml.slice(0, adaptedPinnedStart);
    const adaptedPinnedHtml = adaptedHtml.slice(adaptedPinnedStart);
    expect(adaptedHtml).toContain('data-edge-adapted="true"');
    expect(adaptedHtml).toContain('data-edge-right-reserve="426"');
    expect(adaptedPinnedHtml).not.toContain('data-widget-id=');
    expect(adaptedPinnedHtml).not.toContain('data-session-id=');
    expect(adaptedStageHtml).toContain('data-widget-id="card.monitor"');
    expect(adaptedStageHtml).toContain('data-edge-pinned-promoted="true"');
    expect(adaptedStageHtml).toContain('data-session-id="acp-edge-1"');
    expect(adaptedStageHtml.indexOf('data-widget-id="card.monitor"')).toBeLessThan(
      adaptedStageHtml.indexOf('data-widget-id="card.metrics"'),
    );
  });

  it('places defaultPinned widgets inside safe viewport slots and isolates stage vs pinned collisions', () => {
    const existingStage = makeBundle('card.stage', { x: 60, y: 80, w: 340, h: 200, pinned: false });
    const existingPinned = makeBundle('card.pinned.existing', {
      x: 924,
      y: 72,
      w: 320,
      h: 180,
      pinned: true,
      zIndex: 5,
    });

    const pinnedSlot = placeCardInPreviewSnapshot({
      args: {
        canvasId: 'default',
        kind: 'widget',
        size: { w: 320, h: 180 },
        pinned: true,
        extraChromeHeight: 0,
        excludeWidgetId: 'card.pinned.new',
        viewportSize: { width: 1280, height: 800 },
      },
      widgets: [existingStage.package, existingPinned.package],
      layouts: [existingStage.layout!, existingPinned.layout!],
      acpSessions: [],
    });
    expect(pinnedSlot.pinned).toBe(true);
    expect(pinnedSlot.y).toBeGreaterThanOrEqual(PINNED_SAFE_INSETS.top);
    expect(pinnedSlot.x + pinnedSlot.w + 2).toBeLessThanOrEqual(1280 - PINNED_SAFE_INSETS.right);
    expect(pinnedSlot.zIndex).toBe(6);

    // Stage card placement should still take origin (60, 80) when only a pinned card sits at (60, 80)
    const pinnedAtOrigin = makeBundle('card.pinned.origin', {
      x: 60,
      y: 80,
      w: 320,
      h: 180,
      pinned: true,
    });
    const nextStage = placeCardInPreviewSnapshot({
      args: {
        canvasId: 'default',
        kind: 'widget',
        size: { w: 320, h: 180 },
        pinned: false,
        excludeWidgetId: 'card.stage.next',
      },
      widgets: [pinnedAtOrigin.package],
      layouts: [pinnedAtOrigin.layout!],
      acpSessions: [],
    });
    expect(nextStage.pinned).toBe(false);
    expect(nextStage.x).toBe(60);
    expect(nextStage.y).toBe(80);

    // Pinned viewport helper returns clamped non-overlapping slots
    const extraSlot = computePreviewNextPinnedViewportSlot(
      [{ x: 942, y: 72, width: 322, height: 212 }],
      322,
      212,
      { width: 1280, height: 800 },
    );
    expect(extraSlot.y).toBeGreaterThanOrEqual(PINNED_SAFE_INSETS.top);
  });

  it('preserves pinned across group drag, RenderedLayoutEntry, and ACP card conversion', () => {
    const moved = computeGroupDragLayouts(
      [
        {
          widgetId: 'card.stage',
          origX: 60,
          origY: 80,
          w: 300,
          h: 180,
          zIndex: 1,
          pinned: false,
        },
      ],
      25,
      -15,
      'default',
    );
    expect(moved[0].pinned).toBe(false);

    const acpPinned: AcpSessionCardRecord = {
      sessionId: 'acp-pinned',
      canvasId: 'default',
      title: 'Claude Pinned',
      engine: 'claude',
      cwd: '/tmp/repo',
      x: 420,
      y: 120,
      w: 360,
      h: 280,
      visible: true,
      zIndex: 7,
      pinned: true,
      status: 'idle',
      createdAt: 1,
      updatedAt: 1,
    };
    expect(acpRecordToCanvasLayoutItem(acpPinned).pinned).toBe(true);

    // ACP stage slot ignores pinned ACP cards at stage origin
    const nextAcpSlot = computeNextAcpCardLayout([], [{ ...acpPinned, x: 60, y: 80 }], 'default');
    expect(nextAcpSlot.x).toBe(60);
    expect(nextAcpSlot.y).toBe(80);

    const rendered = computeRenderedLayoutEntry({
      canvasId: 'default',
      widgetId: 'card.x',
      x: 100,
      y: 120,
      w: 320,
      h: 180,
      visible: true,
      zIndex: 4,
      pinned: true,
    });
    expect(rendered.pinned).toBe(true);
  });

  it('computes PulseOverlay anchors for pinned cards at fixed viewport coordinates with scale=1', () => {
    const pinnedBundle = makeBundle(
      'card.pinned.pulse',
      { x: 900, y: 110, w: 300, h: 160, pinned: true },
      { topics: ['system.alerts'] },
    );
    const stageBundle = makeBundle(
      'card.stage.pulse',
      { x: 100, y: 100, w: 300, h: 160, pinned: false },
      { topics: ['system.cpu'] },
    );

    const viewport = { offsetX: 250, offsetY: -120, scale: 1.6 };
    registerWorkspaceCardKinds();
    const nodes = collectVisibleCardNodes(
      resolveCardDescriptors([pinnedBundle, stageBundle], { canvasId: 'default' }),
      undefined,
      { viewportSize: { width: 1280, height: 800 } },
    );
    expect(nodes.find((n) => n.widgetId === 'card.pinned.pulse')?.pinned).toBe(true);
    expect(nodes.find((n) => n.widgetId === 'card.stage.pulse')?.pinned).toBe(false);

    const drawnArcs: Array<{ x: number; y: number }> = [];
    const movedTo: Array<{ x: number; y: number }> = [];
    const mockCtx = {
      setTransform: vi.fn(),
      clearRect: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn((x: number, y: number) => movedTo.push({ x, y })),
      bezierCurveTo: vi.fn(),
      arc: vi.fn((x: number, y: number) => drawnArcs.push({ x, y })),
      stroke: vi.fn(),
      fill: vi.fn(),
      setLineDash: vi.fn(),
      strokeStyle: '',
      fillStyle: '',
      lineWidth: 1,
      globalAlpha: 1,
    } as unknown as CanvasRenderingContext2D;

    const pulse: ActivePulseAnimation = {
      id: 1,
      key: 'hub->card.pinned.pulse',
      kind: 'hub-to-widget',
      topic: 'system.alerts',
      sourceWidgetId: null,
      targetWidgetId: 'card.pinned.pulse',
      color: '#3b82f6',
      startedAtMs: 100,
      durationMs: 1200,
    };

    renderPulseTopologyCanvas({
      ctx: mockCtx,
      width: 1280,
      height: 800,
      dpr: 1,
      visibleNodes: nodes,
      activePulses: [pulse],
      hoverEdges: [
        {
          key: 'hover',
          kind: 'hub-to-widget',
          topic: 'system.alerts',
          sourceWidgetId: null,
          targetWidgetId: 'card.pinned.pulse',
        },
      ],
      viewport,
      stageOrigin: { x: 0, y: 0 },
      hubOrigin: { x: 640, y: 40 },
      tokens: THEMES.obsidian,
      nowMs: 250,
      reducedMotion: true,
    });

    // Hover edge anchor must hit pinned viewport box x >= 900, NOT projected (250 + 900 * 1.6 = 1690)
    expect(drawnArcs.length).toBe(1);
    expect(drawnArcs[0].x).toBeGreaterThanOrEqual(900);
    expect(drawnArcs[0].x).toBeLessThanOrEqual(1202);
    expect(drawnArcs[0].y).toBeGreaterThanOrEqual(110);
    expect(drawnArcs[0].y).toBeLessThanOrEqual(110 + 160 + 32);
  });
});
