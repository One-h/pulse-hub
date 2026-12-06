import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { panViewport, toCssTransform, zoomViewportAt } from '../src/canvas-runtime/Viewport';
import { HybridCanvas, isCanvasPanTarget } from '../src/components/HybridCanvas';
import type { WidgetBundleDto } from '../src/generated/protocol';
import { THEMES } from '../src/theme/tokens';

function makeFakeElement(classes: string[]): EventTarget {
  return {
    classList: {
      contains: (token: string) => classes.includes(token),
    },
  } as unknown as EventTarget;
}

function makeSampleBundle(id = 'com.pulsehub.pan-sample'): WidgetBundleDto {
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
  };
}

describe('L1: Canvas Stage Pointer Pass-Through & Pan Target Contract', () => {
  it('sets pointer-events: none on .hybrid-canvas-stage and pointer-events: auto on .widget-frame in CSS', () => {
    const css = [
      fs.readFileSync(path.join(process.cwd(), 'src/styles/canvas.css'), 'utf8'),
      fs.readFileSync(path.join(process.cwd(), 'src/styles/widget-frame.css'), 'utf8'),
    ].join('\n');

    const rootBlock = css.match(/\.hybrid-canvas-root\s*\{[^}]*\}/)?.[0] ?? '';
    expect(rootBlock).toMatch(/touch-action:\s*none/);

    const panModeBlock = css.match(/\.hybrid-canvas-root\.mode-pan\s*\{[^}]*\}/)?.[0] ?? '';
    expect(panModeBlock).toMatch(/cursor:\s*grab/);

    const interactingBlock =
      css.match(/\.hybrid-canvas-root\.canvas-interacting\s*\{[^}]*\}/)?.[0] ?? '';
    expect(interactingBlock).toMatch(/user-select:\s*none/);

    const stageBlock = css.match(/\.hybrid-canvas-stage\s*\{[^}]*\}/)?.[0] ?? '';
    expect(stageBlock).toMatch(/pointer-events:\s*none/);

    const widgetBlock = css.match(/\.widget-frame\s*\{[^}]*\}/)?.[0] ?? '';
    expect(widgetBlock).toMatch(/pointer-events:\s*auto/);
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

  it('renders .hybrid-canvas-stage inside .hybrid-canvas-root and preserves zoom scale during subsequent pans', () => {
    const html = renderToStaticMarkup(
      React.createElement(HybridCanvas, {
        activeCanvasId: 'default',
        bundles: [makeSampleBundle()],
        states: {},
        tokens: THEMES.obsidian,
        viewport: { offsetX: 48, offsetY: -24, scale: 0.75 },
        toolMode: 'pan',
        spaceHeld: false,
        effectiveMode: 'pan',
        windowHidden: false,
        lowPower: false,
        pulseSignal: null,
        runningActionKey: null,
        lastActionOutcome: null,
        onViewportChange: vi.fn(),
        onChangeToolMode: vi.fn(),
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
      }),
    );

    expect(html).toContain('hybrid-canvas-root');
    expect(html).toContain('mode-pan');
    expect(html).toContain('class="hybrid-canvas-stage"');
    expect(html).toContain('translate3d(48px, -24px, 0) scale(0.75)');
    expect(html).toContain('data-widget-id="com.pulsehub.pan-sample"');

    const zoomedOut = zoomViewportAt({ offsetX: 0, offsetY: 0, scale: 1 }, 0.75, 400, 300);
    const pannedAfterZoom = panViewport(zoomedOut, 120, -65);
    expect(pannedAfterZoom.scale).toBe(0.75);
    expect(pannedAfterZoom.offsetX).toBeCloseTo(zoomedOut.offsetX + 120, 4);
    expect(pannedAfterZoom.offsetY).toBeCloseTo(zoomedOut.offsetY - 65, 4);
    expect(toCssTransform(pannedAfterZoom)).toContain('scale(0.75)');
  });
});
