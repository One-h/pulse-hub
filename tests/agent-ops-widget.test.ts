import { Worker as NodeWorker } from 'node:worker_threads';
import { describe, expect, it } from 'vitest';
import { transformLogicSource } from '../src/features/widgets/sandbox/logicCompiler';
import type { BusEvent } from '@contracts';
import {
  BUILTIN_WIDGET_CATALOG,
  extractConfigDefaults,
  getBuiltinWidgetCatalog,
} from '../src/features/widgets/catalog/builtinCatalog';
import { buildSampleEventsForWidget } from '@platform/preview/previewRuntime';

const CJK_RE = /[\u4e00-\u9fff]/;
const FORBIDDEN_JARGON = [
  'hub_analytics',
  'acp_routing_history',
  'hitl_ask_requests',
  'com.pulsehub.',
  'SQLite',
  '0 FPS',
];

function runLogicInSandbox(
  logicCode: string,
  event: BusEvent,
  state: Record<string, unknown>,
  config: Record<string, unknown>,
  locale: 'zh-CN' | 'en-US',
): Promise<{ nextState: Record<string, unknown>; context: unknown; durationMs: number }> {
  return new Promise((resolve, reject) => {
    const transformed = transformLogicSource(logicCode);
    const script = `
      const { parentPort } = require('node:worker_threads');
      Object.freeze(Object.prototype);
      Object.freeze(Array.prototype);
      try {
        const factory = new Function(
          'fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'importScripts', 'self', 'globalThis',
          '"use strict";\\n' + ${JSON.stringify(transformed)} + '\\nreturn { onEvent, toContext: typeof toContext === "function" ? toContext : null };'
        );
        const mod = factory(undefined, undefined, undefined, undefined, undefined, undefined, undefined);
        const start = performance.now();
        const nextState = mod.onEvent(
          ${JSON.stringify(event)},
          ${JSON.stringify(state)},
          ${JSON.stringify(config)},
          { locale: ${JSON.stringify(locale)} }
        );
        const durationMs = performance.now() - start;
        const context = mod.toContext ? mod.toContext(nextState, ${JSON.stringify(config)}, { locale: ${JSON.stringify(locale)} }) : null;
        parentPort.postMessage({ ok: true, nextState, context, durationMs });
      } catch (err) {
        parentPort.postMessage({ ok: false, error: err && err.message ? err.message : String(err) });
      }
    `;
    const worker = new NodeWorker(script, { eval: true });
    worker.on(
      'message',
      (msg: {
        ok: boolean;
        nextState?: Record<string, unknown>;
        context?: unknown;
        durationMs?: number;
        error?: string;
      }) => {
        void worker.terminate();
        if (msg.ok && msg.nextState) {
          resolve({
            nextState: msg.nextState,
            context: msg.context ?? null,
            durationMs: msg.durationMs ?? 0,
          });
        } else {
          reject(new Error(msg.error ?? 'worker failed'));
        }
      },
    );
  });
}

function getAgentOpsEntry() {
  const entry = BUILTIN_WIDGET_CATALOG.find((w) => w.id === 'com.pulsehub.agent-ops');
  expect(entry, 'com.pulsehub.agent-ops must be auto-discovered in BUILTIN_WIDGET_CATALOG').toBeDefined();
  return entry!;
}

describe('Issue #295: Agent Ops Review Built-in Widget (com.pulsehub.agent-ops)', () => {
  it('auto-discovers com.pulsehub.agent-ops with declarative hub_analytics source, zero permissions, and clean bilingual catalog copy', () => {
    const entry = getAgentOpsEntry();
    const manifest = entry.package.manifest;

    expect(entry.category).toBe('dev');
    expect(entry.starter).toBe(false);
    expect(manifest.renderer).toBe('schema');
    expect(manifest.permissions?.network).toEqual([]);
    expect(manifest.permissions?.commands ?? []).toEqual([]);
    expect(manifest.topics).toContain('hub.analytics.summary');
    expect(manifest.sources).toHaveLength(1);
    expect(manifest.sources?.[0]!.type).toBe('hub_analytics');
    expect(manifest.sources?.[0]!.intervalSec).toBe(30);
    expect(manifest.sources?.[0]!.topic).toBe('hub.analytics.summary');
    expect(manifest.sources?.[0]!.windowDays).toBe('{{config:windowRange}}');
    expect(manifest.sources?.[0]!.canvasId).toBe('{{config:canvasId}}');

    const zhEntry = getBuiltinWidgetCatalog('zh-CN').find((w) => w.id === 'com.pulsehub.agent-ops')!;
    const enEntry = getBuiltinWidgetCatalog('en-US').find((w) => w.id === 'com.pulsehub.agent-ops')!;
    for (const jargon of FORBIDDEN_JARGON) {
      expect(zhEntry.title).not.toContain(jargon);
      expect(zhEntry.description).not.toContain(jargon);
      expect(zhEntry.permissionSummary ?? '').not.toContain(jargon);
      expect(enEntry.title).not.toContain(jargon);
      expect(enEntry.description).not.toContain(jargon);
      expect(enEntry.permissionSummary ?? '').not.toContain(jargon);
    }
    expect(enEntry.title).not.toMatch(CJK_RE);
    expect(enEntry.description).not.toMatch(CJK_RE);
    expect(enEntry.permissionSummary ?? '').not.toMatch(CJK_RE);
  });

  it('renders healthy normal state across zh-CN and en-US within 50ms worker budget and zero jargon', async () => {
    const entry = getAgentOpsEntry();
    const logicJs = entry.package.logicJs!;
    const config = extractConfigDefaults(entry.package.manifest.configSchema);
    const now = 1_760_000_000_000;
    const sampleZh = buildSampleEventsForWidget('com.pulsehub.agent-ops', now, 'zh-CN')[0]!;

    const zhRes = await runLogicInSandbox(logicJs, sampleZh, {}, config, 'zh-CN');
    expect(zhRes.durationMs).toBeLessThan(50);
    expect(zhRes.nextState.title).toBe('Agent 效能复盘');
    expect(String(zhRes.nextState.subtitle)).toContain('近 7 天');

    const zhBlocks = zhRes.nextState.blocks as Array<Record<string, unknown>>;
    expect(zhBlocks).toHaveLength(2);
    expect(zhBlocks[0]!.type).toBe('grid');
    expect(zhBlocks[1]!.type).toBe('tabs');
    const tabs = (zhBlocks[1]!.tabs as Array<{ id: string; label: string }>).map((t) => t.id);
    expect(tabs).toEqual(['overview', 'engines', 'routing', 'tools']);

    const zhBlocksJson = JSON.stringify(zhBlocks);
    expect(zhBlocksJson).not.toContain('NaN');
    for (const jargon of FORBIDDEN_JARGON) {
      expect(zhBlocksJson).not.toContain(jargon);
    }

    // Live locale switch to en-US produces zero CJK characters and zero jargon
    const enRes = await runLogicInSandbox(
      logicJs,
      { ...sampleZh, source: 'ui:locale' },
      zhRes.nextState,
      config,
      'en-US',
    );
    expect(enRes.durationMs).toBeLessThan(50);
    expect(enRes.nextState.title).toBe('Agent Ops Review');
    const enSerialized = JSON.stringify({
      title: enRes.nextState.title,
      subtitle: enRes.nextState.subtitle,
      badge: enRes.nextState.badge,
      footer: enRes.nextState.footer,
      blocks: enRes.nextState.blocks,
    });
    expect(enSerialized).not.toMatch(CJK_RE);
    expect(enSerialized).not.toContain('NaN');
    for (const jargon of FORBIDDEN_JARGON) {
      expect(enSerialized).not.toContain(jargon);
    }

    // Verify toContext returns sanitized summary
    const ctx = enRes.context as Record<string, unknown>;
    expect(ctx).toBeTruthy();
    expect((ctx.overview as Record<string, unknown>).totalTurns).toBe(118);
  });

  it('renders friendly empty state with zero NaN and zero errors when database has no history', async () => {
    const entry = getAgentOpsEntry();
    const logicJs = entry.package.logicJs!;
    const config = extractConfigDefaults(entry.package.manifest.configSchema);
    const emptyEvent: BusEvent = {
      topic: 'hub.analytics.summary',
      ts: 1_760_000_000_000,
      source: 'hub_analytics:com.pulsehub.agent-ops:hub-analytics-rollup',
      payload: {
        overview: {
          activeSessions: 0,
          errorSessions: 0,
          totalTurns: 0,
          userTurns: 0,
          assistantTurns: 0,
          toolCalls: 0,
          toolFailures: 0,
          toolErrorRate: 0,
          artifactsTotal: 0,
          artifactsByKind: { rich: 0, graph: 0, pr: 0, markdown: 0, html: 0 },
          routesTotal: 0,
          routesDelivered: 0,
          routesFailed: 0,
          routesDedupSkipped: 0,
          routeSuccessRate: 0,
          hitlTotal: 0,
          hitlAnswered: 0,
          hitlDismissed: 0,
          hitlTimeout: 0,
          hitlCancelled: 0,
          hitlPending: 0,
          hitlResolvedRate: 0,
          hitlMedianWaitMs: 0,
          hitlWaitSamples: 0,
        },
        dailyTrend: [],
        byEngine: [],
        topRules: [],
        topTools: [],
        window: {
          windowHours: 168,
          preset: '7d',
          granularity: 'day',
          sinceMs: 1_759_395_200_000,
          untilMs: 1_760_000_000_000,
          canvasId: null,
        },
        generatedAt: 1_760_000_000_000,
      },
    };

    const resZh = await runLogicInSandbox(logicJs, emptyEvent, {}, config, 'zh-CN');
    expect(resZh.durationMs).toBeLessThan(50);
    expect(resZh.nextState.badge).toBe('暂无数据');
    expect(resZh.nextState.badgeTone).toBe('muted');
    const serializedZh = JSON.stringify(resZh.nextState.blocks);
    expect(serializedZh).toContain('overview-empty-callout');
    expect(serializedZh).not.toContain('NaN');
    expect(serializedZh).not.toContain('Infinity');

    const resEn = await runLogicInSandbox(logicJs, emptyEvent, {}, config, 'en-US');
    expect(resEn.nextState.badge).toBe('No data');
    expect(JSON.stringify(resEn.nextState.blocks)).not.toMatch(CJK_RE);
  });

  it('surfaces danger alert callout when routing rules fail heavily or tool error rate spikes', async () => {
    const entry = getAgentOpsEntry();
    const logicJs = entry.package.logicJs!;
    const config = { ...extractConfigDefaults(entry.package.manifest.configSchema), overrideAccent: '#ef4444' };
    const alertEvent: BusEvent = {
      topic: 'hub.analytics.summary',
      ts: 1_760_000_000_000,
      source: 'hub_analytics:com.pulsehub.agent-ops:hub-analytics-rollup',
      payload: {
        overview: {
          activeSessions: 3,
          errorSessions: 2,
          totalTurns: 16,
          userTurns: 8,
          assistantTurns: 8,
          toolCalls: 10,
          toolFailures: 4,
          toolErrorRate: 40.0,
          artifactsTotal: 1,
          artifactsByKind: { rich: 1, graph: 0, pr: 0, markdown: 0, html: 0 },
          routesTotal: 5,
          routesDelivered: 2,
          routesFailed: 3,
          routesDedupSkipped: 0,
          routeSuccessRate: 40.0,
          hitlTotal: 2,
          hitlAnswered: 1,
          hitlDismissed: 0,
          hitlTimeout: 1,
          hitlCancelled: 0,
          hitlPending: 0,
          hitlResolvedRate: 50.0,
          hitlMedianWaitMs: 65_000,
          hitlWaitSamples: 1,
        },
        dailyTrend: [
          { bucketStartMs: 1_759_900_000_000, label: '00:00', turns: 6, artifacts: 0, toolCalls: 4, routes: 2 },
          { bucketStartMs: 1_759_950_000_000, label: '12:00', turns: 10, artifacts: 1, toolCalls: 6, routes: 3 },
        ],
        byEngine: [
          { engine: 'claude', sessions: 2, turns: 10, toolCalls: 6, toolFailures: 3, errorSessions: 1 },
          { engine: 'codex', sessions: 1, turns: 6, toolCalls: 4, toolFailures: 1, errorSessions: 1 },
        ],
        topRules: [
          {
            ruleId: 'r1',
            ruleName: 'Deploy Watch',
            triggers: 5,
            delivered: 2,
            failed: 3,
            dedupSkipped: 0,
            successRate: 40.0,
            lastStatus: 'failed',
            lastRoutedAt: 1_759_999_000_000,
          },
        ],
        topTools: [
          { toolName: 'Bash', calls: 10, failures: 4, errorRate: 40.0 },
        ],
        window: {
          windowHours: 24,
          preset: '24h',
          granularity: 'hour',
          sinceMs: 1_759_913_600_000,
          untilMs: 1_760_000_000_000,
          canvasId: 'github-dev-flow',
        },
        generatedAt: 1_760_000_000_000,
      },
    };

    const res = await runLogicInSandbox(logicJs, alertEvent, {}, config, 'zh-CN');
    expect(res.durationMs).toBeLessThan(50);
    expect(res.nextState.badge).toBe('告警');
    expect(res.nextState.badgeTone).toBe('danger');
    expect(res.nextState.overrideAccent).toBe('#ef4444');
    expect(String(res.nextState.subtitle)).toContain('github-dev-flow');
    const serialized = JSON.stringify(res.nextState.blocks);
    expect(serialized).toContain('Deploy Watch');
    expect(serialized).toContain('"tone":"danger"');
    expect(serialized).not.toContain('NaN');
  });
});
