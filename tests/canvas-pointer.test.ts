import fs from 'node:fs';
import path from 'node:path';
import { Worker as NodeWorker } from 'node:worker_threads';
import { describe, expect, it } from 'vitest';
import { executePreviewAction } from '../src/canvas-runtime/browserPreview';
import { transformCanvasViewSource } from '../src/canvas-runtime/canvasViewCompiler';
import { FrameBudgetController } from '../src/canvas-runtime/FrameBudgetController';
import {
  createThrottledPointerDispatcher,
  normalizePointerEvent,
  POINTER_MOVE_THROTTLE_MS,
  sanitizePointerCursor,
  sanitizePointerEffect,
  type CanvasPointerMessage,
} from '../src/canvas-runtime/PointerInteraction';
import { mapClientPointToCardLocal } from '../src/canvas-runtime/Viewport';
import type { WidgetBundleDto } from '../src/generated/protocol';
import { THEMES } from '../src/theme/tokens';

interface WorkerPointerStep {
  kind: 'move' | 'click' | 'leave';
  x: number;
  y: number;
  button?: number;
}

interface WorkerStepResult {
  kind: string;
  effect: { cursor?: string; actionId?: string; redraw: boolean };
  needsNextFrame: boolean;
  texts: string[];
  error?: string;
}

function simulateCanvasPointerSessionInWorker(
  code: string,
  state: Record<string, unknown>,
  steps: WorkerPointerStep[],
): Promise<{
  ok: boolean;
  initialSettledFrames?: number;
  results?: WorkerStepResult[];
  error?: string;
}> {
  return new Promise((resolve) => {
    const transformed = transformCanvasViewSource(code);
    const script = `
      const { parentPort, workerData } = require('node:worker_threads');
      Object.freeze(Object.prototype);
      Object.freeze(Array.prototype);

      try {
        const factory = new Function(
          'fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'importScripts', 'self', 'globalThis',
          '"use strict";\\n' + workerData.transformed + '\\nreturn { setup: typeof setup === "function" ? setup : undefined, render: typeof render === "function" ? render : null, onPointer: typeof onPointer === "function" ? onPointer : undefined };'
        );
        const compiled = factory(undefined, undefined, undefined, undefined, undefined, undefined, undefined);
        if (!compiled.render) throw new Error('missing render');

        let capturedTexts = [];
        const ctx = {
          fillStyle: '',
          strokeStyle: '',
          lineWidth: 1,
          lineJoin: 'miter',
          lineCap: 'butt',
          globalAlpha: 1,
          font: '',
          textAlign: 'left',
          textBaseline: 'alphabetic',
          clearRect() {},
          save() {},
          restore() {},
          setLineDash() {},
          fillRect() {},
          beginPath() {},
          closePath() {},
          moveTo() {},
          lineTo() {},
          arc() {},
          quadraticCurveTo() {},
          fill() {},
          stroke() {},
          measureText(t) { return { width: String(t).length * 6.5 }; },
          fillText(text) { capturedTexts.push(String(text)); },
        };

        const baseMeta = {
          width: 340,
          height: 200,
          dpr: 2,
          theme: 'obsidian',
          tokens: workerData.tokens,
          pointer: null,
        };

        if (compiled.setup) {
          compiled.setup(ctx, workerData.state, { ...baseMeta, pointer: null });
        }

        let initialFrames = 0;
        let needsNext = true;
        while (needsNext && initialFrames < 100) {
          capturedTexts = [];
          needsNext = Boolean(compiled.render(ctx, workerData.state, 16.6, { ...baseMeta, pointer: null }));
          initialFrames += 1;
        }

        const results = [];
        for (const step of workerData.steps) {
          const pointerMeta = { x: step.x, y: step.y, inside: step.kind !== 'leave' };
          const meta = { ...baseMeta, pointer: pointerMeta };
          let rawEffect = undefined;
          let stepErr = undefined;
          if (compiled.onPointer) {
            try {
              rawEffect = compiled.onPointer(
                { kind: step.kind, x: step.x, y: step.y, button: step.button ?? 0 },
                workerData.state,
                meta,
              );
            } catch (err) {
              stepErr = err && err.message ? err.message : String(err);
            }
          }
          capturedTexts = [];
          const next = Boolean(compiled.render(ctx, workerData.state, 16.6, meta));
          results.push({
            kind: step.kind,
            rawEffect: rawEffect && typeof rawEffect === 'object' ? rawEffect : null,
            needsNextFrame: next,
            texts: capturedTexts,
            error: stepErr,
          });
        }

        parentPort.postMessage({ ok: true, initialSettledFrames: initialFrames, results });
      } catch (err) {
        parentPort.postMessage({ ok: false, error: err && err.message ? err.message : String(err) });
      }
    `;

    const worker = new NodeWorker(script, {
      eval: true,
      workerData: { transformed, state, steps, tokens: THEMES.obsidian },
    });
    worker.on(
      'message',
      (msg: {
        ok: boolean;
        initialSettledFrames?: number;
        results?: Array<{
          kind: 'move' | 'click' | 'leave';
          rawEffect: unknown;
          needsNextFrame: boolean;
          texts: string[];
          error?: string;
        }>;
        error?: string;
      }) => {
        void worker.terminate();
        resolve({
          ok: msg.ok,
          initialSettledFrames: msg.initialSettledFrames,
          error: msg.error,
          results: msg.results?.map((r) => ({
            kind: r.kind,
            effect: sanitizePointerEffect(r.rawEffect, r.kind),
            needsNextFrame: r.needsNextFrame,
            texts: r.texts,
            error: r.error,
          })),
        });
      },
    );
  });
}

describe('L1: Canvas Pointer Normalization & 30Hz Throttling', () => {
  it('maps client coordinates to DPR- and zoom-invariant card-local logical pixels', () => {
    // 1x zoom, DPR=2 (CSS rect matches logical 340x200)
    expect(
      mapClientPointToCardLocal(230, 220, { left: 60, top: 120, width: 340, height: 200 }, 340, 200),
    ).toEqual({ x: 170, y: 100 });

    // 1.5x zoomed viewport stage (CSS rect is 510x300 for 340x200 logical card)
    expect(
      mapClientPointToCardLocal(315, 270, { left: 60, top: 120, width: 510, height: 300 }, 340, 200),
    ).toEqual({ x: 170, y: 100 });

    // 0.5x zoomed viewport stage with boundary clamping
    expect(
      mapClientPointToCardLocal(10, 500, { left: 60, top: 120, width: 170, height: 100 }, 340, 200),
    ).toEqual({ x: 0, y: 200 });

    // Zero-sized rect fallback
    expect(
      mapClientPointToCardLocal(100, 100, { left: 0, top: 0, width: 0, height: 0 }, 340, 200),
    ).toEqual({ x: 0, y: 0 });
  });

  it('throttles pointermove to <= 30Hz with trailing flush and cancels pending move on leave/click', () => {
    let clock = 0;
    let nextTimerId = 1;
    const scheduled = new Map<number, { fn: () => void; at: number }>();
    const emitted: CanvasPointerMessage[] = [];

    const advanceTo = (targetMs: number) => {
      clock = targetMs;
      for (const [id, entry] of Array.from(scheduled.entries())) {
        if (entry.at <= clock) {
          scheduled.delete(id);
          entry.fn();
        }
      }
    };

    const dispatcher = createThrottledPointerDispatcher({
      throttleMs: POINTER_MOVE_THROTTLE_MS,
      now: () => clock,
      setTimer: (fn, delayMs) => {
        const id = nextTimerId++;
        scheduled.set(id, { fn, at: clock + delayMs });
        return id;
      },
      clearTimer: (id) => {
        scheduled.delete(id);
      },
      emit: (msg) => emitted.push(msg),
    });

    // Leading edge fires immediately at t=0
    dispatcher.pushMove(10, 20, 0);
    expect(emitted).toEqual([{ type: 'pointer', kind: 'move', x: 10, y: 20, button: 0 }]);

    // Rapid moves at t=8, t=16, t=24 coalesce into a single trailing flush at t=34
    clock = 8;
    dispatcher.pushMove(20, 30, 0);
    clock = 16;
    dispatcher.pushMove(30, 40, 0);
    clock = 24;
    dispatcher.pushMove(45, 55, 0);
    expect(emitted).toHaveLength(1);
    expect(scheduled.size).toBe(1);

    advanceTo(34);
    expect(emitted).toEqual([
      { type: 'pointer', kind: 'move', x: 10, y: 20, button: 0 },
      { type: 'pointer', kind: 'move', x: 45, y: 55, button: 0 },
    ]);
    expect(scheduled.size).toBe(0);

    // Duplicate same coordinates while inside are ignored
    clock = 80;
    dispatcher.pushMove(45, 55, 0);
    expect(emitted).toHaveLength(2);

    // Queue a move then leave before flush -> pending move cancelled, leave emitted immediately
    clock = 90;
    dispatcher.pushMove(60, 70, 0);
    expect(emitted).toHaveLength(3);
    clock = 100;
    dispatcher.pushMove(75, 80, 0);
    expect(scheduled.size).toBe(1);

    clock = 105;
    dispatcher.sendLeave(0, 80, 0);
    expect(scheduled.size).toBe(0);
    advanceTo(150);
    expect(emitted).toEqual([
      { type: 'pointer', kind: 'move', x: 10, y: 20, button: 0 },
      { type: 'pointer', kind: 'move', x: 45, y: 55, button: 0 },
      { type: 'pointer', kind: 'move', x: 60, y: 70, button: 0 },
      { type: 'pointer', kind: 'leave', x: 0, y: 80, button: 0 },
    ]);

    // Click cancels pending move too
    clock = 200;
    dispatcher.pushMove(120, 90, 0);
    clock = 210;
    dispatcher.pushMove(130, 95, 0);
    clock = 212;
    dispatcher.sendClick(130, 95, 0);
    expect(scheduled.size).toBe(0);
    expect(emitted[emitted.length - 1]).toEqual({
      type: 'pointer',
      kind: 'click',
      x: 130,
      y: 95,
      button: 0,
    });

    dispatcher.dispose();
  });
});

describe('L2/L3: Canvas Worker Pointer Contract, Security & Idle 0 FPS', () => {
  it('keeps legacy canvas-worker widgets without onPointer 100% compatible and settles to 0 FPS', async () => {
    const legacyCode = `
      export function render(ctx, state, dt, meta) {
        ctx.clearRect(0, 0, meta.width, meta.height);
        ctx.fillText(meta.pointer && meta.pointer.inside ? 'HOVER' : 'IDLE', 10, 20);
        return false;
      }
    `;
    const res = await simulateCanvasPointerSessionInWorker(legacyCode, { value: 1 }, [
      { kind: 'move', x: 120, y: 80 },
      { kind: 'leave', x: 0, y: 80 },
    ]);

    expect(res.ok).toBe(true);
    expect(res.initialSettledFrames).toBe(1);
    expect(res.results?.[0].needsNextFrame).toBe(false);
    expect(res.results?.[0].texts).toContain('HOVER');
    expect(res.results?.[1].needsNextFrame).toBe(false);
    expect(res.results?.[1].texts).toContain('IDLE');
  });

  it('renders CPU Pulse Radar hover crosshair/tooltip & click pin, and drops back to 0 FPS on leave', async () => {
    const radarView = fs.readFileSync(
      path.join(process.cwd(), 'widgets/com.pulsehub.pulse-radar/view.js'),
      'utf8',
    );
    const state = {
      title: 'LOCAL CPU · NATIVE',
      value: 42.6,
      status: 'ok',
      warnThreshold: 80,
      showGrid: true,
      history: [24.5, 31.2, 28.6, 36.4, 41.8, 38.2, 42.6],
    };

    // Sample index 4 (x = 14 + (4/6)*(340-28) = 222) has value 41.8%
    const res = await simulateCanvasPointerSessionInWorker(radarView, state, [
      { kind: 'move', x: 222, y: 120 },
      { kind: 'click', x: 222, y: 120 },
      { kind: 'leave', x: 0, y: 120 },
      { kind: 'click', x: 222, y: 120 },
      { kind: 'leave', x: 0, y: 120 },
    ]);

    expect(res.ok, res.error).toBe(true);
    expect(res.initialSettledFrames).toBeGreaterThan(1);

    const budget = new FrameBudgetController();
    // Hover move -> tooltip + crosshair cursor, and render returns false -> 0 FPS
    const moveStep = res.results![0];
    expect(moveStep.effect.cursor).toBe('crosshair');
    expect(moveStep.texts.some((t) => t.includes('#5') && t.includes('41.8%'))).toBe(true);
    expect(moveStep.needsNextFrame).toBe(false);
    budget.wake();
    expect(budget.recordFrame(1.2, moveStep.needsNextFrame).fpsTier).toBe(0);

    // Click -> pins sample #5
    const pinStep = res.results![1];
    expect(pinStep.texts.some((t) => t.includes('PIN #5') && t.includes('41.8%'))).toBe(true);
    expect(pinStep.needsNextFrame).toBe(false);

    // Leave while pinned -> resets cursor to default, retains pinned marker, 0 FPS
    const leavePinned = res.results![2];
    expect(leavePinned.effect.cursor).toBe('default');
    expect(leavePinned.texts.some((t) => t.includes('PIN #5'))).toBe(true);
    expect(leavePinned.needsNextFrame).toBe(false);

    // Second click on same sample unpins; subsequent leave shows clean resting card at 0 FPS
    const unpinStep = res.results![3];
    expect(unpinStep.texts.some((t) => t.includes('PIN #'))).toBe(false);
    const leaveUnpinned = res.results![4];
    expect(leaveUnpinned.texts.some((t) => t.includes('#'))).toBe(false);
    expect(leaveUnpinned.needsNextFrame).toBe(false);
    budget.wake();
    expect(budget.recordFrame(1.0, leaveUnpinned.needsNextFrame).fpsTier).toBe(0);
  });

  it('sanitizes cursor allowlist, restricts actionId to click events, and isolates onPointer errors', async () => {
    // Block CSS url() network exfiltration in cursor directive
    expect(sanitizePointerCursor('url("https://evil.example/track.png"), pointer')).toBeUndefined();
    expect(sanitizePointerCursor('pointer; background: url(http://evil)')).toBeUndefined();
    expect(sanitizePointerCursor(' Pointer ')).toBe('pointer');
    expect(sanitizePointerCursor('crosshair')).toBe('crosshair');

    // Block actionId on hover move / leave; allow only on explicit click
    expect(sanitizePointerEffect({ actionId: 'restart', cursor: 'pointer' }, 'move')).toEqual({
      cursor: 'pointer',
      actionId: undefined,
      redraw: true,
    });
    expect(sanitizePointerEffect({ actionId: 'restart' }, 'leave').actionId).toBeUndefined();
    expect(sanitizePointerEffect({ actionId: ' restart ', redraw: false }, 'click')).toEqual({
      cursor: undefined,
      actionId: 'restart',
      redraw: false,
    });

    // Reject malformed pointer event payloads
    expect(normalizePointerEvent({ kind: 'drag', x: 10, y: 10 })).toBeNull();
    expect(normalizePointerEvent({ kind: 'move', x: Number.NaN, y: 20, button: 0 })).toEqual({
      kind: 'move',
      x: 0,
      y: 20,
      button: 0,
    });

    // Enforce manifest action permissions when click triggers actionId
    const bundle: WidgetBundleDto = {
      package: {
        manifest: {
          schemaVersion: '1.0',
          id: 'com.pulsehub.pointer-action-demo',
          name: 'Pointer Action Demo',
          version: '0.1.0',
          author: 'test',
          renderer: 'canvas-worker',
          defaultSize: { w: 300, h: 180 },
          topics: [],
          sources: [],
          permissions: { network: ['127.0.0.1:4820'] },
          configSchema: {},
          actions: [
            {
              id: 'probe',
              label: 'Probe',
              type: 'http_webhook',
              url: 'http://127.0.0.1:4820/api/v1/health',
              method: 'GET',
              requiresConfirm: false,
            },
            {
              id: 'evil-metadata',
              label: 'Metadata',
              type: 'http_webhook',
              url: 'http://169.254.169.254/latest/meta-data/',
              method: 'GET',
              requiresConfirm: false,
            },
          ],
        },
        logicJs: null,
        viewJs: `
          export function onPointer(ev) {
            if (ev.kind === 'click') return { actionId: 'probe', cursor: 'pointer' };
            return { actionId: 'probe', cursor: 'pointer' };
          }
          export function render() { return false; }
        `,
      },
    };

    const workerRes = await simulateCanvasPointerSessionInWorker(bundle.package.viewJs ?? '', {}, [
      { kind: 'move', x: 40, y: 40 },
      { kind: 'click', x: 40, y: 40 },
    ]);
    expect(workerRes.ok).toBe(true);
    expect(workerRes.results?.[0].effect.actionId).toBeUndefined();
    expect(workerRes.results?.[1].effect.actionId).toBe('probe');

    const actionRes = await executePreviewAction(
      bundle,
      workerRes.results![1].effect.actionId!,
      false,
    );
    expect(actionRes.ok).toBe(true);
    await expect(executePreviewAction(bundle, 'evil-metadata', true)).rejects.toThrow(
      /cloud metadata/,
    );

    // Exceptions in onPointer are captured safely without crashing
    const errRes = await simulateCanvasPointerSessionInWorker(
      `export function onPointer() { throw new Error('pointer boom'); } export function render() { return false; }`,
      {},
      [{ kind: 'click', x: 10, y: 10 }],
    );
    expect(errRes.ok).toBe(true);
    expect(errRes.results?.[0].error).toContain('pointer boom');
  });
});
