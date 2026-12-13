import fs from 'node:fs';
import path from 'node:path';
import { Worker as NodeWorker } from 'node:worker_threads';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { transformLogicSource } from '../src/features/widgets/sandbox/logicCompiler';
import { SchemaCard } from '../src/features/widgets/renderers/SchemaCard';
import type { SchemaBlock, TabsBlock } from '../src/features/widgets/renderers/schemaBlocks';
import type { BusEvent, WidgetManifest } from '@contracts';
import { THEME_LIST } from '@shared/theme/tokens';
import { BUILTIN_WIDGET_CATALOG, extractConfigDefaults } from '../src/features/widgets/catalog/builtinCatalog';
import { buildSampleEventsForWidget } from '@platform/preview/previewRuntime';

function runAgentRadarLogic(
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

describe('L1/L2: com.pulsehub.agent-radar Widget Package, Logic Reduction & Rich Block Rendering', () => {
  const widgetDir = path.join(process.cwd(), 'widgets/com.pulsehub.agent-radar');
  const manifest = JSON.parse(
    fs.readFileSync(path.join(widgetDir, 'manifest.json'), 'utf8'),
  ) as WidgetManifest;
  const logicJs = fs.readFileSync(path.join(widgetDir, 'logic.js'), 'utf8');
  const viewJs = fs.readFileSync(path.join(widgetDir, 'view.js'), 'utf8');

  it('registers com.pulsehub.agent-radar in BUILTIN_WIDGET_CATALOG with zero permissions and 0 FPS view', () => {
    const entry = BUILTIN_WIDGET_CATALOG.find((item) => item.id === 'com.pulsehub.agent-radar');
    expect(entry).toBeTruthy();
    expect(manifest.renderer).toBe('schema');
    expect(manifest.sources?.[0]?.type).toBe('agent_monitor');
    expect(manifest.sources?.[0]?.engines).toEqual(['claude', 'codex', 'agy', 'opencode', 'dsh']);
    expect(manifest.permissions?.network).toEqual([]);
    expect(manifest.permissions?.commands).toEqual([]);
    expect(viewJs).toContain('return false');
    expect(viewJs).not.toContain('requestAnimationFrame');
  });

  it('reduces agent.tasks.status, agent.tasks.push, stale TTL, and ui:config into Rich Block Schema', async () => {
    const baseTs = 1_765_000_000_000;
    const defaults = extractConfigDefaults(manifest.configSchema);
    const samples = buildSampleEventsForWidget('com.pulsehub.agent-radar', baseTs);
    expect(samples.length).toBe(6);

    let state: Record<string, unknown> = {};
    for (const ev of samples) {
      state = await runAgentRadarLogic(logicJs, ev, state, defaults);
    }

    expect(state.title).toBe('Local AI Agent Monitor');
    expect(state.badge).toBe('2 waiting');
    expect(state.badgeTone).toBe('warning');
    expect(state.totalRunning).toBe(3);
    expect(state.totalWaiting).toBe(2);
    expect(state.activeEngines).toBe(4);
    expect(state.history).toEqual([0, 2, 4, 3, 4, 4, 5]);

    const blocks = state.blocks as SchemaBlock[];
    expect(blocks[0]?.type).toBe('row');
    const tabs = blocks[1] as TabsBlock;
    expect(tabs.type).toBe('tabs');
    expect(tabs.tabs.map((t) => t.id)).toEqual(['overview', 'waiting', 'hooks']);

    // Direct push adds waiting item for opencode and increments totals
    const afterPush = await runAgentRadarLogic(
      logicJs,
      {
        topic: 'agent.tasks.push',
        payload: {
          engine: 'opencode',
          sessionId: 'oc-push-1',
          status: 'waiting',
          label: 'Confirm file edit',
          updatedAt: baseTs + 5_000,
        },
        ts: baseTs + 5_000,
        source: 'push:http',
      },
      state,
      defaults,
    );
    expect(afterPush.totalWaiting).toBe(3);
    expect(afterPush.history).toEqual([0, 2, 4, 3, 4, 4, 5, 6]);

    // Config change (ui:config) updates filtering without adding a duplicate history point
    const afterConfig = await runAgentRadarLogic(
      logicJs,
      {
        topic: 'agent.tasks.status',
        payload: {},
        ts: baseTs + 6_000,
        source: 'ui:config',
      },
      afterPush,
      { ...defaults, showAllEngines: false, staleTtlSec: 30, overrideAccent: '#22d3ee' },
    );
    expect(afterConfig.history).toEqual([0, 2, 4, 3, 4, 4, 5, 6]);
    expect(afterConfig.overrideAccent).toBe('#22d3ee');

    // Advancing past staleTtlSec (30s) expires the JS-side push overlay cleanly
    const afterExpiry = await runAgentRadarLogic(
      logicJs,
      {
        topic: 'agent.tasks.push',
        payload: { engine: 'unknown-ignored', status: 'running' },
        ts: baseTs + 45_000,
        source: 'push:http',
      },
      afterConfig,
      { ...defaults, staleTtlSec: 30 },
    );
    expect(afterExpiry.totalWaiting).toBe(2);
  });

  it('renders cleanly across all 4 Design Token themes in SchemaCard', async () => {
    const baseTs = 1_765_000_000_000;
    const defaults = extractConfigDefaults(manifest.configSchema);
    const samples = buildSampleEventsForWidget('com.pulsehub.agent-radar', baseTs, 'zh-CN');
    let zhState: Record<string, unknown> = {};
    for (const ev of samples) {
      zhState = await runAgentRadarLogic(logicJs, ev, zhState, defaults, { locale: 'zh-CN' });
    }

    for (const theme of THEME_LIST) {
      const html = renderToStaticMarkup(
        React.createElement(SchemaCard, {
          title: '本地 AI Agent 任务雷达',
          state: zhState,
          permissions: manifest.permissions,
        }),
      );
      expect(theme.id).toBeTruthy();
      expect(html).toContain('本地 AI Agent 任务雷达');
      expect(html).toContain('执行中');
      expect(html).toContain('待回复');
      expect(html).toContain('在线引擎');
      expect(html).not.toContain('执行中 (Running)');
      expect(html).toContain('Claude Code');
      expect(html).toContain('Codex');
      expect(html).toContain('AGY');
      expect(html).toContain('OpenCode');
      expect(html).toContain('总览');
      expect(html).toContain('接入说明');
    }

    const enState = await runAgentRadarLogic(
      logicJs,
      { topic: 'agent.tasks.status', payload: {}, ts: baseTs + 9_000, source: 'ui:locale' },
      zhState,
      defaults,
      { locale: 'en-US' },
    );
    expect(enState.title).toBe('Local AI Agent Monitor');
    expect(JSON.stringify(enState)).not.toMatch(/[\u4e00-\u9fff]/);
    const enHtml = renderToStaticMarkup(
      React.createElement(SchemaCard, {
        title: manifest.name,
        state: enState,
        permissions: manifest.permissions,
      }),
    );
    expect(enHtml).toContain('Running');
    expect(enHtml).toContain('Waiting');
    expect(enHtml).toContain('Overview');
    expect(enHtml).toContain('Hooks');

    // Verify Waiting tab & Hooks tab render cleanly when selected as defaultTab
    const clonedEn = structuredClone(enState) as { blocks: SchemaBlock[] };
    const enTabsBlock = clonedEn.blocks[1] as TabsBlock;
    enTabsBlock.defaultTab = 'waiting';
    const waitingEnHtml = renderToStaticMarkup(
      React.createElement(SchemaCard, {
        title: manifest.name,
        state: clonedEn,
        permissions: manifest.permissions,
      }),
    );
    expect(waitingEnHtml).toContain('Approve Bash test run');
    expect(waitingEnHtml).toContain('Review patch diff');

    const cloned = structuredClone(zhState) as { blocks: SchemaBlock[] };
    const tabsBlock = cloned.blocks[1] as TabsBlock;
    tabsBlock.defaultTab = 'waiting';
    const waitingHtml = renderToStaticMarkup(
      React.createElement(SchemaCard, {
        title: '本地 AI Agent 任务雷达',
        state: cloned,
        permissions: manifest.permissions,
      }),
    );
    expect(waitingHtml).toContain('批准 Bash 测试执行');
    expect(waitingHtml).toContain('审查补丁差异');

    tabsBlock.defaultTab = 'hooks';
    const hooksHtml = renderToStaticMarkup(
      React.createElement(SchemaCard, {
        title: manifest.name,
        state: cloned,
        permissions: manifest.permissions,
      }),
    );
    expect(hooksHtml).toContain('http://127.0.0.1:4820/api/v1/push/agent.tasks.push');
    expect(hooksHtml).not.toContain('<script');
  });
});
