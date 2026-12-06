import type { BusEvent } from '../generated/protocol';
import { getCurrentLocale } from '../i18n';

export interface LogicExecutionMeta {
  locale?: string;
}

export const LOGIC_TIMEOUT_MS = 50;
export const WORKER_STARTUP_TIMEOUT_MS = 1000;
export const WORKER_HEARTBEAT_TIMEOUT_MS = 500;
export const MAX_ACTIVE_CANVAS_WORKERS = 5;

/**
 * Execute `logic.js` in an isolated frontend Web Worker with strict 50ms execution timeout kill switch.
 */
export function runLogicInSandbox(
  code: string,
  event: BusEvent,
  state: Record<string, unknown>,
  config: Record<string, unknown> = {},
  meta?: LogicExecutionMeta,
): Promise<Record<string, unknown>> {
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

    worker.onmessage = (
      ev: MessageEvent<{
        requestId: string;
        type?: 'started' | 'result';
        ok?: boolean;
        nextState?: Record<string, unknown>;
        durationMs?: number;
        error?: string;
        stack?: string;
      }>,
    ) => {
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
      if (ev.data.ok) {
        resolve(ev.data.nextState ?? state);
      } else {
        reject(new Error(ev.data.error ?? 'logic worker error'));
      }
    };

    worker.onerror = (err) => {
      cleanup();
      reject(new Error(err.message || 'logic worker crashed'));
    };

    const resolvedMeta: LogicExecutionMeta = {
      locale: meta?.locale ?? getCurrentLocale(),
    };
    worker.postMessage({ requestId, code, event, state, config, meta: resolvedMeta });
  });
}
