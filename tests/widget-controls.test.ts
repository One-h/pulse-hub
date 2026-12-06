import fs from 'node:fs';
import path from 'node:path';
import { Worker as NodeWorker } from 'node:worker_threads';
import { describe, expect, it } from 'vitest';
import {
  executePreviewAction,
  validateActionUrlPermissions,
} from '../src/canvas-runtime/browserPreview';
import {
  hasConfigSchemaFields,
  parseConfigSchemaFields,
  resolveWidgetConfig,
  validateAndNormalizeConfigValues,
} from '../src/canvas-runtime/configSchema';
import {
  computeCanvasBackingSize,
  computeResizedSize,
  MIN_WIDGET_HEIGHT,
  MIN_WIDGET_WIDTH,
} from '../src/canvas-runtime/Viewport';
import type { BusEvent, WidgetBundleDto } from '../src/generated/protocol';

function runLogicFileInWorker(
  logicCode: string,
  event: BusEvent,
  state: Record<string, unknown>,
  config: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const transformed = logicCode.replace(/export\s+function\s+onEvent/g, 'function onEvent');
    const script = `
      const { parentPort } = require('node:worker_threads');
      Object.freeze(Object.prototype);
      Object.freeze(Array.prototype);
      try {
        const factory = new Function(
          'fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'importScripts', 'self', 'globalThis',
          '"use strict";\\n' + ${JSON.stringify(transformed)} + '\\nreturn onEvent;'
        );
        const onEvent = factory(undefined, undefined, undefined, undefined, undefined, undefined, undefined);
        const nextState = onEvent(${JSON.stringify(event)}, ${JSON.stringify(state)}, ${JSON.stringify(config)});
        parentPort.postMessage({ ok: true, nextState });
      } catch (err) {
        parentPort.postMessage({ ok: false, error: err && err.message ? err.message : String(err) });
      }
    `;
    const worker = new NodeWorker(script, { eval: true });
    worker.on('message', (msg: { ok: boolean; nextState?: Record<string, unknown>; error?: string }) => {
      void worker.terminate();
      if (msg.ok && msg.nextState) {
        resolve(msg.nextState);
      } else {
        reject(new Error(msg.error ?? 'worker failed'));
      }
    });
  });
}

describe('L1: Widget Resize & OffscreenCanvas DPR Metrics', () => {
  it('snaps resized card dimensions to 20px grid and enforces min width/height', () => {
    expect(computeResizedSize(340, 200, 31, 49)).toEqual({ w: 380, h: 240 });
    expect(computeResizedSize(340, 200, -250, -150)).toEqual({
      w: MIN_WIDGET_WIDTH,
      h: MIN_WIDGET_HEIGHT,
    });
  });

  it('computes crisp OffscreenCanvas backing pixel sizes across DPR tiers', () => {
    expect(computeCanvasBackingSize(380, 240, 2)).toEqual({
      cssWidth: 380,
      cssHeight: 240,
      dpr: 2,
      pixelWidth: 760,
      pixelHeight: 480,
    });
    expect(computeCanvasBackingSize(300.4, 179.6, 1.5)).toEqual({
      cssWidth: 300,
      cssHeight: 180,
      dpr: 1.5,
      pixelWidth: 450,
      pixelHeight: 270,
    });
    expect(computeCanvasBackingSize(220, 140, 0)).toEqual({
      cssWidth: 220,
      cssHeight: 140,
      dpr: 1,
      pixelWidth: 220,
      pixelHeight: 140,
    });
  });
});

describe('L1: configSchema Form Generation, Validation & logic.js Config Propagation', () => {
  it('parses number, integer, boolean, string, and enum select fields with defaults', () => {
    const schema = {
      type: 'object',
      required: ['endpointName'],
      properties: {
        warnThreshold: { type: 'number', title: '告警阈值', default: 80, minimum: 10, maximum: 100 },
        pollBurst: { type: 'integer', default: 3, minimum: 1 },
        showGrid: { type: 'boolean', default: true },
        endpointName: { type: 'string', default: 'local' },
        mode: { type: 'string', enum: ['compact', 'detailed'], default: 'compact' },
      },
    };
    expect(hasConfigSchemaFields(schema)).toBe(true);
    expect(hasConfigSchemaFields({})).toBe(false);

    const fields = parseConfigSchemaFields(schema);
    expect(fields.map((f) => [f.key, f.kind])).toEqual([
      ['warnThreshold', 'number'],
      ['pollBurst', 'integer'],
      ['showGrid', 'boolean'],
      ['endpointName', 'string'],
      ['mode', 'select'],
    ]);

    expect(resolveWidgetConfig(schema, { warnThreshold: 45 })).toEqual({
      warnThreshold: 45,
      pollBurst: 3,
      showGrid: true,
      endpointName: 'local',
      mode: 'compact',
    });

    const invalid = validateAndNormalizeConfigValues(fields, {
      warnThreshold: '150',
      pollBurst: '1.5',
      showGrid: false,
      endpointName: '   ',
      mode: 'unknown',
    });
    expect(invalid.ok).toBe(false);
    if (!invalid.ok) {
      expect(Object.keys(invalid.errors)).toEqual([
        'warnThreshold',
        'pollBurst',
        'endpointName',
        'mode',
      ]);
    }

    const valid = validateAndNormalizeConfigValues(fields, {
      warnThreshold: '40',
      pollBurst: '2',
      showGrid: false,
      endpointName: 'gpu-node',
      mode: 'detailed',
    });
    expect(valid).toEqual({
      ok: true,
      config: {
        warnThreshold: 40,
        pollBurst: 2,
        showGrid: false,
        endpointName: 'gpu-node',
        mode: 'detailed',
      },
    });
  });

  it('passes persisted config into starter widget logic.js inside sandboxed worker', async () => {
    const radarLogic = fs.readFileSync(
      path.join(process.cwd(), 'widgets/com.pulsehub.pulse-radar/logic.js'),
      'utf8',
    );
    const sampleEvent: BusEvent = {
      topic: 'system.pulse',
      payload: { cpuPercent: 52.5, status: 'ok' },
      ts: 1765000000000,
      source: 'system:test',
    };

    const defaultState = await runLogicFileInWorker(radarLogic, sampleEvent, {}, {
      warnThreshold: 80,
      showGrid: true,
      label: 'LOCAL CPU · NATIVE',
    });
    expect(defaultState.status).toBe('ok');
    expect(defaultState.title).toBe('LOCAL CPU · NATIVE');

    // Lower threshold below 52.5 -> immediately flips to error without duplicate history point
    const updatedState = await runLogicFileInWorker(
      radarLogic,
      { ...sampleEvent, source: 'ui:config' },
      defaultState,
      {
        warnThreshold: 40,
        showGrid: false,
        label: 'CPU ALERT NODE',
      },
    );
    expect(updatedState.status).toBe('error');
    expect(updatedState.showGrid).toBe(false);
    expect(updatedState.title).toBe('CPU ALERT NODE');
    expect(updatedState.history).toEqual([52.5]);
  });
});

describe('L2: Action Permissions Whitelist & Confirmation Enforcement', () => {
  it('enforces network whitelist and blocks cloud metadata or unconfirmed actions', async () => {
    expect(
      validateActionUrlPermissions('http://127.0.0.1:4820/api/v1/health', {
        network: ['127.0.0.1:4820'],
      }),
    ).toEqual({ ok: true });

    expect(
      validateActionUrlPermissions('https://evil.example.com/hook', {
        network: ['127.0.0.1:4820'],
      }).ok,
    ).toBe(false);

    expect(
      validateActionUrlPermissions('http://169.254.169.254/latest/meta-data/', {
        network: ['169.254.169.254'],
      }).ok,
    ).toBe(false);

    const bundle: WidgetBundleDto = {
      package: {
        manifest: {
          schemaVersion: '1.0',
          id: 'com.pulsehub.action-demo',
          name: 'Action Demo',
          version: '0.1.0',
          author: 'test',
          renderer: 'schema',
          defaultSize: { w: 300, h: 180 },
          topics: [],
          sources: [],
          permissions: { network: ['127.0.0.1:4820'] },
          configSchema: {},
          actions: [
            {
              id: 'restart',
              label: '重启',
              type: 'http_webhook',
              url: 'http://127.0.0.1:4820/api/v1/health',
              method: 'GET',
              requiresConfirm: true,
            },
          ],
        },
        logicJs: null,
        viewJs: 'export function render() { return false; }',
      },
    };

    await expect(executePreviewAction(bundle, 'restart', false)).rejects.toThrow(
      /confirmation required/,
    );
    const confirmed = await executePreviewAction(bundle, 'restart', true);
    expect(confirmed.ok).toBe(true);
    expect(confirmed.status).toBe(200);
  });
});
