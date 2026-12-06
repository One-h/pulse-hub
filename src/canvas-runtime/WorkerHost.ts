import type { BusEvent, SandboxContextResult } from '../generated/protocol';
import { getCurrentLocale } from '../i18n';

export interface LogicExecutionMeta {
  locale?: string;
}

export const LOGIC_TIMEOUT_MS = 50;
export const WORKER_STARTUP_TIMEOUT_MS = 1000;
export const WORKER_HEARTBEAT_TIMEOUT_MS = 500;
export const MAX_ACTIVE_CANVAS_WORKERS = 5;

interface LogicWorkerResponse {
  requestId: string;
  type?: 'started' | 'result';
  ok?: boolean;
  nextState?: Record<string, unknown>;
  hasToContext?: boolean;
  context?: unknown;
  durationMs?: number;
  error?: string;
  stack?: string;
}

function runLogicWorkerTask<T>(
  requestPayload: Record<string, unknown>,
  onResult: (data: LogicWorkerResponse, resolve: (val: T) => void, reject: (err: Error) => void) => void,
  meta?: LogicExecutionMeta,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('../workers/logic-sandbox.worker.ts', import.meta.url), {
      type: 'module',
    });
    const requestId = `${Date.now()}-${Math.random()}`;
    let execTimer: number | null = null;

    const cleanup = () => {
      window.clearTimeout(startupTimer);
      if (execTimer !== null) {
        window.clearTimeout(execTimer);
        execTimer = null;
      }
      worker.terminate();
    };

    const startupTimer = window.setTimeout(() => {
      cleanup();
      reject(new Error(`logic.js worker failed to start within ${WORKER_STARTUP_TIMEOUT_MS}ms`));
    }, WORKER_STARTUP_TIMEOUT_MS);

    worker.onmessage = (ev: MessageEvent<LogicWorkerResponse>) => {
      if (ev.data.requestId !== requestId) return;

      if (ev.data.type === 'started') {
        window.clearTimeout(startupTimer);
        if (execTimer === null) {
          execTimer = window.setTimeout(() => {
            cleanup();
            reject(new Error(`logic.js exceeded ${LOGIC_TIMEOUT_MS}ms execution timeout`));
          }, LOGIC_TIMEOUT_MS);
        }
        return;
      }

      cleanup();
      onResult(ev.data, resolve, reject);
    };

    worker.onerror = (err) => {
      cleanup();
      reject(new Error(err.message || 'logic worker crashed'));
    };

    const resolvedMeta: LogicExecutionMeta = {
      locale: meta?.locale ?? getCurrentLocale(),
    };
    worker.postMessage({ requestId, ...requestPayload, meta: resolvedMeta });
  });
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
