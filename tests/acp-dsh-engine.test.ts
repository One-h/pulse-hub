import fs from 'node:fs';
import path from 'node:path';
import { Worker as NodeWorker } from 'node:worker_threads';
import { describe, expect, it } from 'vitest';
import {
  deriveDefaultAcpCardTitle,
  getAcpEngineMeta,
  getPreviewEngineModelPreset,
  normalizeAcpEngineId,
} from '@features/agent/timeline/model/acp-timeline/metadata';
import { ACP_ENGINE_IDS } from '@features/agent/timeline/model/acp-timeline/types';
import { transformLogicSource } from '../src/features/widgets/sandbox/logicCompiler';
import { getSourceAgentMeta } from '@features/hitl';
import type { BusEvent, WidgetManifest } from '@contracts';
import { extractConfigDefaults } from '../src/features/widgets/catalog/builtinCatalog';
import { buildSampleEventsForWidget } from '@platform/preview/previewRuntime';

function runWidgetLogic(
  logicCode: string,
  event: BusEvent,
  state: Record<string, unknown>,
  config: Record<string, unknown>,
  meta?: { locale?: 'zh-CN' | 'en-US' },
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
        const nextState = onEvent(${JSON.stringify(event)}, ${JSON.stringify(state)}, ${JSON.stringify(config)}, ${JSON.stringify(meta ?? {})});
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

describe('L1: DSH (DeepSeek Harness) ACP Engine Registration, Styles, HITL & Agent Radar (Issue #167)', () => {
  it('registers dsh in ACP_ENGINE_IDS, normalization, metadata, titles, and preview presets', () => {
    expect(ACP_ENGINE_IDS).toContain('dsh');

    for (const alias of ['dsh', 'DSH', 'deepseek-harness', 'DeepSeek-Harness', 'dsh-cli']) {
      expect(normalizeAcpEngineId(alias)).toBe('dsh');
      expect(getAcpEngineMeta(alias)).toEqual({
        id: 'dsh',
        label: 'DSH',
        shortLabel: 'DSH',
        toneClass: 'dsh',
      });
    }

    expect(deriveDefaultAcpCardTitle('dsh', '/tmp/workspace/pulse-hub')).toBe('DSH · pulse-hub');

    const preset = getPreviewEngineModelPreset('dsh');
    expect(preset.modelSwitchSupported).toBe(true);
    expect(preset.availableModels.length).toBeGreaterThanOrEqual(2);
    expect(preset.availableModels.some((m) => m.name.toLowerCase().includes('deepseek'))).toBe(true);
    expect(preset.thoughtLevelSwitchSupported).toBe(true);
    expect(preset.defaultThoughtLevel).toBe('high');
    expect(preset.availableThoughtLevels.map((o) => o.value)).toEqual(['off', 'low', 'high', 'max']);
  });

  it('maps dsh sourceAgent aliases cleanly in HITL helpers and defines dedicated CSS styles', () => {
    for (const alias of ['dsh', 'DSH', 'dsh-cli', 'deepseek-harness', 'deepseek-harness-acp']) {
      expect(getSourceAgentMeta(alias)).toEqual({ label: 'DSH', key: 'dsh' });
    }

    const acpCss = fs.readFileSync(
      path.join(process.cwd(), 'src/features/agent/session/components/acp-session-card.css'),
      'utf8',
    );
    const hitlCss = fs.readFileSync(
      path.join(process.cwd(), 'src/features/hitl/components/hitl-tray.css'),
      'utf8',
    );
    expect(acpCss).toContain('.acp-engine-badge.engine-dsh');
    expect(hitlCss).toContain('.hitl-agent-dsh');
  });

  it('tracks dsh in agent-radar widget with legacy 4-engine state compatibility and bilingual purity', async () => {
    const widgetDir = path.join(process.cwd(), 'widgets/com.pulsehub.agent-radar');
    const manifest = JSON.parse(
      fs.readFileSync(path.join(widgetDir, 'manifest.json'), 'utf8'),
    ) as WidgetManifest;
    const logicJs = fs.readFileSync(path.join(widgetDir, 'logic.js'), 'utf8');
    const defaults = extractConfigDefaults(manifest.configSchema);
    const baseTs = 1_765_200_000_000;

    expect(manifest.sources?.[0]?.engines).toContain('dsh');

    // Preview samples include dsh
    const samples = buildSampleEventsForWidget('com.pulsehub.agent-radar', baseTs, 'en-US');
    let state: Record<string, unknown> = {};
    for (const ev of samples) {
      state = await runWidgetLogic(logicJs, ev, state, defaults, { locale: 'en-US' });
    }
    const engines = state.engines as Array<{ id: string; name: string }>;
    expect(engines.some((e) => e.id === 'dsh' && e.name === 'DSH')).toBe(true);
    expect(String(state.subtitle)).toContain('DSH');
    expect(JSON.stringify(state)).not.toMatch(/[\u4e00-\u9fff]/);

    // Backward-compatible merge: legacy 4-engine persisted state receiving a dsh push event
    const legacyState = {
      baseEngines: [
        { id: 'claude', name: 'Claude Code', installed: true, running: 0, waiting: 0, activeProcesses: 0, status: 'idle', source: 'none', lastUpdated: baseTs },
        { id: 'codex', name: 'Codex', installed: true, running: 0, waiting: 0, activeProcesses: 0, status: 'idle', source: 'none', lastUpdated: baseTs },
        { id: 'agy', name: 'AGY', installed: true, running: 0, waiting: 0, activeProcesses: 0, status: 'idle', source: 'none', lastUpdated: baseTs },
        { id: 'opencode', name: 'OpenCode', installed: true, running: 0, waiting: 0, activeProcesses: 0, status: 'idle', source: 'none', lastUpdated: baseTs },
      ],
      baseWaiting: [],
      pushOverlay: {},
      history: [0],
    };

    const afterDshPush = await runWidgetLogic(
      logicJs,
      {
        topic: 'agent.tasks.push',
        payload: {
          engine: 'deepseek-harness',
          sessionId: 'dsh-sess-1',
          status: 'waiting',
          label: 'Approve DSH tool execution',
          updatedAt: baseTs + 1000,
        },
        ts: baseTs + 1000,
        source: 'push:http',
      },
      legacyState,
      defaults,
      { locale: 'zh-CN' },
    );

    expect(afterDshPush.totalWaiting).toBe(1);
    const mergedEngines = afterDshPush.engines as Array<{ id: string; name: string; waiting: number; status: string }>;
    const dshEntry = mergedEngines.find((e) => e.id === 'dsh');
    expect(dshEntry).toMatchObject({ id: 'dsh', name: 'DSH', waiting: 1, status: 'waiting' });
  });
});
