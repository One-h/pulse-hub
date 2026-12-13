/// <reference lib="webworker" />

import {
  compileCanvasView,
  type CompiledCanvasView,
} from '../canvas-runtime/canvasViewCompiler';
import { FrameBudgetController } from '../canvas-runtime/FrameBudgetController';
import {
  normalizePointerEvent,
  sanitizePointerEffect,
  type CanvasPointerMessage,
  type CanvasViewMeta,
} from '../canvas-runtime/PointerInteraction';
import { computeCanvasBackingSize } from '../canvas-runtime/Viewport';
import { THEMES, type DesignTokens } from '@shared/theme/tokens';

interface InitMsg {
  type: 'init';
  canvas: OffscreenCanvas;
  code: string;
  width: number;
  height: number;
  dpr: number;
  state: Record<string, unknown>;
  tokens: DesignTokens;
  locale?: string;
  hidden?: boolean;
  lowPower?: boolean;
}

interface TokensMsg {
  type: 'tokens';
  tokens: DesignTokens;
}

interface LocaleMsg {
  type: 'locale';
  locale: string;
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
  locale?: string;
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
  | LocaleMsg
  | ResizeMsg
  | CanvasPointerMessage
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
let meta: CanvasViewMeta = {
  width: 320,
  height: 180,
  dpr: 1,
  theme: 'obsidian',
  tokens: THEMES.obsidian,
  pointer: null,
  locale: 'en-US',
};
let renderFn: CompiledCanvasView['render'] | null = null;
let onPointerFn: CompiledCanvasView['onPointer'] | undefined;
let lastPostedCursor = 'default';

function snapshotMeta(): CanvasViewMeta {
  return {
    ...meta,
    pointer: meta.pointer ? { ...meta.pointer } : null,
  };
}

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
let hasRenderedFrame = false;
let needsSnapshotRedraw = false;

function scheduleLoop(): void {
  if (rafHandle !== null || !budget.shouldScheduleNextFrame()) {
    return;
  }
  rafHandle = self.requestAnimationFrame(tick);
}

function renderSingleFrame(elapsedMs: number): boolean {
  if (!ctx || !renderFn) return false;
  const t0 = performance.now();
  let needsNext = false;
  try {
    needsNext = Boolean(renderFn(ctx, currentState, elapsedMs, snapshotMeta()));
  } catch (err) {
    self.postMessage({
      type: 'error',
      error: err instanceof Error ? err.message : String(err),
    });
    return false;
  }
  hasRenderedFrame = true;
  needsSnapshotRedraw = false;
  const durationMs = performance.now() - t0;

  const snap = budget.recordFrame(durationMs, needsNext);
  self.postMessage({
    type: 'metrics',
    fps: snap.fpsTier,
    durationMs,
    warning: snap.performanceWarning,
  });
  return true;
}

function tick(now: number): void {
  rafHandle = null;
  if (!ctx || !renderFn || !budget.shouldScheduleNextFrame()) {
    return;
  }

  const baseMinInterval = budget.getMinFrameIntervalMs();
  const minInterval = lowPowerMode ? Math.max(baseMinInterval, 1000 / 15) : baseMinInterval;
  const elapsed = lastFrameTs === 0 ? 16.6 : Math.max(1, now - lastFrameTs);
  if (lastFrameTs !== 0 && elapsed < minInterval * 0.9) {
    scheduleLoop();
    return;
  }

  lastFrameTs = now;
  if (!renderSingleFrame(elapsed)) {
    return;
  }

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
      try {
        if ((!hasRenderedFrame || needsSnapshotRedraw) && ctx && renderFn) {
          renderFn(ctx, currentState, 16.6, snapshotMeta());
          hasRenderedFrame = true;
          needsSnapshotRedraw = false;
        }
        const bitmap = offscreenCanvas.transferToImageBitmap();
        needsSnapshotRedraw = true;
        self.postMessage({ type: 'snapshot', bitmap }, [bitmap]);
      } catch {
        self.postMessage({ type: 'snapshot-failed' });
      }
    } else {
      self.postMessage({ type: 'snapshot-failed' });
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
      const verifyMeta: CanvasViewMeta = {
        width: msg.width,
        height: msg.height,
        dpr,
        theme: msg.tokens?.id ?? 'obsidian',
        tokens: msg.tokens ?? THEMES.obsidian,
        pointer: null,
        locale: msg.locale || 'en-US',
      };
      const verifyState = msg.state ?? {};
      const compiled = compileCanvasView(msg.code);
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
      if (rafHandle !== null) {
        self.cancelAnimationFrame(rafHandle);
        rafHandle = null;
      }
      offscreenCanvas = msg.canvas;
      meta = {
        ...meta,
        theme: msg.tokens?.id ?? 'obsidian',
        tokens: msg.tokens ?? THEMES.obsidian,
        pointer: null,
        locale: msg.locale || meta.locale || 'en-US',
      };
      lastPostedCursor = 'default';
      ctx = msg.canvas.getContext('2d');
      if (!ctx) throw new Error('OffscreenCanvas 2d context unavailable');
      resizeOffscreenCanvas(msg.width, msg.height, msg.dpr);
      currentState = msg.state ?? {};

      const compiled = compileCanvasView(msg.code);
      renderFn = compiled.render;
      onPointerFn = compiled.onPointer;
      compiled.setup?.(ctx, currentState, snapshotMeta());
      budget.setWindowHidden(Boolean(msg.hidden));
      lowPowerMode = Boolean(msg.lowPower);
      budget.wake();
      lastFrameTs = 0;
      hasRenderedFrame = false;
      needsSnapshotRedraw = false;
      if (budget.shouldScheduleNextFrame() && renderSingleFrame(16.6) && budget.shouldScheduleNextFrame()) {
        scheduleLoop();
      }
    } catch (err) {
      self.postMessage({
        type: 'error',
        error: err instanceof Error ? err.message : String(err),
      });
    }
    return;
  }

  if (msg.type === 'pointer') {
    const pointerEvent = normalizePointerEvent(msg);
    if (!pointerEvent) return;

    meta = {
      ...meta,
      pointer: {
        x: pointerEvent.x,
        y: pointerEvent.y,
        inside: pointerEvent.kind !== 'leave',
      },
    };

    let shouldRedraw = true;
    if (onPointerFn) {
      try {
        const rawEffect = onPointerFn(pointerEvent, currentState, snapshotMeta());
        const effect = sanitizePointerEffect(rawEffect, pointerEvent.kind);
        shouldRedraw = effect.redraw;
        const desiredCursor =
          effect.cursor ?? (pointerEvent.kind === 'leave' ? 'default' : undefined);
        const cursorToSend =
          desiredCursor !== undefined && desiredCursor !== lastPostedCursor
            ? desiredCursor
            : undefined;
        if (cursorToSend !== undefined) {
          lastPostedCursor = cursorToSend;
        }
        if (cursorToSend !== undefined || effect.actionId !== undefined) {
          self.postMessage({
            type: 'pointer-effect',
            cursor: cursorToSend,
            actionId: effect.actionId,
          });
        }
      } catch (err) {
        self.postMessage({
          type: 'error',
          error: err instanceof Error ? err.message : String(err),
        });
        return;
      }
    } else if (pointerEvent.kind === 'leave' && lastPostedCursor !== 'default') {
      lastPostedCursor = 'default';
      self.postMessage({ type: 'pointer-effect', cursor: 'default' });
    }

    if (shouldRedraw && ctx && renderFn) {
      if (!budget.shouldScheduleNextFrame()) {
        lastFrameTs = 0;
      }
      budget.wake();
      scheduleLoop();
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

  if (msg.type === 'locale') {
    meta = { ...meta, locale: msg.locale || meta.locale || 'en-US' };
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
    if (msg.hidden) {
      if (rafHandle !== null) {
        self.cancelAnimationFrame(rafHandle);
        rafHandle = null;
      }
    } else if (ctx && renderFn) {
      if (!hasRenderedFrame || needsSnapshotRedraw) {
        budget.wake();
      }
      if (budget.shouldScheduleNextFrame()) {
        lastFrameTs = 0;
        scheduleLoop();
      }
    }
  }
};
