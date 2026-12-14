import { describe, expect, it, vi } from 'vitest';
import { computeAcpCardRenderedBox } from '../src/features/agent/session/model/acpCardGeometry';
import { computeRenderedBox } from '../src/features/widgets/model/widgetGeometry';
import { resolveCardDescriptors } from '../src/features/canvas';
import { registerWorkspaceCardKinds } from '../src/app/workspace/registerWorkspaceCardKinds';
import { DEFAULT_VIEWPORT, type ViewportState } from '../src/features/canvas/engine/Viewport';
import {
  evaluateViewportVisibilityGuard,
  isBoxVisibleInViewport,
  projectBoxToViewportRect,
} from '../src/features/canvas/engine/viewportVisibilityGuard';
import type { AcpSessionCardRecord, CanvasLayoutItem, WidgetBundle } from '@contracts';
import { applyAcpLayoutUpdates } from '@features/agent/session/hooks/useAcpSessionActions';
import { createAppCoordinator } from '@app/appCoordinator';

function makeWidgetBundle(
  id: string,
  layout: Partial<CanvasLayoutItem> | null,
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
        topics: [],
        defaultSize: { w: 320, h: 200 },
        permissions: { network: [] },
        sources: [],
        actions: [],
        configSchema: {},
      },
      viewJs: 'export function render() { return {}; }',
    },
    state: null,
    config: null,
    allowAiRead: true,
    layout: layout
      ? {
          canvasId: 'github-dev-flow',
          widgetId: id,
          x: 60,
          y: 80,
          w: 320,
          h: 200,
          visible: true,
          zIndex: 1,
          pinned: false,
          ...layout,
        }
      : null,
  };
}

function makeAcpSession(
  sessionId: string,
  overrides: Partial<AcpSessionCardRecord> = {},
): AcpSessionCardRecord {
  return {
    sessionId,
    canvasId: 'github-dev-flow',
    title: `Session ${sessionId}`,
    engine: 'claude',
    command: null,
    args: [],
    cwd: '/tmp/workspace/pulse-hub',
    remoteSessionId: null,
    model: 'claude-sonnet-4-5',
    systemPrompt: null,
    parentSessionId: null,
    archived: false,
    x: 120,
    y: 120,
    w: 420,
    h: 340,
    visible: true,
    zIndex: 2,
    pinned: false,
    status: 'idle',
    lastError: null,
    modelId: 'claude-sonnet-4-5',
    availableModels: [],
    modelSwitchSupported: true,
    permissionMode: 'ask',
    timeline: [],
    archivedAt: null,
    createdAt: 1000,
    updatedAt: 1000,
    ...overrides,
  };
}

describe('L1: Issue #219 ACP Restart Visibility Guard & Layout Persistence', () => {
  const container = { width: 1280, height: 800 };
  const insets = { topInset: 64, bottomInset: 76 };

  it('projects stage boxes accurately and checks safe-area intersection threshold', () => {
    const box = { x: 100, y: 120, width: 422, height: 372 };
    const rect = projectBoxToViewportRect(box, { offsetX: -50, offsetY: 20, scale: 0.5 });
    expect(rect).toEqual({
      left: 0,
      top: 80,
      right: 211,
      bottom: 266,
      width: 211,
      height: 186,
    });

    expect(isBoxVisibleInViewport(box, DEFAULT_VIEWPORT, container, insets)).toBe(true);
    // Card sitting at y=1120 is completely below the 800px window height
    expect(
      isBoxVisibleInViewport({ x: 120, y: 1120, width: 422, height: 372 }, DEFAULT_VIEWPORT, container, insets),
    ).toBe(false);
    // Card barely poking 6px above bottom dock (724 - 718 = 6px < 24px threshold) is treated as offscreen
    expect(
      isBoxVisibleInViewport({ x: 120, y: 718, width: 422, height: 372 }, DEFAULT_VIEWPORT, container, insets),
    ).toBe(false);
  });

  it('strictly preserves user-saved viewport when an unpinned ACP card is already visible on non-default canvas', () => {
    const savedViewport: ViewportState = { offsetX: -140, offsetY: -60, scale: 0.92 };
    const widgets = [
      makeWidgetBundle('com.pulsehub.pinned', { x: 20, y: 80, pinned: true }),
      makeWidgetBundle('com.pulsehub.radar', { x: 60, y: 80, pinned: false }),
    ];
    const acps = [
      makeAcpSession('acp-main', { canvasId: 'github-dev-flow', x: 460, y: 140 }),
    ];

    registerWorkspaceCardKinds();
    const decision = evaluateViewportVisibilityGuard({
      canvasId: 'github-dev-flow',
      cards: resolveCardDescriptors([...widgets, ...acps], { canvasId: 'github-dev-flow' }),
      viewport: savedViewport,
      containerSize: container,
      insets,
    });

    expect(decision.shouldAdjust).toBe(false);
    expect(decision.reason).toBe('already_visible');
    expect(decision.nextViewport).toBeNull();
  });

  it('auto-adjusts viewport when unpinned ACP cards sit at large offscreen coordinates (y=1120)', () => {
    const widgets = [
      makeWidgetBundle('com.pulsehub.pinned', { x: 20, y: 80, pinned: true }),
      makeWidgetBundle('com.pulsehub.radar', { x: 60, y: 80, w: 320, h: 200, pinned: false }),
    ];
    const acps = [
      makeAcpSession('acp-deep', { canvasId: 'github-dev-flow', x: 120, y: 1120, w: 420, h: 340 }),
      makeAcpSession('acp-archived', {
        canvasId: 'github-dev-flow',
        x: 60,
        y: 80,
        visible: false,
        archived: true,
        archivedAt: 2000,
      }),
      makeAcpSession('acp-other-canvas', { canvasId: 'default', x: 60, y: 80 }),
    ];

    const decision = evaluateViewportVisibilityGuard({
      canvasId: 'github-dev-flow',
      cards: resolveCardDescriptors([...widgets, ...acps], { canvasId: 'github-dev-flow' }),
      viewport: DEFAULT_VIEWPORT,
      containerSize: container,
      insets,
    });

    expect(decision.shouldAdjust).toBe(true);
    expect(decision.reason).toBe('priority_cards_offscreen');
    expect(decision.nextViewport).not.toBeNull();

    const recovered = decision.nextViewport!;
    const acpBox = computeAcpCardRenderedBox(acps[0]);
    const widgetBox = computeRenderedBox(widgets[1].layout!, widgets[1].package);
    expect(isBoxVisibleInViewport(acpBox, recovered, container, insets)).toBe(true);
    expect(isBoxVisibleInViewport(widgetBox, recovered, container, insets)).toBe(true);
  });

  it('auto-adjusts viewport when a drifted saved viewport leaves all ACP cards offscreen', () => {
    const driftedViewport: ViewportState = { offsetX: -3200, offsetY: -2400, scale: 1 };
    const acps = [
      makeAcpSession('acp-1', { canvasId: 'github-dev-flow', x: 80, y: 100 }),
      makeAcpSession('acp-2', { canvasId: 'github-dev-flow', x: 540, y: 100 }),
    ];

    const decision = evaluateViewportVisibilityGuard({
      canvasId: 'github-dev-flow',
      cards: resolveCardDescriptors(acps, { canvasId: 'github-dev-flow' }),
      viewport: driftedViewport,
      containerSize: container,
      insets,
    });

    expect(decision.shouldAdjust).toBe(true);
    expect(decision.reason).toBe('priority_cards_offscreen');
    expect(decision.nextViewport).not.toBeNull();
    for (const session of acps) {
      expect(
        isBoxVisibleInViewport(
          computeAcpCardRenderedBox(session),
          decision.nextViewport!,
          container,
          insets,
        ),
      ).toBe(true);
    }
  });

  it('falls back to framing ACP cards legibly when an extreme outlier widget would shrink scale below 25%', () => {
    const widgets = [
      makeWidgetBundle('com.pulsehub.far-widget', { x: 60, y: 12000, w: 320, h: 200 }),
    ];
    const acps = [
      makeAcpSession('acp-focus', { canvasId: 'github-dev-flow', x: 100, y: 1400, w: 420, h: 340 }),
    ];

    const decision = evaluateViewportVisibilityGuard({
      canvasId: 'github-dev-flow',
      cards: resolveCardDescriptors([...widgets, ...acps], { canvasId: 'github-dev-flow' }),
      viewport: DEFAULT_VIEWPORT,
      containerSize: container,
      insets,
    });

    expect(decision.shouldAdjust).toBe(true);
    expect(decision.nextViewport).not.toBeNull();
    expect(decision.nextViewport!.scale).toBeGreaterThanOrEqual(0.5);
    expect(
      isBoxVisibleInViewport(
        computeAcpCardRenderedBox(acps[0]),
        decision.nextViewport!,
        container,
        insets,
      ),
    ).toBe(true);
  });

  it('returns no_cards when only pinned cards or drawer session exist on the canvas', () => {
    const decision = evaluateViewportVisibilityGuard({
      canvasId: 'github-dev-flow',
      cards: resolveCardDescriptors(
        [
          makeWidgetBundle('com.pulsehub.pinned', { x: 20, y: 80, pinned: true }),
          makeAcpSession('acp-drawer', { canvasId: 'github-dev-flow', x: 2000, y: 2000 }),
          makeAcpSession('acp-pinned', { canvasId: 'github-dev-flow', x: 20, y: 80, pinned: true }),
        ],
        { canvasId: 'github-dev-flow' },
      ),
      viewport: { offsetX: -5000, offsetY: -5000, scale: 1 },
      containerSize: container,
      insets,
    });

    expect(decision).toEqual({
      shouldAdjust: false,
      reason: 'no_cards',
      nextViewport: null,
    });
  });

  it('synchronously normalizes ACP layout batch updates without losing canvasId or finite coords', () => {
    const initial = [
      makeAcpSession('acp-1', {
        canvasId: 'github-dev-flow',
        x: 60,
        y: 80,
        w: 420,
        h: 340,
        zIndex: 2,
      }),
    ];

    const res = applyAcpLayoutUpdates(
      initial,
      [
        {
          canvasId: '',
          widgetId: 'acp-1',
          x: 340,
          y: 260,
          w: 480,
          h: 380,
          visible: true,
          zIndex: 5,
          pinned: false,
        },
        {
          canvasId: 'github-dev-flow',
          widgetId: 'acp-unknown',
          x: 10,
          y: 10,
          w: 300,
          h: 200,
          visible: true,
          zIndex: 1,
          pinned: false,
        },
      ],
      'default',
      5000,
    );

    expect(res.changed).toBe(true);
    expect(res.matchedItems).toHaveLength(1);
    expect(res.matchedItems[0]).toEqual({
      canvasId: 'github-dev-flow',
      widgetId: 'acp-1',
      x: 340,
      y: 260,
      w: 480,
      h: 380,
      visible: true,
      zIndex: 5,
      pinned: false,
    });
    expect(res.nextSessions[0].x).toBe(340);
    expect(res.nextSessions[0].y).toBe(260);
    expect(res.nextSessions[0].canvasId).toBe('github-dev-flow');

    // Non-finite coords and zero dimensions preserve previous valid geometry
    const sanitized = applyAcpLayoutUpdates(
      res.nextSessions,
      [
        {
          canvasId: 'github-dev-flow',
          widgetId: 'acp-1',
          x: Number.NaN,
          y: Number.POSITIVE_INFINITY,
          w: 0,
          h: -10,
          visible: true,
          zIndex: 6,
          pinned: true,
        },
      ],
      'github-dev-flow',
      6000,
    );
    expect(sanitized.nextSessions[0].x).toBe(340);
    expect(sanitized.nextSessions[0].y).toBe(260);
    expect(sanitized.nextSessions[0].w).toBe(480);
    expect(sanitized.nextSessions[0].h).toBe(380);
    expect(sanitized.nextSessions[0].pinned).toBe(true);
  });

  it('wires canvasHydrated event and loadAcpSessions command through AppCoordinator', async () => {
    const coordinator = createAppCoordinator();
    const loadSpy = vi.fn(async () => {});
    const hydratedPayloads: Array<{ canvasId: string; reason: 'bootstrap' | 'switch' }> = [];

    coordinator.registerHandler('loadAcpSessions', loadSpy);
    coordinator.on('canvasHydrated', (payload) => hydratedPayloads.push(payload));

    await coordinator.loadAcpSessions();
    coordinator.emit('canvasHydrated', { canvasId: 'github-dev-flow', reason: 'bootstrap' });

    expect(loadSpy).toHaveBeenCalledTimes(1);
    expect(hydratedPayloads).toEqual([{ canvasId: 'github-dev-flow', reason: 'bootstrap' }]);
  });
});
