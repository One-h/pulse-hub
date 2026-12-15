import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { Worker as NodeWorker } from 'node:worker_threads';
import { transformLogicSource } from '../src/features/widgets/sandbox/logicCompiler';
import { computeDescriptorAutoLayout } from '../src/features/canvas/engine/AutoLayout';
import { resolveCardDescriptors } from '../src/features/canvas';
import { registerWorkspaceCardKinds } from '../src/app/workspace/registerWorkspaceCardKinds';
import {
  CanvasWorkerPool,
  MAX_ACTIVE_CANVAS_WORKERS,
} from '../src/features/widgets/sandbox/CanvasWorkerPool';
import { FrameBudgetController } from '../src/features/widgets/sandbox/FrameBudgetController';
import {
  verifyWidgetInSandbox,
  type LogicTrialOutcome,
  type SandboxRuntimeAdapter,
  type ViewTrialOutcome,
} from '../src/features/widgets/sandbox/SandboxVerifier';
import {
  clampScale,
  panViewport,
  snapToGrid,
  toCssTransform,
  zoomViewportAt,
} from '../src/features/canvas/engine/Viewport';
import { sanitizeSvgMarkup } from '../src/features/widgets/renderers/SvgCard';
import { WidgetGallery } from '../src/features/widgets/catalog/WidgetGallery';
import { I18nProvider } from '@shared/i18n';
import type { SandboxVerifyRequest } from '@contracts';
import { buildTargetedAgentPrompt } from '@features/agent/model/agentConfig';
import { THEMES } from '@shared/theme/tokens';
import {
  BUILTIN_WIDGET_CATALOG,
  extractConfigDefaults,
} from '../src/features/widgets/catalog/builtinCatalog';
import { getVisibleBarActions } from '../src/features/widgets/model/widgetGeometry';
import { placeCardInPreviewSnapshot } from '@platform/preview/previewPlacement';
import { buildSampleEventsForWidget } from '@platform/preview/previewRuntime';
import { WIDGET_ACTION_BAR_HEIGHT, type CanvasLayoutItem } from '@contracts';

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
    expect(clampScale(0.05)).toBe(0.1);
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
      allowAiRead: true,
    }));

    registerWorkspaceCardKinds();
    for (const strategy of ['grid', 'masonry', 'focus'] as const) {
      const descriptors = resolveCardDescriptors(bundles, {
        canvasId: 'default',
        includeUnplaced: true,
      });
      const items = computeDescriptorAutoLayout(descriptors, strategy, 2, 'default').items.map(
        (entry) => entry.layout,
      );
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

function createNodeWorkerSandboxAdapter(): SandboxRuntimeAdapter {
  const runInNodeWorker = <T>(
    kind: 'logic' | 'view',
    code: string,
    payload: Record<string, unknown>,
    timeoutMs: number,
    onTimeout: () => T,
  ): Promise<T> =>
    new Promise((resolve) => {
      const script = `
        const { parentPort, workerData } = require('node:worker_threads');
        const { performance } = require('node:perf_hooks');
        for (const name of ['fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'importScripts', 'indexedDB', 'caches']) {
          try {
            Object.defineProperty(globalThis, name, { value: undefined, writable: false, configurable: false });
          } catch {}
        }
        Object.freeze(Object.prototype);
        Object.freeze(Array.prototype);
        parentPort.postMessage({ __started: true });

        try {
          if (workerData.kind === 'logic') {
            const transformed = workerData.code
              .replace(/\\bexport\\s+default\\s+function\\s+(onEvent|toContext)\\b/g, 'function $1')
              .replace(/\\bexport\\s+function\\s+(onEvent|toContext)\\b/g, 'function $1')
              .replace(/\\bexport\\s+(?:const|let|var)\\s+(onEvent|toContext)\\s*=/g, 'var $1 =');
            const factory = new Function(
              'fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'importScripts', 'self', 'globalThis',
              '"use strict";\\n' + transformed + '\\nreturn typeof onEvent === "function" ? onEvent : null;'
            );
            const onEvent = factory(undefined, undefined, undefined, undefined, undefined, undefined, undefined);
            if (!onEvent) throw new Error('logic.js must export function onEvent(event, state, config)');
            const t0 = performance.now();
            const nextState = onEvent(workerData.payload.event, workerData.payload.state, workerData.payload.config);
            const durationMs = performance.now() - t0;
            if (nextState === null || typeof nextState !== 'object' || Array.isArray(nextState)) {
              throw new Error('logic.js onEvent(event, state, config) must return a plain state object');
            }
            parentPort.postMessage({ ok: true, nextState, durationMs });
          } else {
            const transformed = workerData.code
              .replace(/\\bexport\\s+default\\s+function\\s+(setup|render|onPointer)\\b/g, 'function $1')
              .replace(/\\bexport\\s+function\\s+(setup|render|onPointer)\\b/g, 'function $1')
              .replace(/\\bexport\\s+(?:const|let|var)\\s+(setup|render|onPointer)\\s*=/g, 'var $1 =');
            const factory = new Function(
              'fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'importScripts', 'self', 'globalThis',
              '"use strict";\\n' + transformed + '\\nreturn { setup: typeof setup === "function" ? setup : undefined, render: typeof render === "function" ? render : null, onPointer: typeof onPointer === "function" ? onPointer : undefined };'
            );
            const compiled = factory(undefined, undefined, undefined, undefined, undefined, undefined, undefined);
            if (!compiled.render) throw new Error('view.js must export function render(ctx, state, dt, meta)');
            const noop = () => {};
            const ctx = {
              clearRect: noop, fillRect: noop, strokeRect: noop, beginPath: noop, closePath: noop,
              moveTo: noop, lineTo: noop, arc: noop, fill: noop, stroke: noop, fillText: noop,
              save: noop, restore: noop, scale: noop, translate: noop,
              fillStyle: '', strokeStyle: '', lineWidth: 1, lineJoin: 'round', globalAlpha: 1, font: ''
            };
            const meta = {
              width: workerData.payload.width,
              height: workerData.payload.height,
              dpr: 1,
              theme: workerData.payload.tokens.id,
              tokens: workerData.payload.tokens,
              pointer: null
            };
            if (compiled.setup) compiled.setup(ctx, workerData.payload.state, meta);
            const t0 = performance.now();
            const needsNextFrame = Boolean(compiled.render(ctx, workerData.payload.state, 16.6, meta));
            const frameDurationMs = performance.now() - t0;
            parentPort.postMessage({ ok: true, frameDurationMs, needsNextFrame });
          }
        } catch (err) {
          parentPort.postMessage({
            ok: false,
            durationMs: 0,
            frameDurationMs: 0,
            error: err && err.message ? err.message : String(err),
            stack: err && err.stack ? err.stack : undefined
          });
        }
      `;
      const worker = new NodeWorker(script, { eval: true, workerData: { kind, code, payload } });
      let settled = false;
      let execTimer: ReturnType<typeof setTimeout> | null = null;
      const clearTimers = () => {
        clearTimeout(startupTimer);
        if (execTimer !== null) {
          clearTimeout(execTimer);
          execTimer = null;
        }
      };

      const startupTimer = setTimeout(() => {
        if (settled) return;
        settled = true;
        clearTimers();
        void worker.terminate();
        resolve(onTimeout());
      }, 2000);

      worker.on('message', (msg: T & { __started?: boolean }) => {
        if (settled) return;
        if (msg && msg.__started) {
          clearTimeout(startupTimer);
          if (execTimer === null) {
            execTimer = setTimeout(() => {
              if (settled) return;
              settled = true;
              clearTimers();
              void worker.terminate();
              resolve(onTimeout());
            }, timeoutMs);
          }
          return;
        }
        settled = true;
        clearTimers();
        void worker.terminate();
        resolve(msg);
      });
    });

  return {
    runLogic: (code, event, state, config, timeoutMs) =>
      runInNodeWorker<LogicTrialOutcome>(
        'logic',
        code,
        { event, state, config },
        timeoutMs,
        () => ({ ok: false, durationMs: timeoutMs, error: `logic.js exceeded ${timeoutMs}ms execution timeout` }),
      ),
    runViewFrame: (code, width, height, state, tokens, timeoutMs) =>
      runInNodeWorker<ViewTrialOutcome>(
        'view',
        code,
        { width, height, state, tokens },
        timeoutMs,
        () => ({ ok: false, frameDurationMs: timeoutMs, error: `view.js exceeded ${timeoutMs}ms execution timeout` }),
      ),
  };
}

function makeVerifyReq(logicJs: string | null, viewJs: string): SandboxVerifyRequest {
  return {
    requestId: 'req-test-1',
    package: {
      manifest: {
        schemaVersion: '1.0',
        id: 'com.pulsehub.pulse-radar',
        name: 'CPU Pulse Radar',
        version: '0.1.0',
        author: 'test',
        renderer: 'canvas-worker',
        defaultSize: { w: 340, h: 200 },
        topics: ['system.pulse'],
        sources: [],
        permissions: { network: [] },
        configSchema: {},
        actions: [],
      },
      logicJs,
      viewJs,
    },
    sampleEvent: {
      topic: 'system.pulse',
      payload: { value: 68 },
      ts: 1765000000000,
      source: 'test',
    },
    sampleState: { history: [20, 40] },
    sampleConfig: {},
  };
}

describe('L1/L2: Targeted Agent Prompt & Live Sandbox Verifier (Issue #14)', () => {
  it('builds structured targeted widget prompt with widgetId, name, renderer, and MCP verify flow', () => {
    expect(buildTargetedAgentPrompt('把波形改成柱状图', null)).toBe('把波形改成柱状图');
    const targeted = buildTargetedAgentPrompt('把波形改成柱状图', {
      widgetId: 'com.pulsehub.pulse-radar',
      name: 'CPU Pulse Radar',
      renderer: 'canvas-worker',
      topics: ['system.pulse'],
    });
    expect(targeted).toContain('com.pulsehub.pulse-radar');
    expect(targeted).toContain('CPU Pulse Radar');
    expect(targeted).toContain('canvas-worker');
    expect(targeted).toContain('widget_read');
    expect(targeted).toContain('widget_verify');
    expect(targeted).toContain('widget_write');
    expect(targeted).toContain('把波形改成柱状图');
  });

  it('verifies valid logic.js + 1-frame view.js and reports frameDurationMs within 8ms budget', async () => {
    const adapter = createNodeWorkerSandboxAdapter();
    const res = await verifyWidgetInSandbox(
      makeVerifyReq(
        'export function onEvent(e, s) { const h = (s.history || []).concat([e.payload.value]); return { value: e.payload.value, history: h }; }',
        'export function render(ctx, state, dt, meta) { ctx.clearRect(0, 0, meta.width, meta.height); ctx.fillRect(10, 10, 20, state.value); return false; }',
      ),
      THEMES.obsidian,
      adapter,
    );
    expect(res.passed).toBe(true);
    expect(res.sandboxExecuted).toBe(true);
    expect(res.withinFrameBudget).toBe(true);
    expect(res.frameDurationMs).toBeGreaterThanOrEqual(0);
    expect(res.runtimeError).toBeUndefined();
  });

  it('captures logic.js runtime errors with stack trace and blocks malicious globals/prototype writes', async () => {
    const adapter = createNodeWorkerSandboxAdapter();

    const refErr = await verifyWidgetInSandbox(
      makeVerifyReq(
        'export function onEvent(e, s) { return unknownHelper(e, s); }',
        'export function render() { return false; }',
      ),
      THEMES.obsidian,
      adapter,
    );
    expect(refErr.passed).toBe(false);
    expect(refErr.runtimeError).toContain('[logic.js]');
    expect(refErr.runtimeError).toContain('unknownHelper');
    expect(refErr.runtimeError).toContain('onEvent');

    const fetchBlocked = await verifyWidgetInSandbox(
      makeVerifyReq(
        'export function onEvent() { return fetch("https://evil.example"); }',
        'export function render() { return false; }',
      ),
      THEMES.obsidian,
      adapter,
    );
    expect(fetchBlocked.passed).toBe(false);
    expect(fetchBlocked.runtimeError).toContain('TypeError');
  });

  it('captures view.js setup/render runtime errors, stack traces, and infinite loop timeouts', async () => {
    const adapter = createNodeWorkerSandboxAdapter();

    const renderErr = await verifyWidgetInSandbox(
      makeVerifyReq(
        null,
        'export function render(ctx, state) { return state.missing.nested; }',
      ),
      THEMES.obsidian,
      adapter,
    );
    expect(renderErr.passed).toBe(false);
    expect(renderErr.runtimeError).toContain('[view.js]');
    expect(renderErr.runtimeError).toContain('TypeError');
    expect(renderErr.runtimeError).toContain('render');

    const setupErr = await verifyWidgetInSandbox(
      makeVerifyReq(
        null,
        'export function setup() { throw new RangeError("bad setup"); } export function render() { return false; }',
      ),
      THEMES.obsidian,
      adapter,
    );
    expect(setupErr.passed).toBe(false);
    expect(setupErr.runtimeError).toContain('RangeError: bad setup');

    const loopRes = await verifyWidgetInSandbox(
      makeVerifyReq(null, 'export function render() { while (true) {} }'),
      THEMES.obsidian,
      adapter,
    );
    expect(loopRes.passed).toBe(false);
    expect(loopRes.runtimeError).toContain('timeout');
  });

  it('flags frame budget warning when 1-frame render exceeds 8ms budget', async () => {
    const slowAdapter: SandboxRuntimeAdapter = {
      runLogic: async () => ({ ok: true, nextState: {}, durationMs: 0.4 }),
      runViewFrame: async () => ({ ok: true, frameDurationMs: 14.25, needsNextFrame: true }),
    };
    const res = await verifyWidgetInSandbox(
      makeVerifyReq(null, 'export function render() { return true; }'),
      THEMES.obsidian,
      slowAdapter,
    );
    expect(res.passed).toBe(true);
    expect(res.frameDurationMs).toBe(14.25);
    expect(res.withinFrameBudget).toBe(false);
    expect(res.warning).toContain('8ms');
  });
});

function runLogicInNodeWorker(
  code: string,
  event: unknown,
  state: Record<string, unknown>,
  config: Record<string, unknown>,
): Promise<{ ok: boolean; nextState?: Record<string, unknown>; error?: string }> {
  const transformed = transformLogicSource(code);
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
    .replace(/\bexport\s+default\s+function\s+(setup|render|onPointer)\b/g, 'function $1')
    .replace(/\bexport\s+function\s+(setup|render|onPointer)\b/g, 'function $1')
    .replace(/\bexport\s+(?:const|let|var)\s+(setup|render|onPointer)\s*=/g, 'var $1 =');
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
  it('covers canvas-worker, svg, schema, html-sandbox renderers and registers practical showcase cards as non-starter gallery items', () => {
    expect(BUILTIN_WIDGET_CATALOG.length).toBe(19);

    const byId = new Map(BUILTIN_WIDGET_CATALOG.map((w) => [w.id, w]));
    for (const showcaseId of [
      'com.pulsehub.agent-ops',
      'com.pulsehub.github-dev-watcher',
      'com.pulsehub.disk-power',
      'com.pulsehub.action-deck',
      'com.pulsehub.quick-scratchpad',
      'com.pulsehub.mini-kanban',
    ]) {
      const entry = byId.get(showcaseId);
      expect(entry, `missing showcase widget ${showcaseId}`).toBeDefined();
      expect(entry!.starter).toBe(false);
      expect(entry!.highlights?.length ?? 0).toBeGreaterThanOrEqual(2);
    }

    const renderers = new Set(BUILTIN_WIDGET_CATALOG.map((w) => w.package.manifest.renderer));
    expect(renderers).toEqual(new Set(['canvas-worker', 'svg', 'schema', 'html-sandbox']));

    const sourceTypes = new Set(
      BUILTIN_WIDGET_CATALOG.flatMap((w) => (w.package.manifest.sources ?? []).map((s) => s.type)),
    );
    expect(sourceTypes.has('system_metrics')).toBe(true);
    expect(sourceTypes.has('local_command')).toBe(true);
    expect(sourceTypes.has('http_poll')).toBe(true);
    expect(sourceTypes.has('agent_monitor')).toBe(true);
    expect(sourceTypes.has('hub_analytics')).toBe(true);

    for (const entry of BUILTIN_WIDGET_CATALOG) {
      for (const host of entry.package.manifest.permissions?.network ?? []) {
        expect(host).not.toContain('*');
        expect(host).not.toContain('169.254.169.254');
      }
      for (const cmd of entry.package.manifest.permissions?.commands ?? []) {
        expect(['sh', 'bash', 'zsh', 'powershell', 'cmd']).not.toContain(cmd.toLowerCase());
      }
    }

    const defaultGalleryHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'zh-CN' },
        React.createElement(WidgetGallery, {
          installedIds: new Set(['com.pulsehub.pulse-radar', 'com.pulsehub.disk-power']),
          busyId: null,
          onInstallWidget: vi.fn().mockResolvedValue(undefined),
          onInstallAll: vi.fn().mockResolvedValue(undefined),
          onRemoveWidget: vi.fn().mockResolvedValue(undefined),
        }),
      ),
    );
    expect(defaultGalleryHtml).not.toContain('com.pulsehub.disk-power');
    expect(defaultGalleryHtml).toContain('磁盘与电池');
    expect(defaultGalleryHtml).toContain('开发与调试');
    expect(defaultGalleryHtml).toContain('监控与告警');
    expect(defaultGalleryHtml).toContain('效率工具');
    expect(defaultGalleryHtml).toContain('gallery-highlight-pill');
    expect(defaultGalleryHtml).toContain('移出画布');
    expect(defaultGalleryHtml).toContain('一键安装');

    const devGalleryHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'zh-CN' },
        React.createElement(WidgetGallery, {
          installedIds: new Set(['com.pulsehub.pulse-radar', 'com.pulsehub.disk-power']),
          busyId: null,
          developerMode: true,
          onInstallWidget: vi.fn().mockResolvedValue(undefined),
          onInstallAll: vi.fn().mockResolvedValue(undefined),
          onRemoveWidget: vi.fn().mockResolvedValue(undefined),
        }),
      ),
    );
    expect(devGalleryHtml).toContain('com.pulsehub.disk-power');
    expect(devGalleryHtml).toContain('com.pulsehub.quick-scratchpad');
    expect(devGalleryHtml).toContain('com.pulsehub.mini-kanban');
    expect(devGalleryHtml).toContain('com.pulsehub.github-dev-watcher');
    expect(devGalleryHtml).toContain('com.pulsehub.action-deck');

    const enGalleryHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'en-US' },
        React.createElement(WidgetGallery, {
          installedIds: new Set(['com.pulsehub.pulse-radar', 'com.pulsehub.disk-power']),
          busyId: null,
          onInstallWidget: vi.fn().mockResolvedValue(undefined),
          onInstallAll: vi.fn().mockResolvedValue(undefined),
          onRemoveWidget: vi.fn().mockResolvedValue(undefined),
        }),
      ),
    );
    expect(enGalleryHtml).not.toMatch(/[\u4e00-\u9fff]/);

    const enDevGalleryHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'en-US' },
        React.createElement(WidgetGallery, {
          installedIds: new Set(['com.pulsehub.pulse-radar', 'com.pulsehub.disk-power']),
          busyId: null,
          developerMode: true,
          onInstallWidget: vi.fn().mockResolvedValue(undefined),
          onInstallAll: vi.fn().mockResolvedValue(undefined),
          onRemoveWidget: vi.fn().mockResolvedValue(undefined),
        }),
      ),
    );
    expect(enDevGalleryHtml).not.toMatch(/[\u4e00-\u9fff]/);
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

      if (entry.id === 'com.pulsehub.disk-power') {
        expect(typeof state.svg).toBe('string');
        expect(String(state.svg)).toContain('#101418');
        expect(String(state.svg)).toContain('#22d3ee');
        expect(String(state.svg)).toContain('--ph-font-mono');
        expect(state.diskPercent).toBe(64);
        expect(state.batteryPercent).toBe(84);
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
      if (entry.id === 'com.pulsehub.github-dev-watcher') {
        expect(Array.isArray(state.blocks)).toBe(true);
        expect((state.blocks as unknown[]).length).toBe(3);
        expect(state.overrideBg).toBe('#101418');
        expect(state.overrideAccent).toBe('#22d3ee');
      }
      if (entry.id === 'com.pulsehub.action-deck') {
        expect(Array.isArray(state.buttons)).toBe(true);
        expect((state.buttons as unknown[]).length).toBeGreaterThanOrEqual(4);
        expect(state.overrideBg).toBe('#101418');
        expect(state.overrideAccent).toBe('#22d3ee');
      }
      if (entry.id === 'com.pulsehub.endpoint-uptime') {
        expect(Array.isArray(state.blocks)).toBe(true);
        expect(state.statusCode).toBe(200);
        expect(state.overrideBg).toBe('#101418');
        expect(state.overrideAccent).toBe('#22d3ee');
      }
      if (entry.id === 'com.pulsehub.quick-scratchpad') {
        expect(Array.isArray(state.notes)).toBe(true);
        expect(state.focusHint).toContain('Deep Work');
        expect(state.overrideBg).toBe('#101418');
        expect(state.overrideAccent).toBe('#22d3ee');
      }
      if (entry.id === 'com.pulsehub.mini-kanban') {
        expect(Array.isArray(state.tasks)).toBe(true);
        expect((state.tasks as unknown[]).length).toBeGreaterThanOrEqual(3);
        expect(state.overrideBg).toBe('#101418');
        expect(state.overrideAccent).toBe('#22d3ee');
      }
      if (entry.id === 'com.pulsehub.agent-radar') {
        expect(state.totalRunning).toBe(3);
        expect(state.totalWaiting).toBe(2);
        expect(Array.isArray(state.blocks)).toBe(true);
        expect(state.overrideBg).toBe('#101418');
        expect(state.overrideAccent).toBe('#22d3ee');
      }
    }
  }, 20_000);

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
        entry.package.viewJs ?? '',
        { value: 42, history: [20, 35, 42], progress: 0.4, remainingSec: 900, totalSec: 1500 },
        themedMeta,
      );
      expect(themedRes.ok, `${entry.id} canvas error: ${themedRes.error}`).toBe(true);
      expect(themedRes.value?.settled).toBe(true);
      expect(themedRes.value?.frames).toBeLessThan(60);
      expect(themedRes.value?.fills).toContain(THEMES.paper.colors.surface);

      const overrideRes = await runCanvasViewInNodeWorker(
        entry.package.viewJs ?? '',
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
      layout: CanvasLayoutItem;
      allowAiRead: boolean;
    }> = [];

    for (const entry of BUILTIN_WIDGET_CATALOG) {
      const hasActions = getVisibleBarActions(entry.package.manifest).length > 0;
      const placed = placeCardInPreviewSnapshot({
        args: {
          canvasId: 'default',
          kind: 'widget',
          size: entry.package.manifest.defaultSize,
          pinned: Boolean(entry.package.manifest.defaultPinned),
          extraChromeHeight: hasActions ? WIDGET_ACTION_BAR_HEIGHT : 0,
          excludeWidgetId: entry.id,
        },
        widgets: installed.map((b) => b.package),
        layouts: installed.map((b) => b.layout),
        acpSessions: [],
      });
      const layout: CanvasLayoutItem = {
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
      installed.push({ package: entry.package, state: null, layout, allowAiRead: true });
    }
  });
});
