import fs from 'node:fs';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { describe, expect, it } from 'vitest';
import {
  actionRequiresConfirm,
  applyAiResultToWidgetState,
  buildAiResultTopicPayload,
  executePreviewAiPromptStream,
  extractStructuredAiResult,
  renderAiPromptTemplate,
  resolveActionCwd,
  resolveActionKind,
  validateAiActionSpec,
  validateAiResultTarget,
} from '../src/canvas-runtime/aiActionRuntime';
import { computeCardChrome, getVisibleBarActions } from '../src/canvas-runtime/cardGeometry';
import { scanHtmlSandboxStatic } from '../src/canvas-runtime/HtmlSandboxProtocol';
import type { ActionSpec, BusEvent, WidgetManifest } from '../src/generated/protocol';
import { BUILTIN_WIDGET_CATALOG, extractConfigDefaults } from '../src/widgets/builtinCatalog';
import { buildSampleEventsForWidget } from '../src/widgets/previewRuntime';

function runLogicInNodeWorker(
  code: string,
  event: BusEvent,
  state: Record<string, unknown>,
  config: Record<string, unknown>,
): Promise<{ ok: boolean; nextState?: Record<string, unknown>; error?: string }> {
  return new Promise((resolve) => {
    const workerCode = `
      const { parentPort, workerData } = require('node:worker_threads');
      try {
        const transformed = workerData.code
          .replace(/\\bexport\\s+default\\s+function\\s+onEvent\\b/g, 'function onEvent')
          .replace(/\\bexport\\s+function\\s+onEvent\\b/g, 'function onEvent')
          .replace(/\\bexport\\s+(?:const|let|var)\\s+onEvent\\s*=/g, 'var onEvent =');
        const factory = new Function(
          'fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'importScripts', 'self', 'globalThis',
          '"use strict";\\n' + transformed + '\\nreturn typeof onEvent === "function" ? onEvent : null;'
        );
        const fn = factory(undefined, undefined, undefined, undefined, undefined, undefined, undefined);
        const nextState = fn(workerData.event, workerData.state, workerData.config);
        parentPort.postMessage({ ok: true, nextState });
      } catch (err) {
        parentPort.postMessage({ ok: false, error: err && err.message ? err.message : String(err) });
      }
    `;
    const worker = new Worker(workerCode, {
      eval: true,
      workerData: { code, event, state, config },
    });
    worker.on('message', (msg) => {
      void worker.terminate();
      resolve(msg as { ok: boolean; nextState?: Record<string, unknown>; error?: string });
    });
    worker.on('error', (err) => {
      void worker.terminate();
      resolve({ ok: false, error: err.message });
    });
  });
}

function makeSampleManifest(overrides: Partial<WidgetManifest> = {}): WidgetManifest {
  return {
    schemaVersion: '1.0',
    id: 'com.pulsehub.test-ai',
    name: 'Test AI Card',
    version: '0.1.0',
    author: 'test',
    renderer: 'schema',
    defaultSize: { w: 320, h: 200 },
    topics: ['test.topic'],
    sources: [],
    permissions: { network: [], commands: [] },
    configSchema: {
      type: 'object',
      properties: {
        repoPath: { type: 'string', default: '.' },
        apiToken: { type: 'string', format: 'secret' },
      },
    },
    actions: [],
    ...overrides,
  };
}

describe('L1: Card One-Click AI Actions Protocol, Validation, CWD & Backfill (Issue #85)', () => {
  it('validates ai_prompt actions, rejects secret leakage / reserved topics, and preserves legacy bus actions', () => {
    const aiAction: ActionSpec = {
      id: 'summarize',
      label: '总结改动',
      kind: 'ai_prompt',
      promptTemplate: 'Dir={{cwd}}\n{{toContext}}',
      cwd: '{{config:repoPath}}',
      resultTopic: 'dev.git.summary',
      resultTarget: 'state.aiSummary',
    };
    const busAction: ActionSpec = {
      id: 'pub',
      label: '发布',
      type: 'bus_publish',
      topic: 'notes.updated',
    };

    expect(resolveActionKind(aiAction)).toBe('ai_prompt');
    expect(actionRequiresConfirm(aiAction)).toBe(false);
    expect(actionRequiresConfirm({ ...aiAction, requiresConfirm: true })).toBe(true);
    expect(resolveActionKind(busAction)).toBe('bus_publish');
    expect(actionRequiresConfirm(busAction)).toBe(true);

    const manifest = makeSampleManifest();
    expect(validateAiActionSpec(aiAction, manifest.configSchema)).toEqual({ ok: true });
    expect(validateAiActionSpec({ ...aiAction, type: 'ai_prompt', kind: undefined }, manifest.configSchema)).toEqual({
      ok: true,
    });

    // Rejects conflicting type vs kind
    expect(validateAiActionSpec({ ...aiAction, type: 'bus_publish' }).ok).toBe(false);
    // Rejects empty promptTemplate
    expect(validateAiActionSpec({ ...aiAction, promptTemplate: '   ' }).ok).toBe(false);
    // Rejects secret placeholders and secret config fields
    expect(
      validateAiActionSpec({ ...aiAction, promptTemplate: 'tok={{secret:gh}}' }).ok,
    ).toBe(false);
    expect(
      validateAiActionSpec(
        { ...aiAction, promptTemplate: 'tok={{config:apiToken}}' },
        manifest.configSchema,
      ).ok,
    ).toBe(false);
    expect(
      validateAiActionSpec(
        { ...aiAction, cwd: '{{config:apiToken}}' },
        manifest.configSchema,
      ).ok,
    ).toBe(false);
    // Rejects reserved hub.* resultTopic and prototype-polluting resultTarget
    expect(
      validateAiActionSpec({ ...aiAction, resultTopic: 'hub.widget.updated' }).ok,
    ).toBe(false);
    expect(validateAiResultTarget('state.__proto__').ok).toBe(false);
    expect(
      validateAiActionSpec({ ...aiAction, resultTarget: 'topic', resultTopic: undefined }).ok,
    ).toBe(false);
  });

  it('resolves working directory inheritance from action.cwd -> card config -> global default -> fallback', () => {
    const schema = makeSampleManifest().configSchema;
    const actionWithTpl: ActionSpec = {
      id: 'sum',
      label: 'Sum',
      kind: 'ai_prompt',
      promptTemplate: 'Hi',
      cwd: '{{config:repoPath}}',
    };
    const actionNoCwd: ActionSpec = {
      id: 'sum',
      label: 'Sum',
      kind: 'ai_prompt',
      promptTemplate: 'Hi',
    };

    expect(
      resolveActionCwd({
        action: actionWithTpl,
        configSchema: schema,
        effectiveConfig: { repoPath: '/Users/dev/project-a' },
        globalDefaultCwd: '/Users/dev/global',
      }),
    ).toBe('/Users/dev/project-a');

    // Relative '.' inherits globalDefaultCwd
    expect(
      resolveActionCwd({
        action: actionWithTpl,
        configSchema: schema,
        effectiveConfig: { repoPath: '.' },
        globalDefaultCwd: '/Users/dev/global',
      }),
    ).toBe('/Users/dev/global');

    // Relative subpath joins onto globalDefaultCwd
    expect(
      resolveActionCwd({
        action: { ...actionNoCwd, cwd: './crates/widget-pkg' },
        configSchema: schema,
        effectiveConfig: {},
        globalDefaultCwd: '/Users/dev/global',
      }),
    ).toBe('/Users/dev/global/crates/widget-pkg');

    // Omitted action.cwd inherits card config repoPath, then globalDefaultCwd
    expect(
      resolveActionCwd({
        action: actionNoCwd,
        configSchema: schema,
        effectiveConfig: { repoPath: '/Users/dev/card-repo' },
        globalDefaultCwd: '/Users/dev/global',
      }),
    ).toBe('/Users/dev/card-repo');

    expect(
      resolveActionCwd({
        action: actionNoCwd,
        configSchema: schema,
        effectiveConfig: {},
        globalDefaultCwd: '/Users/dev/global',
        fallbackCwd: '/fallback',
      }),
    ).toBe('/Users/dev/global');
  });

  it('renders promptTemplate in a single pass with toContext/state/config while redacting secrets and image blobs', () => {
    const manifest = makeSampleManifest({
      actions: [
        {
          id: 'go',
          label: 'Go',
          kind: 'ai_prompt',
          promptTemplate: [
            'Widget={{widget.name}} ({{widget.id}})',
            'CWD={{cwd}}',
            'Title={{state.title}}',
            'Repo={{config:repoPath}}',
            'Payload={{payload.note}}',
            'Literal={{unknownPlaceholder}}',
            '{{toContext}}',
          ].join('\n'),
        },
      ],
    });

    const rendered = renderAiPromptTemplate({
      template: manifest.actions[0].promptTemplate!,
      manifest,
      state: {
        title: 'Git Working Tree',
        toContext: 'Branch main with 2 modified files',
        literalInjection: '{{secret:should_not_expand}}',
        banner: `data:image/png;base64,${'A'.repeat(400)}`,
        items: [{ title: 'src/App.tsx', detail: 'modified' }],
      },
      effectiveConfig: { repoPath: '/Users/dev/pulse-hub', apiToken: 'secret_key_name' },
      cwd: '/Users/dev/pulse-hub',
      payload: { note: 'focus on PR #85' },
    });

    expect(rendered.ok).toBe(true);
    if (rendered.ok) {
      expect(rendered.prompt).toContain('Widget=Test AI Card (com.pulsehub.test-ai)');
      expect(rendered.prompt).toContain('CWD=/Users/dev/pulse-hub');
      expect(rendered.prompt).toContain('Title=Git Working Tree');
      expect(rendered.prompt).toContain('Repo=/Users/dev/pulse-hub');
      expect(rendered.prompt).toContain('Payload=focus on PR #85');
      expect(rendered.prompt).toContain('Literal={{unknownPlaceholder}}');
      expect(rendered.prompt).toContain('Branch main with 2 modified files');
      expect(rendered.prompt).toContain('[inline data:image redacted]');
      expect(rendered.prompt).not.toContain('A'.repeat(400));
      expect(rendered.prompt).not.toContain('secret_key_name');
    }
  });

  it('extracts structured JSON, applies resultTarget backfill, and honors preview-only until adopted', () => {
    const jsonOut = extractStructuredAiResult(
      'Here is the summary:\n```json\n{"summary":"All green","commit":"feat(ui): ai actions"}\n```',
    );
    expect(jsonOut).toEqual({ summary: 'All green', commit: 'feat(ui): ai actions' });

    const pathAction: ActionSpec = {
      id: 'sum',
      label: 'Sum',
      kind: 'ai_prompt',
      promptTemplate: 'hi',
      resultTopic: 'dev.git.summary',
      resultTarget: 'state.nested.aiSummary',
    };
    const pathBackfill = applyAiResultToWidgetState({
      currentState: { title: 'Repo' },
      action: pathAction,
      cwd: '/repo',
      rawText: 'feat: summary',
      structured: null,
      now: 12345,
    });
    expect(pathBackfill.writtenToState).toBe(true);
    expect((pathBackfill.nextState.nested as Record<string, unknown>).aiSummary).toBe('feat: summary');
    expect(pathBackfill.nextState.aiActionMeta).toEqual({
      actionId: 'sum',
      label: 'Sum',
      cwd: '/repo',
      adopted: false,
      updatedAt: 12345,
    });

    const previewAction: ActionSpec = { ...pathAction, resultTarget: 'preview' };
    const previewSkip = applyAiResultToWidgetState({
      currentState: { title: 'Repo' },
      action: previewAction,
      cwd: '/repo',
      rawText: 'draft',
      structured: null,
    });
    expect(previewSkip.writtenToState).toBe(false);

    const previewAdopt = applyAiResultToWidgetState({
      currentState: { title: 'Repo' },
      action: previewAction,
      cwd: '/repo',
      rawText: 'draft',
      structured: null,
      adopted: true,
      forceWriteState: true,
    });
    expect(previewAdopt.writtenToState).toBe(true);
    expect(previewAdopt.nextState.aiResult).toBe('draft');

    const topicPayload = buildAiResultTopicPayload({
      widgetId: 'com.pulsehub.git-status',
      action: pathAction,
      cwd: '/repo',
      rawText: 'feat: summary',
      structured: null,
      adopted: true,
      ts: 12345,
    });
    expect(topicPayload.adopted).toBe(true);
    expect(topicPayload.cwd).toBe('/repo');
    expect(topicPayload.text).toBe('feat: summary');
  });

  it('integrates ai_prompt actions cleanly into git-status, quick-scratchpad, and daily-briefing and preserves state across polls', async () => {
    const byId = new Map(BUILTIN_WIDGET_CATALOG.map((w) => [w.id, w]));

    const expectedConfigs = [
      { id: 'com.pulsehub.git-status', actionId: 'summarize_changes', label: '总结改动 / 起草 Commit' },
      { id: 'com.pulsehub.quick-scratchpad', actionId: 'organize_todos', label: '整理为待办清单' },
      { id: 'com.pulsehub.daily-briefing', actionId: 'generate_standup', label: '生成今日站会播报' },
    ];

    for (const exp of expectedConfigs) {
      const entry = byId.get(exp.id);
      expect(entry, `missing ${exp.id}`).toBeDefined();
      const action = entry!.package.manifest.actions.find((a) => a.id === exp.actionId);
      expect(action, `missing action ${exp.actionId} on ${exp.id}`).toBeDefined();
      expect(action!.label).toBe(exp.label);
      expect(resolveActionKind(action!)).toBe('ai_prompt');
      expect(actionRequiresConfirm(action!)).toBe(false);
      expect(validateAiActionSpec(action!, entry!.package.manifest.configSchema)).toEqual({ ok: true });
      const barActions = getVisibleBarActions(entry!.package.manifest);
      expect(barActions.some((a) => a.id === exp.actionId)).toBe(true);
      expect(computeCardChrome(entry!.package).actionBarHeight).toBe(40);
    }

    // 1. git-status preserves AI summary block across subsequent dev.git polls
    const gitPkg = byId.get('com.pulsehub.git-status')!.package;
    const gitCfg = extractConfigDefaults(gitPkg.manifest.configSchema);
    const gitSample = buildSampleEventsForWidget(gitPkg.manifest.id, 1765000000000)[0];
    const gitInitial = await runLogicInNodeWorker(gitPkg.logicJs ?? '', gitSample, {}, gitCfg);
    expect(gitInitial.ok).toBe(true);
    const gitSummaryEvt: BusEvent = {
      topic: 'dev.git.summary',
      payload: { text: '### 改动总结\n- 更新画布 AI 动作' },
      ts: 1765000001000,
      source: 'action:com.pulsehub.git-status:summarize_changes',
    };
    const gitWithSummary = await runLogicInNodeWorker(
      gitPkg.logicJs ?? '',
      gitSummaryEvt,
      gitInitial.nextState ?? {},
      gitCfg,
    );
    expect(gitWithSummary.ok).toBe(true);
    expect(Array.isArray(gitWithSummary.nextState?.blocks)).toBe(true);
    expect((gitWithSummary.nextState?.items as unknown[]).length).toBe(3);

    const gitNextPoll = await runLogicInNodeWorker(
      gitPkg.logicJs ?? '',
      { ...gitSample, ts: 1765000016000 },
      gitWithSummary.nextState ?? {},
      gitCfg,
    );
    expect(gitNextPoll.ok).toBe(true);
    expect(gitNextPoll.nextState?.aiSummary).toBe('### 改动总结\n- 更新画布 AI 动作');
    expect(Array.isArray(gitNextPoll.nextState?.blocks)).toBe(true);

    // 2. daily-briefing keeps 3 top-level blocks and preserves AI 站会 tab across system.pulse polls
    const briefingPkg = byId.get('com.pulsehub.daily-briefing')!.package;
    const briefingCfg = extractConfigDefaults(briefingPkg.manifest.configSchema);
    const briefingSamples = buildSampleEventsForWidget(briefingPkg.manifest.id, 1765000000000);
    let briefingState: Record<string, unknown> = {};
    for (const ev of briefingSamples) {
      const r = await runLogicInNodeWorker(briefingPkg.logicJs ?? '', ev, briefingState, briefingCfg);
      expect(r.ok).toBe(true);
      briefingState = r.nextState ?? briefingState;
    }
    expect((briefingState.blocks as unknown[]).length).toBe(3);

    const standupRes = await runLogicInNodeWorker(
      briefingPkg.logicJs ?? '',
      {
        topic: 'briefing.standup',
        payload: { text: '### 今日站会播报\n- 已完成 Issue #85' },
        ts: 1765000005000,
        source: 'action:com.pulsehub.daily-briefing:generate_standup',
      },
      briefingState,
      briefingCfg,
    );
    expect(standupRes.ok).toBe(true);
    expect((standupRes.nextState?.blocks as unknown[]).length).toBe(3);
    const tabsBlock = (standupRes.nextState?.blocks as Array<{ id?: string; activeTab?: string; tabs?: Array<{ id: string }> }>)[2];
    expect(tabsBlock.activeTab).toBe('standup');
    expect(tabsBlock.tabs?.some((t) => t.id === 'standup')).toBe(true);

    const briefingPollAfter = await runLogicInNodeWorker(
      briefingPkg.logicJs ?? '',
      { topic: 'system.pulse', payload: { cpuPercent: 41.2 }, ts: 1765000015000, source: 'system' },
      standupRes.nextState ?? {},
      briefingCfg,
    );
    expect(briefingPollAfter.ok).toBe(true);
    expect(briefingPollAfter.nextState?.standupDraft).toBe('### 今日站会播报\n- 已完成 Issue #85');

    // 3. quick-scratchpad passes static sandbox check with onActionAdopt
    const scratchHtml = fs.readFileSync(
      path.join(process.cwd(), 'widgets/com.pulsehub.quick-scratchpad/view.html'),
      'utf8',
    );
    expect(scanHtmlSandboxStatic(scratchHtml)).toEqual({ ok: true });
    expect(scratchHtml).toContain('onActionAdopt');
  });

  it('streams and cancels preview AI action cleanly', async () => {
    const gitEntry = BUILTIN_WIDGET_CATALOG.find((w) => w.id === 'com.pulsehub.git-status')!;
    const action = gitEntry.package.manifest.actions[0];
    const events: string[] = [];

    const run = executePreviewAiPromptStream({
      package: gitEntry.package,
      action,
      state: { title: 'pulse-hub', items: [{ title: 'src/App.tsx', detail: 'modified' }] },
      config: { repoPath: '/Users/dev/pulse-hub' },
      callbacks: {
        onThoughtChunk: (t) => events.push(`thought:${t}`),
        onToolCall: (title, status) => events.push(`tool:${title}:${status}`),
        onTextChunk: (t) => events.push(`text:${t}`),
      },
    });
    expect(run.cwd).toBe('/Users/dev/pulse-hub');
    const done = await run.promise;
    expect(done.cancelled).toBe(false);
    expect(done.text).toContain('Commit');
    expect(events.some((e) => e.startsWith('thought:'))).toBe(true);
    expect(events.some((e) => e.startsWith('tool:'))).toBe(true);
    expect(events.some((e) => e.startsWith('text:'))).toBe(true);

    // Cancellation aborts immediately
    const cancelRun = executePreviewAiPromptStream({
      package: gitEntry.package,
      action,
      state: { title: 'pulse-hub' },
      config: { repoPath: '/Users/dev/pulse-hub' },
      callbacks: {
        onThoughtChunk: () => {},
        onToolCall: () => {},
        onTextChunk: () => {},
      },
    });
    cancelRun.cancel();
    const cancelledDone = await cancelRun.promise;
    expect(cancelledDone.cancelled).toBe(true);
  });
});
