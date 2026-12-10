/// <reference lib="webworker" />

// Isolated Frontend Logic Worker Sandbox (No network, no DOM, frozen prototypes).

export interface LogicRequestMeta {
  locale?: string;
}

import {
  CompiledLogicCache,
  DEFAULT_COMPILED_LOGIC_CACHE_MAX,
} from '../canvas-runtime/logicCompiler';

interface LogicRequest {
  requestId: string;
  mode?: 'onEvent' | 'toContext';
  code: string;
  event?: unknown;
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

const compiledLogicCache = new CompiledLogicCache(DEFAULT_COMPILED_LOGIC_CACHE_MAX);

// Pre-warm V8 ICU timezone/locale tables during worker boot so widgets using
// Intl.DateTimeFormat (e.g. world-clock) do not pay a cold-start penalty inside
// the strict 50ms per-event execution budget on slower hosts.
try {
  new Intl.DateTimeFormat('en-US', {
    timeZone: 'UTC',
    weekday: 'short',
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(0);
} catch {
  // Ignore environments without full ICU support
}

self.onmessage = (msg: MessageEvent<LogicRequest>) => {
  const { requestId, mode = 'onEvent', code, event, state, config, meta } = msg.data;
  self.postMessage({ requestId, type: 'started' });
  const t0 = performance.now();
  try {
    const { module: mod, cacheHit } = compiledLogicCache.getOrCompile(code);
    const resolvedMeta: LogicRequestMeta = meta ?? {};
    if (mode === 'toContext') {
      if (typeof mod.toContext !== 'function') {
        const durationMs = performance.now() - t0;
        self.postMessage({
          requestId,
          type: 'result',
          ok: true,
          hasToContext: false,
          cacheHit,
          durationMs,
        });
        return;
      }
      const rawContext = mod.toContext(state ?? {}, config ?? {}, resolvedMeta);
      const serializedContext =
        rawContext === undefined ? null : JSON.parse(JSON.stringify(rawContext));
      const durationMs = performance.now() - t0;
      self.postMessage({
        requestId,
        type: 'result',
        ok: true,
        hasToContext: true,
        context: serializedContext,
        cacheHit,
        durationMs,
      });
      return;
    }

    if (typeof mod.onEvent !== 'function') {
      throw new Error('logic.js must export function onEvent(event, state, config)');
    }
    const nextState = mod.onEvent(event, state ?? {}, config ?? {}, resolvedMeta);
    const durationMs = performance.now() - t0;
    if (nextState === null || typeof nextState !== 'object' || Array.isArray(nextState)) {
      throw new Error('logic.js onEvent(event, state, config) must return a plain state object');
    }
    self.postMessage({ requestId, type: 'result', ok: true, nextState, cacheHit, durationMs });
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
