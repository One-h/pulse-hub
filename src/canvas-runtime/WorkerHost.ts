import type { BusEvent } from '../generated/protocol';

export const LOGIC_TIMEOUT_MS = 50;
export const WORKER_HEARTBEAT_TIMEOUT_MS = 500;
export const MAX_ACTIVE_CANVAS_WORKERS = 5;

/**
 * Execute `logic.js` in an isolated frontend Web Worker with strict 50ms timeout kill switch.
 */
export function runLogicInSandbox(
  code: string,
  event: BusEvent,
  state: Record<string, unknown>,
  config: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('../workers/logic-sandbox.worker.ts', import.meta.url), {
      type: 'module',
    });
    const requestId = `${Date.now()}-${Math.random()}`;
    const timer = window.setTimeout(() => {
      worker.terminate();
      reject(new Error(`logic.js exceeded ${LOGIC_TIMEOUT_MS}ms execution timeout`));
    }, LOGIC_TIMEOUT_MS);

    worker.onmessage = (
      ev: MessageEvent<{
        requestId: string;
        ok: boolean;
        nextState?: Record<string, unknown>;
        error?: string;
        stack?: string;
      }>,
    ) => {
      if (ev.data.requestId !== requestId) return;
      window.clearTimeout(timer);
      worker.terminate();
      if (ev.data.ok) {
        resolve(ev.data.nextState ?? state);
      } else {
        reject(new Error(ev.data.error ?? 'logic worker error'));
      }
    };

    worker.onerror = (err) => {
      window.clearTimeout(timer);
      worker.terminate();
      reject(new Error(err.message || 'logic worker crashed'));
    };

    worker.postMessage({ requestId, code, event, state, config });
  });
}
