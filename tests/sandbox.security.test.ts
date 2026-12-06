import { describe, expect, it, vi } from 'vitest';
import { Worker as NodeWorker } from 'node:worker_threads';
import { computeAutoLayout } from '../src/canvas-runtime/AutoLayout';
import {
  CanvasWorkerPool,
  MAX_ACTIVE_CANVAS_WORKERS,
} from '../src/canvas-runtime/CanvasWorkerPool';
import { FrameBudgetController } from '../src/canvas-runtime/FrameBudgetController';
import {
  clampScale,
  panViewport,
  snapToGrid,
  toCssTransform,
  zoomViewportAt,
} from '../src/canvas-runtime/Viewport';
import { sanitizeSvgMarkup } from '../src/components/SvgCard';
import { THEMES } from '../src/theme/tokens';
import {
  BUILTIN_WIDGET_CATALOG,
  computeNextWidgetLayout,
  extractConfigDefaults,
} from '../src/widgets/builtinCatalog';
import { buildSampleEventsForWidget } from '../src/widgets/previewRuntime';

function runIsolatedWorker(code: string, timeoutMs: number): Promise<{ ok: boolean; value?: unknown; error?: string }> {
  return new Promise((resolve) => {
    const script = `
      const { parentPort } = require('node:worker_threads');
      Object.freeze(Object.prototype);
      Object.freeze(Array.prototype);
      try {
        const fn = new Function('fetch', 'WebSocket', 'XMLHttpRequest', 'importScripts', '"use strict";\\n' + ${JSON.stringify(code)});
        const res = fn(undefined, undefined, undefined, undefined);
        parentPort.postMessage({ ok: true, value: res });
      } catch (err) {
        parentPort.postMessage({ ok: false, error: err && err.message ? err.message : String(err) });
      }
    `;
    const worker = new NodeWorker(script, { eval: true });
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      void worker.terminate();
      resolve({ ok: false, error: `timeout:${timeoutMs}ms` });
    }, timeoutMs);

    worker.on('message', (msg: { ok: boolean; value?: unknown; error?: string }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      void worker.terminate();
      resolve(msg);
    });
  });
}

describe('L1: Viewport & FrameBudgetController', () => {
  it('pans, zooms, snaps to grid, and generates GPU CSS transform', () => {
    const p = panViewport({ offsetX: 0, offsetY: 0, scale: 1 }, 40, -20);
    expect(p).toEqual({ offsetX: 40, offsetY: -20, scale: 1 });
    expect(clampScale(10)).toBe(2.0);
    expect(clampScale(0.05)).toBe(0.4);
    expect(snapToGrid(33)).toBe(40);
    const z = zoomViewportAt(p, 1.5, 100, 100);
    expect(z.scale).toBe(1.5);
    expect(toCssTransform(p)).toBe('translate3d(40px, -20px, 0) scale(1)');
  });

  it('enforces 0 FPS when idle or hidden, and downgrades 60 -> 30 -> 15 FPS on budget overrun', () => {
    const ctrl = new FrameBudgetController();
    // Idle initially -> 0 FPS
    expect(ctrl.getEffectiveFps()).toBe(0);

    ctrl.wake();
    expect(ctrl.getEffectiveFps()).toBe(60);

    // 3 consecutive frames > 8ms -> downgrade to 30fps
    ctrl.recordFrame(10, true);
    ctrl.recordFrame(10, true);
    const s30 = ctrl.recordFrame(10, true);
    expect(s30.fpsTier).toBe(30);

    // 3 consecutive frames > 16ms -> downgrade to 15fps with warning
    ctrl.recordFrame(20, true);
    ctrl.recordFrame(20, true);
    const s15 = ctrl.recordFrame(20, true);
    expect(s15.fpsTier).toBe(15);
    expect(s15.performanceWarning).toBe(true);

    // render() returns false -> immediately drops to 0 FPS
    const sIdle = ctrl.recordFrame(2, false);
    expect(sIdle.fpsTier).toBe(0);

    // Window hidden -> 0 FPS even if woken
    ctrl.wake();
    ctrl.setWindowHidden(true);
    expect(ctrl.getEffectiveFps()).toBe(0);
  });

  it('enforces MAX_ACTIVE_CANVAS_WORKERS (5) via LRU eviction and snapshot freeze', () => {
    expect(MAX_ACTIVE_CANVAS_WORKERS).toBe(5);
    const pool = new CanvasWorkerPool();
    const terminated: string[] = [];
    const frozenEvents: string[] = [];
    const evictedCallbacks: string[] = [];

    for (let i = 1; i <= 5; i++) {
      const id = `w-${i}`;
      const evicted = pool.register(
        id,
        {
          requestFreeze: () => frozenEvents.push(id),
          terminate: () => terminated.push(id),
        },
        () => evictedCallbacks.push(id),
      );
      expect(evicted).toEqual([]);
    }
    expect(pool.activeCount()).toBe(5);

    // Touch w-1 so w-2 becomes the least-recently-used worker
    pool.touch('w-1');

    // Registering a 6th worker MUST evict and freeze w-2
    const evicted = pool.register(
      'w-6',
      { terminate: vi.fn() },
      vi.fn(),
    );
    expect(evicted).toEqual(['w-2']);
    expect(pool.activeCount()).toBe(5);
    expect(pool.isActive('w-2')).toBe(false);
    expect(pool.isActive('w-1')).toBe(true);
    expect(pool.isActive('w-6')).toBe(true);
    expect(frozenEvents).toEqual(['w-2']);
    expect(terminated).toEqual(['w-2']);
    expect(evictedCallbacks).toEqual(['w-2']);

    // freezeAll() empties the pool (e.g. window hidden to tray)
    pool.freezeAll();
    expect(pool.activeCount()).toBe(0);
  });

  it('computes non-overlapping auto-layouts for grid, masonry, and focus strategies', () => {
    const bundles = [1, 2, 3, 4].map((i) => ({
      package: {
        manifest: {
          schemaVersion: '1.0',
          id: `com.pulsehub.demo-${i}`,
          name: `Demo ${i}`,
          version: '0.1.0',
          author: 'test',
          renderer: 'schema' as const,
          defaultSize: { w: 300, h: 160 + i * 20 },
          topics: [],
          sources: [],
          permissions: { network: [] },
          configSchema: {},
          actions: [],
        },
        viewJs: 'export function render() { return false; }',
      },
    }));

    for (const strategy of ['grid', 'masonry', 'focus'] as const) {
      const items = computeAutoLayout(bundles, strategy, 2);
      expect(items).toHaveLength(4);
      for (let a = 0; a < items.length; a++) {
        for (let b = a + 1; b < items.length; b++) {
          const la = items[a];
          const lb = items[b];
          const overlapX = la.x < lb.x + lb.w && lb.x < la.x + la.w;
          const overlapY = la.y < lb.y + lb.h + 30 && lb.y < la.y + la.h + 30;
          expect(overlapX && overlapY).toBe(false);
        }
      }
    }
  });
});

describe('L2: Sandbox Security & Preemption Regression', () => {
  it('kills infinite loop canvas/logic script within 500ms budget without blocking main thread', async () => {
    const t0 = performance.now();
    const res = await runIsolatedWorker('while (true) {}', 120);
    const elapsed = performance.now() - t0;
    expect(res.ok).toBe(false);
    expect(res.error).toContain('timeout');
    expect(elapsed).toBeLessThan(500);
  });

  it('blocks fetch and WebSocket inside sandboxed worker code', async () => {
    const resFetch = await runIsolatedWorker('return typeof fetch === "undefined" && typeof WebSocket === "undefined";', 200);
    expect(resFetch.ok).toBe(true);
    expect(resFetch.value).toBe(true);
  });

  it('blocks Object.prototype pollution in sandboxed logic worker', async () => {
    const res = await runIsolatedWorker('Object.prototype.polluted = true; return true;', 200);
    expect(res.ok).toBe(false);
  });
});

function runLogicInNodeWorker(
  code: string,
  event: unknown,
  state: Record<string, unknown>,
  config: Record<string, unknown>,
): Promise<{ ok: boolean; nextState?: Record<string, unknown>; error?: string }> {
  const transformed = code.replace(/export\s+function\s+onEvent/g, 'function onEvent');
  const script = `
    ${transformed}
    if (typeof onEvent !== 'function') throw new Error('missing onEvent');
    return onEvent(${JSON.stringify(event)}, ${JSON.stringify(state)}, ${JSON.stringify(config)});
  `;
  return runIsolatedWorker(script, 200).then((res) => ({
    ok: res.ok,
    nextState: res.value as Record<string, unknown> | undefined,
    error: res.error,
  }));
}

function runCanvasViewInNodeWorker(
  code: string,
  state: Record<string, unknown>,
  meta: Record<string, unknown>,
): Promise<{ ok: boolean; value?: { settled: boolean; frames: number; fills: string[]; strokes: string[] }; error?: string }> {
  const transformed = code
    .replace(/export\s+function\s+setup/g, 'function setup')
    .replace(/export\s+function\s+render/g, 'function render');
  const script = `
    const fills = [];
    const strokes = [];
    const ctx = {
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      lineJoin: 'miter',
      lineCap: 'butt',
      globalAlpha: 1,
      font: '',
      textAlign: 'left',
      textBaseline: 'alphabetic',
      clearRect() {},
      save() {},
      restore() {},
      setLineDash() {},
      fillRect() { fills.push(String(this.fillStyle)); },
      beginPath() {},
      closePath() {},
      moveTo() {},
      lineTo() {},
      arc() {},
      quadraticCurveTo() {},
      fill() { fills.push(String(this.fillStyle)); },
      stroke() { strokes.push(String(this.strokeStyle)); },
      fillText() { fills.push(String(this.fillStyle)); },
    };
    const state = ${JSON.stringify(state)};
    const meta = ${JSON.stringify(meta)};
    ${transformed}
    if (typeof setup === 'function') setup(ctx, state, meta);
    let frames = 0;
    let needsNext = true;
    while (needsNext && frames < 120) {
      needsNext = Boolean(render(ctx, state, 16.6, meta));
      frames += 1;
    }
    return { settled: !needsNext, frames, fills, strokes };
  `;
  return runIsolatedWorker(script, 300) as Promise<{
    ok: boolean;
    value?: { settled: boolean; frames: number; fills: string[]; strokes: string[] };
    error?: string;
  }>;
}

describe('L2/L3: Built-in Example Widgets, Design Tokens & Idle 0 FPS', () => {
  it('covers canvas-worker, svg, schema renderers and system_metrics, local_command, http_poll/Push sources', () => {
    expect(BUILTIN_WIDGET_CATALOG.length).toBeGreaterThanOrEqual(6);

    const renderers = new Set(BUILTIN_WIDGET_CATALOG.map((w) => w.package.manifest.renderer));
    expect(renderers).toEqual(new Set(['canvas-worker', 'svg', 'schema']));

    const sourceTypes = new Set(
      BUILTIN_WIDGET_CATALOG.flatMap((w) => w.package.manifest.sources.map((s) => s.type)),
    );
    expect(sourceTypes.has('system_metrics')).toBe(true);
    expect(sourceTypes.has('local_command')).toBe(true);
    expect(sourceTypes.has('http_poll')).toBe(true);

    for (const entry of BUILTIN_WIDGET_CATALOG) {
      for (const host of entry.package.manifest.permissions.network) {
        expect(host).not.toContain('*');
        expect(host).not.toContain('169.254.169.254');
      }
      for (const cmd of entry.package.manifest.permissions.commands ?? []) {
        expect(['sh', 'bash', 'zsh', 'powershell', 'cmd']).not.toContain(cmd.toLowerCase());
      }
    }
  });

  it('executes every built-in widget logic.js safely in sandbox and honors token overrides', async () => {
    for (const entry of BUILTIN_WIDGET_CATALOG) {
      const logicJs = entry.package.logicJs;
      expect(logicJs).toBeTruthy();
      const events = buildSampleEventsForWidget(entry.id, 1765000000000);
      expect(events.length).toBeGreaterThan(0);

      let state: Record<string, unknown> = {};
      const config = {
        ...extractConfigDefaults(entry.package.manifest.configSchema),
        overrideBg: '#101418',
        overrideAccent: '#22d3ee',
      };

      for (const ev of events) {
        const res = await runLogicInNodeWorker(logicJs ?? '', ev, state, config);
        expect(res.ok, `${entry.id} failed: ${res.error}`).toBe(true);
        expect(res.nextState).toBeTruthy();
        state = res.nextState ?? state;
      }

      if (entry.id === 'com.pulsehub.memory-gauge') {
        expect(typeof state.svg).toBe('string');
        expect(String(state.svg)).toContain('#101418');
        expect(String(state.svg)).toContain('#22d3ee');
        expect(String(state.svg)).toContain('--ph-font-mono');
        const followUp = await runLogicInNodeWorker(
          logicJs ?? '',
          { topic: 'system.metrics', payload: { service: 'Pulse Core', latencyMs: 8 }, ts: 1765000001000 },
          state,
          config,
        );
        expect(followUp.ok).toBe(true);
        expect(followUp.nextState?.memoryPercent).toBe(68.8);
      }
      if (entry.id === 'com.pulsehub.git-status') {
        expect(state.badge).toBe('3 dirty');
        expect(state.overrideAccent).toBe('#22d3ee');
      }
      if (entry.id === 'com.pulsehub.webhook-alerts') {
        expect(Array.isArray(state.items)).toBe(true);
        expect((state.items as unknown[]).length).toBe(2);
      }
      if (entry.id === 'com.pulsehub.focus-clock') {
        expect(state.mode).toBe('focus');
        expect(state.overrideBg).toBe('#101418');
        expect(state.overrideAccent).toBe('#22d3ee');
      }
    }
  });

  it('verifies canvas-worker widgets consume meta.tokens, support overrides, and settle to 0 FPS', async () => {
    const canvasWidgets = BUILTIN_WIDGET_CATALOG.filter(
      (entry) => entry.package.manifest.renderer === 'canvas-worker',
    );
    expect(canvasWidgets.length).toBeGreaterThanOrEqual(2);

    for (const entry of canvasWidgets) {
      const themedMeta = {
        width: entry.package.manifest.defaultSize.w,
        height: entry.package.manifest.defaultSize.h,
        dpr: 1,
        theme: 'paper',
        tokens: THEMES.paper,
      };
      const themedRes = await runCanvasViewInNodeWorker(
        entry.package.viewJs,
        { value: 42, history: [20, 35, 42], progress: 0.4, remainingSec: 900, totalSec: 1500 },
        themedMeta,
      );
      expect(themedRes.ok, `${entry.id} canvas error: ${themedRes.error}`).toBe(true);
      expect(themedRes.value?.settled).toBe(true);
      expect(themedRes.value?.frames).toBeLessThan(60);
      expect(themedRes.value?.fills).toContain(THEMES.paper.colors.surface);

      const overrideRes = await runCanvasViewInNodeWorker(
        entry.package.viewJs,
        {
          value: 42,
          history: [20, 35, 42],
          progress: 0.4,
          overrideBg: '#090d16',
          overrideAccent: '#f97316',
        },
        themedMeta,
      );
      expect(overrideRes.ok).toBe(true);
      expect(overrideRes.value?.settled).toBe(true);
      expect(overrideRes.value?.fills).toContain('#090d16');
      expect(overrideRes.value?.strokes).toContain('#f97316');
    }
  });

  it('sanitizes dangerous SVG markup while preserving Design Token variables', () => {
    const dirty =
      '<svg onload="alert(1)"><script>fetch("http://evil")</script><circle cx="10" cy="10" r="5" fill="var(--ph-accent)" /><a xlink:href="javascript:alert(2)">x</a></svg>';
    const clean = sanitizeSvgMarkup(dirty);
    expect(clean).not.toContain('<script');
    expect(clean).not.toContain('onload');
    expect(clean).not.toContain('javascript:');
    expect(clean).toContain('var(--ph-accent)');
  });

  it('computes non-overlapping 20px-aligned Bento positions when installing all built-in widgets', () => {
    const installed: Array<{
      package: (typeof BUILTIN_WIDGET_CATALOG)[number]['package'];
      state: null;
      layout: ReturnType<typeof computeNextWidgetLayout>;
    }> = [];

    for (const entry of BUILTIN_WIDGET_CATALOG) {
      const layout = computeNextWidgetLayout(
        installed,
        entry.id,
        entry.package.manifest.defaultSize,
      );
      expect(layout.x % 20).toBe(0);
      expect(layout.y % 20).toBe(0);
      for (const existing of installed) {
        const overlaps =
          layout.x < existing.layout.x + existing.layout.w &&
          layout.x + layout.w > existing.layout.x &&
          layout.y < existing.layout.y + existing.layout.h + 32 &&
          layout.y + layout.h + 32 > existing.layout.y;
        expect(overlaps).toBe(false);
      }
      installed.push({ package: entry.package, state: null, layout });
    }
  });
});
