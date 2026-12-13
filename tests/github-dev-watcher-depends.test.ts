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

interface NormalizedIssue {
  number: number;
  title: string;
  author: string;
  labels: string[];
  comments: number;
  dependsOn: number[];
  blockedBy: number[];
  manualBlocked: boolean;
  isBlocked: boolean;
}

interface WatcherContext {
  repoSlug: string;
  defaultBranch: string;
  stars: number;
  openPrs: unknown[];
  openIssues: NormalizedIssue[];
  readyIssueCount: number;
  blockedIssueCount: number;
  readyIssues: Array<{ number: number; title: string; dependsOn: number[]; labels: string[] }>;
  blockedIssues: Array<{
    number: number;
    title: string;
    dependsOn: number[];
    blockedBy: number[];
    manualBlocked: boolean;
    labels: string[];
  }>;
  recentRuns: unknown[];
  ciFailedCount: number;
  conflictCount: number;
}

function runWatcherLogic(
  logicCode: string,
  event: BusEvent,
  state: Record<string, unknown>,
  config: Record<string, unknown>,
  locale: 'zh-CN' | 'en-US' = 'zh-CN',
): Promise<{ nextState: Record<string, unknown>; context: WatcherContext }> {
  return new Promise((resolve, reject) => {
    const transformed = transformLogicSource(logicCode);
    const script = `
      const { parentPort } = require('node:worker_threads');
      Object.freeze(Object.prototype);
      Object.freeze(Array.prototype);
      try {
        const factory = new Function(
          'fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'importScripts', 'self', 'globalThis',
          '"use strict";\\n' + ${JSON.stringify(transformed)} + '\\nreturn { onEvent, toContext };'
        );
        const mod = factory(undefined, undefined, undefined, undefined, undefined, undefined, undefined);
        const nextState = mod.onEvent(
          ${JSON.stringify(event)},
          ${JSON.stringify(state)},
          ${JSON.stringify(config)},
          { locale: ${JSON.stringify(locale)} }
        );
        const context = mod.toContext(nextState, ${JSON.stringify(config)});
        parentPort.postMessage({ ok: true, nextState, context });
      } catch (err) {
        parentPort.postMessage({ ok: false, error: err && err.message ? err.message : String(err) });
      }
    `;
    const worker = new NodeWorker(script, { eval: true });
    worker.on(
      'message',
      (msg: { ok: boolean; nextState?: Record<string, unknown>; context?: WatcherContext; error?: string }) => {
        void worker.terminate();
        if (msg.ok && msg.nextState && msg.context) {
          resolve({ nextState: msg.nextState, context: msg.context });
        } else {
          reject(new Error(msg.error ?? 'worker failed'));
        }
      },
    );
  });
}

function getWatcherPackage() {
  const entry = BUILTIN_WIDGET_CATALOG.find((w) => w.id === 'com.pulsehub.github-dev-watcher');
  expect(entry).toBeDefined();
  return entry!.package;
}

function findIssuesTableRows(state: Record<string, unknown>) {
  const blocks = state.blocks as Array<Record<string, unknown>>;
  const tabsBlock = blocks.find((b) => b.id === 'gh-watcher-tabs') as {
    tabs: Array<{ id: string; blocks: Array<Record<string, unknown>> }>;
  };
  const issuesTab = tabsBlock.tabs.find((t) => t.id === 'issues')!;
  const table = issuesTab.blocks.find((b) => b.id === 'gh-issues-table') as {
    rows: Array<{ num: string; title: string; tag: { text: string; tone: string; badge: boolean } }>;
  };
  return table.rows;
}

function findIssuesKpi(state: Record<string, unknown>) {
  const blocks = state.blocks as Array<Record<string, unknown>>;
  const heroRow = blocks.find((b) => b.id === 'gh-hero-row') as {
    children: Array<{ id: string; value: number; hint: string; tone: string }>;
  };
  return heroRow.children.find((c) => c.id === 'gh-kpi-issues')!;
}

function findTriageChecklistItem(state: Record<string, unknown>) {
  const blocks = state.blocks as Array<Record<string, unknown>>;
  const tabsBlock = blocks.find((b) => b.id === 'gh-watcher-tabs') as {
    tabs: Array<{ id: string; blocks: Array<Record<string, unknown>> }>;
  };
  const checklistTab = tabsBlock.tabs.find((t) => t.id === 'checklist')!;
  const checklist = checklistTab.blocks.find((b) => b.id === 'gh-triage-checklist') as {
    items: Array<{ id: string; label: string; meta: string; tone: string }>;
  };
  return checklist.items.find((item) => item.id === 'chk-triage')!;
}

describe('Issue #189: GitHub Dev Watcher Issue Dependency Parsing & Context Output', () => {
  const pkg = getWatcherPackage();
  const logicJs = pkg.logicJs!;
  const defaultCfg = extractConfigDefaults(pkg.manifest.configSchema);
  const ts = 1_765_100_000_000;

  it('raises gh-open-issues per_page to 50 without adding extra network domains or commands', () => {
    const issueSource = (pkg.manifest.sources ?? []).find((s) => s.id === 'gh-open-issues');
    expect(issueSource).toBeDefined();
    expect(issueSource?.type).toBe('http_poll');
    expect(issueSource?.url).toBe('https://api.github.com/repos/{{config:repoSlug}}/issues?state=open&per_page=50');
    expect(pkg.manifest.permissions?.network).toEqual(['api.github.com']);
    expect(pkg.manifest.permissions?.commands).toEqual([]);
  });

  it('parses all dependency keywords, markdown formats, self-references, prose mentions, and code fences accurately', async () => {
    const payload = [
      { number: 101, title: 'Base infra', labels: [{ name: 'enhancement' }] },
      { number: 102, title: 'Auth layer', labels: [{ name: 'enhancement' }] },
      { number: 103, title: 'Metrics API', labels: [{ name: 'bug' }] },
      {
        number: 104,
        title: 'PR disguised in issues API',
        pull_request: { url: 'https://api.github.com/repos/One-h/pulse-hub/pulls/104' },
      },
      {
        number: 201,
        title: 'Keyword matrix & self-ref filter',
        labels: [{ name: 'enhancement' }],
        body: [
          'This issue relates to #101 in normal prose and should not trigger.',
          'Also see #102 for context.',
          '```markdown',
          'Depends-on: #103',
          '```',
          '- **Depends-on:** #201, #102, #101, #102',
          '* Blocked-by: #99',
          '> **前置依赖**：#104、#101',
          '依赖: #88',
        ].join('\n'),
      },
      {
        number: 202,
        title: 'Space-separated english keywords',
        body: '  Blocked by: #103\n  depends on：#101 #102',
      },
      {
        number: 203,
        title: 'Ordinary mentions only',
        body: 'Fix regression from #101.\nThis feature depends on user feedback around #102.',
      },
    ];

    const { nextState, context } = await runWatcherLogic(
      logicJs,
      { topic: 'dev.github.issues', payload, ts, source: 'http_poll' },
      {},
      defaultCfg,
      'zh-CN',
    );

    const issues = nextState.issues as NormalizedIssue[];
    // PR #104 must be filtered out
    expect(issues.some((i) => i.number === 104)).toBe(false);

    const i201 = issues.find((i) => i.number === 201)!;
    // Deduped, ascending, self #201 excluded, fenced #103 excluded
    expect(i201.dependsOn).toEqual([88, 99, 101, 102, 104]);
    // Only open real issues (#101, #102) count as open blockers; #88/#99 are closed and #104 is a PR
    expect(i201.blockedBy).toEqual([101, 102]);
    expect(i201.manualBlocked).toBe(false);
    expect(i201.isBlocked).toBe(true);

    const i202 = issues.find((i) => i.number === 202)!;
    expect(i202.dependsOn).toEqual([101, 102, 103]);
    expect(i202.blockedBy).toEqual([101, 102, 103]);
    expect(i202.isBlocked).toBe(true);

    const i203 = issues.find((i) => i.number === 203)!;
    expect(i203.dependsOn).toEqual([]);
    expect(i203.blockedBy).toEqual([]);
    expect(i203.isBlocked).toBe(false);

    // Ready issues must be sorted ahead of blocked issues
    const firstBlockedIdx = issues.findIndex((i) => i.isBlocked);
    expect(firstBlockedIdx).toBe(4); // 101, 102, 103, 203 ready; 201, 202 blocked
    expect(issues.slice(0, firstBlockedIdx).every((i) => !i.isBlocked)).toBe(true);
    expect(issues.slice(firstBlockedIdx).every((i) => i.isBlocked)).toBe(true);

    expect(context.readyIssueCount).toBe(4);
    expect(context.blockedIssueCount).toBe(2);
  });

  it('transitions from blocked to unblocked when prerequisite closes, handles manual labels, and formats zh-CN & en-US badges', async () => {
    const blockedPayload = [
      {
        number: 170,
        title: 'Multi blocker (>2)',
        body: 'Depends-on: #161, #162, #163',
        labels: [],
      },
      {
        number: 165,
        title: 'Feature waiting on 162',
        body: '前置依赖：#162',
        labels: [{ name: 'enhancement' }],
      },
      {
        number: 166,
        title: 'Manual on-hold issue with 3 labels',
        body: 'No issue deps',
        labels: [{ name: 'enhancement' }, { name: 'p1' }, { name: 'On-Hold' }],
      },
      {
        number: 161,
        title: 'Prereq bug fix',
        labels: [{ name: 'bug' }],
      },
      {
        number: 162,
        title: 'Prereq unlabeled ready issue',
        labels: [],
      },
      {
        number: 163,
        title: 'Prereq third issue',
        labels: [{ name: 'docs' }],
      },
    ];

    // Check zh-CN blocked state
    const zhBlocked = await runWatcherLogic(
      logicJs,
      { topic: 'dev.github.issues', payload: blockedPayload, ts, source: 'http_poll' },
      { stars: 1420 },
      defaultCfg,
      'zh-CN',
    );
    expect(zhBlocked.nextState.readyIssueCount).toBe(3);
    expect(zhBlocked.nextState.blockedIssueCount).toBe(3);
    expect(findIssuesKpi(zhBlocked.nextState).hint).toBe('3 可派发 · 3 等依赖');
    expect(findTriageChecklistItem(zhBlocked.nextState).meta).toBe('3/6 可派发');

    // Ready issues come first (161, 162, 163), followed by blocked (170, 165) in top-5 table
    const zhRows = findIssuesTableRows(zhBlocked.nextState);
    expect(zhRows.map((r) => r.num)).toEqual(['#161', '#162', '#163', '#170', '#165']);
    expect(zhRows[0].tag).toEqual({ text: 'bug', tone: 'danger', badge: true });
    expect(zhRows[1].tag).toEqual({ text: '可派发', tone: 'accent', badge: true });
    expect(zhRows[3].tag).toEqual({ text: '等 #161, #162…', tone: 'warning', badge: true });
    expect(zhRows[4].tag).toEqual({ text: '等 #162', tone: 'warning', badge: true });

    // Check en-US blocked state (zero CJK)
    const enBlocked = await runWatcherLogic(
      logicJs,
      { topic: 'dev.github.issues', payload: blockedPayload, ts, source: 'http_poll' },
      { stars: 1420 },
      defaultCfg,
      'en-US',
    );
    expect(findIssuesKpi(enBlocked.nextState).hint).toBe('3 ready · 3 blocked');
    expect(findTriageChecklistItem(enBlocked.nextState).meta).toBe('3/6 ready');
    const enRows = findIssuesTableRows(enBlocked.nextState);
    expect(enRows[1].tag).toEqual({ text: 'Ready', tone: 'accent', badge: true });
    expect(enRows[3].tag).toEqual({ text: 'Waits #161, #162…', tone: 'warning', badge: true });
    expect(enRows[4].tag).toEqual({ text: 'Waits #162', tone: 'warning', badge: true });
    expect(JSON.stringify(enBlocked.nextState.blocks)).not.toMatch(/[\u4e00-\u9fff]/);

    // Check manual blocked badge directly when within top-5 rows
    const manualOnlyPayload = [
      {
        number: 166,
        title: 'Manual blocked issue',
        labels: [{ name: 'enhancement' }, { name: 'p1' }, { name: 'BLOCKED' }],
      },
    ];
    const zhManual = await runWatcherLogic(
      logicJs,
      { topic: 'dev.github.issues', payload: manualOnlyPayload, ts, source: 'http_poll' },
      {},
      defaultCfg,
      'zh-CN',
    );
    expect(findIssuesTableRows(zhManual.nextState)[0].tag).toEqual({
      text: '已阻塞',
      tone: 'warning',
      badge: true,
    });
    const enManual = await runWatcherLogic(
      logicJs,
      { topic: 'dev.github.issues', payload: manualOnlyPayload, ts, source: 'http_poll' },
      {},
      defaultCfg,
      'en-US',
    );
    expect(findIssuesTableRows(enManual.nextState)[0].tag).toEqual({
      text: 'Blocked',
      tone: 'warning',
      badge: true,
    });

    // Now prerequisite #162 closes -> #165 becomes unblocked automatically
    const unblockedPayload = [
      {
        number: 165,
        title: 'Feature waiting on 162',
        body: '前置依赖：#162',
        labels: [{ name: 'enhancement' }],
      },
    ];
    const zhUnblocked = await runWatcherLogic(
      logicJs,
      { topic: 'dev.github.issues', payload: unblockedPayload, ts: ts + 10_000, source: 'http_poll' },
      zhBlocked.nextState,
      defaultCfg,
      'zh-CN',
    );
    expect(zhUnblocked.nextState.readyIssueCount).toBe(1);
    expect(zhUnblocked.nextState.blockedIssueCount).toBe(0);
    expect((zhUnblocked.nextState.issues as NormalizedIssue[])[0]).toMatchObject({
      number: 165,
      dependsOn: [162],
      blockedBy: [],
      manualBlocked: false,
      isBlocked: false,
    });
    expect(findIssuesTableRows(zhUnblocked.nextState)[0].tag).toEqual({
      text: '已解锁',
      tone: 'success',
      badge: true,
    });
    expect(findIssuesKpi(zhUnblocked.nextState).hint).toBe('★ 1420');

    const enUnblocked = await runWatcherLogic(
      logicJs,
      { topic: 'dev.github.issues', payload: unblockedPayload, ts: ts + 10_000, source: 'http_poll' },
      enBlocked.nextState,
      defaultCfg,
      'en-US',
    );
    expect(findIssuesTableRows(enUnblocked.nextState)[0].tag).toEqual({
      text: 'Unblocked',
      tone: 'success',
      badge: true,
    });
  });

  it('outputs backward-compatible toContext fields alongside structured readyIssues and blockedIssues', async () => {
    const events = buildSampleEventsForWidget('com.pulsehub.github-dev-watcher', ts, 'zh-CN');
    let state: Record<string, unknown> = {};
    let ctx!: WatcherContext;
    for (const ev of events) {
      const res = await runWatcherLogic(logicJs, ev, state, defaultCfg, 'zh-CN');
      state = res.nextState;
      ctx = res.context;
    }

    // Top-level structure invariant (3 blocks + existing tab IDs)
    const blocks = state.blocks as Array<{ id: string; tabs?: Array<{ id: string }> }>;
    expect(blocks.map((b) => b.id)).toEqual(['gh-hero-row', 'gh-ci-progress', 'gh-watcher-tabs']);
    expect(blocks[2].tabs?.map((t) => t.id)).toEqual(['prs', 'issues', 'checklist']);

    // Backward-compatible toContext keys
    expect(ctx.repoSlug).toBe('One-h/pulse-hub');
    expect(ctx.defaultBranch).toBe('main');
    expect(ctx.stars).toBe(1420);
    expect(ctx.openPrs.length).toBe(3);
    expect(ctx.recentRuns.length).toBe(3);
    expect(ctx.ciFailedCount).toBe(1);
    expect(ctx.conflictCount).toBe(1);

    // New structured dependency fields from previewRuntime.ts sample data
    expect(ctx.readyIssueCount).toBe(2);
    expect(ctx.blockedIssueCount).toBe(1);
    expect(ctx.readyIssues).toEqual([
      {
        number: 162,
        title: 'Add high-frequency built-in practical widgets',
        dependsOn: [],
        labels: ['enhancement'],
      },
      {
        number: 158,
        title: 'Support custom timeout threshold on endpoint probe',
        dependsOn: [140],
        labels: ['bug'],
      },
    ]);
    expect(ctx.blockedIssues).toEqual([
      {
        number: 165,
        title: 'Expose dependency-aware issue queue in watcher',
        dependsOn: [162],
        blockedBy: [162],
        manualBlocked: false,
        labels: ['enhancement'],
      },
    ]);
    expect(ctx.openIssues.map((i) => ({ n: i.number, isBlocked: i.isBlocked, blockedBy: i.blockedBy }))).toEqual([
      { n: 162, isBlocked: false, blockedBy: [] },
      { n: 158, isBlocked: false, blockedBy: [] },
      { n: 165, isBlocked: true, blockedBy: [162] },
    ]);

    // Preview table rows show ready, unblocked, and waiting badges cleanly
    const rowsZh = findIssuesTableRows(state);
    expect(rowsZh.map((r) => ({ num: r.num, text: r.tag.text, tone: r.tag.tone }))).toEqual([
      { num: '#162', text: 'enhancement', tone: 'accent' },
      { num: '#158', text: '已解锁', tone: 'success' },
      { num: '#165', text: '等 #162', tone: 'warning' },
    ]);

    // Verify en-US preview rendering too
    let stateEn: Record<string, unknown> = {};
    for (const ev of buildSampleEventsForWidget('com.pulsehub.github-dev-watcher', ts, 'en-US')) {
      const res = await runWatcherLogic(logicJs, ev, stateEn, defaultCfg, 'en-US');
      stateEn = res.nextState;
    }
    const rowsEn = findIssuesTableRows(stateEn);
    expect(rowsEn.map((r) => ({ num: r.num, text: r.tag.text, tone: r.tag.tone }))).toEqual([
      { num: '#162', text: 'enhancement', tone: 'accent' },
      { num: '#158', text: 'Unblocked', tone: 'success' },
      { num: '#165', text: 'Waits #162', tone: 'warning' },
    ]);
    expect(JSON.stringify(stateEn.blocks)).not.toMatch(/[\u4e00-\u9fff]/);
  });

  it('publishes bilingual dependency highlights in catalog metadata without jargon', () => {
    const zh = getBuiltinWidgetCatalog('zh-CN').find((w) => w.id === 'com.pulsehub.github-dev-watcher')!;
    const en = getBuiltinWidgetCatalog('en-US').find((w) => w.id === 'com.pulsehub.github-dev-watcher')!;
    expect(zh.highlights).toContain('Issue 依赖与阻塞');
    expect(en.highlights).toContain('Issue Dependencies');
    expect(en.description).not.toMatch(/[\u4e00-\u9fff]/);
  });
});
