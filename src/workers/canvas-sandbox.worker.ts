/// <reference lib="webworker" />

import { FrameBudgetController } from '../canvas-runtime/FrameBudgetController';
import { THEMES, type DesignTokens } from '../theme/tokens';

interface InitMsg {
  type: 'init';
  canvas: OffscreenCanvas;
  code: string;
  width: number;
  height: number;
  dpr: number;
  state: Record<string, unknown>;
  tokens: DesignTokens;
}

interface TokensMsg {
  type: 'tokens';
  tokens: DesignTokens;
}

interface StateMsg {
  type: 'state';
  state: Record<string, unknown>;
}

interface VisibilityMsg {
  type: 'visibility';
  hidden: boolean;
  lowPower?: boolean;
}

interface PingMsg {
  type: 'ping';
  id: number;
}

interface SnapshotMsg {
  type: 'snapshot';
}

type InboundMsg = InitMsg | StateMsg | VisibilityMsg | PingMsg | SnapshotMsg | TokensMsg;

const g = self as unknown as Record<string, unknown>;
for (const name of [
  'fetch',
  'XMLHttpRequest',
  'WebSocket',
  'EventSource',
  'importScripts',
  'indexedDB',
  'caches',
]) {
  try {
    Object.defineProperty(g, name, {
      value: undefined,
      writable: false,
      configurable: false,
    });
  } catch {
    // Ignore locked globals
  }
}

let offscreenCanvas: OffscreenCanvas | null = null;
let ctx: OffscreenCanvasRenderingContext2D | null = null;
let currentState: Record<string, unknown> = {};
let meta: {
  width: number;
  height: number;
  dpr: number;
  theme: string;
  tokens: DesignTokens;
} = {
  width: 320,
  height: 180,
  dpr: 1,
  theme: 'obsidian',
  tokens: THEMES.obsidian,
};
let renderFn:
  | ((
      c: OffscreenCanvasRenderingContext2D,
      s: Record<string, unknown>,
      dt: number,
      m: typeof meta,
    ) => boolean)
  | null = null;

const budget = new FrameBudgetController();
let rafHandle: number | null = null;
let lastFrameTs = 0;
let lowPowerMode = false;

function compileView(code: string): {
  setup?: (c: OffscreenCanvasRenderingContext2D, s: Record<string, unknown>, m: typeof meta) => void;
  render: NonNullable<typeof renderFn>;
} {
  const transformed = code
    .replace(/export\s+function\s+setup/g, 'function setup')
    .replace(/export\s+function\s+render/g, 'function render');
  const factory = new Function(
    'fetch',
    'XMLHttpRequest',
    'WebSocket',
    'EventSource',
    'importScripts',
    'self',
    'globalThis',
    `"use strict";\n${transformed}\nreturn { setup: typeof setup === 'function' ? setup : undefined, render: typeof render === 'function' ? render : null };`,
  );
  const compiled = factory(
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
  ) as {
    setup?: (c: OffscreenCanvasRenderingContext2D, s: Record<string, unknown>, m: typeof meta) => void;
    render: typeof renderFn;
  };
  if (!compiled.render) {
    throw new Error('view.js must export function render(ctx, state, dt, meta)');
  }
  return { setup: compiled.setup, render: compiled.render };
}

function scheduleLoop(): void {
  if (rafHandle !== null || !budget.shouldScheduleNextFrame()) {
    return;
  }
  rafHandle = self.requestAnimationFrame(tick);
}

function tick(now: number): void {
  rafHandle = null;
  if (!ctx || !renderFn || !budget.shouldScheduleNextFrame()) {
    return;
  }

  const baseMinInterval = budget.getMinFrameIntervalMs();
  const minInterval = lowPowerMode ? Math.max(baseMinInterval, 1000 / 15) : baseMinInterval;
  const elapsed = lastFrameTs === 0 ? 16.6 : now - lastFrameTs;
  if (lastFrameTs !== 0 && elapsed < minInterval * 0.9) {
    scheduleLoop();
    return;
  }

  const t0 = performance.now();
  let needsNext = false;
  try {
    needsNext = Boolean(renderFn(ctx, currentState, elapsed, meta));
  } catch (err) {
    self.postMessage({
      type: 'error',
      error: err instanceof Error ? err.message : String(err),
    });
    return;
  }
  const durationMs = performance.now() - t0;
  lastFrameTs = now;

  const snap = budget.recordFrame(durationMs, needsNext);
  self.postMessage({
    type: 'metrics',
    fps: snap.fpsTier,
    durationMs,
    warning: snap.performanceWarning,
  });

  if (budget.shouldScheduleNextFrame()) {
    scheduleLoop();
  }
}

self.onmessage = (ev: MessageEvent<InboundMsg>) => {
  const msg = ev.data;
  if (msg.type === 'ping') {
    self.postMessage({ type: 'pong', id: msg.id });
    return;
  }

  if (msg.type === 'snapshot') {
    if (offscreenCanvas && typeof offscreenCanvas.transferToImageBitmap === 'function') {
      const bitmap = offscreenCanvas.transferToImageBitmap();
      self.postMessage({ type: 'snapshot', bitmap }, [bitmap]);
    }
    return;
  }

  if (msg.type === 'init') {
    try {
      offscreenCanvas = msg.canvas;
      meta = {
        width: msg.width,
        height: msg.height,
        dpr: msg.dpr,
        theme: msg.tokens?.id ?? 'obsidian',
        tokens: msg.tokens ?? THEMES.obsidian,
      };
      msg.canvas.width = Math.round(msg.width * msg.dpr);
      msg.canvas.height = Math.round(msg.height * msg.dpr);
      ctx = msg.canvas.getContext('2d');
      if (!ctx) throw new Error('OffscreenCanvas 2d context unavailable');
      ctx.scale(msg.dpr, msg.dpr);
      currentState = msg.state ?? {};

      const compiled = compileView(msg.code);
      renderFn = compiled.render;
      compiled.setup?.(ctx, currentState, meta);
      budget.wake();
      lastFrameTs = 0;
      scheduleLoop();
    } catch (err) {
      self.postMessage({
        type: 'error',
        error: err instanceof Error ? err.message : String(err),
      });
    }
    return;
  }

  if (msg.type === 'tokens') {
    meta = { ...meta, theme: msg.tokens.id, tokens: msg.tokens };
    budget.wake();
    lastFrameTs = 0;
    scheduleLoop();
    return;
  }

  if (msg.type === 'state') {
    currentState = msg.state ?? {};
    budget.wake();
    lastFrameTs = 0;
    scheduleLoop();
    return;
  }

  if (msg.type === 'visibility') {
    budget.setWindowHidden(msg.hidden);
    if (typeof msg.lowPower === 'boolean') {
      lowPowerMode = msg.lowPower;
    }
    if (msg.hidden && rafHandle !== null) {
      self.cancelAnimationFrame(rafHandle);
      rafHandle = null;
    } else if (!msg.hidden && budget.shouldScheduleNextFrame()) {
      scheduleLoop();
    }
  }
};
