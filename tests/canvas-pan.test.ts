import fs from 'node:fs';
import type { WidgetBundle } from '@contracts';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { panViewport, toCssTransform, zoomViewportAt } from '../src/features/canvas/engine/Viewport';
import { BottomDock } from '../src/features/canvas/components/BottomDock';
import { HybridCanvas, isCanvasPanTarget } from '../src/features/canvas/components/HybridCanvas';
import { I18nProvider } from '@shared/i18n';
import { THEMES } from '@shared/theme/tokens';

function makeFakeElement(classes: string[]): EventTarget {
  return {
    classList: {
      contains: (token: string) => classes.includes(token),
    },
  } as unknown as EventTarget;
}

function makeSampleBundle(id = 'com.pulsehub.pan-sample'): WidgetBundle {
  return {
    package: {
      manifest: {
        schemaVersion: '1.0',
        id,
        name: 'Sample Card',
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
      state: { title: 'Sample Card', badge: 'ok' },
      updatedAt: 1765000000000,
    },
    allowAiRead: true,
  };
}

describe('L1: Canvas Stage Pointer Pass-Through, Unified Default Pan & Dock Contract', () => {
  it('sets grab cursor on .hybrid-canvas-root, crosshair on marquee, and pointer pass-through on stage in CSS', () => {
    const css = [
      fs.readFileSync(path.join(process.cwd(), 'src/features/canvas/components/canvas.css'), 'utf8'),
      fs.readFileSync(path.join(process.cwd(), 'src/features/widgets/frame/widget-frame.css'), 'utf8'),
    ].join('\n');

    const rootBlock = css.match(/\.hybrid-canvas-root\s*\{[^}]*\}/)?.[0] ?? '';
    expect(rootBlock).toMatch(/touch-action:\s*none/);
    expect(rootBlock).toMatch(/cursor:\s*grab/);

    const panningBlock = css.match(/\.hybrid-canvas-root\.is-panning[\s\S]*?\{[^}]*\}/)?.[0] ?? '';
    expect(panningBlock).toMatch(/cursor:\s*grabbing/);

    const marqueeBlock =
      css.match(/\.hybrid-canvas-root\.mode-marquee[\s\S]*?\{[^}]*\}/)?.[0] ?? '';
    expect(marqueeBlock).toMatch(/cursor:\s*crosshair/);

    const interactingBlock =
      css.match(/\.hybrid-canvas-root\.canvas-interacting\s*\{[^}]*\}/)?.[0] ?? '';
    expect(interactingBlock).toMatch(/user-select:\s*none/);

    const stageBlock = css.match(/\.hybrid-canvas-stage\s*\{[^}]*\}/)?.[0] ?? '';
    expect(stageBlock).toMatch(/pointer-events:\s*none/);

    const widgetBlock = css.match(/\.widget-frame\s*\{[^}]*\}/)?.[0] ?? '';
    expect(widgetBlock).toMatch(/pointer-events:\s*auto/);

    expect(css).not.toContain('.mode-select');
    expect(css).not.toContain('.mode-pan');
  });

  it('recognizes .hybrid-canvas-root and .hybrid-canvas-stage as valid pan targets while excluding card elements', () => {
    const rootTarget = makeFakeElement(['hybrid-canvas-root']);
    const stageTarget = makeFakeElement(['hybrid-canvas-stage']);
    const cardTarget = makeFakeElement(['widget-frame']);
    const dragBarTarget = makeFakeElement(['widget-drag-bar']);
    const contentTarget = makeFakeElement(['widget-content']);

    expect(isCanvasPanTarget(rootTarget, rootTarget)).toBe(true);
    expect(isCanvasPanTarget(stageTarget, rootTarget)).toBe(true);
    expect(isCanvasPanTarget(rootTarget, stageTarget)).toBe(true);

    expect(isCanvasPanTarget(cardTarget, rootTarget)).toBe(false);
    expect(isCanvasPanTarget(dragBarTarget, rootTarget)).toBe(false);
    expect(isCanvasPanTarget(contentTarget, rootTarget)).toBe(false);
    expect(isCanvasPanTarget(null, rootTarget)).toBe(false);
  });

  it('renders unified default, marquee, and space-pan modes on HybridCanvas and preserves zoom scale during pans', () => {
    const baseProps = {
      activeCanvasId: 'default',
      bundles: [makeSampleBundle()],
      states: {},
      tokens: THEMES.obsidian,
      viewport: { offsetX: 48, offsetY: -24, scale: 0.75 },
      windowHidden: false,
      lowPower: false,
      pulseSignal: null,
      runningActionKey: null,
      lastActionOutcome: null,
      onViewportChange: vi.fn(),
      onChangeMarqueeMode: vi.fn(),
      onSpaceHeldChange: vi.fn(),
      onLayoutChange: vi.fn(),
      onOpenConfig: vi.fn(),
      onTriggerAction: vi.fn(),
      onTriggerActionById: vi.fn().mockReturnValue({ ok: true }),
      onSandboxStateUpdate: vi.fn(),
      onRemixWidget: vi.fn(),
      onRemoveFromCanvas: vi.fn(),
      onExportWidget: vi.fn(),
      onDeleteWidget: vi.fn(),
    };

    const defaultHtml = renderToStaticMarkup(
      React.createElement(HybridCanvas, {
        ...baseProps,
        marqueeMode: false,
        spaceHeld: false,
      }),
    );

    expect(defaultHtml).toContain('hybrid-canvas-root mode-default');
    expect(defaultHtml).toContain('data-canvas-mode="default"');
    expect(defaultHtml).toContain('class="hybrid-canvas-stage"');
    expect(defaultHtml).toContain('translate3d(48px, -24px, 0) scale(0.75)');
    expect(defaultHtml).toContain('data-widget-id="com.pulsehub.pan-sample"');

    const marqueeHtml = renderToStaticMarkup(
      React.createElement(HybridCanvas, {
        ...baseProps,
        marqueeMode: true,
        spaceHeld: false,
      }),
    );
    expect(marqueeHtml).toContain('hybrid-canvas-root mode-marquee');
    expect(marqueeHtml).toContain('data-canvas-mode="marquee"');

    const spacePanHtml = renderToStaticMarkup(
      React.createElement(HybridCanvas, {
        ...baseProps,
        marqueeMode: true,
        spaceHeld: true,
      }),
    );
    expect(spacePanHtml).toContain('mode-space-pan is-space-pan');
    expect(spacePanHtml).toContain('data-canvas-mode="space-pan"');

    const dockDefaultHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'zh-CN' },
        React.createElement(BottomDock, {
          viewport: { offsetX: 0, offsetY: 0, scale: 1 },
          marqueeMode: false,
          selectedCount: 0,
          canvases: [{ id: 'default', name: '默认画布', sortOrder: 0 }],
          activeCanvasId: 'default',
          bundles: [],
          galleryBusyId: null,
          onViewportChange: vi.fn(),
          onToggleMarqueeMode: vi.fn(),
          onResetViewport: vi.fn(),
          onAutoLayout: vi.fn(),
          onSelectCanvas: vi.fn(),
          onCreateCanvas: vi.fn(),
          onRenameCanvas: vi.fn(),
          onDeleteCanvas: vi.fn(),
          onAddWidgetToCanvas: vi.fn(),
          onRemoveWidgetFromCanvas: vi.fn(),
          onInstallBuiltinWidget: vi.fn().mockResolvedValue(undefined),
          onInstallAllBuiltinWidgets: vi.fn().mockResolvedValue(undefined),
        }),
      ),
    );
    expect(dockDefaultHtml).toContain('data-canvas-marquee-toggle="true"');
    expect(dockDefaultHtml).toContain('aria-pressed="false"');
    expect(dockDefaultHtml).toContain('框选');
    expect(dockDefaultHtml).not.toContain('data-canvas-mode-btn="select"');
    expect(dockDefaultHtml).not.toContain('data-canvas-mode-btn="pan"');

    const zoomedOut = zoomViewportAt({ offsetX: 0, offsetY: 0, scale: 1 }, 0.75, 400, 300);
    const pannedAfterZoom = panViewport(zoomedOut, 120, -65);
    expect(pannedAfterZoom.scale).toBe(0.75);
    expect(pannedAfterZoom.offsetX).toBeCloseTo(zoomedOut.offsetX + 120, 4);
    expect(pannedAfterZoom.offsetY).toBeCloseTo(zoomedOut.offsetY - 65, 4);
    expect(toCssTransform(pannedAfterZoom)).toContain('scale(0.75)');
  });

  it('marks Living Graph small card wheel capture inactive by default or when canvas scale < 0.75', () => {
    const graphBundle: WidgetBundle = {
      package: {
        manifest: {
          schemaVersion: '1.0',
          id: 'com.pulsehub.artifact.graph-pan-sample',
          name: 'Graph Sample',
          version: '1.0.0',
          author: 'pulse-hub',
          renderer: 'schema',
          defaultSize: { w: 420, h: 280 },
          topics: [],
          sources: [],
          permissions: { network: [] },
          configSchema: {},
          actions: [],
          artifact: {
            kind: 'graph',
            artifactId: 'graph-pan-sample',
            version: 1,
          },
        },
        logicJs: null,
        viewHtml: null,
      },
      layout: {
        canvasId: 'default',
        widgetId: 'com.pulsehub.artifact.graph-pan-sample',
        x: 80,
        y: 80,
        w: 420,
        h: 280,
        visible: true,
        zIndex: 1,
      },
      state: {
        widgetId: 'com.pulsehub.artifact.graph-pan-sample',
        state: {
          artifactId: 'graph-pan-sample',
          activeBranchId: 'main',
          branches: [{ branchId: 'main', title: 'Main' }],
          ops: [
            {
              seq: 1,
              branchId: 'main',
              ts: 1765000000000,
              actor: 'Agent',
              op: { op: 'add_node', id: 'n1', title: 'Root Node', status: 'active' },
            },
          ],
        },
        updatedAt: 1765000000000,
      },
      allowAiRead: true,
    };

    const baseProps = {
      activeCanvasId: 'default',
      bundles: [graphBundle],
      tokens: THEMES.obsidian,
      marqueeMode: false,
      spaceHeld: false,
      windowHidden: false,
      lowPower: false,
      pulseSignal: null,
      runningActionKey: null,
      lastActionOutcome: null,
      onViewportChange: vi.fn(),
      onChangeMarqueeMode: vi.fn(),
      onSpaceHeldChange: vi.fn(),
      onLayoutChange: vi.fn(),
      onOpenConfig: vi.fn(),
      onTriggerAction: vi.fn(),
      onTriggerActionById: vi.fn().mockReturnValue({ ok: true }),
      onSandboxStateUpdate: vi.fn(),
      onRemixWidget: vi.fn(),
      onRemoveFromCanvas: vi.fn(),
      onExportWidget: vi.fn(),
      onDeleteWidget: vi.fn(),
    };

    const normalHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'en-US' },
        React.createElement(HybridCanvas, {
          ...baseProps,
          viewport: { offsetX: 0, offsetY: 0, scale: 1 },
        }),
      ),
    );
    expect(normalHtml).toContain('data-graph-wheel-active="false"');

    const zoomedOutHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'en-US' },
        React.createElement(HybridCanvas, {
          ...baseProps,
          viewport: { offsetX: 0, offsetY: 0, scale: 0.6 },
        }),
      ),
    );
    expect(zoomedOutHtml).toContain('data-graph-wheel-active="false"');
  });
});
