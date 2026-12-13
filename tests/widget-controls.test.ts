import fs from 'node:fs';
import path from 'node:path';
import { Worker as NodeWorker } from 'node:worker_threads';
import { describe, expect, it } from 'vitest';
import { transformLogicSource } from '../src/features/widgets/sandbox/logicCompiler';
import {
  executePreviewAction,
  validateActionUrlPermissions,
} from '@platform/preview/browserPreview';
import {
  evaluateWidgetConfigReadiness,
  hasConfigSchemaFields,
  normalizeHexForColorInput,
  parseConfigSchemaFields,
  partitionConfigFields,
  resolveWidgetConfig,
  validateAndNormalizeConfigValues,
} from '../src/features/widgets/catalog/configSchema';
import {
  computeCanvasBackingSize,
  computeResizedSize,
  MIN_WIDGET_HEIGHT,
  MIN_WIDGET_WIDTH,
} from '../src/features/canvas/engine/Viewport';
import type { BusEvent } from '@contracts';
import type { WidgetBundleDto } from '../src/features/canvas/engine/canvasSync';

function runLogicFileInWorker(
  logicCode: string,
  event: BusEvent,
  state: Record<string, unknown>,
  config: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const transformed = transformLogicSource(logicCode);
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

  it('supports format:color, format:secret, appearance layering, and Setup State readiness', () => {
    const schema = {
      type: 'object',
      required: ['repoSlug', 'apiToken', 'env'],
      properties: {
        repoSlug: {
          type: 'string',
          title: '仓库标识',
          description: 'owner/repo 格式',
        },
        apiToken: {
          type: 'string',
          format: 'secret',
          title: '访问令牌',
          description: '关联本地 AES-256-GCM 密钥名',
        },
        env: {
          type: 'string',
          title: '环境',
          enum: ['prod', 'staging'],
        },
        pollIntervalSec: {
          type: 'integer',
          title: '刷新周期',
          default: 60,
          minimum: 10,
          maximum: 3600,
        },
        accentColor: {
          type: 'string',
          format: 'color',
          title: '自定义强调色',
        },
        overrideBg: { type: 'string', format: 'color' },
        overrideAccent: { type: 'string' },
        overrideBorder: { type: 'string', format: 'color' },
        overrideText: { type: 'string', format: 'color' },
      },
    };

    const fields = parseConfigSchemaFields(schema, 'zh-CN');
    const { coreFields, appearanceFields } = partitionConfigFields(fields);
    expect(coreFields.map((f) => [f.key, f.kind, f.required])).toEqual([
      ['repoSlug', 'string', true],
      ['apiToken', 'secret', true],
      ['env', 'select', true],
      ['pollIntervalSec', 'integer', false],
      ['accentColor', 'color', false],
    ]);
    expect(appearanceFields.map((f) => [f.key, f.kind, f.title])).toEqual([
      ['overrideBg', 'color', '背景色覆盖'],
      ['overrideAccent', 'color', '强调色覆盖'],
      ['overrideBorder', 'color', '边框色覆盖'],
      ['overrideText', 'color', '文字色覆盖'],
    ]);
    const enAppearance = partitionConfigFields(parseConfigSchemaFields(schema, 'en-US')).appearanceFields;
    expect(enAppearance.map((f) => f.title)).toEqual([
      'Background Override',
      'Accent Color Override',
      'Border Color Override',
      'Text Color Override',
    ]);
    expect(coreFields[0].description).toBe('owner/repo 格式');
    expect(normalizeHexForColorInput('#abc')).toBe('#aabbcc');

    // Required select without default stays unset so Setup State catches it
    const initial = resolveWidgetConfig(schema, null);
    expect(initial.env).toBeUndefined();
    const initialReadiness = evaluateWidgetConfigReadiness(schema, initial, new Set(['gh_tok']));
    expect(initialReadiness.ready).toBe(false);
    expect(initialReadiness.missingRequiredFields.map((f) => f.key)).toEqual([
      'repoSlug',
      'apiToken',
      'env',
    ]);

    // Bound secret name missing from vault -> still unready
    const missingVaultSecret = evaluateWidgetConfigReadiness(
      schema,
      { repoSlug: 'One-h/pulse-hub', apiToken: 'missing_key', env: 'prod' },
      new Set(['gh_tok']),
    );
    expect(missingVaultSecret.ready).toBe(false);
    expect(missingVaultSecret.invalidRequiredFields.map((i) => i.field.key)).toEqual(['apiToken']);

    // Unsafe color & missing secret key rejected during form validation
    const invalidForm = validateAndNormalizeConfigValues(
      fields,
      {
        repoSlug: 'One-h/pulse-hub',
        apiToken: 'missing_key',
        env: '',
        pollIntervalSec: '5',
        overrideBg: 'url(https://evil.example/bg.png)',
      },
      { availableSecretKeys: new Set(['gh_tok']) },
    );
    expect(invalidForm.ok).toBe(false);
    if (!invalidForm.ok) {
      expect(Object.keys(invalidForm.errors)).toEqual([
        'apiToken',
        'env',
        'pollIntervalSec',
        'overrideBg',
      ]);
    }

    // Validated full config flips readiness to true
    const validForm = validateAndNormalizeConfigValues(
      fields,
      {
        repoSlug: 'One-h/pulse-hub',
        apiToken: 'gh_tok',
        env: 'prod',
        pollIntervalSec: '120',
        accentColor: '#38bdf8',
        overrideBg: '#0f172a',
        overrideAccent: '',
      },
      { availableSecretKeys: new Set(['gh_tok']) },
    );
    expect(validForm).toEqual({
      ok: true,
      config: {
        repoSlug: 'One-h/pulse-hub',
        apiToken: 'gh_tok',
        env: 'prod',
        pollIntervalSec: 120,
        accentColor: '#38bdf8',
        overrideBg: '#0f172a',
        overrideAccent: '',
        overrideBorder: '',
        overrideText: '',
      },
    });
    if (validForm.ok) {
      expect(
        evaluateWidgetConfigReadiness(schema, validForm.config, new Set(['gh_tok'])).ready,
      ).toBe(true);
    }
  });

  it('runs updated git-status and github-dev-watcher / endpoint-uptime example widgets with new configSchema options', async () => {
    const gitManifest = JSON.parse(
      fs.readFileSync(path.join(process.cwd(), 'widgets/com.pulsehub.git-status/manifest.json'), 'utf8'),
    ) as { sources: Array<{ intervalSec: unknown; args: string[] }>; configSchema: Record<string, unknown> };
    expect(gitManifest.sources[0].intervalSec).toBe('{{config:pollIntervalSec}}');
    expect(gitManifest.sources[0].args).toContain('{{config:repoPath}}');

    const gitLogic = fs.readFileSync(
      path.join(process.cwd(), 'widgets/com.pulsehub.git-status/logic.js'),
      'utf8',
    );
    const gitEvt: BusEvent = {
      topic: 'dev.git',
      payload: {
        stdout: [
          '## main...origin/main',
          ' M README.md',
          '?? scratch.txt',
        ].join('\n'),
        exitCode: 0,
      },
      ts: 1765000000000,
      source: 'cmd:test',
    };

    const trackedOnlyState = await runLogicFileInWorker(gitLogic, gitEvt, {}, {
      repoPath: '/Users/dev/pulse-hub',
      maxFiles: 5,
      statusFilter: 'tracked-only',
      overrideText: '#e2e8f0',
    });
    expect(trackedOnlyState.title).toBe('pulse-hub');
    expect(trackedOnlyState.badge).toBe('1 dirty');
    expect((trackedOnlyState.items as unknown[]).length).toBe(1);
    expect(trackedOnlyState.overrideText).toBe('#e2e8f0');

    const ghManifest = JSON.parse(
      fs.readFileSync(path.join(process.cwd(), 'widgets/com.pulsehub.github-dev-watcher/manifest.json'), 'utf8'),
    ) as { configSchema: Record<string, unknown> };
    expect(evaluateWidgetConfigReadiness(ghManifest.configSchema, { repoSlug: '' }).ready).toBe(false);
    expect(
      evaluateWidgetConfigReadiness(ghManifest.configSchema, {
        repoSlug: 'One-h/pulse-hub',
        pollIntervalSec: 180,
      }).ready,
    ).toBe(true);

    const uptimeManifest = JSON.parse(
      fs.readFileSync(path.join(process.cwd(), 'widgets/com.pulsehub.endpoint-uptime/manifest.json'), 'utf8'),
    ) as { configSchema: Record<string, unknown> };
    expect(
      evaluateWidgetConfigReadiness(
        uptimeManifest.configSchema,
        { endpointPath: 'api/v1/health', authToken: 'demo_api_token' },
        new Set(['demo_api_token']),
      ).ready,
    ).toBe(true);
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
