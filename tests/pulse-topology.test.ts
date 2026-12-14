import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '@shared/i18n';
import {
  coalesceCardArrivalPulses,
  collectVisibleCardNodes,
  computeBoxEdgeAnchor,
  computePulseBezierGeometry,
  derivePulseEdges,
  deriveStaticHoverEdges,
  enqueueBoundedPulses,
  evaluateCubicBezier,
  extractSourceWidgetId,
  loadPulseTopologyEnabled,
  MAX_CONCURRENT_ARRIVALS_PER_CARD,
  MAX_CONCURRENT_PULSES,
  projectRenderedBoxToScreen,
  PULSE_COALESCE_WINDOW_MS,
  PULSE_DURATION_MS,
  PULSE_TOPOLOGY_PREF_KEY,
  PulseBurstCoalescer,
  resolvePulseColor,
  savePulseTopologyEnabled,
  type ActivePulseAnimation,
} from '../src/features/canvas/effects/pulseTopology';
import { PULSE_TRAVEL_DURATION_MS } from '../src/features/canvas/effects/pulseBeam';
import { resolveCardDescriptors } from '../src/features/canvas';
import { registerWorkspaceCardKinds } from '../src/app/workspace/registerWorkspaceCardKinds';
import { BottomDock } from '../src/app/workspace/BottomDock';
import type { BusEvent, CanvasLayoutItem, WidgetBundle } from '@contracts';
import { SettingsModal } from '@features/settings';
import { DEFAULT_DESKTOP_SETTINGS } from '@shared/config/desktopSettings';
import { THEMES } from '@shared/theme/tokens';

function makeWidgetBundle(options: {
  id: string;
  topics: string[];
  sourceTopics?: string[];
  withActions?: boolean;
  layout: CanvasLayoutItem | null;
}): WidgetBundle {
  return {
    package: {
      manifest: {
        schemaVersion: '1.0',
        id: options.id,
        name: options.id,
        version: '0.1.0',
        author: 'test',
        renderer: 'schema',
        defaultSize: { w: 320, h: 180 },
        topics: options.topics,
        sources: (options.sourceTopics ?? []).map((topic, idx) => ({
          id: `src-${idx}`,
          type: 'system_metrics',
          intervalSec: 5,
          topic,
          metrics: ['cpu'],
        })),
        permissions: options.withActions ? { network: ['127.0.0.1:4820'] } : { network: [] },
        configSchema: {},
        actions: options.withActions
          ? [
              {
                id: 'emit',
                label: 'Emit',
                type: 'http_webhook',
                url: 'http://127.0.0.1:4820/api/v1/push/ci.build',
                method: 'POST',
                requiresConfirm: false,
              },
            ]
          : [],
      },
      logicJs: null,
      viewJs: 'export function render() { return false; }',
    },
    layout: options.layout,
    state: null,
    config: null,
    allowAiRead: true,
  };
}

function makeLayout(
  canvasId: string,
  widgetId: string,
  x: number,
  y: number,
  visible = true,
): CanvasLayoutItem {
  return {
    canvasId,
    widgetId,
    x,
    y,
    w: 320,
    h: 180,
    visible,
    zIndex: 1,
  };
}

describe('L1: Event Bus Topology Edge Derivation, Filtering & Burst Coalescing (Issue #59)', () => {
  const originalWindow = (globalThis as { window?: unknown }).window;

  afterEach(() => {
    if (originalWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = originalWindow;
    }
  });

  it('derives widget-to-widget vs hub-to-widget edges and skips self-loops and hub.* internal events', () => {
    const bundles: WidgetBundle[] = [
      makeWidgetBundle({
        id: 'com.pulsehub.alpha',
        topics: ['ci.build', 'system.pulse'],
        withActions: true,
        layout: makeLayout('default', 'com.pulsehub.alpha', 60, 80),
      }),
      makeWidgetBundle({
        id: 'com.pulsehub.beta',
        topics: ['ci.build', 'alerts.webhook'],
        layout: makeLayout('default', 'com.pulsehub.beta', 460, 80),
      }),
      makeWidgetBundle({
        id: 'com.pulsehub.gamma',
        topics: ['system.pulse'],
        layout: makeLayout('default', 'com.pulsehub.gamma', 460, 340),
      }),
    ];

    registerWorkspaceCardKinds();
    const visibleNodes = collectVisibleCardNodes(
      resolveCardDescriptors(bundles, { canvasId: 'default' }),
    );
    const knownIds = new Set(bundles.map((b) => b.package.manifest.id));

    // Widget -> Widget via widget:<id> (skips alpha self-loop, connects alpha -> beta)
    const widgetEvent: BusEvent = {
      topic: 'ci.build',
      payload: { status: 'passed' },
      ts: 1000,
      source: 'widget:com.pulsehub.alpha',
    };
    const widgetEdges = derivePulseEdges(widgetEvent, visibleNodes, knownIds);
    expect(widgetEdges).toHaveLength(1);
    expect(widgetEdges[0]).toMatchObject({
      kind: 'widget-to-widget',
      sourceWidgetId: 'com.pulsehub.alpha',
      targetWidgetId: 'com.pulsehub.beta',
      topic: 'ci.build',
    });

    // Action emitted by widget:<id> / action:<id>:<actionId> also maps to widget-to-widget
    expect(extractSourceWidgetId('action:com.pulsehub.alpha:emit', knownIds)).toBe(
      'com.pulsehub.alpha',
    );
    const actionEdges = derivePulseEdges(
      { ...widgetEvent, source: 'action:com.pulsehub.alpha:emit' },
      visibleNodes,
      knownIds,
    );
    expect(actionEdges).toHaveLength(1);
    expect(actionEdges[0].kind).toBe('widget-to-widget');

    // External / local Event Bus sources -> Hub-to-Widget fan-out
    for (const busSource of [
      'system:com.pulsehub.alpha:native-cpu',
      'pull:com.pulsehub.beta:local-bus-health',
      'cmd:com.pulsehub.git-status:git-porcelain',
      'push:http',
      'mcp:widget_verify',
    ]) {
      const busEdges = derivePulseEdges(
        { topic: 'system.pulse', payload: {}, ts: 1001, source: busSource },
        visibleNodes,
        knownIds,
      );
      expect(busEdges).toHaveLength(2);
      expect(busEdges.every((e) => e.kind === 'hub-to-widget' && e.sourceWidgetId === null)).toBe(
        true,
      );
      expect(busEdges.map((e) => e.targetWidgetId)).toEqual([
        'com.pulsehub.alpha',
        'com.pulsehub.gamma',
      ]);
    }

    // Internal hub.* control topics never produce canvas pulse edges
    expect(
      derivePulseEdges(
        { topic: 'hub.layout.updated', payload: {}, ts: 1002, source: 'mcp:canvas_layout' },
        visibleNodes,
        knownIds,
      ),
    ).toEqual([]);
  });

  it('filters out hidden, unplaced, and other-canvas widgets and falls back to Hub when source widget is off-canvas', () => {
    const bundles: WidgetBundle[] = [
      makeWidgetBundle({
        id: 'com.pulsehub.visible-target',
        topics: ['ci.build'],
        layout: makeLayout('default', 'com.pulsehub.visible-target', 80, 100, true),
      }),
      makeWidgetBundle({
        id: 'com.pulsehub.hidden-target',
        topics: ['ci.build'],
        layout: makeLayout('default', 'com.pulsehub.hidden-target', 460, 100, false),
      }),
      makeWidgetBundle({
        id: 'com.pulsehub.other-canvas-source',
        topics: ['ci.build'],
        layout: makeLayout('focus', 'com.pulsehub.other-canvas-source', 80, 100, true),
      }),
      makeWidgetBundle({
        id: 'com.pulsehub.unplaced',
        topics: ['ci.build'],
        layout: null,
      }),
    ];

    registerWorkspaceCardKinds();
    const visibleOnDefault = collectVisibleCardNodes(
      resolveCardDescriptors(bundles, { canvasId: 'default' }),
    );
    expect(visibleOnDefault.map((n) => n.widgetId)).toEqual(['com.pulsehub.visible-target']);

    const knownIds = new Set(bundles.map((b) => b.package.manifest.id));
    const edges = derivePulseEdges(
      {
        topic: 'ci.build',
        payload: {},
        ts: 2000,
        source: 'widget:com.pulsehub.other-canvas-source',
      },
      visibleOnDefault,
      knownIds,
    );

    // Off-canvas source must not emit a widget-to-widget edge from an invisible card;
    // visible target receives Hub-to-Widget pulse while hidden/other-canvas/unplaced targets are filtered out.
    expect(edges).toHaveLength(1);
    expect(edges[0]).toMatchObject({
      kind: 'hub-to-widget',
      sourceWidgetId: null,
      targetWidgetId: 'com.pulsehub.visible-target',
    });
  });

  it('coalesces high-frequency bursts within 250ms per edge and caps concurrent active pulses at 12', () => {
    const bundles: WidgetBundle[] = [
      makeWidgetBundle({
        id: 'com.pulsehub.w1',
        topics: ['system.pulse', 'ci.build'],
        layout: makeLayout('default', 'com.pulsehub.w1', 60, 80),
      }),
      makeWidgetBundle({
        id: 'com.pulsehub.w2',
        topics: ['system.pulse'],
        layout: makeLayout('default', 'com.pulsehub.w2', 420, 80),
      }),
    ];
    registerWorkspaceCardKinds();
    const visible = collectVisibleCardNodes(
      resolveCardDescriptors(bundles, { canvasId: 'default' }),
    );
    const coalescer = new PulseBurstCoalescer(PULSE_COALESCE_WINDOW_MS);

    const first = coalescer.filter(
      derivePulseEdges({ topic: 'system.pulse', payload: {}, ts: 1000, source: 'push:ws' }, visible),
      1000,
    );
    expect(first).toHaveLength(2);

    // Burst 80ms later on same topic -> coalesced to 0
    const burst = coalescer.filter(
      derivePulseEdges({ topic: 'system.pulse', payload: {}, ts: 1080, source: 'push:http' }, visible),
      1080,
    );
    expect(burst).toHaveLength(0);

    // Distinct topic within 250ms still fires cleanly
    const distinctTopic = coalescer.filter(
      derivePulseEdges({ topic: 'ci.build', payload: {}, ts: 1120, source: 'push:http' }, visible),
      1120,
    );
    expect(distinctTopic).toHaveLength(1);

    // After 250ms window elapses -> fires again
    const afterWindow = coalescer.filter(
      derivePulseEdges({ topic: 'system.pulse', payload: {}, ts: 1260, source: 'push:ws' }, visible),
      1260,
    );
    expect(afterWindow).toHaveLength(2);

    // Concurrency cap: max 12 active animations, pruning expired ones
    const existing: ActivePulseAnimation[] = Array.from({ length: 10 }, (_, idx) => ({
      id: idx + 1,
      key: `k-${idx}`,
      kind: 'hub-to-widget',
      topic: 'system.pulse',
      sourceWidgetId: null,
      targetWidgetId: 'com.pulsehub.w1',
      color: '#7c8cf8',
      startedAtMs: idx === 0 ? 100 : 1000, // id=1 is expired at nowMs=1100
      durationMs: PULSE_DURATION_MS,
    }));
    const incoming: ActivePulseAnimation[] = Array.from({ length: 5 }, (_, idx) => ({
      id: 100 + idx,
      key: `new-${idx}`,
      kind: 'hub-to-widget',
      topic: 'ci.build',
      sourceWidgetId: null,
      targetWidgetId: 'com.pulsehub.w2',
      color: '#34d399',
      startedAtMs: 1100,
      durationMs: PULSE_DURATION_MS,
    }));

    const bounded = enqueueBoundedPulses(existing, incoming, 1100, MAX_CONCURRENT_PULSES);
    expect(bounded).toHaveLength(MAX_CONCURRENT_PULSES);
    expect(bounded.some((p) => p.id === 1)).toBe(false); // expired pruned
    expect(bounded[bounded.length - 1]?.id).toBe(104); // newest retained

    // Arrival sweep coalescing caps concurrent arrival sweeps per card at 1 (newest winner)
    expect(MAX_CONCURRENT_ARRIVALS_PER_CARD).toBe(1);
    const nowAtArrival = 1000 + PULSE_TRAVEL_DURATION_MS + 120;
    const multiArrivalPulses: ActivePulseAnimation[] = [
      {
        id: 11,
        key: 'hub->w1:system.pulse',
        kind: 'hub-to-widget',
        topic: 'system.pulse',
        sourceWidgetId: null,
        targetWidgetId: 'com.pulsehub.w1',
        color: '#7c8cf8',
        startedAtMs: 1000,
        durationMs: PULSE_DURATION_MS,
      },
      {
        id: 12,
        key: 'hub->w1:ci.build',
        kind: 'hub-to-widget',
        topic: 'ci.build',
        sourceWidgetId: null,
        targetWidgetId: 'com.pulsehub.w1',
        color: '#34d399',
        startedAtMs: 1060,
        durationMs: PULSE_DURATION_MS,
      },
      {
        id: 13,
        key: 'hub->w2:system.pulse',
        kind: 'hub-to-widget',
        topic: 'system.pulse',
        sourceWidgetId: null,
        targetWidgetId: 'com.pulsehub.w2',
        color: '#7c8cf8',
        startedAtMs: 1040,
        durationMs: PULSE_DURATION_MS,
      },
      {
        id: 14,
        key: 'hub->w2:still-traveling',
        kind: 'hub-to-widget',
        topic: 'alerts.warn',
        sourceWidgetId: null,
        targetWidgetId: 'com.pulsehub.w2',
        color: '#fbbf24',
        startedAtMs: 1000 + PULSE_TRAVEL_DURATION_MS + 50,
        durationMs: PULSE_DURATION_MS,
      },
    ];
    const coalescedArrivals = coalesceCardArrivalPulses(multiArrivalPulses, nowAtArrival);
    expect(coalescedArrivals.size).toBe(2);
    expect(coalescedArrivals.get('com.pulsehub.w1')?.pulse.id).toBe(12);
    expect(coalescedArrivals.get('com.pulsehub.w2')?.pulse.id).toBe(13);
  });

  it('aligns outer card bounds and cubic Bezier pulse endpoints under pan, zoom, and drag/resize overrides', () => {
    const sourceBundle = makeWidgetBundle({
      id: 'com.pulsehub.src',
      topics: ['system.pulse'],
      withActions: true, // adds 40px action bar -> height = 180 + 30 + 40 + 2 = 252
      layout: makeLayout('default', 'com.pulsehub.src', 60, 100),
    });
    const targetBundle = makeWidgetBundle({
      id: 'com.pulsehub.dst',
      topics: ['ci.build'],
      withActions: false, // height = 180 + 30 + 2 = 212
      layout: makeLayout('default', 'com.pulsehub.dst', 460, 100),
    });

    const overrides = new Map([
      ['com.pulsehub.src', { dx: 40, dy: 20 }],
      ['com.pulsehub.dst', { w: 400, h: 220 }],
    ]);
    registerWorkspaceCardKinds();
    const nodes = collectVisibleCardNodes(
      resolveCardDescriptors([sourceBundle, targetBundle], { canvasId: 'default' }),
      overrides,
    );
    const srcNode = nodes[0];
    const dstNode = nodes[1];

    expect(srcNode.box).toEqual({ x: 100, y: 120, width: 322, height: 252 });
    expect(dstNode.box).toEqual({ x: 460, y: 100, width: 402, height: 252 });

    const viewport = { offsetX: 120, offsetY: -40, scale: 0.75 };
    const srcScreen = projectRenderedBoxToScreen(srcNode.box, viewport);
    const dstScreen = projectRenderedBoxToScreen(dstNode.box, viewport);

    expect(srcScreen).toEqual({
      x: 120 + 100 * 0.75,
      y: -40 + 120 * 0.75,
      width: 322 * 0.75,
      height: 252 * 0.75,
    });

    const geom = computePulseBezierGeometry('widget-to-widget', srcScreen, dstScreen, {
      x: 640,
      y: 44,
    });
    const startPt = evaluateCubicBezier(geom, 0);
    const midPt = evaluateCubicBezier(geom, 0.5);
    const endPt = evaluateCubicBezier(geom, 1);

    expect(startPt.x).toBeCloseTo(geom.start.x, 4);
    expect(startPt.y).toBeCloseTo(geom.start.y, 4);
    expect(endPt.x).toBeCloseTo(geom.end.x, 4);
    expect(endPt.y).toBeCloseTo(geom.end.y, 4);

    // Side-by-side cards curve gracefully rather than forming a flat straight chord
    const linearMidY = (startPt.y + endPt.y) / 2;
    expect(Math.abs(midPt.y - linearMidY)).toBeGreaterThan(5);

    // Hub anchor attaches near top edge when card is below HUD
    const hubAnchor = computeBoxEdgeAnchor(dstScreen, { x: dstScreen.x + dstScreen.width / 2, y: 20 });
    expect(hubAnchor.y).toBeCloseTo(dstScreen.y + 1, 2);
  });

  it('derives static hover topology links, theme colors across all 4 themes, and local preference persistence', () => {
    const bundles: WidgetBundle[] = [
      makeWidgetBundle({
        id: 'com.pulsehub.radar',
        topics: ['system.pulse', 'ci.build'],
        sourceTopics: ['system.pulse'],
        layout: makeLayout('default', 'com.pulsehub.radar', 60, 80),
      }),
      makeWidgetBundle({
        id: 'com.pulsehub.clock',
        topics: ['focus.timer', 'system.pulse'],
        layout: makeLayout('default', 'com.pulsehub.clock', 420, 80),
      }),
      makeWidgetBundle({
        id: 'com.pulsehub.git',
        topics: ['dev.git'],
        layout: makeLayout('default', 'com.pulsehub.git', 60, 360),
      }),
    ];

    registerWorkspaceCardKinds();
    const nodes = collectVisibleCardNodes(
      resolveCardDescriptors(bundles, { canvasId: 'default' }),
    );
    const hoverEdges = deriveStaticHoverEdges('com.pulsehub.radar', nodes);
    expect(
      hoverEdges.some(
        (e) =>
          e.kind === 'widget-to-widget' &&
          e.sourceWidgetId === 'com.pulsehub.radar' &&
          e.targetWidgetId === 'com.pulsehub.clock' &&
          e.topic === 'system.pulse',
      ),
    ).toBe(true);
    expect(
      hoverEdges.some((e) => e.kind === 'hub-to-widget' && e.targetWidgetId === 'com.pulsehub.radar'),
    ).toBe(true);
    expect(hoverEdges.some((e) => e.targetWidgetId === 'com.pulsehub.git')).toBe(false);

    for (const theme of Object.values(THEMES)) {
      expect(resolvePulseColor('system.pulse', theme)).toBe(theme.colors.accent);
      expect(resolvePulseColor('ci.build', theme)).toBe(theme.colors.success);
      expect(resolvePulseColor('alerts.webhook', theme)).toBe(theme.colors.warning);
    }

    const store = new Map<string, string>();
    (globalThis as { window?: unknown }).window = {
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => {
          store.set(k, v);
        },
      },
    };
    expect(loadPulseTopologyEnabled()).toBe(true);
    savePulseTopologyEnabled(false);
    expect(store.get(PULSE_TOPOLOGY_PREF_KEY)).toBe('false');
    expect(loadPulseTopologyEnabled()).toBe(false);
    savePulseTopologyEnabled(true);
    expect(loadPulseTopologyEnabled()).toBe(true);
  });

  it('exposes Settings & BottomDock toggles, renders pulse canvas behind cards, and honors prefers-reduced-motion in CSS', () => {
    const settingsHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'zh-CN' },
        React.createElement(SettingsModal, {
          open: true,
          tab: 'appearance',
          runtime: null,
          activeTheme: THEMES.obsidian,
          desktopSettings: DEFAULT_DESKTOP_SETTINGS,
          hotkeyRegistered: false,
          hotkeyError: null,
          canvases: [{ id: 'default', name: '默认画布', sortOrder: 0 }],
          agents: [],
          agentPref: { selectedId: '', customCommand: '', customArgs: '' },
          installedWidgetIds: new Set<string>(),
          galleryBusyId: null,
          pulseTopologyEnabled: true,
          onSelectTab: vi.fn(),
          onSelectTheme: vi.fn(),
          onTogglePulseTopology: vi.fn(),
          onUpdateDesktopSettings: vi.fn().mockResolvedValue(true),
          onSwitchCanvas: vi.fn(),
          onCreateCanvas: vi.fn(),
          onDeleteCanvas: vi.fn(),
          onToggleWindowVisibility: vi.fn(),
          onChangeAgentPref: vi.fn(),
          onDisconnectAgent: vi.fn(),
          onInstallBuiltinWidget: vi.fn().mockResolvedValue(undefined),
          onInstallAllBuiltinWidgets: vi.fn().mockResolvedValue(undefined),
          onRemoveBuiltinWidget: vi.fn().mockResolvedValue(undefined),
          onWidgetInstalled: vi.fn(),
          onSimulatePush: vi.fn(),
          onNotify: vi.fn(),
          onClose: vi.fn(),
        }),
      ),
    );
    expect(settingsHtml).toContain('实时脉冲连线');
    expect(settingsHtml).toContain('aria-label="实时脉冲连线"');

    const dockHtml = renderToStaticMarkup(
      React.createElement(BottomDock, {
        viewport: { offsetX: 0, offsetY: 0, scale: 1 },
        marqueeMode: false,
        selectedCount: 0,
        canvases: [{ id: 'default', name: '默认画布', sortOrder: 0 }],
        activeCanvasId: 'default',
        bundles: [],
        galleryBusyId: null,
        pulseTopologyEnabled: true,
        onViewportChange: vi.fn(),
        onToggleMarqueeMode: vi.fn(),
        onResetViewport: vi.fn(),
        onAutoLayout: vi.fn(),
        onTogglePulseTopology: vi.fn(),
        onSelectCanvas: vi.fn(),
        onCreateCanvas: vi.fn(),
        onRenameCanvas: vi.fn(),
        onDeleteCanvas: vi.fn(),
        onAddWidgetToCanvas: vi.fn(),
        onRemoveWidgetFromCanvas: vi.fn(),
        onInstallBuiltinWidget: vi.fn().mockResolvedValue(undefined),
        onInstallAllBuiltinWidgets: vi.fn().mockResolvedValue(undefined),
      }),
    );
    expect(dockHtml).toContain('data-pulse-topology-toggle="true"');
    expect(dockHtml).toContain('aria-pressed="true"');

    const css = [
      fs.readFileSync(path.join(process.cwd(), 'src/features/canvas/components/canvas.css'), 'utf8'),
      fs.readFileSync(path.join(process.cwd(), 'src/features/widgets/frame/widget-frame.css'), 'utf8'),
    ].join('\n');
    const pulseCanvasBlock = css.match(/\.global-pulse-canvas\s*\{[^}]*\}/)?.[0] ?? '';
    const stageBlock = css.match(/\.hybrid-canvas-stage\s*\{[^}]*\}/)?.[0] ?? '';
    const pulseZ = Number(pulseCanvasBlock.match(/z-index:\s*(\d+)/)?.[1] ?? -1);
    const stageZ = Number(stageBlock.match(/z-index:\s*(\d+)/)?.[1] ?? -1);
    expect(pulseCanvasBlock).toMatch(/pointer-events:\s*none/);
    expect(pulseZ).toBeGreaterThanOrEqual(0);
    expect(stageZ).toBeGreaterThan(pulseZ);
    expect(css).toMatch(/@media\s*\(prefers-reduced-motion:\s*reduce\)[\s\S]*widget-frame-pulse/);
    // Normal motion must not define .widget-frame::after shimmer or whole-border CSS box-shadow flash
    const [normalMotionCss] = css.split(/@media\s*\(prefers-reduced-motion:\s*reduce\)/);
    expect(normalMotionCss).not.toContain('widget-frame-pulse-arrival');
    expect(normalMotionCss).not.toContain('.widget-frame::after');
  });

  it('derives pulse edges for hub.notification.routed targeting visible ACP session cards cleanly', () => {
    registerWorkspaceCardKinds();
    const visibleAcp = collectVisibleCardNodes(
      resolveCardDescriptors(
        [
          {
            sessionId: 'sess-visible',
            canvasId: 'default',
            title: 'Active Agent',
            engine: 'claude',
            cwd: '/tmp/a',
            x: 400,
            y: 120,
            w: 440,
            h: 360,
            visible: true,
            zIndex: 1,
            status: 'idle',
            createdAt: 1,
            updatedAt: 1,
          },
          {
            sessionId: 'sess-hidden',
            canvasId: 'default',
            title: 'Archived Agent',
            engine: 'claude',
            cwd: '/tmp/b',
            x: 600,
            y: 120,
            w: 440,
            h: 360,
            visible: false,
            zIndex: 2,
            status: 'idle',
            createdAt: 1,
            updatedAt: 1,
          },
          {
            sessionId: 'sess-other-canvas',
            canvasId: 'work',
            title: 'Work Agent',
            engine: 'codex',
            cwd: '/tmp/c',
            x: 200,
            y: 120,
            w: 440,
            h: 360,
            visible: true,
            zIndex: 3,
            status: 'idle',
            createdAt: 1,
            updatedAt: 1,
          },
        ],
        { canvasId: 'default' },
      ),
    );
    expect(visibleAcp.map((n) => n.widgetId)).toEqual(['sess-visible']);

    const widgetNode = {
      widgetId: 'com.example.radar',
      topics: ['system.pulse'],
      sourceTopics: [],
      box: { x: 40, y: 80, width: 320, height: 220 },
    };
    const nodes = [widgetNode, ...visibleAcp];

    // 1. Visible sourceWidgetId -> widget-to-widget edge toward target ACP card
    const w2acp = derivePulseEdges(
      {
        topic: 'hub.notification.routed',
        payload: {
          sourceWidgetId: 'com.example.radar',
          targetSessionId: 'sess-visible',
        },
        ts: 1000,
        source: 'rule:r1',
      },
      nodes,
    );
    expect(w2acp).toHaveLength(1);
    expect(w2acp[0].kind).toBe('widget-to-widget');
    expect(w2acp[0].sourceWidgetId).toBe('com.example.radar');
    expect(w2acp[0].targetWidgetId).toBe('sess-visible');

    // 2. Missing/off-canvas sourceWidgetId -> hub-to-widget edge toward target ACP card
    const hub2acp = derivePulseEdges(
      {
        topic: 'hub.notification.routed',
        payload: {
          sourceWidgetId: 'com.example.off-canvas',
          targetSessionId: 'sess-visible',
        },
        ts: 1001,
        source: 'rule:r1',
      },
      nodes,
    );
    expect(hub2acp).toHaveLength(1);
    expect(hub2acp[0].kind).toBe('hub-to-widget');
    expect(hub2acp[0].sourceWidgetId).toBeNull();
    expect(hub2acp[0].targetWidgetId).toBe('sess-visible');

    // 3. Hidden/other-canvas ACP card -> returns zero edges cleanly
    expect(
      derivePulseEdges(
        {
          topic: 'hub.notification.routed',
          payload: { targetSessionId: 'sess-hidden' },
          ts: 1002,
          source: 'rule:r1',
        },
        nodes,
      ),
    ).toEqual([]);

    // 4. Static hover guides ignore ACP nodes without topics
    expect(deriveStaticHoverEdges('sess-visible', nodes)).toEqual([]);
  });
});
