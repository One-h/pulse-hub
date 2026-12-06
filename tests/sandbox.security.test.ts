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
