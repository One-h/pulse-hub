import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  collectOffscreenCulledIds,
  computeBufferedViewportWorldRect,
  computeViewportWorldRect,
  DEFAULT_VIEWPORT_CULL_BUFFER_RATIO,
  shouldCullOffscreenCard,
  type ViewportCullingTarget,
} from '../src/features/canvas/engine/viewportCulling';

describe('L1: Viewport Buffer Offscreen Culling & CSS Containment Contracts', () => {
  const viewportSize = { width: 1280, height: 800 };

  it('computes viewport world rect and buffered bounds accurately across scale 0.1x to 2.0x', () => {
    // 1.0x scale at origin
    const world1x = computeViewportWorldRect({ offsetX: 0, offsetY: 0, scale: 1 }, viewportSize);
    expect(world1x).toEqual({
      x: -0,
      y: -0,
      width: 1280,
      height: 800,
      right: 1280,
      bottom: 800,
    });

    const buf1x = computeBufferedViewportWorldRect(
      { offsetX: 0, offsetY: 0, scale: 1 },
      viewportSize,
    );
    expect(DEFAULT_VIEWPORT_CULL_BUFFER_RATIO).toBeGreaterThanOrEqual(1);
    expect(DEFAULT_VIEWPORT_CULL_BUFFER_RATIO).toBeLessThanOrEqual(1.5);
    expect(buf1x).toEqual({
      x: -1600,
      y: -1000,
      width: 4480,
      height: 2800,
      right: 2880,
      bottom: 1800,
    });

    // 0.1x bird's-eye scale
    const buf01x = computeBufferedViewportWorldRect(
      { offsetX: -100, offsetY: -50, scale: 0.1 },
      viewportSize,
    );
    expect(buf01x.x).toBe(1000 - 12800 * DEFAULT_VIEWPORT_CULL_BUFFER_RATIO);
    expect(buf01x.y).toBe(500 - 8000 * DEFAULT_VIEWPORT_CULL_BUFFER_RATIO);
    expect(buf01x.right).toBe(13800 + 12800 * DEFAULT_VIEWPORT_CULL_BUFFER_RATIO);
    expect(buf01x.bottom).toBe(8500 + 8000 * DEFAULT_VIEWPORT_CULL_BUFFER_RATIO);

    // 2.0x zoomed-in scale
    const buf2x = computeBufferedViewportWorldRect(
      { offsetX: -400, offsetY: -200, scale: 2 },
      viewportSize,
    );
    expect(buf2x).toEqual({
      x: 200 - 640 * DEFAULT_VIEWPORT_CULL_BUFFER_RATIO,
      y: 100 - 400 * DEFAULT_VIEWPORT_CULL_BUFFER_RATIO,
      width: 640 + 640 * DEFAULT_VIEWPORT_CULL_BUFFER_RATIO * 2,
      height: 400 + 400 * DEFAULT_VIEWPORT_CULL_BUFFER_RATIO * 2,
      right: 840 + 640 * DEFAULT_VIEWPORT_CULL_BUFFER_RATIO,
      bottom: 500 + 400 * DEFAULT_VIEWPORT_CULL_BUFFER_RATIO,
    });
  });

  it('keeps cards in viewport and edge buffer unculled while culling far-offscreen cards', () => {
    const cards: ViewportCullingTarget[] = [
      { id: 'in-view', canvasId: 'default', x: 100, y: 120, width: 340, height: 260 },
      // Just outside visible 1280x800 screen, but well inside 1.25x buffer (-1600..2880)
      { id: 'in-buffer-right', canvasId: 'default', x: 1500, y: 200, width: 340, height: 260 },
      { id: 'in-buffer-left', canvasId: 'default', x: -1200, y: 200, width: 340, height: 260 },
      // Completely outside 1.25x buffer
      { id: 'far-right', canvasId: 'default', x: 3200, y: 200, width: 340, height: 260 },
      { id: 'far-bottom', canvasId: 'default', x: 200, y: 2200, width: 340, height: 260 },
      { id: 'far-top-left', canvasId: 'default', x: -2400, y: -1800, width: 340, height: 260 },
    ];

    const culled = collectOffscreenCulledIds(
      cards,
      { offsetX: 0, offsetY: 0, scale: 1 },
      viewportSize,
      { activeCanvasId: 'default' },
    );

    expect(culled.has('in-view')).toBe(false);
    expect(culled.has('in-buffer-right')).toBe(false);
    expect(culled.has('in-buffer-left')).toBe(false);
    expect(culled.has('far-right')).toBe(true);
    expect(culled.has('far-bottom')).toBe(true);
    expect(culled.has('far-top-left')).toBe(true);

    // Panning toward far-right brings it into the buffer before it reaches the screen
    const afterPan = collectOffscreenCulledIds(
      cards,
      { offsetX: -1200, offsetY: 0, scale: 1 },
      viewportSize,
      { activeCanvasId: 'default' },
    );
    expect(afterPan.has('far-right')).toBe(false);
    expect(afterPan.has('in-view')).toBe(false);
  });

  it('exempts pinned, dragged, resized, selected, and active cards even when far offscreen', () => {
    const cards: ViewportCullingTarget[] = [
      { id: 'pinned-far', canvasId: 'default', x: 6000, y: 6000, width: 340, height: 260, pinned: true },
      { id: 'dragging-far', canvasId: 'default', x: 6000, y: 6000, width: 340, height: 260, isDragging: true },
      { id: 'resizing-far', canvasId: 'default', x: 6000, y: 6000, width: 340, height: 260, isResizing: true },
      { id: 'selected-far', canvasId: 'default', x: 6000, y: 6000, width: 340, height: 260, isSelected: true },
      { id: 'active-far', canvasId: 'default', x: 6000, y: 6000, width: 340, height: 260, isActive: true },
      { id: 'plain-far', canvasId: 'default', x: 6000, y: 6000, width: 340, height: 260 },
    ];

    const culled = collectOffscreenCulledIds(
      cards,
      { offsetX: 0, offsetY: 0, scale: 1 },
      viewportSize,
      { activeCanvasId: 'default' },
    );

    expect(Array.from(culled)).toEqual(['plain-far']);
  });

  it('handles cross-canvas boundaries and malformed coordinates safely', () => {
    const bounds = computeBufferedViewportWorldRect(
      { offsetX: 0, offsetY: 0, scale: 1 },
      viewportSize,
    );

    // Card on another canvas is culled even if coordinates overlap active viewport and pinned is true
    expect(
      shouldCullOffscreenCard(
        { id: 'other-canvas', canvasId: 'canvas-2', x: 100, y: 100, width: 300, height: 200, pinned: true },
        bounds,
        'default',
      ),
    ).toBe(true);

    // Same card becomes active when switching to canvas-2
    expect(
      shouldCullOffscreenCard(
        { id: 'other-canvas', canvasId: 'canvas-2', x: 100, y: 100, width: 300, height: 200, pinned: true },
        bounds,
        'canvas-2',
      ),
    ).toBe(false);

    // Non-finite dimensions never erroneously cull a card on the active canvas
    expect(
      shouldCullOffscreenCard(
        { id: 'bad-box', canvasId: 'default', x: Number.NaN, y: 0, width: 300, height: 200 },
        bounds,
        'default',
      ),
    ).toBe(false);
  });

  it('keeps CSS containment modular in canvas-offscreen-perf.css and cleans redundant card blur', () => {
    const rootCss = fs.readFileSync(path.join(process.cwd(), 'src/app/styles.css'), 'utf8');
    expect(rootCss).not.toContain('content-visibility');
    expect(rootCss).not.toContain('canvas-offscreen-perf');

    const perfCss = fs.readFileSync(
      path.join(process.cwd(), 'src/features/canvas/components/canvas-offscreen-perf.css'),
      'utf8',
    );
    // Outer frame uses layout + style only (never paint, so shadows/handles/overlays aren't clipped)
    expect(perfCss).toContain('.widget-frame,\n.acp-session-card {\n  contain: layout style;\n}');
    // Inner scroll regions add paint containment
    expect(perfCss).toContain('.widget-content,');
    expect(perfCss).toContain('.acp-timeline-scroll,');
    expect(perfCss).toContain('.schema-card-body,');
    expect(perfCss).toContain('.artifact-focus-body,');
    expect(perfCss).toContain('contain: layout style paint;');
    // Offscreen culling + intrinsic size
    expect(perfCss).toContain(".widget-frame[data-offscreen-culled='true']");
    expect(perfCss).toContain('content-visibility: auto;');
    expect(perfCss).toContain('contain-intrinsic-size:');
    // HUD / Dock / Minimap interaction-time degradation selectors
    expect(perfCss).toContain('.is-panning');
    expect(perfCss).toContain('.is-space-pan');
    expect(perfCss).toContain('.is-wheel-interacting');
    expect(perfCss).toContain('.hud-dock');
    expect(perfCss).toContain('.bottom-dock-left');
    expect(perfCss).toContain('.canvas-minimap:not(.is-collapsed)');

    // Redundant card-interior backdrop-filters removed
    const acpCss = fs.readFileSync(
      path.join(process.cwd(), 'src/features/agent/session/components/acp-session-card.css'),
      'utf8',
    );
    const graphCss = fs.readFileSync(
      path.join(process.cwd(), 'src/features/artifacts/graph/components/artifact-graph.css'),
      'utf8',
    );
    const aiActionCss = fs.readFileSync(
      path.join(process.cwd(), 'src/features/widgets/ai-actions/card-ai-action.css'),
      'utf8',
    );
    const vizCss = fs.readFileSync(
      path.join(process.cwd(), 'src/features/widgets/renderers/schema-rich-blocks-viz.css'),
      'utf8',
    );
    expect(acpCss).not.toContain('backdrop-filter');
    expect(graphCss).not.toContain('backdrop-filter');
    expect(aiActionCss).not.toContain('backdrop-filter');
    // Lightbox modal backdrop keeps its blur, while inline media pill no longer blurs
    const pillBlock = vizCss.slice(
      vizCss.indexOf('.schema-media-pill {'),
      vizCss.indexOf('.schema-media-pill.is-before'),
    );
    expect(pillBlock).not.toContain('backdrop-filter');
  });
});
