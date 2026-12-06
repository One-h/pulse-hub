import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { App, getHudDragRegion } from '../src/App';
import { BottomDock } from '../src/components/BottomDock';
import {
  clampEdgeSizePercent,
  computePreviewSizePercent,
  computeSteppedEdgePercent,
  computeTargetInnerExtent,
  EdgeDrawerResizeHandle,
  getInwardResizeHandleSpec,
} from '../src/components/EdgeDrawerResizeHandle';
import type { EdgeDirection } from '../src/generated/protocol';
import { I18nProvider } from '../src/i18n';
import { EDGE_DIRECTIONS } from '../src/theme/desktopConfig';

describe('L1: Edge Drawer Position Lock, Single Inward Resize Handle & Wheel Tooltip', () => {
  it('suppresses HUD and frameless drag regions when activeEdge !== null and restores them in standard mode', () => {
    expect(getHudDragRegion(null)).toBe('deep');
    for (const dir of EDGE_DIRECTIONS) {
      expect(getHudDragRegion(dir)).toBe('false');
    }

    const standardHtml = renderToStaticMarkup(
      React.createElement(App, {
        initialActiveEdge: null,
        initialFramelessGlass: true,
      }),
    );
    expect(standardHtml).toContain('data-edge-mode="standard"');
    expect(standardHtml).toContain('class="hud-dock hud-dock-minimal" data-tauri-drag-region="deep"');
    expect(standardHtml).toContain('class="hud-left" data-tauri-drag-region="deep"');
    expect(standardHtml).toContain('class="frameless-top-sensor" data-tauri-drag-region="deep"');
    expect(standardHtml).toContain('class="frameless-bar-drag" data-tauri-drag-region="deep"');
    expect(standardHtml).not.toContain('data-edge-resize-handle');

    const expectedInward: Record<EdgeDirection, { side: string; cursor: string }> = {
      left: { side: 'right', cursor: 'col-resize' },
      right: { side: 'left', cursor: 'col-resize' },
      top: { side: 'bottom', cursor: 'row-resize' },
      bottom: { side: 'top', cursor: 'row-resize' },
    };

    for (const dir of EDGE_DIRECTIONS) {
      const edgeHtml = renderToStaticMarkup(
        React.createElement(App, {
          initialActiveEdge: dir,
          initialFramelessGlass: true,
        }),
      );
      expect(edgeHtml).toContain(`data-edge-mode="${dir}"`);
      expect(edgeHtml).toContain('class="hud-dock hud-dock-minimal" data-tauri-drag-region="false"');
      expect(edgeHtml).toContain('class="hud-left" data-tauri-drag-region="false"');
      expect(edgeHtml).not.toContain('data-tauri-drag-region="deep"');

      const handleMatches = edgeHtml.match(/data-testid="edge-drawer-resize-handle"/g) ?? [];
      expect(handleMatches).toHaveLength(1);
      expect(edgeHtml).toContain(`data-edge-resize-handle="${dir}"`);
      expect(edgeHtml).toContain(`data-inward-side="${expectedInward[dir].side}"`);
      expect(edgeHtml).toContain(`cursor:${expectedInward[dir].cursor}`);
    }
  });

  it('computes single-axis resize deltas, keyboard steps, and 20%..60% clamping for all 4 edges', () => {
    expect(getInwardResizeHandleSpec(null)).toBeNull();
    expect(
      renderToStaticMarkup(
        React.createElement(EdgeDrawerResizeHandle, {
          activeEdge: null,
          currentSizePercent: 30,
          onResizeCommit: vi.fn(),
        }),
      ),
    ).toBe('');

    expect(clampEdgeSizePercent(10)).toBe(20);
    expect(clampEdgeSizePercent(85)).toBe(60);
    expect(clampEdgeSizePercent(Number.NaN)).toBe(20);

    // left: dragging right (+60px) grows width; right: dragging left (-60px) grows width
    expect(computeTargetInnerExtent('left', 400, 400, 460)).toBe(460);
    expect(computeTargetInnerExtent('right', 400, 900, 840)).toBe(460);
    // top: dragging down (+50px) grows height; bottom: dragging up (-50px) grows height
    expect(computeTargetInnerExtent('top', 280, 280, 330)).toBe(330);
    expect(computeTargetInnerExtent('bottom', 280, 520, 470)).toBe(330);

    // Preview percent clamping
    expect(computePreviewSizePercent('left', 30, 0, 500, 1000)).toBe(60);
    expect(computePreviewSizePercent('right', 30, 500, 900, 1000)).toBe(20);
    expect(computePreviewSizePercent('bottom', 35, 500, 400, 1000)).toBe(45);

    // Keyboard steps follow inward direction and clamp
    expect(computeSteppedEdgePercent('left', 30, 'ArrowRight', false)).toBe(32);
    expect(computeSteppedEdgePercent('left', 30, 'ArrowLeft', true)).toBe(25);
    expect(computeSteppedEdgePercent('right', 30, 'ArrowLeft', false)).toBe(32);
    expect(computeSteppedEdgePercent('right', 30, 'ArrowRight', true)).toBe(25);
    expect(computeSteppedEdgePercent('top', 35, 'ArrowDown', false)).toBe(37);
    expect(computeSteppedEdgePercent('bottom', 35, 'ArrowUp', true)).toBe(40);
    expect(computeSteppedEdgePercent('left', 30, 'Enter', false)).toBeNull();
  });

  it('renders clear wheel-scroll vs Cmd/Ctrl+Wheel zoom tooltip on adapted-mode badge in BottomDock', () => {
    const renderDock = (activeEdge: EdgeDirection, locale: 'zh-CN' | 'en-US' = 'zh-CN') =>
      renderToStaticMarkup(
        React.createElement(
          I18nProvider,
          { locale },
          React.createElement(BottomDock, {
            viewport: { offsetX: 0, offsetY: 0, scale: 1 },
            effectiveMode: 'select',
            selectedCount: 0,
            canvases: [{ id: 'default', name: '默认画布', sortOrder: 0 }],
            activeCanvasId: 'default',
            activeEdge,
            edgeAutoAdapt: true,
            bundles: [],
            galleryBusyId: null,
            onViewportChange: vi.fn(),
            onChangeToolMode: vi.fn(),
            onResetViewport: vi.fn(),
            onAutoLayout: vi.fn(),
            onSelectCanvas: vi.fn(),
            onCreateCanvas: vi.fn(),
            onRemoveWidgetFromCanvas: vi.fn(),
            onRenameCanvas: vi.fn(),
            onDeleteCanvas: vi.fn(),
            onAddWidgetToCanvas: vi.fn(),
            onInstallBuiltinWidget: vi.fn().mockResolvedValue(undefined),
            onInstallAllBuiltinWidgets: vi.fn().mockResolvedValue(undefined),
          }),
        ),
      );

    const leftDockHtml = renderDock('left', 'zh-CN');
    expect(leftDockHtml).toContain('单列适配');
    expect(leftDockHtml).toContain('⌘/Ctrl + 滚轮');
    expect(leftDockHtml).toContain('上下滚动适配列表');

    const topDockHtml = renderDock('top', 'zh-CN');
    expect(topDockHtml).toContain('横排适配');
    expect(topDockHtml).toContain('⌘/Ctrl + 滚轮');
    expect(topDockHtml).toContain('左右滚动适配列表');

    const leftDockEnHtml = renderDock('left', 'en-US');
    expect(leftDockEnHtml).toContain('Single-Col Fit');
    expect(leftDockEnHtml).not.toMatch(/[\u4e00-\u9fff]/);
  });
});
