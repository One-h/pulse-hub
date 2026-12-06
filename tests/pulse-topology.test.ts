import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  collectVisibleWidgetNodes,
  computeBoxEdgeAnchor,
  computePulseBezierGeometry,
  derivePulseEdges,
  deriveStaticHoverEdges,
  enqueueBoundedPulses,
  evaluateCubicBezier,
  extractSourceWidgetId,
  loadPulseTopologyEnabled,
  MAX_CONCURRENT_PULSES,
  projectRenderedBoxToScreen,
  PULSE_COALESCE_WINDOW_MS,
  PULSE_DURATION_MS,
  PULSE_TOPOLOGY_PREF_KEY,
  PulseBurstCoalescer,
  resolvePulseColor,
  savePulseTopologyEnabled,
  type ActivePulseAnimation,
} from '../src/canvas-runtime/pulseTopology';
import { BottomDock } from '../src/components/BottomDock';
import { SettingsModal } from '../src/components/SettingsModal';
import type { BusEvent, CanvasLayoutItem, WidgetBundleDto } from '../src/generated/protocol';
import { DEFAULT_DESKTOP_SETTINGS } from '../src/theme/desktopConfig';
import { THEMES } from '../src/theme/tokens';

function makeWidgetBundle(options: {
  id: string;
  topics: string[];
  sourceTopics?: string[];
  withActions?: boolean;
  layout: CanvasLayoutItem | null;
}): WidgetBundleDto {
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
    const bundles: WidgetBundleDto[] = [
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

    const visibleNodes = collectVisibleWidgetNodes(bundles, 'default');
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
      'mcp:widget.verify',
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
        { topic: 'hub.layout.updated', payload: {}, ts: 1002, source: 'mcp:canvas.layout' },
        visibleNodes,
        knownIds,
      ),
    ).toEqual([]);
  });

  it('filters out hidden, unplaced, and other-canvas widgets and falls back to Hub when source widget is off-canvas', () => {
    const bundles: WidgetBundleDto[] = [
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

    const visibleOnDefault = collectVisibleWidgetNodes(bundles, 'default');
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
    const bundles: WidgetBundleDto[] = [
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
    const visible = collectVisibleWidgetNodes(bundles, 'default');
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
    const nodes = collectVisibleWidgetNodes([sourceBundle, targetBundle], 'default', overrides);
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
    const bundles: WidgetBundleDto[] = [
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

    const nodes = collectVisibleWidgetNodes(bundles, 'default');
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
    );
    expect(settingsHtml).toContain('Event Bus 脉冲连线');
    expect(settingsHtml).toContain('aria-label="Event Bus 脉冲连线"');

    const dockHtml = renderToStaticMarkup(
      React.createElement(BottomDock, {
        viewport: { offsetX: 0, offsetY: 0, scale: 1 },
        effectiveMode: 'select',
        selectedCount: 0,
        canvases: [{ id: 'default', name: '默认画布', sortOrder: 0 }],
        activeCanvasId: 'default',
        bundles: [],
        galleryBusyId: null,
        pulseTopologyEnabled: true,
        onViewportChange: vi.fn(),
        onChangeToolMode: vi.fn(),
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
      fs.readFileSync(path.join(process.cwd(), 'src/styles/canvas.css'), 'utf8'),
      fs.readFileSync(path.join(process.cwd(), 'src/styles/widget-frame.css'), 'utf8'),
    ].join('\n');
    const pulseCanvasBlock = css.match(/\.global-pulse-canvas\s*\{[^}]*\}/)?.[0] ?? '';
    const stageBlock = css.match(/\.hybrid-canvas-stage\s*\{[^}]*\}/)?.[0] ?? '';
    const pulseZ = Number(pulseCanvasBlock.match(/z-index:\s*(\d+)/)?.[1] ?? -1);
    const stageZ = Number(stageBlock.match(/z-index:\s*(\d+)/)?.[1] ?? -1);
    expect(pulseCanvasBlock).toMatch(/pointer-events:\s*none/);
    expect(pulseZ).toBeGreaterThanOrEqual(0);
    expect(stageZ).toBeGreaterThan(pulseZ);
    expect(css).toMatch(/@media\s*\(prefers-reduced-motion:\s*reduce\)[\s\S]*widget-frame-pulse/);
  });
});

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

function findChromeExecutable(): string | null {
  const candidates: string[] = [];
  if (process.platform === 'darwin') {
    candidates.push(
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    );
    const pwCache = path.join(os.homedir(), 'Library/Caches/ms-playwright');
    if (fs.existsSync(pwCache)) {
      for (const dir of fs.readdirSync(pwCache).filter((d) => d.startsWith('chromium-')).sort().reverse()) {
        candidates.push(
          path.join(pwCache, dir, 'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'),
          path.join(pwCache, dir, 'chrome-mac/Chromium.app/Contents/MacOS/Chromium'),
        );
      }
    }
  } else if (process.platform === 'linux') {
    candidates.push('/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser');
  }
  return candidates.find((p) => fs.existsSync(p)) ?? null;
}

class MiniCdpClient {
  private ws: WebSocket | null = null;
  private nextId = 1;
  private pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  private listeners = new Map<string, Array<(p: unknown) => void>>();

  constructor(private readonly wsUrl: string) {}

  connect(): Promise<void> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(this.wsUrl);
      this.ws = ws;
      ws.addEventListener('open', () => resolve());
      ws.addEventListener('error', (err) => reject(new Error(String(err))));
      ws.addEventListener('message', (ev) => {
        const msg = JSON.parse(String(ev.data)) as {
          id?: number;
          method?: string;
          params?: unknown;
          result?: unknown;
          error?: { message?: string };
        };
        if (msg.id && this.pending.has(msg.id)) {
          const entry = this.pending.get(msg.id)!;
          this.pending.delete(msg.id);
          if (msg.error) entry.reject(new Error(msg.error.message ?? 'CDP error'));
          else entry.resolve(msg.result);
        } else if (msg.method) {
          for (const fn of this.listeners.get(msg.method) ?? []) fn(msg.params);
        }
      });
    });
  }

  on(method: string, fn: (p: unknown) => void): void {
    const arr = this.listeners.get(method) ?? [];
    arr.push(fn);
    this.listeners.set(method, arr);
  }

  send(method: string, params: Record<string, unknown> = {}): Promise<unknown> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP timeout: ${method}`));
      }, 15000);
      this.pending.set(id, {
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      this.ws?.send(JSON.stringify({ id, method, params }));
    });
  }

  close(): void {
    this.ws?.close();
  }
}

async function waitForJson<T>(url: string, timeoutMs = 15000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return (await res.json()) as T;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 120));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

async function evalInPage<T>(cdp: MiniCdpClient, expression: string): Promise<T> {
  const res = (await cdp.send('Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true,
  })) as { result?: { value?: T }; exceptionDetails?: { text?: string; exception?: { description?: string } } };
  if (res.exceptionDetails) {
    throw new Error(
      res.exceptionDetails.exception?.description || res.exceptionDetails.text || 'Eval failed',
    );
  }
  return res.result?.value as T;
}

describe('L2: Real Browser Event Bus Pulse Topology Layer & Toggle Verification', () => {
  const chromeBin = findChromeExecutable();
  const maybeIt = chromeBin ? it : it.skip;

  maybeIt(
    'renders live Bezier pulses behind cards on global-pulse-canvas, returns to 0 non-transparent pixels when idle, and honors toggle',
    async () => {
      const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pulse-hub-l2-topology-'));
      const port = await getFreePort();
      const viteServer = await createServer({
        root: process.cwd(),
        logLevel: 'silent',
        cacheDir: path.join(userDataDir, 'vite-cache'),
        server: { host: '127.0.0.1', port, strictPort: true },
        optimizeDeps: { force: true },
      });

      const cdpPort = await getFreePort();
      let chromeProc: ChildProcess | null = null;
      let cdp: MiniCdpClient | null = null;

      try {
        await viteServer.listen();
        chromeProc = spawn(
          chromeBin!,
          [
            '--headless=new',
            '--disable-gpu',
            '--no-sandbox',
            '--disable-dev-shm-usage',
            `--remote-debugging-port=${cdpPort}`,
            `--user-data-dir=${userDataDir}`,
            '--window-size=1280,800',
            'about:blank',
          ],
          { stdio: 'ignore' },
        );

        await waitForJson<unknown[]>(`http://127.0.0.1:${cdpPort}/json/list`, 25000);
        const targets = await fetch(`http://127.0.0.1:${cdpPort}/json/list`).then(
          (r) => r.json() as Promise<Array<{ type: string; webSocketDebuggerUrl?: string }>>,
        );
        const page = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
        if (!page?.webSocketDebuggerUrl) throw new Error('Missing CDP page target');

        cdp = new MiniCdpClient(page.webSocketDebuggerUrl);
        await cdp.connect();
        await cdp.send('Page.enable');
        await cdp.send('Runtime.enable');

        const errors: string[] = [];
        cdp.on('Runtime.exceptionThrown', (params) => {
          const p = params as { exceptionDetails?: { text?: string; exception?: { description?: string } } };
          errors.push(p.exceptionDetails?.exception?.description || p.exceptionDetails?.text || 'exception');
        });
        cdp.on('Runtime.consoleAPICalled', (params) => {
          const p = params as { type?: string; args?: Array<{ value?: unknown; description?: string }> };
          if (p.type === 'error') {
            errors.push((p.args ?? []).map((a) => String(a.value ?? a.description ?? '')).join(' '));
          }
        });

        const loadDone = new Promise<void>((resolve) => cdp!.on('Page.loadEventFired', () => resolve()));
        await cdp.send('Page.navigate', { url: `http://127.0.0.1:${port}/` });
        await Promise.race([loadDone, new Promise((r) => setTimeout(r, 10000))]);

        const idleSnap = await evalInPage<{
          pulseZ: number;
          stageZ: number;
          togglePressed: string | null;
          nonZeroPixels: number;
        }>(
          cdp,
          `(async () => {
            const waitFor = async (fn, ms = 6000) => {
              const end = Date.now() + ms;
              while (Date.now() < end) {
                const v = fn();
                if (v) return v;
                await new Promise((r) => setTimeout(r, 40));
              }
              throw new Error('Timed out waiting for HybridCanvas');
            };
            const pulseCanvas = await waitFor(() => document.querySelector('canvas.global-pulse-canvas'));
            const stage = await waitFor(() => document.querySelector('.hybrid-canvas-stage'));
            const toggle = await waitFor(() => document.querySelector('[data-pulse-topology-toggle="true"]'));
            await new Promise((r) => setTimeout(r, 250));
            const ctx = pulseCanvas.getContext('2d');
            const img = ctx && pulseCanvas.width > 0 ? ctx.getImageData(0, 0, pulseCanvas.width, pulseCanvas.height).data : [];
            let nonZeroPixels = 0;
            for (let i = 3; i < img.length; i += 4) {
              if (img[i] > 0) nonZeroPixels++;
            }
            return {
              pulseZ: Number(getComputedStyle(pulseCanvas).zIndex),
              stageZ: Number(getComputedStyle(stage).zIndex),
              togglePressed: toggle.getAttribute('aria-pressed'),
              nonZeroPixels,
            };
          })()`,
        );

        expect(idleSnap.stageZ).toBeGreaterThan(idleSnap.pulseZ);
        expect(idleSnap.togglePressed).toBe('true');
        expect(idleSnap.nonZeroPixels).toBe(0);

        // Trigger real live push via Settings -> Debug -> 发送测试 Push 数据, close Settings immediately, and inspect mid-flight canvas pixels
        const midFlightPixels = await evalInPage<number>(
          cdp,
          `(async () => {
            const settingsBtn = document.querySelector('button[title="设置 (⌘,)"]');
            settingsBtn.click();
            await new Promise((r) => setTimeout(r, 60));
            const debugTab = Array.from(document.querySelectorAll('[role="tab"]')).find((el) =>
              el.textContent?.includes('本地服务'),
            );
            debugTab.click();
            await new Promise((r) => setTimeout(r, 40));
            const pushBtn = Array.from(document.querySelectorAll('button')).find((el) =>
              el.textContent?.includes('发送测试 Push 数据'),
            );
            pushBtn.click();
            document.querySelector('button[aria-label="关闭设置"]')?.click();
            await new Promise((r) => setTimeout(r, 180));
            const pulseCanvas = document.querySelector('canvas.global-pulse-canvas');
            const ctx = pulseCanvas.getContext('2d');
            const data = ctx.getImageData(0, 0, pulseCanvas.width, pulseCanvas.height).data;
            let count = 0;
            for (let i = 3; i < data.length; i += 4) {
              if (data[i] > 0) count++;
            }
            return count;
          })()`,
        );
        expect(midFlightPixels).toBeGreaterThan(20);

        // Wait until pulse settles -> canvas clears back to 0 non-transparent pixels (0 FPS idle)
        const settledPixels = await evalInPage<number>(
          cdp,
          `(async () => {
            await new Promise((r) => setTimeout(r, 750));
            const pulseCanvas = document.querySelector('canvas.global-pulse-canvas');
            const ctx = pulseCanvas.getContext('2d');
            const data = ctx.getImageData(0, 0, pulseCanvas.width, pulseCanvas.height).data;
            let count = 0;
            for (let i = 3; i < data.length; i += 4) {
              if (data[i] > 0) count++;
            }
            return count;
          })()`,
        );
        expect(settledPixels).toBe(0);

        // Toggle pulse topology OFF via BottomDock and verify persistence + zero drawn pixels on push
        const disabledSnap = await evalInPage<{ stored: string | null; pressed: string | null; pixels: number }>(
          cdp,
          `(async () => {
            const toggle = document.querySelector('[data-pulse-topology-toggle="true"]');
            toggle.click();
            await new Promise((r) => setTimeout(r, 40));
            document.querySelector('button[title="设置 (⌘,)"]').click();
            await new Promise((r) => setTimeout(r, 40));
            Array.from(document.querySelectorAll('[role="tab"]')).find((el) => el.textContent?.includes('本地服务')).click();
            await new Promise((r) => setTimeout(r, 40));
            Array.from(document.querySelectorAll('button')).find((el) => el.textContent?.includes('发送测试 Push 数据')).click();
            document.querySelector('button[aria-label="关闭设置"]')?.click();
            await new Promise((r) => setTimeout(r, 180));
            const pulseCanvas = document.querySelector('canvas.global-pulse-canvas');
            const ctx = pulseCanvas.getContext('2d');
            const data = ctx.getImageData(0, 0, pulseCanvas.width, pulseCanvas.height).data;
            let pixels = 0;
            for (let i = 3; i < data.length; i += 4) {
              if (data[i] > 0) pixels++;
            }
            return {
              stored: localStorage.getItem(${JSON.stringify(PULSE_TOPOLOGY_PREF_KEY)}),
              pressed: toggle.getAttribute('aria-pressed'),
              pixels,
            };
          })()`,
        );

        expect(disabledSnap.stored).toBe('false');
        expect(disabledSnap.pressed).toBe('false');
        expect(disabledSnap.pixels).toBe(0);
        expect(errors).toEqual([]);
      } finally {
        cdp?.close();
        if (chromeProc && chromeProc.exitCode === null) {
          await new Promise<void>((resolve) => {
            const timer = setTimeout(resolve, 400);
            chromeProc!.once('exit', () => {
              clearTimeout(timer);
              resolve();
            });
            chromeProc!.kill('SIGTERM');
          });
        }
        await viteServer.close();
        await new Promise((r) => setTimeout(r, 200));
        try {
          fs.rmSync(userDataDir, { recursive: true, force: true });
        } catch {
          // Chrome may still be releasing lock files; OS tmpdir will reclaim
        }
      }
    },
    30000,
  );
});
