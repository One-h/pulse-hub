import fs from 'node:fs';
import type { WidgetBundle } from '@contracts';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { VisibleWidgetNode } from '../src/features/canvas/effects/pulseTopology';
import { renderPulseTopologyCanvas } from '../src/features/canvas/effects/pulseTopology';
import {
  drawStaticLineageEdges,
  type StaticLineageEdge,
} from '../src/features/agent/lineage/model/acpLineageOverlay';
import { toCssTransform, type ViewportState } from '../src/features/canvas/engine/Viewport';
import { BottomDock } from '../src/app/workspace/BottomDock';
import { HybridCanvas } from '../src/app/workspace/HybridCanvas';
import { PulseOverlayCanvas } from '../src/features/canvas/effects/PulseOverlayCanvas';
import { SemanticCardShell } from '../src/features/canvas/components/SemanticCardShell';
import {
  createWheelFrameCoalescer,
  shouldCommitFastPathZoom,
  WHEEL_IDLE_COMMIT_MS,
} from '../src/features/canvas/gestures/wheelZoom';
import { I18nProvider } from '@shared/i18n';
import { createViewportStore } from '../src/features/canvas/model/viewportStore';
import { THEMES } from '@shared/theme/tokens';

function makeSampleBundle(id = 'com.pulsehub.fastpath-sample'): WidgetBundle {
  return {
    package: {
      manifest: {
        schemaVersion: '1.0',
        id,
        name: 'Fastpath Card',
        version: '1.0.0',
        author: 'pulse-hub',
        renderer: 'schema',
        defaultSize: { w: 320, h: 200 },
        topics: ['system.pulse'],
        sources: [],
        permissions: { network: [] },
        configSchema: {},
        actions: [],
      },
      logicJs: null,
      viewHtml: null,
    },
    layout: {
      canvasId: 'default',
      widgetId: id,
      x: 80,
      y: 80,
      w: 320,
      h: 200,
      visible: true,
      zIndex: 1,
    },
    state: {
      widgetId: id,
      state: { title: 'Fastpath Card', badge: 'ok' },
      updatedAt: 1765000000000,
    },
    allowAiRead: true,
  };
}

describe('L1: Canvas Pan/Zoom DOM Fast Path, Viewport Isolation & Reflow Elimination (#324)', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('isolates live fast-path updates from React commit subscribers in ViewportStore', () => {
    const store = createViewportStore({ offsetX: 0, offsetY: 0, scale: 1 });
    const commitListener = vi.fn();
    const liveListener = vi.fn();

    const unsubCommit = store.subscribe(commitListener);
    const unsubLive = store.subscribeLive(liveListener);

    store.setLive({ offsetX: 40, offsetY: -25, scale: 1 });
    store.setLive({ offsetX: 90, offsetY: -50, scale: 1 });
    store.setLive({ offsetX: 110, offsetY: -60, scale: 0.85 });

    expect(liveListener).toHaveBeenCalledTimes(3);
    expect(commitListener).toHaveBeenCalledTimes(0);
    expect(store.getSnapshot()).toEqual({ offsetX: 0, offsetY: 0, scale: 1 });
    expect(store.getZoomPercent()).toBe(100);
    expect(store.getLiveViewport()).toEqual({ offsetX: 110, offsetY: -60, scale: 0.85 });

    store.commit(store.getLiveViewport());
    expect(commitListener).toHaveBeenCalledTimes(1);
    expect(store.getSnapshot()).toEqual({ offsetX: 110, offsetY: -60, scale: 0.85 });
    expect(store.getZoomPercent()).toBe(85);

    unsubCommit();
    unsubLive();
  });

  it('commits immediately only when crossing semantic LOD or zoom pass-through thresholds', () => {
    expect(shouldCommitFastPathZoom(1.0, 0.82, 'detail', false)).toBe(false);
    expect(shouldCommitFastPathZoom(0.82, 0.76, 'detail', false)).toBe(false);
    expect(shouldCommitFastPathZoom(1.0, 0.74, 'detail', false)).toBe(true);
    expect(shouldCommitFastPathZoom(0.74, 0.58, 'detail', false)).toBe(false);
    expect(shouldCommitFastPathZoom(0.74, 0.76, 'detail', false)).toBe(true);
    expect(shouldCommitFastPathZoom(0.74, 0.5, 'detail', false)).toBe(true);
    expect(shouldCommitFastPathZoom(0.45, 0.34, 'summary', false)).toBe(false);
    expect(shouldCommitFastPathZoom(0.45, 0.24, 'summary', false)).toBe(true);
    expect(shouldCommitFastPathZoom(0.22, 0.14, 'overview', false)).toBe(false);
    expect(shouldCommitFastPathZoom(0.22, 0.34, 'overview', false)).toBe(true);
    expect(shouldCommitFastPathZoom(1.0, 0.4, 'detail', true)).toBe(false);
  });

  it('coalesces same-frame wheel pan & zoom events into a single rAF fast-path update and commits after idle', () => {
    vi.useFakeTimers();
    let rafQueue: Array<(now: number) => void> = [];
    let nextRafId = 1;
    vi.stubGlobal('window', {
      requestAnimationFrame: (cb: (now: number) => void) => {
        rafQueue.push(cb);
        return nextRafId++;
      },
      cancelAnimationFrame: () => {
        rafQueue = [];
      },
      setTimeout: globalThis.setTimeout,
      clearTimeout: globalThis.clearTimeout,
    });

    const viewportRef = { current: { offsetX: 0, offsetY: 0, scale: 1 } };
    const committedViewportRef = { current: { offsetX: 0, offsetY: 0, scale: 1 } };
    const committedLodRef = { current: 'detail' as const };
    const fastPathCalls: ViewportState[] = [];
    const commitCalls: ViewportState[] = [];
    const activityCalls: boolean[] = [];

    const coalescer = createWheelFrameCoalescer({
      viewportRef,
      committedViewportRef,
      committedLodRef,
      viewportSizeRef: { current: { width: 1280, height: 800 } },
      rightReservedWidthRef: { current: 0 },
      activeEdgeRef: { current: null },
      isEdgeAdaptedRef: { current: false },
      cardsRef: { current: [] },
      cardFrameRefs: { current: new Map() },
      onViewportChangeRef: { current: vi.fn() },
      onFastPathViewportRef: {
        current: (nextOrUpdater) => {
          const next =
            typeof nextOrUpdater === 'function'
              ? nextOrUpdater(viewportRef.current)
              : nextOrUpdater;
          viewportRef.current = next;
          fastPathCalls.push(next);
          return next;
        },
      },
      onCommitFastPathViewportRef: {
        current: (nextOverride) => {
          const finalVp = nextOverride ?? viewportRef.current;
          committedViewportRef.current = finalVp;
          commitCalls.push(finalVp);
        },
      },
      onFastPathStageActivityRef: {
        current: (active) => {
          activityCalls.push(active);
        },
      },
    });

    // Queue 4 pan increments + 1 small zoom within the same frame
    coalescer.queuePan(10, 5);
    coalescer.queuePan(15, 10);
    coalescer.queuePan(5, -5);
    coalescer.queueZoom(0.9, 640, 400);

    // Zero fast-path or commit dispatches before rAF fires
    expect(rafQueue.length).toBe(1);
    expect(fastPathCalls.length).toBe(0);
    expect(commitCalls.length).toBe(0);

    // Flush single animation frame -> exactly 1 fast-path update
    const cb = rafQueue.shift()!;
    cb(16);
    expect(fastPathCalls.length).toBe(1);
    expect(fastPathCalls[0].scale).toBeCloseTo(0.9, 4);
    expect(commitCalls.length).toBe(0);
    expect(activityCalls).toEqual([true]);

    // Idle timeout commits once and clears stage interacting activity
    vi.advanceTimersByTime(WHEEL_IDLE_COMMIT_MS + 5);
    expect(commitCalls.length).toBe(1);
    expect(commitCalls[0].scale).toBeCloseTo(0.9, 4);
    expect(activityCalls).toEqual([true, false]);

    // Crossing LOD threshold commits immediately on rAF without waiting for idle timer
    coalescer.queueZoom(0.5, 640, 400);
    expect(rafQueue.length).toBe(1);
    rafQueue.shift()!(32);
    expect(commitCalls.length).toBe(2);
    expect(commitCalls[1].scale).toBeCloseTo(0.45, 4);

    coalescer.dispose();
  });

  it('drives SemanticCardShell inverse scaling via --ph-stage-scale CSS variables without zoomScale prop', () => {
    const css = fs.readFileSync(
      path.join(process.cwd(), 'src/features/canvas/components/canvas-semantic-zoom.css'),
      'utf8',
    );
    expect(css).toContain('--ph-stage-scale');
    expect(css).toMatch(/\.semantic-card-shell--summary\s*\{[\s\S]*--ph-sz-title-px:\s*min\(/);
    expect(css).toMatch(/\.semantic-card-shell--overview\s*\{[\s\S]*--ph-sz-title-px:\s*min\(/);

    const shellHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'en-US' },
        React.createElement(SemanticCardShell, {
          cardId: 'card-1',
          lod: 'summary',
          width: 360,
          height: 240,
          model: {
            category: 'acp',
            tone: 'accent',
            iconKind: 'acp-running',
            title: 'Fastpath Session',
            badgeLabel: 'Running',
            secondaryBadgeLabel: null,
            summaryText: 'Testing CSS variable driven semantic shell.',
            primaryMetricValue: null,
            primaryMetricLabel: null,
            metaText: null,
          },
          onDragStart: vi.fn(),
          onDiveIn: vi.fn(),
        }),
      ),
    );
    expect(shellHtml).toContain('--ph-sz-card-h:240px');
    expect(shellHtml).not.toContain('--ph-sz-title-px:');
    expect(shellHtml).not.toContain('--ph-sz-scale:');

    const stageHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'en-US' },
        React.createElement(HybridCanvas, {
          activeCanvasId: 'default',
          bundles: [makeSampleBundle()],
          tokens: THEMES.obsidian,
          viewport: { offsetX: 24, offsetY: -12, scale: 0.42 },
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
        }),
      ),
    );
    expect(stageHtml).toContain('--ph-stage-scale:0.42');
    expect(stageHtml).toContain(toCssTransform({ offsetX: 24, offsetY: -12, scale: 0.42 }));

    const widgetFrameSrc = fs.readFileSync(
      path.join(process.cwd(), 'src/features/widgets/frame/WidgetCardFrame.tsx'),
      'utf8',
    );
    const acpCardSrc = fs.readFileSync(
      path.join(process.cwd(), 'src/features/agent/session/components/AcpSessionCard.tsx'),
      'utf8',
    );
    expect(widgetFrameSrc).not.toContain('zoomScale');
    expect(acpCardSrc).not.toContain('zoomScale');
  });

  it('decouples AppWorkspaceContext from viewport state and wraps BottomDock / PulseOverlayCanvas with React.memo', () => {
    const workspaceSrc = fs.readFileSync(
      path.join(process.cwd(), 'src/app/AppWorkspaceContext.tsx'),
      'utf8',
    );
    const canvasViewportSrc = fs.readFileSync(
      path.join(process.cwd(), 'src/features/canvas/hooks/useCanvasViewport.ts'),
      'utf8',
    );
    const bottomDockSrc = fs.readFileSync(
      path.join(process.cwd(), 'src/app/workspace/BottomDock.tsx'),
      'utf8',
    );

    expect(canvasViewportSrc).not.toMatch(/useState<ViewportState>/);
    expect(workspaceSrc).not.toContain('useCommittedViewport');
    expect(bottomDockSrc).toContain('React.memo');
    expect(bottomDockSrc).toContain('useViewportZoomPercent');
    expect(typeof (BottomDock as unknown as { $$typeof?: symbol }).$$typeof).toBe('symbol');
    expect(typeof (PulseOverlayCanvas as unknown as { $$typeof?: symbol }).$$typeof).toBe('symbol');
  });

  it('eliminates DOM wildcard selectors and keeps will-change scoped to active stage interaction', () => {
    const canvasCss = fs.readFileSync(
      path.join(process.cwd(), 'src/features/canvas/components/canvas.css'),
      'utf8',
    );
    const pinnedCss = fs.readFileSync(
      path.join(process.cwd(), 'src/features/canvas/components/pinned-cards.css'),
      'utf8',
    );
    const baseCss = fs.readFileSync(
      path.join(process.cwd(), 'src/shared/theme/base.css'),
      'utf8',
    );

    expect(canvasCss).not.toContain('.hybrid-canvas-stage *');
    expect(pinnedCss).not.toContain('.pinned-cards-layer *');
    expect(baseCss).not.toContain('body.ph-canvas-interacting *');

    const restingStageBlock = canvasCss.match(/\.hybrid-canvas-stage\s*\{[^}]*\}/)?.[0] ?? '';
    expect(restingStageBlock).not.toContain('will-change');

    const interactingStageBlock =
      canvasCss.match(/\.hybrid-canvas-stage\.is-stage-interacting\s*\{[^}]*\}/)?.[0] ?? '';
    expect(interactingStageBlock).toMatch(/will-change:\s*transform/);
  });

  it('projects PulseOverlayCanvas topology with pure math and 0 getBoundingClientRect/querySelector calls during pan/zoom', () => {
    const pulseSrc = fs.readFileSync(
      path.join(process.cwd(), 'src/features/canvas/effects/PulseOverlayCanvas.tsx'),
      'utf8',
    );
    expect(pulseSrc).toContain('chromeGeometryRef');
    expect(pulseSrc).toContain('measuredCardSizesRef');
    expect(pulseSrc).toContain('syncViewport:');

    // Draw frame with 16 visible nodes & 15 lineage edges using pure math projection
    const nodes: VisibleWidgetNode[] = Array.from({ length: 16 }, (_, idx) => ({
      widgetId: `card-${idx}`,
      topics: [],
      sourceTopics: [],
      box: {
        x: 60 + (idx % 4) * 380,
        y: 80 + Math.floor(idx / 4) * 280,
        width: 320,
        height: 220,
      },
      pinned: false,
    }));
    const lineageEdges: StaticLineageEdge[] = Array.from({ length: 15 }, (_, idx) => ({
      key: `edge-${idx}`,
      parentSessionId: `card-${Math.floor(idx / 3)}`,
      childSessionId: `card-${idx + 1}`,
      edgeKind: idx % 2 === 0 ? 'session' : 'artifact',
      highlighted: false,
      highlightIntensity: 0,
      childStatus: 'done',
      revealProgress: 1,
    }));

    const moveToCalls: Array<[number, number]> = [];
    const mockCtx = {
      setTransform: vi.fn(),
      clearRect: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
      beginPath: vi.fn(),
      closePath: vi.fn(),
      moveTo: vi.fn((x: number, y: number) => moveToCalls.push([x, y])),
      lineTo: vi.fn(),
      arc: vi.fn(),
      arcTo: vi.fn(),
      quadraticCurveTo: vi.fn(),
      bezierCurveTo: vi.fn(),
      stroke: vi.fn(),
      fill: vi.fn(),
      setLineDash: vi.fn(),
      strokeStyle: '',
      fillStyle: '',
      lineWidth: 1,
      lineCap: 'round',
      lineJoin: 'round',
      globalAlpha: 1,
    } as unknown as CanvasRenderingContext2D;

    renderPulseTopologyCanvas({
      ctx: mockCtx,
      width: 1280,
      height: 800,
      dpr: 1,
      activePulses: [],
      hoverEdges: [],
      overlayPainters: [
        (screenBoxById) =>
          drawStaticLineageEdges(
            mockCtx,
            lineageEdges,
            screenBoxById,
            THEMES.obsidian,
            1000,
            false,
          ),
      ],
      visibleNodes: nodes,
      viewport: { offsetX: 120, offsetY: -80, scale: 0.75 },
      stageOrigin: { x: 0, y: 0 },
      hubOrigin: { x: 80, y: 44 },
      tokens: THEMES.obsidian,
      nowMs: 1000,
      reducedMotion: false,
    });

    expect(moveToCalls.length).toBeGreaterThan(0);
    const firstPassMoves = [...moveToCalls];
    moveToCalls.length = 0;

    renderPulseTopologyCanvas({
      ctx: mockCtx,
      width: 1280,
      height: 800,
      dpr: 1,
      activePulses: [],
      hoverEdges: [],
      overlayPainters: [
        (screenBoxById) =>
          drawStaticLineageEdges(
            mockCtx,
            lineageEdges,
            screenBoxById,
            THEMES.obsidian,
            1016,
            false,
          ),
      ],
      visibleNodes: nodes,
      viewport: { offsetX: 220, offsetY: -30, scale: 0.75 },
      stageOrigin: { x: 0, y: 0 },
      hubOrigin: { x: 80, y: 44 },
      tokens: THEMES.obsidian,
      nowMs: 1016,
      reducedMotion: false,
    });

    // Pure math pan shifts all projected coordinates by exactly (+100, +50)
    expect(moveToCalls.length).toBe(firstPassMoves.length);
    expect(moveToCalls[0][0] - firstPassMoves[0][0]).toBeCloseTo(100, 1);
    expect(moveToCalls[0][1] - firstPassMoves[0][1]).toBeCloseTo(50, 1);
  });
});
