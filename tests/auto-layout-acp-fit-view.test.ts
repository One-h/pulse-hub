import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  computeDescriptorAutoLayout,
  type AutoLayoutStrategy,
} from '../src/features/canvas/engine/AutoLayout';
import { resolveCardDescriptors } from '../src/features/canvas';
import { registerWorkspaceCardKinds } from '../src/app/workspace/registerWorkspaceCardKinds';
import {
  loadPreviewViewport,
  loadPreviewViewportsByCanvas,
  removePreviewViewport,
  savePreviewViewport,
} from '@platform/preview/browserPreview';
import { isFitToViewShortcut } from '../src/features/canvas/engine/canvasShortcuts';
import { computeAcpCardRenderedBox } from '../src/features/agent/session/model/acpCardGeometry';
import { computeRenderedBox } from '../src/features/widgets/model/widgetGeometry';
import {
  computeCardsUnionBounds,
  computeFitToViewViewport,
  DEFAULT_VIEWPORT,
  FIT_MIN_SCALE,
  sanitizeViewportState,
  toCssTransform,
} from '../src/features/canvas/engine/Viewport';
import { BottomDock } from '../src/app/workspace/BottomDock';
import { HybridCanvas } from '../src/app/workspace/HybridCanvas';
import type { AcpSessionCardRecord, RenderedBox, WidgetBundle } from '@contracts';
import { I18nProvider } from '@shared/i18n';
import { THEMES } from '@shared/theme/tokens';

function makeWidgetBundle(
  id: string,
  options: {
    w?: number;
    h?: number;
    pinned?: boolean;
    visible?: boolean;
    hasActions?: boolean;
  } = {},
): WidgetBundle {
  const w = options.w ?? 320;
  const h = options.h ?? 180;
  return {
    package: {
      manifest: {
        schemaVersion: '1.0',
        id,
        name: id,
        version: '1.0.0',
        author: 'test',
        renderer: 'schema',
        defaultSize: { w, h },
        topics: ['system.pulse'],
        sources: [],
        permissions: { network: [] },
        configSchema: {},
        actions: options.hasActions
          ? [
              {
                id: 'refresh',
                label: 'Refresh',
                type: 'bus_publish',
                topic: 'demo.refresh',
              },
            ]
          : [],
      },
      logicJs: null,
      viewHtml: null,
    },
    layout: {
      canvasId: 'default',
      widgetId: id,
      x: -480,
      y: -360,
      w,
      h,
      visible: options.visible ?? true,
      zIndex: 1,
      pinned: options.pinned ?? false,
    },
    state: null,
    allowAiRead: true,
  };
}

function makeAcpSession(
  sessionId: string,
  overrides: Partial<AcpSessionCardRecord> = {},
): AcpSessionCardRecord {
  return {
    sessionId,
    canvasId: 'default',
    title: sessionId,
    engine: 'codex',
    cwd: '/tmp/repo',
    archived: false,
    x: -420,
    y: -1020,
    w: 360,
    h: 280,
    visible: true,
    zIndex: 1,
    pinned: false,
    status: 'idle',
    archivedAt: null,
    createdAt: 1000,
    updatedAt: 1000,
    ...overrides,
  };
}

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.has(key) ? (map.get(key) ?? null) : null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
  };
}

function boxesOverlap(a: RenderedBox, b: RenderedBox): boolean {
  const ox = a.x < b.x + b.width && b.x < a.x + a.width;
  const oy = a.y < b.y + b.height && b.y < a.y + a.height;
  return ox && oy;
}

describe('L1: Unified Widget + ACP Auto-Layout, Per-Canvas Viewport Persistence & Fit to View', () => {
  beforeEach(() => {
    const storage = createMemoryStorage();
    (globalThis as unknown as { window?: { localStorage: Storage } }).window = {
      localStorage: storage,
    };
  });

  it('includes visible unpinned ACP cards across grid, masonry, and focus without outer box overlap while skipping pinned/hidden/archived/other-canvas cards', () => {
    const bundles = [
      makeWidgetBundle('w.action', { w: 320, h: 180, hasActions: true }),
      makeWidgetBundle('w.plain', { w: 300, h: 220 }),
      makeWidgetBundle('w.pinned', { w: 320, h: 180, pinned: true }),
      makeWidgetBundle('w.hidden', { w: 320, h: 180, visible: false }),
    ];
    const acpSessions = [
      makeAcpSession('acp-drawer', { x: 0, y: 0 }),
      makeAcpSession('acp-offscreen', { x: -420, y: -1020, w: 360, h: 280 }),
      makeAcpSession('acp-short', { x: 1400, y: 800, w: 340, h: 100 }),
      makeAcpSession('acp-pinned', { x: 24, y: 74, pinned: true }),
      makeAcpSession('acp-archived', { archived: true, archivedAt: 2000, visible: false }),
      makeAcpSession('acp-other-canvas', { canvasId: 'canvas-ops', x: 90, y: 90 }),
    ];

    const bundleById = new Map(bundles.map((b) => [b.package.manifest.id, b]));

    registerWorkspaceCardKinds();
    for (const strategy of ['grid', 'masonry', 'focus'] as const satisfies readonly AutoLayoutStrategy[]) {
      const descriptors = resolveCardDescriptors([...bundles, ...acpSessions], {
        canvasId: 'default',
      });
      const rawOutcome = computeDescriptorAutoLayout(descriptors, strategy, 2, 'default');
      const outcome = {
        widgets: [...(rawOutcome.byKind.widget ?? []), ...(rawOutcome.byKind.artifact ?? [])],
        acpSessions: rawOutcome.byKind.acp ?? [],
      };
      expect(outcome.widgets.map((w) => w.widgetId)).toEqual(['w.action', 'w.plain']);
      expect(outcome.acpSessions.map((a) => a.widgetId)).toEqual(['acp-offscreen', 'acp-short']);

      const allPlaced = [...outcome.widgets, ...outcome.acpSessions];
      expect(allPlaced.every((item) => item.x >= 60 && item.y >= 80 && !item.pinned)).toBe(true);

      const renderedBoxes: RenderedBox[] = [
        ...outcome.widgets.map((item) =>
          computeRenderedBox(item, bundleById.get(item.widgetId)?.package),
        ),
        ...outcome.acpSessions.map((item) => computeAcpCardRenderedBox(item)),
      ];
      for (let i = 0; i < renderedBoxes.length; i += 1) {
        for (let j = i + 1; j < renderedBoxes.length; j += 1) {
          expect(boxesOverlap(renderedBoxes[i], renderedBoxes[j])).toBe(false);
        }
      }

      const flatCombined = rawOutcome.items.map((entry) => entry.layout);
      expect(flatCombined).toHaveLength(allPlaced.length);
    }
  });

  it('computes union bounds and Fit-to-View viewport for mixed and negative-coordinate cards', () => {
    expect(computeCardsUnionBounds([])).toBeNull();
    expect(computeFitToViewViewport([], { width: 1280, height: 800 })).toBeNull();

    const boxes: RenderedBox[] = [
      { x: -420, y: -1020, width: 362, height: 312 },
      { x: 60, y: 80, width: 322, height: 212 },
      { x: 920, y: 540, width: 322, height: 252 },
    ];
    const union = computeCardsUnionBounds(boxes);
    expect(union).toEqual({
      x: -420,
      y: -1020,
      width: 1662,
      height: 1812,
    });

    const viewportSize = { width: 1280, height: 800 };
    const topInset = 64;
    const bottomInset = 76;
    const fit = computeFitToViewViewport(boxes, viewportSize, {
      topInset,
      bottomInset,
      padding: 48,
    })!;
    expect(fit).not.toBeNull();
    expect(fit.scale).toBeGreaterThanOrEqual(FIT_MIN_SCALE);
    expect(fit.scale).toBeLessThanOrEqual(1);

    for (const b of boxes) {
      const left = b.x * fit.scale + fit.offsetX;
      const right = (b.x + b.width) * fit.scale + fit.offsetX;
      const top = b.y * fit.scale + fit.offsetY;
      const bottom = (b.y + b.height) * fit.scale + fit.offsetY;
      expect(left).toBeGreaterThanOrEqual(47);
      expect(right).toBeLessThanOrEqual(viewportSize.width - 47);
      expect(top).toBeGreaterThanOrEqual(topInset + 47);
      expect(bottom).toBeLessThanOrEqual(viewportSize.height - bottomInset - 47);
    }

    // Small single negative card does not scale above 100%, yet centers inside safe area
    const singleNeg: RenderedBox[] = [{ x: -380, y: -240, width: 362, height: 312 }];
    const singleFit = computeFitToViewViewport(singleNeg, viewportSize, { topInset, bottomInset })!;
    expect(singleFit.scale).toBe(1);
    const centerScreenX = (singleNeg[0].x + singleNeg[0].width / 2) * singleFit.scale + singleFit.offsetX;
    const centerScreenY = (singleNeg[0].y + singleNeg[0].height / 2) * singleFit.scale + singleFit.offsetY;
    expect(centerScreenX).toBeCloseTo(viewportSize.width / 2, 1);
    expect(centerScreenY).toBeCloseTo(topInset + (viewportSize.height - topInset - bottomInset) / 2, 1);
  });

  it('persists, sanitizes, and cleans up preview viewports per canvasId', () => {
    expect(loadPreviewViewport('default')).toEqual(DEFAULT_VIEWPORT);

    savePreviewViewport('default', { offsetX: -120, offsetY: 260, scale: 0.68 });
    savePreviewViewport('canvas-2', { offsetX: 340, offsetY: -80, scale: 1.45 });

    expect(loadPreviewViewport('default')).toEqual({ offsetX: -120, offsetY: 260, scale: 0.68 });
    expect(loadPreviewViewport('canvas-2')).toEqual({ offsetX: 340, offsetY: -80, scale: 1.45 });
    expect(loadPreviewViewport('canvas-3')).toEqual(DEFAULT_VIEWPORT);

    expect(sanitizeViewportState({ offsetX: Number.NaN, offsetY: 42, scale: 0.001 })).toEqual({
      offsetX: 0,
      offsetY: 42,
      scale: 0.05,
    });

    removePreviewViewport('canvas-2');
    removePreviewViewport('default'); // default is never removed
    expect(loadPreviewViewportsByCanvas()).toEqual({
      default: { offsetX: -120, offsetY: 260, scale: 0.68 },
    });
  });

  it('matches Shift+1 Fit-to-View shortcut strictly and ignores modified or composing events', () => {
    expect(
      isFitToViewShortcut({
        key: '!',
        code: 'Digit1',
        shiftKey: true,
        metaKey: false,
        ctrlKey: false,
        altKey: false,
      }),
    ).toBe(true);
    expect(
      isFitToViewShortcut({
        key: '1',
        code: 'Digit1',
        shiftKey: false,
        metaKey: false,
        ctrlKey: false,
        altKey: false,
      }),
    ).toBe(false);
    expect(
      isFitToViewShortcut({
        key: '!',
        code: 'Digit1',
        shiftKey: true,
        metaKey: true,
        ctrlKey: false,
        altKey: false,
      }),
    ).toBe(false);
    expect(
      isFitToViewShortcut({
        key: '!',
        code: 'Digit1',
        shiftKey: true,
        metaKey: false,
        ctrlKey: false,
        altKey: false,
        isComposing: true,
      }),
    ).toBe(false);
  });

  it('renders Fit-to-View button in BottomDock in both locales without CJK leakage in en-US and toggles animating stage class only transiently on HybridCanvas', () => {
    const commonDockProps = {
      viewport: { offsetX: 0, offsetY: 0, scale: 0.72 },
      marqueeMode: false,
      selectedCount: 0,
      canvases: [{ id: 'default', name: '默认画布', sortOrder: 0 }],
      activeCanvasId: 'default',
      bundles: [],
      galleryBusyId: null,
      onViewportChange: vi.fn(),
      onToggleMarqueeMode: vi.fn(),
      onResetViewport: vi.fn(),
      onFitToView: vi.fn(),
      onAutoLayout: vi.fn(),
      onSelectCanvas: vi.fn(),
      onCreateCanvas: vi.fn(),
      onRenameCanvas: vi.fn(),
      onDeleteCanvas: vi.fn(),
      onAddWidgetToCanvas: vi.fn(),
      onRemoveWidgetFromCanvas: vi.fn(),
      onInstallBuiltinWidget: vi.fn().mockResolvedValue(undefined),
      onInstallAllBuiltinWidgets: vi.fn().mockResolvedValue(undefined),
    };

    const zhHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'zh-CN' },
        React.createElement(BottomDock, commonDockProps),
      ),
    );
    expect(zhHtml).toContain('data-testid="canvas-fit-view-btn"');
    expect(zhHtml).toContain('适配全部卡片');

    const enHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'en-US' },
        React.createElement(BottomDock, commonDockProps),
      ),
    );
    expect(enHtml).toContain('data-testid="canvas-fit-view-btn"');
    expect(enHtml).toContain('Fit all cards to view');
    expect(enHtml).not.toMatch(/[\u4e00-\u9fff]/);

    const baseCanvasProps = {
      activeCanvasId: 'default',
      bundles: [makeWidgetBundle('w.sample')],
      states: {},
      tokens: THEMES.obsidian,
      viewport: { offsetX: 40, offsetY: -120, scale: 0.5 },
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

    const restingHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'en-US' },
        React.createElement(HybridCanvas, {
          ...baseCanvasProps,
          viewportAnimating: false,
        }),
      ),
    );
    expect(restingHtml).toContain('class="hybrid-canvas-stage"');
    expect(restingHtml).not.toContain('is-viewport-animating');
    expect(restingHtml).toContain(toCssTransform(baseCanvasProps.viewport));

    const animatingHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'en-US' },
        React.createElement(HybridCanvas, {
          ...baseCanvasProps,
          viewportAnimating: true,
        }),
      ),
    );
    expect(animatingHtml).toContain('hybrid-canvas-stage is-viewport-animating');
  });
});
