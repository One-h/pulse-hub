import { describe, expect, it } from 'vitest';
import {
  CANVAS_GRID_SNAP,
  CANVAS_RECOMMENDED_GAP,
  CANVAS_SAFE_ORIGIN_X,
  CANVAS_SAFE_ORIGIN_Y,
  WIDGET_ACTION_BAR_HEIGHT,
  WIDGET_FRAME_BORDER_PX,
  WIDGET_HEADER_HEIGHT,
  type WidgetBundle,
} from '@contracts';
import {
  computeDescriptorAutoLayout,
  computeEdgeAdaptedDescriptorLayout,
} from '../src/features/canvas/engine/AutoLayout';
import { DEFAULT_CANVAS_GEOMETRY } from '../src/features/canvas/engine/cardGeometry';
import { resolveCardDescriptors } from '../src/features/canvas';
import { registerWorkspaceCardKinds } from '../src/app/workspace/registerWorkspaceCardKinds';
import {
  computeCardChrome,
  computeRenderedBox,
  getVisibleBarActions,
} from '../src/features/widgets/model/widgetGeometry';
import { BUILTIN_WIDGET_CATALOG } from '../src/features/widgets/catalog/builtinCatalog';
import { placeCardInPreviewSnapshot } from '@platform/preview/previewPlacement';

function makeBundle(id: string, w: number, h: number, withActions: boolean): WidgetBundle {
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
        permissions: withActions ? { network: ['127.0.0.1:4820'] } : { network: [] },
        configSchema: {},
        actions: withActions
          ? [
              {
                id: 'ping',
                label: 'Ping',
                type: 'http_webhook',
                url: 'http://127.0.0.1:4820/api/v1/health',
                method: 'GET',
                requiresConfirm: false,
              },
            ]
          : [],
      },
      viewJs: 'export function render() { return false; }',
    },
    state: null,
    layout: null,
    allowAiRead: true,
  };
}

describe('L1: Outer Card Geometry, Chrome Overhead & Non-Overlapping AutoLayout (Issue #51)', () => {
  it('derives chrome heights and renderedBox for widgets with and without manifest.actions', () => {
    expect(DEFAULT_CANVAS_GEOMETRY).toEqual({
      safeOriginX: CANVAS_SAFE_ORIGIN_X,
      safeOriginY: CANVAS_SAFE_ORIGIN_Y,
      recommendedGap: CANVAS_RECOMMENDED_GAP,
      gridSnap: CANVAS_GRID_SNAP,
      headerHeight: WIDGET_HEADER_HEIGHT,
      defaultActionBarHeight: WIDGET_ACTION_BAR_HEIGHT,
      frameBorderPx: WIDGET_FRAME_BORDER_PX,
    });

    const plain = makeBundle('plain', 340, 200, false);
    const actioned = makeBundle('actioned', 300, 180, true);

    expect(computeCardChrome(plain.package)).toEqual({
      headerHeight: 30,
      actionBarHeight: 0,
      borderPx: 2,
    });
    expect(computeRenderedBox({ x: 60, y: 80, w: 340, h: 200 }, plain.package)).toEqual({
      x: 60,
      y: 80,
      width: 342,
      height: 232,
    });

    expect(computeCardChrome(actioned.package)).toEqual({
      headerHeight: 30,
      actionBarHeight: 40,
      borderPx: 2,
    });
    expect(computeRenderedBox({ x: 440, y: 80, w: 300, h: 180 }, actioned.package)).toEqual({
      x: 440,
      y: 80,
      width: 302,
      height: 252,
    });
  });

  it('prevents outer-box overlap in computeAutoLayout across grid, masonry, and focus when action bars are present', () => {
    const bundles = [
      makeBundle('w-1', 300, 180, true),
      makeBundle('w-2', 320, 180, true),
      makeBundle('w-3', 300, 190, false),
      makeBundle('w-4', 340, 200, true),
    ];
    const pkgMap = new Map(bundles.map((b) => [b.package.manifest.id, b.package]));

    registerWorkspaceCardKinds();
    for (const strategy of ['grid', 'masonry', 'focus'] as const) {
      const descriptors = resolveCardDescriptors(bundles, {
        canvasId: 'default',
        includeUnplaced: true,
      });
      const items = computeDescriptorAutoLayout(descriptors, strategy, 1, 'default').items.map(
        (entry) => entry.layout,
      );
      const boxes = items.map((item) => computeRenderedBox(item, pkgMap.get(item.widgetId)));
      for (let i = 0; i < boxes.length; i++) {
        for (let j = i + 1; j < boxes.length; j++) {
          const a = boxes[i];
          const b = boxes[j];
          const ox = a.x < b.x + b.width && b.x < a.x + a.width;
          const oy = a.y < b.y + b.height && b.y < a.y + a.height;
          expect(ox && oy).toBe(false);
        }
      }
    }
  });

  it('accounts for actionBarHeight and frame border in computeEdgeAdaptedLayout and placeCard', () => {
    const actionedA = makeBundle('edge-a', 300, 180, true);
    const actionedB = makeBundle('edge-b', 300, 180, true);
    actionedA.layout = {
      canvasId: 'default',
      widgetId: 'edge-a',
      x: 60,
      y: 80,
      w: 300,
      h: 180,
      visible: true,
      zIndex: 1,
    };
    actionedB.layout = {
      canvasId: 'default',
      widgetId: 'edge-b',
      x: 420,
      y: 80,
      w: 300,
      h: 180,
      visible: true,
      zIndex: 2,
    };

    registerWorkspaceCardKinds();
    const edgeDescriptors = resolveCardDescriptors([actionedA, actionedB], { canvasId: 'default' });
    const adapted = computeEdgeAdaptedDescriptorLayout(edgeDescriptors, 'left', 384, 800, 'default');
    const box0 = computeRenderedBox(adapted[0], actionedA.package);
    expect(adapted[1].y).toBeGreaterThan(box0.y + box0.height);

    // Placing all builtin widgets (including service-metrics & action-deck with action bars)
    // produces zero outer renderedBox overlap.
    const installed: WidgetBundle[] = [];
    for (const entry of BUILTIN_WIDGET_CATALOG) {
      const hasActions = getVisibleBarActions(entry.package.manifest).length > 0;
      const placed = placeCardInPreviewSnapshot({
        args: {
          canvasId: 'default',
          kind: 'widget',
          size: entry.package.manifest.defaultSize,
          pinned: false,
          extraChromeHeight: hasActions ? WIDGET_ACTION_BAR_HEIGHT : 0,
          excludeWidgetId: entry.id,
        },
        widgets: installed.map((b) => b.package),
        layouts: installed.map((b) => b.layout!),
        acpSessions: [],
      });
      const layout = {
        canvasId: placed.canvasId,
        widgetId: entry.id,
        x: placed.x,
        y: placed.y,
        w: placed.w,
        h: placed.h,
        visible: true,
        zIndex: placed.zIndex,
        pinned: placed.pinned,
      };
      const candidateBox = computeRenderedBox(layout, entry.package);
      for (const existing of installed) {
        const existingBox = computeRenderedBox(existing.layout!, existing.package);
        const ox =
          candidateBox.x < existingBox.x + existingBox.width &&
          existingBox.x < candidateBox.x + candidateBox.width;
        const oy =
          candidateBox.y < existingBox.y + existingBox.height &&
          existingBox.y < candidateBox.y + candidateBox.height;
        expect(ox && oy).toBe(false);
      }
      installed.push({ package: entry.package, state: null, layout, allowAiRead: true });
    }
  });
});
