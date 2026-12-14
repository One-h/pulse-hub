import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createInitialAcpRuntimeState } from '@features/agent/timeline/model/acp-timeline/hydration';
import {
  buildCommandPaletteItems,
  searchCommandPalette,
} from '@features/search';
import {
  collectMinimapCards,
  computeMinimapProjection,
  computeOffscreenMinimapSummary,
  computeViewportCenteredAtMinimapPoint,
  computeViewportFromMinimapDragDelta,
  computeViewportWorldRect,
  isPointInsideMinimapRect,
  loadMinimapPreferences,
  MINIMAP_COLLAPSED_STORAGE_KEY,
  MINIMAP_HEIGHT,
  MINIMAP_VISIBLE_STORAGE_KEY,
  MINIMAP_WIDTH,
  minimapPointToWorld,
  pickNextOffscreenCard,
  projectWorldRectToMinimap,
  saveMinimapCollapsed,
  saveMinimapVisible,
} from '../src/features/canvas/engine/minimapGeometry';
import { CanvasMinimap } from '../src/features/canvas/components/CanvasMinimap';
import { resolveCardDescriptors } from '../src/features/canvas';
import { registerWorkspaceCardKinds } from '../src/app/workspace/registerWorkspaceCardKinds';
import type { AcpSessionCardRecord, WidgetBundle } from '@contracts';
import { I18nProvider } from '@shared/i18n';

function makeWidgetBundle(overrides: {
  id: string;
  name?: string;
  canvasId?: string;
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  visible?: boolean;
  pinned?: boolean;
  zIndex?: number;
  artifactKind?: 'markdown' | 'html' | 'pr' | 'rich' | 'graph';
  artifactLiveStatus?: 'static' | 'pending_approval' | 'active';
}): WidgetBundle {
  return {
    package: {
      manifest: {
        schemaVersion: '1.0.0',
        id: overrides.id,
        name: overrides.name ?? overrides.id,
        version: '1.0.0',
        author: 'test',
        renderer: 'schema',
        topics: [],
        defaultSize: { w: overrides.w ?? 320, h: overrides.h ?? 200 },
        permissions: { network: [] },
        sources: [],
        actions: [],
        configSchema: {},
        artifact: overrides.artifactKind
          ? {
              kind: overrides.artifactKind,
              artifactId: overrides.id.replace(/^com\.pulsehub\.artifact\./, ''),
              sourceSessionId: 'acp-1',
              version: 1,
              liveStatus: overrides.artifactLiveStatus,
              liveProposal:
                overrides.artifactLiveStatus === 'pending_approval'
                  ? {
                      topics: ['metrics.health'],
                      sources: [],
                      summary: 'Live health monitor',
                    }
                  : undefined,
            }
          : undefined,
      },
      logicJs: 'export function onEvent(e, s) { return s; }',
    },
    state: null,
    config: null,
    allowAiRead: true,
    layout: {
      canvasId: overrides.canvasId ?? 'default',
      widgetId: overrides.id,
      x: overrides.x ?? 60,
      y: overrides.y ?? 90,
      w: overrides.w ?? 320,
      h: overrides.h ?? 200,
      visible: overrides.visible ?? true,
      zIndex: overrides.zIndex ?? 1,
      pinned: overrides.pinned ?? false,
    },
  };
}

function makeAcpSession(overrides: Partial<AcpSessionCardRecord> & { sessionId: string }): AcpSessionCardRecord {
  return {
    canvasId: 'default',
    title: 'AI Session',
    engine: 'claude',
    command: null,
    args: [],
    cwd: '/tmp/repo',
    remoteSessionId: null,
    model: null,
    systemPrompt: null,
    parentSessionId: null,
    archived: false,
    x: 100,
    y: 120,
    w: 380,
    h: 320,
    visible: true,
    zIndex: 2,
    pinned: false,
    status: 'idle',
    lastError: null,
    permissionMode: 'ask',
    timeline: [],
    archivedAt: null,
    createdAt: 1000,
    updatedAt: 1000,
    ...overrides,
  };
}

describe('L1: Canvas Minimap Geometry, Offscreen Summary & Preferences (Issue #225)', () => {
  const originalWindow = globalThis.window;

  beforeEach(() => {
    const store = new Map<string, string>();
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: {
        localStorage: {
          getItem: (key: string) => store.get(key) ?? null,
          setItem: (key: string, value: string) => {
            store.set(key, value);
          },
        },
      },
    });
  });

  afterEach(() => {
    if (originalWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      Object.defineProperty(globalThis, 'window', {
        configurable: true,
        value: originalWindow,
      });
    }
  });

  it('collects only visible unpinned active-canvas cards and assigns accurate semantic tones', () => {
    const bundles: WidgetBundle[] = [
      makeWidgetBundle({ id: 'com.test.normal', name: 'System Metrics', x: 60, y: 100, zIndex: 1 }),
      makeWidgetBundle({ id: 'com.test.alert', name: 'Error Monitor', x: 1800, y: 100, zIndex: 2 }),
      makeWidgetBundle({
        id: 'com.pulsehub.artifact.graph-1',
        name: 'Execution Graph',
        x: 500,
        y: 100,
        zIndex: 3,
        artifactKind: 'graph',
      }),
      makeWidgetBundle({ id: 'com.test.pinned', name: 'Pinned Note', x: 40, y: 40, pinned: true }),
      makeWidgetBundle({ id: 'com.test.hidden', name: 'Hidden Card', visible: false }),
      makeWidgetBundle({ id: 'com.test.other-canvas', name: 'Other', canvasId: 'focus' }),
    ];

    const acpSessions: AcpSessionCardRecord[] = [
      makeAcpSession({ sessionId: 'acp-waiting', title: 'Approve PR', x: 2200, y: 120, status: 'done' }),
      makeAcpSession({ sessionId: 'acp-running', title: 'Build Worker', x: 1600, y: 920, status: 'running' }),
      makeAcpSession({ sessionId: 'acp-error', title: 'Failed Job', x: -900, y: 400, status: 'error' }),
      makeAcpSession({ sessionId: 'acp-idle', title: 'Done Chat', x: 100, y: 420, status: 'done' }),
      makeAcpSession({ sessionId: 'acp-pinned', title: 'Pinned Chat', pinned: true, status: 'running' }),
      makeAcpSession({ sessionId: 'acp-archived', title: 'Old Chat', visible: false, archivedAt: 10 }),
      makeAcpSession({ sessionId: 'acp-drawer', title: 'Drawer', visible: true, status: 'running' }),
    ];

    const runtimeWithPendingPermission = {
      ...createInitialAcpRuntimeState('done'),
      items: [
        {
          id: 'perm-1',
          kind: 'permission' as const,
          requestId: 'req-1',
          title: 'Run tests',
          options: [],
          ts: 100,
        },
      ],
    };

    registerWorkspaceCardKinds();
    const cards = collectMinimapCards({
      canvasId: 'default',
      cards: resolveCardDescriptors([...bundles, ...acpSessions], {
        canvasId: 'default',
        locale: 'en-US',
        highlightedIds: {
          'com.test.alert': { firedAt: 1000 },
        },
        runtimeById: {
          'acp-waiting': runtimeWithPendingPermission,
        },
      }),
    });

    const byId = new Map(cards.map((c) => [c.id, c]));
    expect(cards.map((c) => c.id).sort()).toEqual([
      'acp-error',
      'acp-idle',
      'acp-running',
      'acp-waiting',
      'com.pulsehub.artifact.graph-1',
      'com.test.alert',
      'com.test.normal',
    ]);

    expect(byId.get('com.test.normal')).toMatchObject({
      kind: 'widget',
      tone: 'neutral',
      offscreenCategory: null,
    });
    expect(byId.get('com.test.alert')).toMatchObject({
      kind: 'widget',
      tone: 'danger',
      offscreenCategory: 'attention',
    });
    expect(byId.get('com.pulsehub.artifact.graph-1')).toMatchObject({
      kind: 'artifact',
      tone: 'artifact',
      offscreenCategory: null,
      attentionRank: 0,
    });
    expect(byId.get('acp-waiting')).toMatchObject({
      kind: 'acp',
      tone: 'warning',
      offscreenCategory: 'attention',
    });
    expect(byId.get('acp-running')).toMatchObject({
      kind: 'acp',
      tone: 'accent',
      offscreenCategory: 'running',
    });
    expect(byId.get('acp-error')).toMatchObject({
      kind: 'acp',
      tone: 'danger',
      offscreenCategory: 'attention',
    });
    expect(byId.get('acp-idle')).toMatchObject({
      kind: 'acp',
      tone: 'neutral',
      offscreenCategory: null,
    });
  });

  it('projects cards and viewport accurately and round-trips click and drag inverse transforms', () => {
    registerWorkspaceCardKinds();
    const cards = collectMinimapCards({
      canvasId: 'default',
      cards: resolveCardDescriptors(
        [
          makeWidgetBundle({ id: 'w-origin', x: 100, y: 120, w: 320, h: 200 }),
          makeWidgetBundle({ id: 'w-far', x: 2400, y: 1200, w: 400, h: 280 }),
          makeWidgetBundle({ id: 'w-neg', x: -600, y: -300, w: 300, h: 200 }),
        ],
        { canvasId: 'default', locale: 'en-US' },
      ),
    });

    const viewport = { offsetX: -200, offsetY: -100, scale: 0.8 };
    const containerSize = { width: 1280, height: 800 };

    const viewportWorld = computeViewportWorldRect(viewport, containerSize);
    expect(viewportWorld).toEqual({
      x: 250,
      y: 125,
      width: 1600,
      height: 1000,
    });

    const projection = computeMinimapProjection({
      cards,
      viewport,
      containerSize,
      mapWidth: MINIMAP_WIDTH,
      mapHeight: MINIMAP_HEIGHT,
    });

    // All projected rects stay inside the minimap bounds with positive sizes
    expect(projection.scale).toBeGreaterThan(0);
    for (const card of projection.cards) {
      expect(card.rect.width).toBeGreaterThanOrEqual(4);
      expect(card.rect.height).toBeGreaterThanOrEqual(3);
      expect(card.rect.x).toBeGreaterThanOrEqual(0);
      expect(card.rect.y).toBeGreaterThanOrEqual(0);
      expect(card.rect.x + card.rect.width).toBeLessThanOrEqual(MINIMAP_WIDTH + 1);
      expect(card.rect.y + card.rect.height).toBeLessThanOrEqual(MINIMAP_HEIGHT + 1);
    }

    // Round-trip projection <-> world point
    const farCard = projection.cards.find((c) => c.id === 'w-far')!;
    const farMapCenter = {
      x: farCard.rect.x + farCard.rect.width / 2,
      y: farCard.rect.y + farCard.rect.height / 2,
    };
    const mappedWorld = minimapPointToWorld(farMapCenter, projection);
    const expectedCenterX = farCard.box.x + farCard.box.width / 2;
    const expectedCenterY = farCard.box.y + farCard.box.height / 2;
    expect(Math.abs(mappedWorld.x - expectedCenterX)).toBeLessThan(15);
    expect(Math.abs(mappedWorld.y - expectedCenterY)).toBeLessThan(15);

    // Click-to-jump centers viewport on the clicked world point while preserving scale
    const jumped = computeViewportCenteredAtMinimapPoint(
      farMapCenter,
      projection,
      viewport,
      containerSize,
    );
    expect(jumped.scale).toBe(viewport.scale);
    const jumpedWorld = computeViewportWorldRect(jumped, containerSize);
    expect(Math.abs(jumpedWorld.x + jumpedWorld.width / 2 - mappedWorld.x)).toBeLessThan(1);
    expect(Math.abs(jumpedWorld.y + jumpedWorld.height / 2 - mappedWorld.y)).toBeLessThan(1);

    // Drag viewport delta shifts viewport world rect by exact deltaMap / projection.scale
    const dragged = computeViewportFromMinimapDragDelta(viewport, 20, -10, projection);
    expect(dragged.scale).toBe(viewport.scale);
    const draggedWorld = computeViewportWorldRect(dragged, containerSize);
    expect(draggedWorld.x - viewportWorld.x).toBeCloseTo(20 / projection.scale, 0);
    expect(draggedWorld.y - viewportWorld.y).toBeCloseTo(-10 / projection.scale, 0);

    // Locked basis keeps exact scale/origin during drag
    const lockedProjection = computeMinimapProjection({
      cards,
      viewport: dragged,
      containerSize,
      lockedBasis: projection,
    });
    expect(lockedProjection.scale).toBe(projection.scale);
    expect(lockedProjection.worldBounds).toEqual(projection.worldBounds);

    const directViewportRect = projectWorldRectToMinimap(viewportWorld, projection, 10, 10);
    expect(isPointInsideMinimapRect(
      { x: directViewportRect.x + 2, y: directViewportRect.y + 2 },
      directViewportRect,
    )).toBe(true);
    expect(isPointInsideMinimapRect({ x: -20, y: -20 }, directViewportRect)).toBe(false);
  });

  it('summarizes offscreen attention/running cards and cycles deterministically', () => {
    registerWorkspaceCardKinds();
    const cards = collectMinimapCards({
      canvasId: 'default',
      cards: resolveCardDescriptors(
        [
          makeWidgetBundle({ id: 'w-visible', x: 80, y: 120, w: 300, h: 200 }),
          makeWidgetBundle({ id: 'w-offscreen-alert', x: 2400, y: 100, w: 300, h: 200 }),
          makeWidgetBundle({
            id: 'com.pulsehub.artifact.offscreen-doc',
            x: 2400,
            y: 600,
            w: 360,
            h: 220,
            artifactKind: 'markdown',
          }),
          makeAcpSession({ sessionId: 'acp-visible-run', x: 460, y: 120, status: 'running' }),
          makeAcpSession({ sessionId: 'acp-off-wait', x: 2100, y: 300, status: 'waiting' }),
          makeAcpSession({ sessionId: 'acp-off-run', x: 1800, y: 1100, status: 'running' }),
        ],
        {
          canvasId: 'default',
          locale: 'en-US',
          highlightedIds: {
            'w-offscreen-alert': { firedAt: 123 },
          },
        },
      ),
    });

    const projection = computeMinimapProjection({
      cards,
      viewport: { offsetX: 0, offsetY: 0, scale: 1 },
      containerSize: { width: 1280, height: 800 },
    });

    const summary = computeOffscreenMinimapSummary(projection.cards);
    expect(summary.attentionCount).toBe(2);
    expect(summary.runningCount).toBe(1);
    expect(summary.totalActiveCount).toBe(3);
    expect(summary.highestTone).toBe('danger');
    // Priority order: danger alert -> warning waiting -> accent running
    expect(summary.offscreenCards.map((c) => c.id)).toEqual([
      'w-offscreen-alert',
      'acp-off-wait',
      'acp-off-run',
    ]);

    const first = pickNextOffscreenCard(summary.offscreenCards, null);
    expect(first?.card.id).toBe('w-offscreen-alert');
    const second = pickNextOffscreenCard(summary.offscreenCards, first!.card.id);
    expect(second?.card.id).toBe('acp-off-wait');
    const third = pickNextOffscreenCard(summary.offscreenCards, second!.card.id);
    expect(third?.card.id).toBe('acp-off-run');
    const wrapped = pickNextOffscreenCard(summary.offscreenCards, third!.card.id);
    expect(wrapped?.card.id).toBe('w-offscreen-alert');
  });

  it('persists minimap visible and collapsed preferences in localStorage', () => {
    expect(loadMinimapPreferences()).toEqual({ visible: true, collapsed: false });

    saveMinimapVisible(false);
    saveMinimapCollapsed(true);
    expect(window.localStorage.getItem(MINIMAP_VISIBLE_STORAGE_KEY)).toBe('false');
    expect(window.localStorage.getItem(MINIMAP_COLLAPSED_STORAGE_KEY)).toBe('true');
    expect(loadMinimapPreferences()).toEqual({ visible: false, collapsed: true });

    saveMinimapVisible(true);
    saveMinimapCollapsed(false);
    expect(loadMinimapPreferences()).toEqual({ visible: true, collapsed: false });
  });

  it('exposes toggle-minimap quick action in Cmd+K Command Palette across zh-CN and en-US', () => {
    for (const locale of ['zh-CN', 'en-US'] as const) {
      const visibleItems = buildCommandPaletteItems({
        canvases: [{ id: 'default', name: '默认画布', sortOrder: 0 }],
        activeCanvasId: 'default',
        bundles: [],
        sessions: [],
        activeThemeId: 'obsidian',
        acpDrawerOpen: false,
        minimapVisible: true,
        unreadNotificationCount: 0,
        pendingHitlCount: 0,
        developerMode: false,
        locale,
      });
      const resHide = searchCommandPalette(visibleItems, 'minimap');
      const hideAction = resHide.flatItems.find((i) => i.id === 'action:toggle-minimap');
      expect(hideAction).toBeDefined();
      expect(hideAction?.title).toBe(locale === 'zh-CN' ? '隐藏画布小地图' : 'Hide Canvas Minimap');

      const hiddenItems = buildCommandPaletteItems({
        canvases: [{ id: 'default', name: '默认画布', sortOrder: 0 }],
        activeCanvasId: 'default',
        bundles: [],
        sessions: [],
        activeThemeId: 'obsidian',
        acpDrawerOpen: false,
        minimapVisible: false,
        unreadNotificationCount: 0,
        pendingHitlCount: 0,
        developerMode: false,
        locale,
      });
      const resShow = searchCommandPalette(hiddenItems, locale === 'zh-CN' ? '小地图' : 'minimap');
      const showAction = resShow.flatItems.find((i) => i.id === 'action:toggle-minimap');
      expect(showAction).toBeDefined();
      expect(showAction?.title).toBe(locale === 'zh-CN' ? '显示画布小地图' : 'Show Canvas Minimap');
    }
  });

  it('renders clean bilingual markup with zero internal jargon, hides in edge-adapted mode, and avoids infinite CSS animations', () => {
    const css = fs.readFileSync(
      path.join(process.cwd(), 'src', 'features', 'canvas', 'components', 'canvas-minimap.css'),
      'utf8',
    );
    const cssNoComments = css.replace(/\/\*[\s\S]*?\*\//g, '');
    expect(cssNoComments).not.toMatch(/@keyframes\b/i);
    expect(cssNoComments).not.toMatch(/\banimation\s*:/i);
    expect(cssNoComments).not.toMatch(/\binfinite\b/i);

    const bundles = [
      makeWidgetBundle({ id: 'com.test.w1', name: 'Clock', x: 80, y: 100 }),
      makeWidgetBundle({
        id: 'com.pulsehub.artifact.pr-1',
        name: 'PR #225',
        x: 500,
        y: 100,
        artifactKind: 'pr',
      }),
    ];
    const acpSessions = [
      makeAcpSession({ sessionId: 'acp-off', title: 'Review Bot', x: 2400, y: 120, status: 'waiting' }),
    ];

    registerWorkspaceCardKinds();
    const baseProps = {
      activeCanvasId: 'default',
      cards: resolveCardDescriptors([...bundles, ...acpSessions], {
        canvasId: 'default',
        locale: 'en-US',
      }),
      viewport: { offsetX: 0, offsetY: 0, scale: 1 },
      isEdgeAdapted: false,
      rightDrawerOpen: false,
      visible: true,
      collapsed: false,
      onToggleCollapsed: vi.fn(),
      onViewportChange: vi.fn(),
      onViewportCommit: vi.fn(),
      onViewportJump: vi.fn(),
      onFocusOffscreenCard: vi.fn(),
    };

    const bannedJargon = ['ACP', 'MCP', 'Widget', '0 FPS', '--ph-', 'com.pulsehub.'];

    for (const locale of ['zh-CN', 'en-US'] as const) {
      const expandedHtml = renderToStaticMarkup(
        React.createElement(
          I18nProvider,
          { locale },
          React.createElement(CanvasMinimap, baseProps),
        ),
      );
      expect(expandedHtml).toContain('data-testid="canvas-minimap"');
      expect(expandedHtml).toContain('data-testid="canvas-minimap-surface"');
      expect(expandedHtml).toContain('data-testid="canvas-minimap-viewport"');
      expect(expandedHtml).toContain('data-testid="canvas-minimap-offscreen-badge"');

      const visibleText = expandedHtml.replace(/<[^>]+>/g, ' ');
      for (const word of bannedJargon) {
        expect(visibleText).not.toContain(word);
      }
      if (locale === 'en-US') {
        expect(visibleText).not.toMatch(/[\u4e00-\u9fff]/);
      }

      const collapsedHtml = renderToStaticMarkup(
        React.createElement(
          I18nProvider,
          { locale },
          React.createElement(CanvasMinimap, { ...baseProps, collapsed: true }),
        ),
      );
      expect(collapsedHtml).toContain('data-testid="canvas-minimap-expand-btn"');
      expect(collapsedHtml).toContain('data-testid="canvas-minimap-collapsed-dot"');
      expect(collapsedHtml).toContain('data-tone="warning"');
    }

    const edgeHiddenHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'zh-CN' },
        React.createElement(CanvasMinimap, { ...baseProps, isEdgeAdapted: true }),
      ),
    );
    expect(edgeHiddenHtml).toBe('');

    const toggleHiddenHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'zh-CN' },
        React.createElement(CanvasMinimap, { ...baseProps, visible: false }),
      ),
    );
    expect(toggleHiddenHtml).toBe('');
  });

  it('separates static artifact tone from transient unread-done green and prioritizes pending approval & alerts (Issue #297)', () => {
    const css = fs.readFileSync(
      path.join(process.cwd(), 'src', 'features', 'canvas', 'components', 'canvas-minimap.css'),
      'utf8',
    );
    expect(css).toContain('.canvas-minimap-card.tone-artifact');
    expect(css).toContain(":root[data-theme='paper'] .canvas-minimap-card.tone-artifact");

    const bundles: WidgetBundle[] = [
      makeWidgetBundle({ id: 'com.test.widget', name: 'Widget', x: 60, y: 100 }),
      makeWidgetBundle({
        id: 'com.pulsehub.artifact.md-doc',
        name: 'Release Notes',
        x: 420,
        y: 100,
        artifactKind: 'markdown',
      }),
      makeWidgetBundle({
        id: 'com.pulsehub.artifact.rich-brief',
        name: 'Daily Brief',
        x: 420,
        y: 340,
        artifactKind: 'rich',
      }),
      makeWidgetBundle({
        id: 'com.pulsehub.artifact.graph-plan',
        name: 'Task Graph',
        x: 780,
        y: 100,
        artifactKind: 'graph',
      }),
      makeWidgetBundle({
        id: 'com.pulsehub.artifact.pr-diff',
        name: 'PR #297',
        x: 780,
        y: 340,
        artifactKind: 'pr',
      }),
      makeWidgetBundle({
        id: 'com.pulsehub.artifact.html-demo',
        name: 'Prototype',
        x: 1140,
        y: 100,
        artifactKind: 'html',
      }),
      makeWidgetBundle({
        id: 'com.pulsehub.artifact.live-active',
        name: 'Active Monitor',
        x: 1140,
        y: 340,
        artifactKind: 'rich',
        artifactLiveStatus: 'active',
      }),
      makeWidgetBundle({
        id: 'com.pulsehub.artifact.live-pending',
        name: 'Pending Monitor',
        x: 2100,
        y: 120,
        artifactKind: 'rich',
        artifactLiveStatus: 'pending_approval',
      }),
      makeWidgetBundle({
        id: 'com.pulsehub.artifact.live-pending-alert',
        name: 'Alerting Pending Monitor',
        x: 2100,
        y: 420,
        artifactKind: 'rich',
        artifactLiveStatus: 'pending_approval',
      }),
      makeWidgetBundle({
        id: 'com.pulsehub.artifact.md-alert',
        name: 'Alerting Markdown',
        x: 2100,
        y: 720,
        artifactKind: 'markdown',
      }),
    ];

    const acpSessions: AcpSessionCardRecord[] = [
      makeAcpSession({ sessionId: 'acp-done-unread', title: 'Finished Task', x: 60, y: 340, status: 'done' }),
      makeAcpSession({ sessionId: 'acp-done-read', title: 'Reviewed Task', x: 60, y: 680, status: 'done' }),
    ];

    registerWorkspaceCardKinds();
    const cards = collectMinimapCards({
      canvasId: 'default',
      cards: resolveCardDescriptors([...bundles, ...acpSessions], {
        canvasId: 'default',
        locale: 'en-US',
        highlightedIds: {
          'com.pulsehub.artifact.live-pending-alert': { firedAt: 2000 },
          'com.pulsehub.artifact.md-alert': { firedAt: 2100 },
        },
        runtimeById: {
          'acp-done-unread': { ...createInitialAcpRuntimeState('done'), hasUnreadReply: true },
          'acp-done-read': { ...createInitialAcpRuntimeState('done'), hasUnreadReply: false },
        },
      }),
    });

    const byId = new Map(cards.map((c) => [c.id, c]));

    // Normal widget -> neutral
    expect(byId.get('com.test.widget')).toMatchObject({
      kind: 'widget',
      tone: 'neutral',
      offscreenCategory: null,
      attentionRank: 0,
    });

    // All 5 static artifact kinds + active live monitor -> tone-artifact (never tone-success)
    for (const staticArtifactId of [
      'com.pulsehub.artifact.md-doc',
      'com.pulsehub.artifact.rich-brief',
      'com.pulsehub.artifact.graph-plan',
      'com.pulsehub.artifact.pr-diff',
      'com.pulsehub.artifact.html-demo',
      'com.pulsehub.artifact.live-active',
    ]) {
      expect(byId.get(staticArtifactId)).toMatchObject({
        kind: 'artifact',
        tone: 'artifact',
        offscreenCategory: null,
        attentionRank: 0,
      });
    }

    // Pending approval live monitor -> tone-warning + attention
    expect(byId.get('com.pulsehub.artifact.live-pending')).toMatchObject({
      kind: 'artifact',
      tone: 'warning',
      offscreenCategory: 'attention',
      attentionRank: 2,
    });

    // Alert highlight takes highest precedence over both static and pending_approval artifacts
    expect(byId.get('com.pulsehub.artifact.live-pending-alert')).toMatchObject({
      kind: 'artifact',
      tone: 'danger',
      offscreenCategory: 'attention',
      attentionRank: 3,
    });
    expect(byId.get('com.pulsehub.artifact.md-alert')).toMatchObject({
      kind: 'artifact',
      tone: 'danger',
      offscreenCategory: 'attention',
      attentionRank: 3,
    });

    // Transient green belongs exclusively to ACP done && hasUnreadReply; reverts to neutral once read
    expect(byId.get('acp-done-unread')).toMatchObject({
      kind: 'acp',
      tone: 'success',
      offscreenCategory: null,
      attentionRank: 0,
    });
    expect(byId.get('acp-done-read')).toMatchObject({
      kind: 'acp',
      tone: 'neutral',
      offscreenCategory: null,
      attentionRank: 0,
    });

    // Offscreen pending_approval artifact is counted in attention summary (warning when no danger)
    const projectionWithoutAlerts = computeMinimapProjection({
      cards: cards.filter(
        (c) =>
          c.id !== 'com.pulsehub.artifact.live-pending-alert' &&
          c.id !== 'com.pulsehub.artifact.md-alert',
      ),
      viewport: { offsetX: 0, offsetY: 0, scale: 1 },
      containerSize: { width: 1280, height: 800 },
    });
    const pendingSummary = computeOffscreenMinimapSummary(projectionWithoutAlerts.cards);
    expect(pendingSummary.attentionCount).toBe(1);
    expect(pendingSummary.highestTone).toBe('warning');
    expect(pendingSummary.attentionCards.map((c) => c.id)).toEqual([
      'com.pulsehub.artifact.live-pending',
    ]);

    // Rendered SVG emits tone-artifact for static MD, tone-warning + halo ring for offscreen pending_approval,
    // and tone-success only for unread-done ACP
    const html = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'en-US' },
        React.createElement(CanvasMinimap, {
          activeCanvasId: 'default',
          cards: resolveCardDescriptors(
            [
              ...bundles.filter(
                (b) =>
                  b.package.manifest.id === 'com.pulsehub.artifact.md-doc' ||
                  b.package.manifest.id === 'com.pulsehub.artifact.live-pending',
              ),
              ...acpSessions,
            ],
            {
              canvasId: 'default',
              locale: 'en-US',
              runtimeById: {
                'acp-done-unread': { ...createInitialAcpRuntimeState('done'), hasUnreadReply: true },
                'acp-done-read': { ...createInitialAcpRuntimeState('done'), hasUnreadReply: false },
              },
            },
          ),
          viewport: { offsetX: 0, offsetY: 0, scale: 1 },
          isEdgeAdapted: false,
          rightDrawerOpen: false,
          visible: true,
          collapsed: false,
          onToggleCollapsed: vi.fn(),
          onViewportChange: vi.fn(),
          onViewportCommit: vi.fn(),
          onViewportJump: vi.fn(),
          onFocusOffscreenCard: vi.fn(),
        }),
      ),
    );
    expect(html).toContain('class="canvas-minimap-card tone-artifact"');
    expect(html).toContain('data-card-id="com.pulsehub.artifact.md-doc" data-card-kind="artifact" data-card-tone="artifact"');
    expect(html).toContain('class="canvas-minimap-card-ring tone-warning"');
    expect(html).toContain('data-card-id="com.pulsehub.artifact.live-pending" data-card-kind="artifact" data-card-tone="warning"');
    expect(html).toContain('data-card-id="acp-done-unread" data-card-kind="acp" data-card-tone="success"');
    expect(html).toContain('data-card-id="acp-done-read" data-card-kind="acp" data-card-tone="neutral"');
  });
});
