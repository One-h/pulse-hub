import { Worker as NodeWorker } from 'node:worker_threads';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CompiledLogicCache,
  compileLogicFactory,
} from '../src/features/widgets/sandbox/logicCompiler';
import {
  DEFAULT_LOGIC_WORKER_POOL_SIZE,
  disposeLogicWorkerPool,
  getLogicWorkerPoolStats,
  LOGIC_TIMEOUT_MS,
  LogicWorkerPool,
  runLogicInSandbox,
  runToContextInSandbox,
  type LogicWorkerLike,
  type LogicWorkerResponse,
} from '../src/features/widgets/sandbox/WorkerHost';
import type { BusEvent } from '@contracts';
import {
  bindWidgetStateFlushLifecycle,
  DEFAULT_WIDGET_STATE_PERSIST_DEBOUNCE_MS,
  WidgetStatePersistenceQueue,
} from '../src/features/widgets/hooks/useWidgetStore';
import { dispatchHubSystemEvent } from '../src/hooks/useBusEvents';

interface MockWorkerMessage {
  requestId: string;
  mode?: 'onEvent' | 'toContext';
  code: string;
  event?: unknown;
  state: Record<string, unknown>;
  config: Record<string, unknown>;
  meta?: { locale?: string };
}

/**
 * In-process deterministic Web Worker double that executes real `CompiledLogicCache`
 * semantics and supports simulating hangs, crashes, and delayed startup.
 */
class SimulatedLogicWorker implements LogicWorkerLike {
  onmessage: ((ev: MessageEvent<LogicWorkerResponse>) => void) | null = null;
  onerror: ((err: ErrorEvent | { message?: string }) => void) | null = null;
  onmessageerror: ((ev: MessageEvent) => void) | null = null;

  terminated = false;
  readonly cache = new CompiledLogicCache(32);
  readonly cacheHits: boolean[] = [];

  private readonly mode: 'normal' | 'hang-after-start' | 'hang-before-start' | 'crash-on-msg';

  constructor(
    mode: 'normal' | 'hang-after-start' | 'hang-before-start' | 'crash-on-msg' = 'normal',
  ) {
    this.mode = mode;
  }

  postMessage(raw: unknown): void {
    if (this.terminated) return;
    const msg = raw as MockWorkerMessage;

    if (this.mode === 'hang-before-start') {
      return;
    }

    queueMicrotask(() => {
      if (this.terminated) return;

      if (this.mode === 'crash-on-msg') {
        this.onerror?.({ message: 'simulated fatal worker crash' });
        return;
      }

      this.emitMessage({ requestId: msg.requestId, type: 'started' });

      if (this.mode === 'hang-after-start') {
        // Deliberately never posts result -> triggers LOGIC_TIMEOUT_MS kill switch
        return;
      }

      const t0 = performance.now();
      try {
        const { module: mod, cacheHit } = this.cache.getOrCompile(msg.code);
        this.cacheHits.push(cacheHit);

        if (msg.mode === 'toContext') {
          if (typeof mod.toContext !== 'function') {
            this.emitMessage({
              requestId: msg.requestId,
              type: 'result',
              ok: true,
              hasToContext: false,
              cacheHit,
              durationMs: performance.now() - t0,
            });
            return;
          }
          const rawCtx = mod.toContext(msg.state ?? {}, msg.config ?? {}, msg.meta ?? {});
          const serialized = rawCtx === undefined ? null : JSON.parse(JSON.stringify(rawCtx));
          this.emitMessage({
            requestId: msg.requestId,
            type: 'result',
            ok: true,
            hasToContext: true,
            context: serialized,
            cacheHit,
            durationMs: performance.now() - t0,
          });
          return;
        }

        if (typeof mod.onEvent !== 'function') {
          throw new Error('logic.js must export function onEvent(event, state, config)');
        }
        const nextState = mod.onEvent(msg.event, msg.state ?? {}, msg.config ?? {}, msg.meta ?? {});
        if (nextState === null || typeof nextState !== 'object' || Array.isArray(nextState)) {
          throw new Error('logic.js onEvent(event, state, config) must return a plain state object');
        }
        this.emitMessage({
          requestId: msg.requestId,
          type: 'result',
          ok: true,
          nextState: nextState as Record<string, unknown>,
          cacheHit,
          durationMs: performance.now() - t0,
        });
      } catch (err) {
        this.emitMessage({
          requestId: msg.requestId,
          type: 'result',
          ok: false,
          durationMs: performance.now() - t0,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    });
  }

  terminate(): void {
    this.terminated = true;
  }

  private emitMessage(data: LogicWorkerResponse): void {
    if (this.terminated) return;
    this.onmessage?.({ data } as MessageEvent<LogicWorkerResponse>);
  }
}

/**
 * Real Node `worker_threads` adapter for `LogicWorkerPool` to prove actual OS-thread
 * preemption of an infinite `while (true) {}` loop within `LOGIC_TIMEOUT_MS`.
 */
function createRealNodeThreadLogicWorker(): LogicWorkerLike {
  const script = `
    const { parentPort } = require('node:worker_threads');
    Object.freeze(Object.prototype);
    Object.freeze(Array.prototype);
    const cache = new Map();
    parentPort.on('message', (msg) => {
      parentPort.postMessage({ requestId: msg.requestId, type: 'started' });
      try {
        let factory = cache.get(msg.code);
        let cacheHit = true;
        if (!factory) {
          cacheHit = false;
          const transformed = msg.code
            .replace(/\\bexport\\s+default\\s+function\\s+(onEvent|toContext)\\b/g, 'function $1')
            .replace(/\\bexport\\s+function\\s+(onEvent|toContext)\\b/g, 'function $1')
            .replace(/\\bexport\\s+(?:const|let|var)\\s+(onEvent|toContext)\\s*=/g, 'var $1 =');
          factory = new Function(
            'fetch','XMLHttpRequest','WebSocket','EventSource','importScripts','self','globalThis',
            '"use strict";\\n' + transformed + '\\nreturn { onEvent: typeof onEvent === "function" ? onEvent : undefined };'
          );
          cache.set(msg.code, factory);
        }
        const mod = factory(undefined,undefined,undefined,undefined,undefined,undefined,undefined);
        const nextState = mod.onEvent(msg.event, msg.state || {}, msg.config || {}, msg.meta || {});
        parentPort.postMessage({ requestId: msg.requestId, type: 'result', ok: true, nextState, cacheHit });
      } catch (err) {
        parentPort.postMessage({
          requestId: msg.requestId,
          type: 'result',
          ok: false,
          error: err && err.message ? err.message : String(err),
        });
      }
    });
  `;
  const thread = new NodeWorker(script, { eval: true });
  const adapter: LogicWorkerLike = {
    onmessage: null,
    onerror: null,
    postMessage(message: unknown) {
      thread.postMessage(message);
    },
    terminate() {
      void thread.terminate();
    },
  };
  thread.on('message', (data: LogicWorkerResponse) => {
    adapter.onmessage?.({ data } as MessageEvent<LogicWorkerResponse>);
  });
  thread.on('error', (err: Error) => {
    adapter.onerror?.({ message: err.message });
  });
  return adapter;
}

function makeEvent(topic: string, payload: Record<string, unknown>, ts = 1000): BusEvent {
  return { topic, payload, ts, source: 'test' };
}

afterEach(() => {
  disposeLogicWorkerPool();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('L1: CompiledLogicCache LRU compilation cache & scope isolation', () => {
  it('compiles once per unique code string, hits cache thereafter, and isolates module-level mutable state', () => {
    const compileSpy = vi.fn((code: string) => compileLogicFactory(code));
    const cache = new CompiledLogicCache(4, compileSpy);

    const statefulCode = `
      let callCounter = 0;
      export function onEvent(evt, state) {
        callCounter += 1;
        return {
          callCounter,
          sum: (state.sum || 0) + (evt.payload.v || 0),
          hasFetch: typeof fetch !== 'undefined',
        };
      }
    `;

    const first = cache.getOrCompile(statefulCode);
    expect(first.cacheHit).toBe(false);
    expect(compileSpy).toHaveBeenCalledTimes(1);
    const out1 = first.module.onEvent?.(makeEvent('t', { v: 2 }), {}, {});
    expect(out1).toEqual({ callCounter: 1, sum: 2, hasFetch: false });

    const second = cache.getOrCompile(statefulCode);
    expect(second.cacheHit).toBe(true);
    expect(compileSpy).toHaveBeenCalledTimes(1);
    // Fresh module scope prevents closure state leakage across invocations
    const out2 = second.module.onEvent?.(makeEvent('t', { v: 5 }), { sum: 2 }, {});
    expect(out2).toEqual({ callCounter: 1, sum: 7, hasFetch: false });

    expect(cache.stats()).toEqual({ hits: 1, misses: 1, size: 1, maxEntries: 4 });
  });

  it('evicts least-recently-used entries when exceeding maxEntries and never caches broken code', () => {
    const cache = new CompiledLogicCache(2);
    const codeA = 'export function onEvent() { return { id: "a" }; }';
    const codeB = 'export function onEvent() { return { id: "b" }; }';
    const codeC = 'export function onEvent() { return { id: "c" }; }';

    expect(cache.getOrCompile(codeA).cacheHit).toBe(false);
    expect(cache.getOrCompile(codeB).cacheHit).toBe(false);
    // Touch codeA so codeB becomes LRU
    expect(cache.getOrCompile(codeA).cacheHit).toBe(true);
    // Insert codeC -> evicts codeB
    expect(cache.getOrCompile(codeC).cacheHit).toBe(false);

    expect(cache.has(codeA)).toBe(true);
    expect(cache.has(codeB)).toBe(false);
    expect(cache.has(codeC)).toBe(true);

    // Top-level throwing code must NOT pollute cache
    const badCode = 'throw new Error("top-level crash"); export function onEvent() { return {}; }';
    expect(() => cache.getOrCompile(badCode)).toThrow('top-level crash');
    expect(cache.has(badCode)).toBe(false);
  });
});

describe('L1: LogicWorkerPool reuse, concurrency cap, timeout kill-switch & recovery', () => {
  it('reuses a single worker and its compiled cache across repeated sequential executions', async () => {
    const workers: SimulatedLogicWorker[] = [];
    const pool = new LogicWorkerPool({
      maxWorkers: 3,
      idleTimeoutMs: 60_000,
      createWorker: () => {
        const w = new SimulatedLogicWorker('normal');
        workers.push(w);
        return w;
      },
    });

    const code = 'export function onEvent(evt, state) { return { count: (state.count || 0) + evt.payload.delta }; }';
    let state: Record<string, unknown> = { count: 0 };
    for (let i = 0; i < 5; i++) {
      state = await pool.runTask(
        { mode: 'onEvent', code, event: makeEvent('sys.tick', { delta: 1 }), state, config: {} },
        (data, resolve, reject) => {
          if (data.ok) resolve(data.nextState ?? {});
          else reject(new Error(data.error ?? 'err'));
        },
      );
    }

    expect(state).toEqual({ count: 5 });
    expect(workers).toHaveLength(1);
    expect(workers[0].terminated).toBe(false);
    expect(workers[0].cacheHits).toEqual([false, true, true, true, true]);
    expect(pool.stats()).toMatchObject({
      totalWorkers: 1,
      busyWorkers: 0,
      idleWorkers: 1,
      createdCount: 1,
      terminatedCount: 0,
      reusedCount: 4,
    });

    pool.dispose();
    expect(workers[0].terminated).toBe(true);
  });

  it('caps concurrent workers at maxWorkers and drains FIFO queue cleanly', async () => {
    const workers: SimulatedLogicWorker[] = [];
    const pool = new LogicWorkerPool({
      maxWorkers: 2,
      idleTimeoutMs: 60_000,
      createWorker: () => {
        const w = new SimulatedLogicWorker('normal');
        workers.push(w);
        return w;
      },
    });

    const code = 'export function onEvent(evt) { return { n: evt.payload.n * 2 }; }';
    const results = await Promise.all(
      [1, 2, 3, 4, 5, 6].map((n) =>
        pool.runTask<Record<string, unknown>>(
          { mode: 'onEvent', code, event: makeEvent('batch', { n }), state: {}, config: {} },
          (data, resolve, reject) => {
            if (data.ok) resolve(data.nextState ?? {});
            else reject(new Error(data.error ?? 'err'));
          },
        ),
      ),
    );

    expect(results).toEqual([{ n: 2 }, { n: 4 }, { n: 6 }, { n: 8 }, { n: 10 }, { n: 12 }]);
    expect(workers).toHaveLength(2);
    expect(pool.stats().createdCount).toBe(2);
    expect(pool.stats().reusedCount).toBe(4);
    pool.dispose();
  });

  it('terminates dirty worker on 50ms timeout and spawns a clean replacement for subsequent cards', async () => {
    vi.useFakeTimers();
    const workers: SimulatedLogicWorker[] = [];
    let nextMode: 'hang-after-start' | 'normal' = 'hang-after-start';

    const pool = new LogicWorkerPool({
      maxWorkers: 1,
      execTimeoutMs: LOGIC_TIMEOUT_MS,
      createWorker: () => {
        const w = new SimulatedLogicWorker(nextMode);
        workers.push(w);
        return w;
      },
    });

    const badPromise = pool.runTask(
      { mode: 'onEvent', code: 'export function onEvent() { while (true) {} }', event: makeEvent('t', {}), state: {}, config: {} },
      (data, resolve, reject) => {
        if (data.ok) resolve(data.nextState);
        else reject(new Error(data.error));
      },
    );

    // Allow microtask to emit `type: 'started'`
    await Promise.resolve();
    await Promise.resolve();

    // Advance past 50ms execution timeout
    nextMode = 'normal';
    const rejectionExpectation = expect(badPromise).rejects.toThrow(
      `logic.js exceeded ${LOGIC_TIMEOUT_MS}ms execution timeout`,
    );
    await vi.advanceTimersByTimeAsync(LOGIC_TIMEOUT_MS + 5);
    await rejectionExpectation;

    expect(workers).toHaveLength(1);
    expect(workers[0].terminated).toBe(true);
    expect(pool.stats()).toMatchObject({
      totalWorkers: 0,
      terminatedCount: 1,
    });

    // Subsequent healthy widget MUST spin up a brand new worker and succeed
    const goodResult = await pool.runTask<Record<string, unknown>>(
      {
        mode: 'onEvent',
        code: 'export function onEvent() { return { healthy: true }; }',
        event: makeEvent('t', {}),
        state: {},
        config: {},
      },
      (data, resolve, reject) => {
        if (data.ok) resolve(data.nextState ?? {});
        else reject(new Error(data.error));
      },
    );

    expect(goodResult).toEqual({ healthy: true });
    expect(workers).toHaveLength(2);
    expect(workers[1].terminated).toBe(false);
    pool.dispose();
  });

  it('terminates crashed (onerror) and stuck-startup workers without affecting queued healthy tasks', async () => {
    vi.useFakeTimers();
    const workers: SimulatedLogicWorker[] = [];
    const modes: Array<'crash-on-msg' | 'hang-before-start' | 'normal'> = [
      'crash-on-msg',
      'hang-before-start',
      'normal',
    ];

    const pool = new LogicWorkerPool({
      maxWorkers: 1,
      startupTimeoutMs: 200,
      createWorker: () => {
        const w = new SimulatedLogicWorker(modes.shift() ?? 'normal');
        workers.push(w);
        return w;
      },
    });

    const p1 = pool.runTask(
      { mode: 'onEvent', code: 'export function onEvent() { return {}; }', event: makeEvent('t', {}), state: {}, config: {} },
      (data, resolve, reject) => (data.ok ? resolve(data.nextState) : reject(new Error(data.error))),
    );
    const p2 = pool.runTask(
      { mode: 'onEvent', code: 'export function onEvent() { return {}; }', event: makeEvent('t', {}), state: {}, config: {} },
      (data, resolve, reject) => (data.ok ? resolve(data.nextState) : reject(new Error(data.error))),
    );
    const p3 = pool.runTask<Record<string, unknown>>(
      { mode: 'onEvent', code: 'export function onEvent() { return { ok: 3 }; }', event: makeEvent('t', {}), state: {}, config: {} },
      (data, resolve, reject) =>
        data.ok ? resolve(data.nextState ?? {}) : reject(new Error(data.error)),
    );

    const p1Check = expect(p1).rejects.toThrow('simulated fatal worker crash');
    const p2Check = expect(p2).rejects.toThrow('logic.js worker failed to start within 200ms');

    await vi.advanceTimersByTimeAsync(250);
    await p1Check;
    await p2Check;
    await expect(p3).resolves.toEqual({ ok: 3 });

    expect(workers).toHaveLength(3);
    expect(workers[0].terminated).toBe(true);
    expect(workers[1].terminated).toBe(true);
    expect(workers[2].terminated).toBe(false);
    pool.dispose();
  });

  it('reclaims idle workers after idleTimeoutMs', async () => {
    vi.useFakeTimers();
    const workers: SimulatedLogicWorker[] = [];
    const pool = new LogicWorkerPool({
      maxWorkers: 2,
      idleTimeoutMs: 5000,
      createWorker: () => {
        const w = new SimulatedLogicWorker('normal');
        workers.push(w);
        return w;
      },
    });

    await pool.runTask(
      { mode: 'onEvent', code: 'export function onEvent() { return { a: 1 }; }', event: makeEvent('t', {}), state: {}, config: {} },
      (data, resolve) => resolve(data.nextState),
    );
    expect(pool.stats().totalWorkers).toBe(1);
    expect(workers[0].terminated).toBe(false);

    await vi.advanceTimersByTimeAsync(5000);
    expect(pool.stats().totalWorkers).toBe(0);
    expect(workers[0].terminated).toBe(true);
    pool.dispose();
  });

  it('keeps runLogicInSandbox and runToContextInSandbox signatures compatible while pooling workers', async () => {
    const created: SimulatedLogicWorker[] = [];
    class StubWorker extends SimulatedLogicWorker {
      constructor() {
        super('normal');
        created.push(this);
      }
    }
    vi.stubGlobal('Worker', StubWorker);

    const code = `
      export function onEvent(event, state) {
        return { value: (state.value || 0) + (event.payload.step || 1) };
      }
      export function toContext(state) {
        return { summary: 'val=' + state.value };
      }
    `;

    const s1 = await runLogicInSandbox(code, makeEvent('system.pulse', { step: 3 }), { value: 1 });
    const s2 = await runLogicInSandbox(code, makeEvent('system.pulse', { step: 4 }), s1);
    const ctx = await runToContextInSandbox(code, s2, {});

    expect(s1).toEqual({ value: 4 });
    expect(s2).toEqual({ value: 8 });
    expect(ctx.ok).toBe(true);
    expect(ctx.hasToContext).toBe(true);
    expect(ctx.context).toEqual({ summary: 'val=8' });

    // Single worker created and reused across both runLogicInSandbox and runToContextInSandbox
    expect(created).toHaveLength(1);
    expect(created[0].cacheHits).toEqual([false, true, true]);
    expect(getLogicWorkerPoolStats()).toMatchObject({
      totalWorkers: 1,
      createdCount: 1,
      reusedCount: 2,
    });
    expect(DEFAULT_LOGIC_WORKER_POOL_SIZE).toBeGreaterThanOrEqual(2);
  });

  it('preempts a real infinite loop inside a worker thread within 50ms and recovers cleanly', async () => {
    const pool = new LogicWorkerPool({
      maxWorkers: 1,
      execTimeoutMs: LOGIC_TIMEOUT_MS,
      startupTimeoutMs: 2000,
      createWorker: createRealNodeThreadLogicWorker,
    });

    try {
      // Warm up the worker with a normal event
      const ok1 = await pool.runTask<Record<string, unknown>>(
        {
          mode: 'onEvent',
          code: 'export function onEvent(e) { return { step: e.payload.step }; }',
          event: makeEvent('tick', { step: 1 }),
          state: {},
          config: {},
        },
        (data, resolve, reject) =>
          data.ok ? resolve(data.nextState ?? {}) : reject(new Error(data.error)),
      );
      expect(ok1).toEqual({ step: 1 });

      // Trigger real infinite loop -> must terminate dirty thread in ~50ms
      const t0 = performance.now();
      await expect(
        pool.runTask(
          {
            mode: 'onEvent',
            code: 'export function onEvent() { while (true) {} }',
            event: makeEvent('evil', {}),
            state: {},
            config: {},
          },
          (data, resolve, reject) =>
            data.ok ? resolve(data.nextState) : reject(new Error(data.error)),
        ),
      ).rejects.toThrow(`logic.js exceeded ${LOGIC_TIMEOUT_MS}ms execution timeout`);
      const elapsed = performance.now() - t0;
      expect(elapsed).toBeLessThan(400);

      // Next normal widget runs on a brand new thread and succeeds
      const ok2 = await pool.runTask<Record<string, unknown>>(
        {
          mode: 'onEvent',
          code: 'export function onEvent(e) { return { recovered: e.payload.ok }; }',
          event: makeEvent('tick', { ok: true }),
          state: {},
          config: {},
        },
        (data, resolve, reject) =>
          data.ok ? resolve(data.nextState ?? {}) : reject(new Error(data.error)),
      );
      expect(ok2).toEqual({ recovered: true });
      expect(pool.stats().createdCount).toBe(2);
      expect(pool.stats().terminatedCount).toBe(1);
    } finally {
      pool.dispose();
    }
  });
});

describe('L1: WidgetStatePersistenceQueue debounce, flush, immediate & delete cancellation', () => {
  it('coalesces rapid updates for the same widgetId into a single write with the latest state', () => {
    vi.useFakeTimers();
    const writes: Array<{ widgetId: string; state: Record<string, unknown> }> = [];
    const queue = new WidgetStatePersistenceQueue((widgetId, state) => {
      writes.push({ widgetId, state });
    });

    queue.schedule('com.pulsehub.cpu', { cpu: 10 });
    vi.advanceTimersByTime(1000);
    queue.schedule('com.pulsehub.cpu', { cpu: 25 });
    vi.advanceTimersByTime(1000);
    queue.schedule('com.pulsehub.cpu', { cpu: 42 });

    // Still inside trailing 2500ms window after latest update
    vi.advanceTimersByTime(DEFAULT_WIDGET_STATE_PERSIST_DEBOUNCE_MS - 1);
    expect(writes).toHaveLength(0);
    expect(queue.hasPending('com.pulsehub.cpu')).toBe(true);

    // Window elapses -> single IPC write with latest state only
    vi.advanceTimersByTime(1);
    expect(writes).toEqual([{ widgetId: 'com.pulsehub.cpu', state: { cpu: 42 } }]);
    expect(queue.pendingCount()).toBe(0);
  });

  it('tracks different widgetIds independently and checkpoints continuous 2s streams at maxWaitMs', () => {
    vi.useFakeTimers();
    const writes: Array<{ widgetId: string; state: Record<string, unknown> }> = [];
    const queue = new WidgetStatePersistenceQueue(
      (widgetId, state) => {
        writes.push({ widgetId, state });
      },
      { debounceMs: 2500, maxWaitMs: 10_000 },
    );

    // Continuous 2s stream on widget-a (faster than 2500ms debounce)
    queue.schedule('widget-a', { tick: 1 });
    queue.schedule('widget-b', { status: 'ok' });

    vi.advanceTimersByTime(2000);
    queue.schedule('widget-a', { tick: 2 });
    // widget-b flushes at t=2500ms while widget-a keeps coalescing
    vi.advanceTimersByTime(500);
    expect(writes).toEqual([{ widgetId: 'widget-b', state: { status: 'ok' } }]);

    vi.advanceTimersByTime(1500); // t=4000
    queue.schedule('widget-a', { tick: 3 });
    vi.advanceTimersByTime(2000); // t=6000
    queue.schedule('widget-a', { tick: 4 });
    vi.advanceTimersByTime(2000); // t=8000
    queue.schedule('widget-a', { tick: 5 });
    expect(writes).toHaveLength(1);

    // At t=10000ms (maxWaitMs reached), widget-a checkpoints once instead of starving forever
    vi.advanceTimersByTime(2000);
    expect(writes).toEqual([
      { widgetId: 'widget-b', state: { status: 'ok' } },
      { widgetId: 'widget-a', state: { tick: 5 } },
    ]);
  });

  it('supports { immediate: true } and cancels any stale pending debounced write', () => {
    vi.useFakeTimers();
    const writes: Array<{ widgetId: string; state: Record<string, unknown> }> = [];
    const queue = new WidgetStatePersistenceQueue((widgetId, state) => {
      writes.push({ widgetId, state });
    });

    queue.schedule('w-1', { step: 'stale-debounced' });
    queue.schedule('w-1', { step: 'explicit-user-edit' }, { immediate: true });

    expect(writes).toEqual([{ widgetId: 'w-1', state: { step: 'explicit-user-edit' } }]);
    expect(queue.hasPending('w-1')).toBe(false);

    // Advancing past debounce window must NOT replay the cancelled stale write
    vi.advanceTimersByTime(15_000);
    expect(writes).toHaveLength(1);
  });

  it('cancels pending writes on widget deletion and prunes remotely removed widgets', async () => {
    vi.useFakeTimers();
    const writes: Array<{ widgetId: string; state: Record<string, unknown> }> = [];
    const queue = new WidgetStatePersistenceQueue((widgetId, state) => {
      writes.push({ widgetId, state });
    });

    queue.schedule('w-keep', { v: 1 });
    queue.schedule('w-delete', { v: 2 });
    queue.schedule('w-remote-delete', { v: 3 });

    // Local delete cancels pending timer immediately
    expect(queue.cancel('w-delete')).toBe(true);
    expect(queue.cancel('w-delete')).toBe(false);

    // Remote hub.widget.deleted bus event also cancels pending write before reload
    const loadWidgets = vi.fn(async () => {});
    const handled = await dispatchHubSystemEvent(
      makeEvent('hub.widget.deleted', { widgetId: 'w-remote-delete' }),
      {
        applyHitlSnapshot: vi.fn(),
        cancelPendingWidgetState: (id) => queue.cancel(id),
        loadCanvases: vi.fn(async () => {}),
        loadWidgets,
        refreshNotificationData: vi.fn(async () => {}),
      },
    );
    expect(handled).toBe(true);
    expect(loadWidgets).toHaveBeenCalledTimes(1);
    expect(queue.hasPending('w-remote-delete')).toBe(false);

    // Only w-keep survives and flushes
    vi.advanceTimersByTime(DEFAULT_WIDGET_STATE_PERSIST_DEBOUNCE_MS);
    expect(writes).toEqual([{ widgetId: 'w-keep', state: { v: 1 } }]);

    // pruneNotIn removes any leftover unknown widget IDs
    queue.schedule('w-keep', { v: 10 });
    queue.schedule('w-ghost', { v: 99 });
    expect(queue.pruneNotIn(new Set(['w-keep']))).toBe(1);
    expect(queue.hasPending('w-ghost')).toBe(false);
    expect(queue.flush()).toBe(1);
    expect(writes).toEqual([
      { widgetId: 'w-keep', state: { v: 1 } },
      { widgetId: 'w-keep', state: { v: 10 } },
    ]);
  });

  it('auto-flushes pending writes on visibilitychange(hidden), beforeunload, pagehide, and unmount', () => {
    vi.useFakeTimers();
    const writes: Array<{ widgetId: string; state: Record<string, unknown> }> = [];
    const queue = new WidgetStatePersistenceQueue((widgetId, state) => {
      writes.push({ widgetId, state });
    });

    const docListeners = new Map<string, Set<() => void>>();
    const winListeners = new Map<string, Set<() => void>>();
    const mockDoc = {
      visibilityState: 'visible',
      addEventListener(type: string, fn: () => void) {
        if (!docListeners.has(type)) docListeners.set(type, new Set());
        docListeners.get(type)?.add(fn);
      },
      removeEventListener(type: string, fn: () => void) {
        docListeners.get(type)?.delete(fn);
      },
    };
    const mockWin = {
      addEventListener(type: string, fn: () => void) {
        if (!winListeners.has(type)) winListeners.set(type, new Set());
        winListeners.get(type)?.add(fn);
      },
      removeEventListener(type: string, fn: () => void) {
        winListeners.get(type)?.delete(fn);
      },
    };

    const cleanup = bindWidgetStateFlushLifecycle(() => {
      queue.flush();
    }, { doc: mockDoc, win: mockWin });

    // visibilityState === 'visible' does not flush
    queue.schedule('w-1', { step: 1 });
    for (const fn of docListeners.get('visibilitychange') ?? []) fn();
    expect(writes).toHaveLength(0);

    // visibilityState === 'hidden' flushes immediately
    mockDoc.visibilityState = 'hidden';
    for (const fn of docListeners.get('visibilitychange') ?? []) fn();
    expect(writes).toEqual([{ widgetId: 'w-1', state: { step: 1 } }]);

    // beforeunload flushes immediately
    queue.schedule('w-2', { step: 2 });
    for (const fn of winListeners.get('beforeunload') ?? []) fn();
    expect(writes).toEqual([
      { widgetId: 'w-1', state: { step: 1 } },
      { widgetId: 'w-2', state: { step: 2 } },
    ]);

    // pagehide flushes immediately
    queue.schedule('w-3', { step: 3 });
    for (const fn of winListeners.get('pagehide') ?? []) fn();
    expect(writes).toHaveLength(3);

    // Unmount cleanup flushes remaining pending state and detaches listeners
    queue.schedule('w-4', { step: 4 });
    cleanup();
    expect(writes).toHaveLength(4);
    expect(writes[3]).toEqual({ widgetId: 'w-4', state: { step: 4 } });
    expect(docListeners.get('visibilitychange')?.size).toBe(0);
    expect(winListeners.get('beforeunload')?.size).toBe(0);
    expect(winListeners.get('pagehide')?.size).toBe(0);

    // Advancing timers later does not re-write anything already flushed
    vi.advanceTimersByTime(10_000);
    expect(writes).toHaveLength(4);
  });
});
