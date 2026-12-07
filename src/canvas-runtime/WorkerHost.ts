import type { BusEvent, SandboxContextResult } from '../generated/protocol';
import { getCurrentLocale } from '../i18n';

export interface LogicExecutionMeta {
  locale?: string;
}

export const LOGIC_TIMEOUT_MS = 50;
export const WORKER_STARTUP_TIMEOUT_MS = 1000;
export const WORKER_HEARTBEAT_TIMEOUT_MS = 500;
export const MAX_ACTIVE_CANVAS_WORKERS = 5;
export const DEFAULT_LOGIC_WORKER_POOL_SIZE = 3;
export const DEFAULT_LOGIC_WORKER_IDLE_MS = 60_000;

export interface LogicWorkerResponse {
  requestId: string;
  type?: 'started' | 'result';
  ok?: boolean;
  nextState?: Record<string, unknown>;
  hasToContext?: boolean;
  context?: unknown;
  cacheHit?: boolean;
  durationMs?: number;
  error?: string;
  stack?: string;
}

export interface LogicWorkerLike {
  onmessage: ((ev: MessageEvent<LogicWorkerResponse>) => void) | null;
  onerror: ((err: ErrorEvent | { message?: string }) => void) | null;
  onmessageerror?: ((ev: MessageEvent) => void) | null;
  postMessage: (message: unknown) => void;
  terminate: () => void;
}

export interface LogicWorkerPoolOptions {
  maxWorkers?: number;
  idleTimeoutMs?: number;
  execTimeoutMs?: number;
  startupTimeoutMs?: number;
  createWorker?: () => LogicWorkerLike;
}

export interface LogicWorkerPoolStats {
  totalWorkers: number;
  busyWorkers: number;
  idleWorkers: number;
  queuedTasks: number;
  createdCount: number;
  terminatedCount: number;
  reusedCount: number;
}

type TimerHandle = ReturnType<typeof globalThis.setTimeout>;

interface QueuedLogicTask<T> {
  requestPayload: Record<string, unknown>;
  onResult: (
    data: LogicWorkerResponse,
    resolve: (val: T) => void,
    reject: (err: Error) => void,
  ) => void;
  meta?: LogicExecutionMeta;
  resolve: (val: T) => void;
  reject: (err: Error) => void;
}

interface ActiveSlotTask {
  requestId: string;
  task: QueuedLogicTask<unknown>;
  startupTimer: TimerHandle | null;
  execTimer: TimerHandle | null;
}

interface PooledWorkerSlot {
  worker: LogicWorkerLike;
  busy: boolean;
  idleTimer: TimerHandle | null;
  activeTask: ActiveSlotTask | null;
}

function createDefaultLogicWorker(): LogicWorkerLike {
  return new Worker(new URL('../workers/logic-sandbox.worker.ts', import.meta.url), {
    type: 'module',
  }) as unknown as LogicWorkerLike;
}

/**
 * Reusable pool of isolated Logic Sandbox Web Workers.
 * - Lazily spawns up to `maxWorkers` workers and reuses them across events.
 * - Preserves strict 50ms execution timeout preemption and crash isolation:
 *   any timed-out or crashed worker is immediately `terminate()`d and evicted
 *   so subsequent widget executions always run in a clean worker.
 * - Reclaims idle workers after `idleTimeoutMs` to keep idle RSS low.
 */
export class LogicWorkerPool {
  private readonly maxWorkers: number;
  private readonly idleTimeoutMs: number;
  private readonly execTimeoutMs: number;
  private readonly startupTimeoutMs: number;
  private readonly createWorker: () => LogicWorkerLike;

  private readonly slots = new Set<PooledWorkerSlot>();
  private readonly queue: QueuedLogicTask<unknown>[] = [];
  private requestSeq = 0;
  private createdCount = 0;
  private terminatedCount = 0;
  private reusedCount = 0;

  constructor(options: LogicWorkerPoolOptions = {}) {
    this.maxWorkers = Math.max(1, Math.floor(options.maxWorkers ?? DEFAULT_LOGIC_WORKER_POOL_SIZE));
    this.idleTimeoutMs = Math.max(0, Math.floor(options.idleTimeoutMs ?? DEFAULT_LOGIC_WORKER_IDLE_MS));
    this.execTimeoutMs = Math.max(1, Math.floor(options.execTimeoutMs ?? LOGIC_TIMEOUT_MS));
    this.startupTimeoutMs = Math.max(
      1,
      Math.floor(options.startupTimeoutMs ?? WORKER_STARTUP_TIMEOUT_MS),
    );
    this.createWorker = options.createWorker ?? createDefaultLogicWorker;
  }

  runTask<T>(
    requestPayload: Record<string, unknown>,
    onResult: (
      data: LogicWorkerResponse,
      resolve: (val: T) => void,
      reject: (err: Error) => void,
    ) => void,
    meta?: LogicExecutionMeta,
  ): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const queued: QueuedLogicTask<T> = {
        requestPayload,
        onResult,
        meta,
        resolve,
        reject,
      };
      this.queue.push(queued as QueuedLogicTask<unknown>);
      this.pumpQueue();
    });
  }

  stats(): LogicWorkerPoolStats {
    let busyWorkers = 0;
    for (const slot of this.slots) {
      if (slot.busy) busyWorkers += 1;
    }
    return {
      totalWorkers: this.slots.size,
      busyWorkers,
      idleWorkers: this.slots.size - busyWorkers,
      queuedTasks: this.queue.length,
      createdCount: this.createdCount,
      terminatedCount: this.terminatedCount,
      reusedCount: this.reusedCount,
    };
  }

  dispose(): void {
    const pending = this.queue.splice(0, this.queue.length);
    for (const task of pending) {
      task.reject(new Error('logic worker pool disposed'));
    }
    for (const slot of Array.from(this.slots)) {
      this.destroySlot(slot, new Error('logic worker pool disposed'), false);
    }
  }

  private pumpQueue(): void {
    while (this.queue.length > 0) {
      const idleSlot = this.findIdleSlot();
      if (idleSlot) {
        this.clearIdleTimer(idleSlot);
        const task = this.queue.shift();
        if (!task) break;
        this.reusedCount += 1;
        this.dispatchToSlot(idleSlot, task);
        continue;
      }

      if (this.slots.size >= this.maxWorkers) {
        break;
      }

      const task = this.queue.shift();
      if (!task) break;

      let slot: PooledWorkerSlot;
      try {
        slot = this.spawnSlot();
      } catch (err) {
        task.reject(err instanceof Error ? err : new Error(String(err)));
        continue;
      }
      this.dispatchToSlot(slot, task);
    }
  }

  private findIdleSlot(): PooledWorkerSlot | null {
    for (const slot of this.slots) {
      if (!slot.busy) {
        return slot;
      }
    }
    return null;
  }

  private spawnSlot(): PooledWorkerSlot {
    const worker = this.createWorker();
    const slot: PooledWorkerSlot = {
      worker,
      busy: false,
      idleTimer: null,
      activeTask: null,
    };

    worker.onmessage = (ev: MessageEvent<LogicWorkerResponse>) => {
      this.handleWorkerMessage(slot, ev);
    };

    worker.onerror = (err) => {
      const message =
        err && typeof err === 'object' && 'message' in err && typeof err.message === 'string' && err.message
          ? err.message
          : 'logic worker crashed';
      this.destroySlot(slot, new Error(message), true);
    };

    if ('onmessageerror' in worker) {
      worker.onmessageerror = () => {
        this.destroySlot(slot, new Error('logic worker crashed'), true);
      };
    }

    this.slots.add(slot);
    this.createdCount += 1;
    return slot;
  }

  private dispatchToSlot(slot: PooledWorkerSlot, task: QueuedLogicTask<unknown>): void {
    const requestId = `${Date.now()}-${++this.requestSeq}`;
    slot.busy = true;
    const active: ActiveSlotTask = {
      requestId,
      task,
      startupTimer: null,
      execTimer: null,
    };
    slot.activeTask = active;

    active.startupTimer = globalThis.setTimeout(() => {
      if (slot.activeTask !== active) return;
      this.destroySlot(
        slot,
        new Error(`logic.js worker failed to start within ${this.startupTimeoutMs}ms`),
        true,
      );
    }, this.startupTimeoutMs);

    const resolvedMeta: LogicExecutionMeta = {
      locale: task.meta?.locale ?? getCurrentLocale(),
    };

    try {
      slot.worker.postMessage({ requestId, ...task.requestPayload, meta: resolvedMeta });
    } catch (err) {
      this.clearTaskTimers(active);
      slot.activeTask = null;
      slot.busy = false;
      task.reject(err instanceof Error ? err : new Error(String(err)));
      this.releaseSlot(slot);
    }
  }

  private handleWorkerMessage(slot: PooledWorkerSlot, ev: MessageEvent<LogicWorkerResponse>): void {
    const active = slot.activeTask;
    if (!active || !ev.data || ev.data.requestId !== active.requestId) {
      return;
    }

    if (ev.data.type === 'started') {
      if (active.startupTimer !== null) {
        globalThis.clearTimeout(active.startupTimer);
        active.startupTimer = null;
      }
      if (active.execTimer === null) {
        active.execTimer = globalThis.setTimeout(() => {
          if (slot.activeTask !== active) return;
          this.destroySlot(
            slot,
            new Error(`logic.js exceeded ${this.execTimeoutMs}ms execution timeout`),
            true,
          );
        }, this.execTimeoutMs);
      }
      return;
    }

    this.clearTaskTimers(active);
    slot.activeTask = null;
    slot.busy = false;

    try {
      active.task.onResult(ev.data, active.task.resolve, active.task.reject);
    } catch (err) {
      active.task.reject(err instanceof Error ? err : new Error(String(err)));
    }

    this.releaseSlot(slot);
  }

  private releaseSlot(slot: PooledWorkerSlot): void {
    if (!this.slots.has(slot)) return;
    if (this.queue.length > 0) {
      this.pumpQueue();
      return;
    }
    this.scheduleIdleTimer(slot);
  }

  private scheduleIdleTimer(slot: PooledWorkerSlot): void {
    this.clearIdleTimer(slot);
    if (this.idleTimeoutMs <= 0) return;
    slot.idleTimer = globalThis.setTimeout(() => {
      if (slot.busy || !this.slots.has(slot)) return;
      this.destroySlot(slot, null, false);
    }, this.idleTimeoutMs);
  }

  private clearIdleTimer(slot: PooledWorkerSlot): void {
    if (slot.idleTimer !== null) {
      globalThis.clearTimeout(slot.idleTimer);
      slot.idleTimer = null;
    }
  }

  private clearTaskTimers(active: ActiveSlotTask): void {
    if (active.startupTimer !== null) {
      globalThis.clearTimeout(active.startupTimer);
      active.startupTimer = null;
    }
    if (active.execTimer !== null) {
      globalThis.clearTimeout(active.execTimer);
      active.execTimer = null;
    }
  }

  private destroySlot(slot: PooledWorkerSlot, error: Error | null, shouldPump: boolean): void {
    if (!this.slots.has(slot)) return;
    this.slots.delete(slot);
    this.clearIdleTimer(slot);

    const active = slot.activeTask;
    slot.activeTask = null;
    slot.busy = false;
    if (active) {
      this.clearTaskTimers(active);
    }

    slot.worker.onmessage = null;
    slot.worker.onerror = null;
    if ('onmessageerror' in slot.worker) {
      slot.worker.onmessageerror = null;
    }
    try {
      slot.worker.terminate();
    } catch {
      // Ignore already-terminated workers
    }
    this.terminatedCount += 1;

    if (active && error) {
      active.task.reject(error);
    }

    if (shouldPump && this.queue.length > 0) {
      this.pumpQueue();
    }
  }
}

let defaultLogicWorkerPool: LogicWorkerPool | null = null;

function getDefaultLogicWorkerPool(): LogicWorkerPool {
  if (!defaultLogicWorkerPool) {
    defaultLogicWorkerPool = new LogicWorkerPool();
  }
  return defaultLogicWorkerPool;
}

export function getLogicWorkerPoolStats(): LogicWorkerPoolStats {
  return defaultLogicWorkerPool
    ? defaultLogicWorkerPool.stats()
    : {
        totalWorkers: 0,
        busyWorkers: 0,
        idleWorkers: 0,
        queuedTasks: 0,
        createdCount: 0,
        terminatedCount: 0,
        reusedCount: 0,
      };
}

export function disposeLogicWorkerPool(): void {
  if (defaultLogicWorkerPool) {
    defaultLogicWorkerPool.dispose();
    defaultLogicWorkerPool = null;
  }
}

function runLogicWorkerTask<T>(
  requestPayload: Record<string, unknown>,
  onResult: (
    data: LogicWorkerResponse,
    resolve: (val: T) => void,
    reject: (err: Error) => void,
  ) => void,
  meta?: LogicExecutionMeta,
): Promise<T> {
  return getDefaultLogicWorkerPool().runTask(requestPayload, onResult, meta);
}

/**
 * Execute `logic.js` `onEvent` in an isolated frontend Web Worker with strict 50ms execution timeout kill switch.
 */
export function runLogicInSandbox(
  code: string,
  event: BusEvent,
  state: Record<string, unknown>,
  config: Record<string, unknown> = {},
  meta?: LogicExecutionMeta,
): Promise<Record<string, unknown>> {
  return runLogicWorkerTask(
    { mode: 'onEvent', code, event, state, config },
    (data, resolve, reject) => {
      if (data.ok) {
        resolve(data.nextState ?? state);
      } else {
        reject(new Error(data.error ?? 'logic worker error'));
      }
    },
    meta,
  );
}

/**
 * Execute optional `logic.js` `toContext(state, config)` in an isolated Web Worker.
 * Never throws; returns structured `{ ok, hasToContext, context, durationMs, error }` for the Rust MCP bridge.
 */
export async function runToContextInSandbox(
  code: string,
  state: Record<string, unknown>,
  config: Record<string, unknown> = {},
  meta?: LogicExecutionMeta,
): Promise<SandboxContextResult> {
  const t0 = performance.now();
  try {
    return await runLogicWorkerTask<SandboxContextResult>(
      { mode: 'toContext', code, state, config },
      (data, resolve) => {
        resolve({
          ok: Boolean(data.ok),
          hasToContext: Boolean(data.hasToContext),
          context: data.context,
          durationMs: data.durationMs ?? performance.now() - t0,
          error: data.ok ? undefined : (data.error ?? 'toContext worker error'),
        });
      },
      meta,
    );
  } catch (err) {
    return {
      ok: false,
      hasToContext: true,
      context: undefined,
      durationMs: performance.now() - t0,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
