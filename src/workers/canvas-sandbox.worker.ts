/// <reference lib="webworker" />

import { FrameBudgetController } from '../canvas-runtime/FrameBudgetController';
import { computeCanvasBackingSize } from '../canvas-runtime/Viewport';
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

interface VerifyOnceMsg {
  type: 'verify-once';
  canvas?: OffscreenCanvas;
  code: string;
  width: number;
  height: number;
  dpr: number;
  state: Record<string, unknown>;
  tokens: DesignTokens;
}

interface ResizeMsg {
  type: 'resize';
  width: number;
  height: number;
  dpr: number;
}

type InboundMsg =
  | InitMsg
  | StateMsg
  | VisibilityMsg
  | PingMsg
  | SnapshotMsg
  | TokensMsg
  | ResizeMsg
  | VerifyOnceMsg;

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

Object.freeze(Object.prototype);
Object.freeze(Array.prototype);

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

function resizeOffscreenCanvas(width: number, height: number, dpr: number): boolean {
  const next = computeCanvasBackingSize(width, height, dpr);
  const changed =
    meta.width !== next.cssWidth ||
    meta.height !== next.cssHeight ||
    meta.dpr !== next.dpr ||
    (offscreenCanvas !== null &&
      (offscreenCanvas.width !== next.pixelWidth ||
        offscreenCanvas.height !== next.pixelHeight));

  meta = {
    ...meta,
    width: next.cssWidth,
    height: next.cssHeight,
    dpr: next.dpr,
  };

  if (offscreenCanvas && changed) {
    offscreenCanvas.width = next.pixelWidth;
    offscreenCanvas.height = next.pixelHeight;
  }
  if (ctx) {
    ctx.setTransform(next.dpr, 0, 0, next.dpr, 0, 0);
  }
  return changed;
}

const budget = new FrameBudgetController();
let rafHandle: number | null = null;
let lastFrameTs = 0;
let lowPowerMode = false;

function compileView(code: string): {
  setup?: (c: OffscreenCanvasRenderingContext2D, s: Record<string, unknown>, m: typeof meta) => void;
  render: NonNullable<typeof renderFn>;
} {
  const transformed = code
    .replace(/\bexport\s+default\s+function\s+(setup|render)\b/g, 'function $1')
    .replace(/\bexport\s+function\s+(setup|render)\b/g, 'function $1')
    .replace(/\bexport\s+(?:const|let|var)\s+(setup|render)\s*=/g, 'var $1 =');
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

  if (msg.type === 'verify-once') {
    try {
      const dpr = msg.dpr || 1;
      const targetCanvas =
        msg.canvas ?? new OffscreenCanvas(Math.round(msg.width * dpr), Math.round(msg.height * dpr));
      targetCanvas.width = Math.round(msg.width * dpr);
      targetCanvas.height = Math.round(msg.height * dpr);
      const verifyCtx = targetCanvas.getContext('2d');
      if (!verifyCtx) {
        throw new Error('OffscreenCanvas 2d context unavailable');
      }
      verifyCtx.scale(dpr, dpr);
      const verifyMeta = {
        width: msg.width,
        height: msg.height,
        dpr,
        theme: msg.tokens?.id ?? 'obsidian',
        tokens: msg.tokens ?? THEMES.obsidian,
      };
      const verifyState = msg.state ?? {};
      const compiled = compileView(msg.code);
      compiled.setup?.(verifyCtx, verifyState, verifyMeta);

      const t0 = performance.now();
      const needsNextFrame = Boolean(compiled.render(verifyCtx, verifyState, 16.6, verifyMeta));
      const frameDurationMs = performance.now() - t0;

      self.postMessage({
        type: 'verify-result',
        ok: true,
        frameDurationMs,
        needsNextFrame,
      });
    } catch (err) {
      self.postMessage({
        type: 'verify-result',
        ok: false,
        frameDurationMs: 0,
        error: err instanceof Error ? err.message : String(err),
        stack: err instanceof Error ? err.stack : undefined,
      });
    }
    return;
  }

  if (msg.type === 'init') {
    try {
      offscreenCanvas = msg.canvas;
      meta = {
        ...meta,
        theme: msg.tokens?.id ?? 'obsidian',
        tokens: msg.tokens ?? THEMES.obsidian,
      };
      ctx = msg.canvas.getContext('2d');
      if (!ctx) throw new Error('OffscreenCanvas 2d context unavailable');
      resizeOffscreenCanvas(msg.width, msg.height, msg.dpr);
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

  if (msg.type === 'resize') {
    const changed = resizeOffscreenCanvas(msg.width, msg.height, msg.dpr);
    if (changed && ctx && renderFn) {
      budget.wake();
      lastFrameTs = 0;
      scheduleLoop();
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
