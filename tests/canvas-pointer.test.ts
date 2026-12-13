import fs from 'node:fs';
import path from 'node:path';
import { Worker as NodeWorker } from 'node:worker_threads';
import { describe, expect, it } from 'vitest';
import { executePreviewAction } from '@platform/preview/browserPreview';
import { transformCanvasViewSource } from '../src/features/widgets/sandbox/canvasViewCompiler';
import { FrameBudgetController } from '../src/features/widgets/sandbox/FrameBudgetController';
import {
  createThrottledPointerDispatcher,
  normalizePointerEvent,
  POINTER_MOVE_THROTTLE_MS,
  sanitizePointerCursor,
  sanitizePointerEffect,
  type CanvasPointerMessage,
} from '../src/features/canvas/engine/PointerInteraction';
import { mapClientPointToCardLocal } from '../src/features/canvas/engine/Viewport';
import type { WidgetBundleDto } from '../src/features/canvas/engine/canvasSync';
import { THEMES } from '@shared/theme/tokens';

interface WorkerPointerStep {
  kind: 'move' | 'down' | 'up' | 'click' | 'leave';
  x: number;
  y: number;
  button?: number;
  buttons?: number;
}

interface WorkerStepResult {
  kind: string;
  effect: { cursor?: string; actionId?: string; redraw: boolean };
  needsNextFrame: boolean;
  settled: boolean;
  texts: string[];
  error?: string;
}

function simulateCanvasPointerSessionInWorker(
  code: string,
  state: Record<string, unknown>,
  steps: WorkerPointerStep[],
  size: { width: number; height: number } = { width: 340, height: 200 },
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
          width: workerData.size.width,
          height: workerData.size.height,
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
              const evPayload = { kind: step.kind, x: step.x, y: step.y, button: step.button ?? 0 };
              if (typeof step.buttons === 'number') evPayload.buttons = step.buttons;
              rawEffect = compiled.onPointer(evPayload, workerData.state, meta);
            } catch (err) {
              stepErr = err && err.message ? err.message : String(err);
            }
          }
          let stepFrames = 0;
          let stepNeedsNext = true;
          while (stepNeedsNext && stepFrames < 60) {
            capturedTexts = [];
            stepNeedsNext = Boolean(compiled.render(ctx, workerData.state, 16.6, meta));
            stepFrames += 1;
          }
          results.push({
            kind: step.kind,
            rawEffect: rawEffect && typeof rawEffect === 'object' ? rawEffect : null,
            needsNextFrame: stepFrames === 1 ? stepNeedsNext : false,
            settled: !stepNeedsNext,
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
      workerData: { transformed, state, steps, size, tokens: THEMES.obsidian },
    });
    worker.on(
      'message',
      (msg: {
        ok: boolean;
        initialSettledFrames?: number;
        results?: Array<{
          kind: 'move' | 'down' | 'up' | 'click' | 'leave';
          rawEffect: unknown;
          needsNextFrame: boolean;
          settled: boolean;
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
            settled: r.settled,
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

  it('supports down/up drag scrubbing, click pin, and legend series toggle in Activity Heatmap at 0 idle FPS', async () => {
    expect(normalizePointerEvent({ kind: 'down', x: 12, y: 34, button: 0, buttons: 1 })).toEqual({
      kind: 'down',
      x: 12,
      y: 34,
      button: 0,
      buttons: 1,
    });
    expect(normalizePointerEvent({ kind: 'up', x: 20, y: 34, button: 0 })).toEqual({
      kind: 'up',
      x: 20,
      y: 34,
      button: 0,
    });
    expect(sanitizePointerEffect({ actionId: 'should-block', cursor: 'ew-resize' }, 'down').actionId).toBeUndefined();
    expect(sanitizePointerEffect({ actionId: 'should-block', cursor: 'pointer' }, 'up').actionId).toBeUndefined();

    const heatmapView = fs.readFileSync(
      path.join(process.cwd(), 'tests/fixtures/activity-heatmap-view.js'),
      'utf8',
    );

    const buckets = Array.from({ length: 28 }, (_, i) => ({
      index: i,
      day: ['Mon', 'Tue', 'Wed', 'Thu'][Math.floor(i / 7)],
      timeLabel: `${String(9 + Math.floor(i / 2)).padStart(2, '0')}:${i % 2 === 0 ? '00' : '30'}`,
      cpu: 20 + ((i * 7) % 60),
      memory: 50 + ((i * 5) % 35),
      focus: 30 + ((i * 11) % 65),
    }));

    // In 420x260:
    // - Legend pills at y=23: FOCUS ~ [364..406], MEM ~ [324..360], CPU ~ [284..320]
    // - Timeline scrubber plotBox: x=42..406 (width=364), y ~ 152..218
    const res = await simulateCanvasPointerSessionInWorker(
      heatmapView,
      { title: 'ACTIVITY HEATMAP', defaultSeries: 'cpu', buckets },
      [
        { kind: 'move', x: 100, y: 175 },
        { kind: 'click', x: 100, y: 175 },
        { kind: 'click', x: 340, y: 23 }, // switch legend pill to MEM
        { kind: 'down', x: 80, y: 175, button: 0, buttons: 1 },
        { kind: 'move', x: 240, y: 175, button: 0, buttons: 1 },
        { kind: 'up', x: 240, y: 175, button: 0, buttons: 0 },
        { kind: 'click', x: 240, y: 175 }, // trailing browser click after drag must be suppressed
        { kind: 'leave', x: 0, y: 0 },
      ],
      { width: 420, height: 260 },
    );

    expect(res.ok, res.error).toBe(true);
    expect(res.results?.every((r) => r.settled)).toBe(true);

    // Hover shows exact value & timestamp tooltip
    const hoverStep = res.results![0];
    expect(hoverStep.effect.cursor).toBe('crosshair');
    expect(hoverStep.texts.some((t) => t.includes('CPU ') && t.includes('%'))).toBe(true);

    // Click pins bucket breakdown
    const pinStep = res.results![1];
    expect(pinStep.texts.some((t) => t.startsWith('PIN '))).toBe(true);
    expect(pinStep.texts.some((t) => t.includes('MEM ') && t.includes('FOC '))).toBe(true);

    // Clicking MEM legend pill switches active series
    const seriesStep = res.results![2];
    expect(seriesStep.texts.some((t) => t.includes('MEM'))).toBe(true);

    // Drag to scrub across timeline highlights range & computes live avg/peak
    const scrubMoveStep = res.results![4];
    expect(scrubMoveStep.effect.cursor).toBe('ew-resize');
    expect(scrubMoveStep.texts.some((t) => t.startsWith('RANGE '))).toBe(true);
    expect(scrubMoveStep.texts.some((t) => t.includes('avg ') && t.includes('peak '))).toBe(true);

    // Trailing click after drag preserves range (does NOT revert to single PIN)
    const afterDragClick = res.results![6];
    expect(afterDragClick.texts.some((t) => t.startsWith('RANGE '))).toBe(true);

    // Leave resets cursor & remains settled at 0 FPS
    const leaveStep = res.results![7];
    expect(leaveStep.effect.cursor).toBe('default');
    expect(leaveStep.needsNextFrame).toBe(false);
  });
});
