/// <reference lib="webworker" />

// Isolated Frontend Logic Worker Sandbox (No network, no DOM, frozen prototypes).

export interface LogicRequestMeta {
  locale?: string;
}

interface LogicRequest {
  requestId: string;
  code: string;
  event: unknown;
  state: Record<string, unknown>;
  config: Record<string, unknown>;
  meta?: LogicRequestMeta;
}

const g = self as unknown as Record<string, unknown>;
const blockedGlobals = [
  'fetch',
  'XMLHttpRequest',
  'WebSocket',
  'EventSource',
  'importScripts',
  'indexedDB',
  'caches',
];
for (const name of blockedGlobals) {
  try {
    Object.defineProperty(g, name, {
      value: undefined,
      writable: false,
      configurable: false,
    });
  } catch {
    // Some runtimes lock globals natively
  }
}

Object.freeze(Object.prototype);
Object.freeze(Array.prototype);

function compileOnEvent(
  code: string,
): (
  event: unknown,
  state: Record<string, unknown>,
  config: Record<string, unknown>,
  meta: LogicRequestMeta,
) => unknown {
  const transformed = code
    .replace(/\bexport\s+default\s+function\s+onEvent\b/g, 'function onEvent')
    .replace(/\bexport\s+function\s+onEvent\b/g, 'function onEvent')
    .replace(/\bexport\s+(?:const|let|var)\s+onEvent\s*=/g, 'var onEvent =');
  const factory = new Function(
    'fetch',
    'XMLHttpRequest',
    'WebSocket',
    'EventSource',
    'importScripts',
    'self',
    'globalThis',
    `"use strict";\n${transformed}\nreturn typeof onEvent === 'function' ? onEvent : null;`,
  );
  const fn = factory(undefined, undefined, undefined, undefined, undefined, undefined, undefined) as
    | ((
        event: unknown,
        state: Record<string, unknown>,
        config: Record<string, unknown>,
        meta: LogicRequestMeta,
      ) => unknown)
    | null;
  if (!fn) {
    throw new Error('logic.js must export function onEvent(event, state, config, meta)');
  }
  return fn;
}

self.onmessage = (msg: MessageEvent<LogicRequest>) => {
  const { requestId, code, event, state, config, meta } = msg.data;
  self.postMessage({ requestId, type: 'started' });
  const t0 = performance.now();
  try {
    const onEvent = compileOnEvent(code);
    const nextState = onEvent(event, state ?? {}, config ?? {}, meta ?? {});
    const durationMs = performance.now() - t0;
    if (nextState === null || typeof nextState !== 'object' || Array.isArray(nextState)) {
      throw new Error('logic.js onEvent(event, state, config) must return a plain state object');
    }
    self.postMessage({ requestId, type: 'result', ok: true, nextState, durationMs });
  } catch (err) {
    const durationMs = performance.now() - t0;
    self.postMessage({
      requestId,
      type: 'result',
      ok: false,
      durationMs,
      error: err instanceof Error ? err.message : String(err),
      stack: err instanceof Error ? err.stack : undefined,
    });
  }
};
