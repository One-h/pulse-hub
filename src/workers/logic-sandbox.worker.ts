/// <reference lib="webworker" />

// Isolated Frontend Logic Worker Sandbox (No network, no DOM, frozen prototypes).

interface LogicRequest {
  requestId: string;
  code: string;
  event: unknown;
  state: Record<string, unknown>;
  config: Record<string, unknown>;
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
): (event: unknown, state: Record<string, unknown>, config: Record<string, unknown>) => unknown {
  const transformed = code.replace(/export\s+function\s+onEvent/g, 'function onEvent');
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
    | ((event: unknown, state: Record<string, unknown>, config: Record<string, unknown>) => unknown)
    | null;
  if (!fn) {
    throw new Error('logic.js must export function onEvent(event, state, config)');
  }
  return fn;
}

self.onmessage = (msg: MessageEvent<LogicRequest>) => {
  const { requestId, code, event, state, config } = msg.data;
  self.postMessage({ requestId, type: 'started' });
  try {
    const onEvent = compileOnEvent(code);
    const nextState = onEvent(event, state ?? {}, config ?? {});
    self.postMessage({ requestId, type: 'result', ok: true, nextState });
  } catch (err) {
    self.postMessage({
      requestId,
      type: 'result',
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    });
  }
};
