import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { AcpTimelineBlock } from '@features/agent/timeline/components/AcpTimelineBlock';
import { AcpTimelineView } from '@features/agent/timeline/components/AcpTimelineView';
import { groupTimelineItems } from '@features/agent/timeline/model/acp-timeline/grouping';
import { createInitialAcpRuntimeState } from '@features/agent/timeline/model/acp-timeline/hydration';
import { appendUserPrompt } from '@features/agent/timeline/model/acp-timeline/queue';
import { reduceAcpEvent } from '@features/agent/timeline/model/acp-timeline/reducer';
import type { AcpRuntimeTimelineItem } from '@features/agent/timeline/model/acp-timeline/types';
import {
  estimateTimelineBlockHeight,
  partitionTimelineBlocks,
  stabilizeDisplayBlocks,
} from '@features/agent/timeline/model/acpTimelineWindow';
import { I18nProvider, getDictionary } from '@shared/i18n';

const CJK_RE = /[\u4e00-\u9fff]/;

describe('L1: Per-Turn ACP Timeline Process Group (Issue #249)', () => {
  it('emits no process_group for pure Q&A turns', () => {
    let state = createInitialAcpRuntimeState();
    state = appendUserPrompt(state, 'What is 2 + 2?', 100);
    state = reduceAcpEvent(state, {
      sessionId: 's-qa',
      kind: 'textChunk',
      text: '2 + 2 = 4.',
      ts: 101,
    });
    state = reduceAcpEvent(state, {
      sessionId: 's-qa',
      kind: 'turnFinished',
      stopReason: 'end_turn',
      ts: 102,
    });

    const blocks = groupTimelineItems(state.items, 'en-US');
    expect(blocks.map((b) => b.kind)).toEqual(['user', 'assistant']);
  });

  it('collapses alternating thought <-> tool sequences in a single turn into one chronological process_group', () => {
    let state = createInitialAcpRuntimeState();
    state = appendUserPrompt(state, 'Refactor timeline grouping', 100);
    state = reduceAcpEvent(state, {
      sessionId: 's-alt',
      kind: 'thoughtChunk',
      text: 'First inspect grouping.ts\nCheck existing block types',
      ts: 101,
    });
    state = reduceAcpEvent(state, {
      sessionId: 's-alt',
      kind: 'toolCall',
      toolCallId: 'tc-1',
      title: 'Read grouping.ts',
      status: 'completed',
      toolKind: 'read',
      locations: ['src/canvas-runtime/acp-timeline/grouping.ts:1'],
      ts: 102,
    });
    state = reduceAcpEvent(state, {
      sessionId: 's-alt',
      kind: 'thoughtChunk',
      text: 'Now inspect AcpTimelineBlock.tsx',
      ts: 103,
    });
    state = reduceAcpEvent(state, {
      sessionId: 's-alt',
      kind: 'toolCall',
      toolCallId: 'tc-2',
      title: 'Read AcpTimelineBlock.tsx',
      status: 'completed',
      toolKind: 'read',
      ts: 104,
    });
    state = reduceAcpEvent(state, {
      sessionId: 's-alt',
      kind: 'thoughtChunk',
      text: 'Run tests to verify',
      ts: 105,
    });
    state = reduceAcpEvent(state, {
      sessionId: 's-alt',
      kind: 'toolCall',
      toolCallId: 'tc-3',
      title: 'Run pnpm test',
      status: 'failed',
      toolKind: 'execute',
      detail: '1 test failed on snapshot check',
      ts: 106,
    });
    state = reduceAcpEvent(state, {
      sessionId: 's-alt',
      kind: 'toolCall',
      toolCallId: 'tc-4',
      title: 'Re-run pnpm test',
      status: 'completed',
      toolKind: 'execute',
      ts: 107,
    });
    state = reduceAcpEvent(state, {
      sessionId: 's-alt',
      kind: 'textChunk',
      text: 'Refactoring complete and all tests pass.',
      ts: 108,
    });

    const zhBlocks = groupTimelineItems(state.items, 'zh-CN');
    expect(zhBlocks.map((b) => b.kind)).toEqual(['user', 'process_group', 'assistant']);

    const proc = zhBlocks[1];
    if (proc.kind !== 'process_group') throw new Error('expected process_group');
    expect(proc.thoughtCount).toBe(3);
    expect(proc.toolCount).toBe(4);
    expect(proc.failedToolCount).toBe(1);
    expect(proc.hasFailure).toBe(true);
    expect(proc.isRunning).toBe(false);
    expect(proc.activePreview).toBeNull();
    expect(proc.summaryText).toBe('执行过程 · 思考 3 次 · 工具 4 步');
    expect(proc.entries.map((e) => e.kind)).toEqual([
      'thought',
      'tool',
      'thought',
      'tool',
      'thought',
      'tool',
      'tool',
    ]);
    expect(estimateTimelineBlockHeight(proc)).toBe(34);

    const enBlocks = groupTimelineItems(state.items, 'en-US');
    const enProc = enBlocks[1];
    if (enProc.kind !== 'process_group') throw new Error('expected process_group');
    expect(enProc.summaryText).toBe('Process · 3 thoughts · 4 tools');
    expect(enProc.summaryText).not.toMatch(CJK_RE);
  });

  it('keeps transitional assistant narration visible in main chat flow and splits non-adjacent thought/tool runs into separate process_group blocks', () => {
    let state = createInitialAcpRuntimeState();
    state = appendUserPrompt(state, 'Check config and explain findings', 200);
    state = reduceAcpEvent(state, {
      sessionId: 's-mid',
      kind: 'textChunk',
      text: 'Let me inspect the config first.',
      ts: 201,
    });
    state = reduceAcpEvent(state, {
      sessionId: 's-mid',
      kind: 'toolCall',
      toolCallId: 'tc-1',
      title: 'Read vite.config.ts',
      status: 'completed',
      ts: 202,
    });
    state = reduceAcpEvent(state, {
      sessionId: 's-mid',
      kind: 'textChunk',
      text: 'Found an alias, checking tsconfig next.',
      ts: 203,
    });
    state = reduceAcpEvent(state, {
      sessionId: 's-mid',
      kind: 'thoughtChunk',
      text: 'Verifying tsconfig path mappings',
      ts: 204,
    });
    state = reduceAcpEvent(state, {
      sessionId: 's-mid',
      kind: 'toolCall',
      toolCallId: 'tc-2',
      title: 'Read tsconfig.json',
      status: 'completed',
      ts: 205,
    });
    state = reduceAcpEvent(state, {
      sessionId: 's-mid',
      kind: 'textChunk',
      text: 'All configuration paths are consistent.',
      ts: 206,
    });

    const blocks = groupTimelineItems(state.items, 'en-US');
    expect(blocks.map((b) => b.kind)).toEqual([
      'user',
      'assistant',
      'process_group',
      'assistant',
      'process_group',
      'assistant',
    ]);

    const firstAssistant = blocks[1];
    if (firstAssistant.kind !== 'assistant') throw new Error('expected first assistant');
    expect(firstAssistant.text).toBe('Let me inspect the config first.');

    const proc1 = blocks[2];
    if (proc1.kind !== 'process_group') throw new Error('expected first process_group');
    expect(proc1.thoughtCount).toBe(0);
    expect(proc1.toolCount).toBe(1);
    expect(proc1.entries.map((e) => e.kind)).toEqual(['tool']);

    const secondAssistant = blocks[3];
    if (secondAssistant.kind !== 'assistant') throw new Error('expected second assistant');
    expect(secondAssistant.text).toBe('Found an alias, checking tsconfig next.');

    const proc2 = blocks[4];
    if (proc2.kind !== 'process_group') throw new Error('expected second process_group');
    expect(proc2.thoughtCount).toBe(1);
    expect(proc2.toolCount).toBe(1);
    expect(proc2.entries.map((e) => e.kind)).toEqual(['thought', 'tool']);

    const finalReply = blocks[5];
    if (finalReply.kind !== 'assistant') throw new Error('expected final assistant');
    expect(finalReply.text).toBe('All configuration paths are consistent.');
  });

  it('groups multi-turn timelines and leading non-user turns cleanly', () => {
    const items: AcpRuntimeTimelineItem[] = [
      { id: 'th-0', kind: 'thought', text: 'Hydrated initial thought', ts: 10 },
      { id: 'tc-0', kind: 'tool', title: 'Initial check', status: 'completed', ts: 11 },
      { id: 'a-0', kind: 'assistant', text: 'Initial reply', ts: 12 },
      { id: 'u-1', kind: 'user', text: 'Turn 1', ts: 20 },
      { id: 'th-1a', kind: 'thought', text: 'Thought 1a', ts: 21 },
      { id: 'th-1b', kind: 'thought', text: 'Thought 1b', ts: 22 },
      { id: 'tc-1', kind: 'tool', title: 'Tool 1', status: 'completed', ts: 23 },
      { id: 'a-1', kind: 'assistant', text: 'Final 1', ts: 24 },
      { id: 'u-2', kind: 'user', text: 'Turn 2', ts: 30 },
      { id: 'th-2', kind: 'thought', text: 'Thought 2', ts: 31 },
      { id: 'tc-2', kind: 'tool', title: 'Tool 2', status: 'completed', ts: 32 },
      { id: 'a-2', kind: 'assistant', text: 'Final 2', ts: 33 },
    ];

    const blocks = groupTimelineItems(items, 'en-US');
    expect(blocks.map((b) => b.kind)).toEqual([
      'process_group',
      'assistant',
      'user',
      'process_group',
      'assistant',
      'user',
      'process_group',
      'assistant',
    ]);

    const p0 = blocks[0];
    const p1 = blocks[3];
    const p2 = blocks[6];
    if (p0.kind !== 'process_group' || p1.kind !== 'process_group' || p2.kind !== 'process_group') {
      throw new Error('expected process_group blocks');
    }
    expect(p0.id).toBe('process-group-th-0');
    expect(p1.id).toBe('process-group-th-1a');
    expect(p1.thoughtCount).toBe(1); // adjacent th-1a + th-1b merged into 1 thought entry
    expect(p1.entries[0].kind === 'thought' ? p1.entries[0].text : '').toBe('Thought 1a\nThought 1b');
    expect(p2.id).toBe('process-group-th-2');
  });

  it('keeps process_group.id strictly stable across streaming appends and keeps pending permission & error uncollapsed', () => {
    let state = createInitialAcpRuntimeState('running');
    state = appendUserPrompt(state, 'Deploy staging checks', 300);

    // Step 1: initial thought streaming
    state = reduceAcpEvent(state, {
      sessionId: 's-stream',
      kind: 'thoughtChunk',
      text: 'Inspecting deployment manifest',
      ts: 301,
    });
    const b1 = groupTimelineItems(state.items, 'zh-CN', { isSessionRunning: true });
    expect(b1.map((b) => b.kind)).toEqual(['user', 'process_group']);
    const p1 = b1[1];
    if (p1.kind !== 'process_group') throw new Error('expected process_group');
    const stableId = p1.id;
    expect(p1.isRunning).toBe(true);
    expect(p1.summaryText).toBe('执行中 · 思考 1 次');
    expect(p1.activePreview).toBe('Inspecting deployment manifest');

    // Step 2: tool running
    state = reduceAcpEvent(state, {
      sessionId: 's-stream',
      kind: 'toolCall',
      toolCallId: 'tc-1',
      title: '正在编辑 grouping.ts',
      status: 'in_progress',
      ts: 302,
    });
    const b2 = groupTimelineItems(state.items, 'zh-CN', { isSessionRunning: true });
    const p2 = b2[1];
    if (p2.kind !== 'process_group') throw new Error('expected process_group');
    expect(p2.id).toBe(stableId);
    expect(p2.isRunning).toBe(true);
    expect(p2.activePreview).toBe('正在编辑 grouping.ts');

    // Step 3: tool completes + pending permission arrives -> permission MUST stay outside process_group
    state = reduceAcpEvent(state, {
      sessionId: 's-stream',
      kind: 'toolCall',
      toolCallId: 'tc-1',
      title: '编辑 grouping.ts',
      status: 'completed',
      ts: 303,
    });
    state = reduceAcpEvent(state, {
      sessionId: 's-stream',
      kind: 'permissionRequest',
      requestId: 'perm-1',
      title: 'Allow running deploy script?',
      options: [{ optionId: 'allow_once', name: 'Allow Once', kind: 'allow_once' }],
      ts: 304,
    });
    const b3 = groupTimelineItems(state.items, 'zh-CN', { isSessionRunning: false });
    expect(b3.map((b) => b.kind)).toEqual(['user', 'process_group', 'permission']);
    expect(b3[1].id).toBe(stableId);

    // Step 4: permission resolved -> folds chronologically into the same process_group with the same ID
    state = reduceAcpEvent(state, {
      sessionId: 's-stream',
      kind: 'permissionResolved',
      requestId: 'perm-1',
      decision: 'allow_once',
      title: 'Allow running deploy script?',
      ts: 305,
    });
    state = reduceAcpEvent(state, {
      sessionId: 's-stream',
      kind: 'thoughtChunk',
      text: 'Running final verification',
      ts: 306,
    });
    const b4 = groupTimelineItems(state.items, 'zh-CN', { isSessionRunning: true });
    expect(b4.map((b) => b.kind)).toEqual(['user', 'process_group']);
    const p4 = b4[1];
    if (p4.kind !== 'process_group') throw new Error('expected process_group');
    expect(p4.id).toBe(stableId);
    expect(p4.resolvedPermissionCount).toBe(1);
    expect(p4.entries.map((e) => e.kind)).toEqual(['thought', 'tool', 'permission', 'thought']);

    // Step 5: final assistant starts streaming -> process_group settles and keeps reference stability across chunks
    state = reduceAcpEvent(state, {
      sessionId: 's-stream',
      kind: 'textChunk',
      text: 'Deployment',
      ts: 307,
    });
    let stabilized = stabilizeDisplayBlocks(
      [],
      groupTimelineItems(state.items, 'zh-CN', { isSessionRunning: true }),
    );
    let partitioned = partitionTimelineBlocks(stabilized);
    const settledBefore = partitioned.settledBlocks;
    expect(stabilized[1].id).toBe(stableId);
    if (stabilized[1].kind === 'process_group') {
      expect(stabilized[1].isRunning).toBe(false);
    }

    state = reduceAcpEvent(state, {
      sessionId: 's-stream',
      kind: 'textChunk',
      text: ' succeeded.',
      ts: 308,
    });
    stabilized = stabilizeDisplayBlocks(
      stabilized,
      groupTimelineItems(state.items, 'zh-CN', { isSessionRunning: true }),
    );
    partitioned = partitionTimelineBlocks(stabilized, partitioned.settledBlocks);
    expect(partitioned.settledBlocks).toBe(settledBefore);

    // Step 6: error card is NEVER swallowed into process_group
    state = reduceAcpEvent(state, {
      sessionId: 's-stream',
      kind: 'error',
      message: 'ACP agent closed unexpectedly',
      ts: 309,
    });
    const b6 = groupTimelineItems(state.items, 'zh-CN', { isSessionRunning: false });
    expect(b6.map((b) => b.kind)).toEqual(['user', 'process_group', 'assistant', 'error']);
    expect(b6[1].id).toBe(stableId);
  });

  it('renders single-line collapsed process bar by default and chronological expanded details in zh-CN & en-US', () => {
    let state = createInitialAcpRuntimeState('done');
    state = appendUserPrompt(state, 'Analyze build pipeline', 400);
    state = reduceAcpEvent(state, {
      sessionId: 's-ui',
      kind: 'thoughtChunk',
      text: 'Check package scripts\nReview vite settings',
      ts: 401,
    });
    state = reduceAcpEvent(state, {
      sessionId: 's-ui',
      kind: 'toolCall',
      toolCallId: 'tc-1',
      title: 'Read package.json',
      status: 'completed',
      locations: ['package.json:12'],
      detail: 'Found build and test scripts',
      ts: 402,
    });
    state = reduceAcpEvent(state, {
      sessionId: 's-ui',
      kind: 'permissionRequest',
      requestId: 'p-1',
      title: 'Run pnpm lint',
      options: [{ optionId: 'allow_once', name: 'Allow Once', kind: 'allow_once' }],
      ts: 404,
    });
    state = reduceAcpEvent(state, {
      sessionId: 's-ui',
      kind: 'permissionResolved',
      requestId: 'p-1',
      decision: 'allow_once',
      title: 'Run pnpm lint',
      ts: 405,
    });
    state = reduceAcpEvent(state, {
      sessionId: 's-ui',
      kind: 'toolCall',
      toolCallId: 'tc-2',
      title: 'Run pnpm lint',
      status: 'failed',
      detail: 'Exit code 1: unused variable',
      ts: 406,
    });
    state = reduceAcpEvent(state, {
      sessionId: 's-ui',
      kind: 'textChunk',
      text: 'Pipeline analyzed: 1 lint warning to fix.',
      ts: 407,
    });

    for (const mode of ['card', 'drawer', 'focus'] as const) {
      const zhHtml = renderToStaticMarkup(
        React.createElement(
          I18nProvider,
          { locale: 'zh-CN' },
          React.createElement(AcpTimelineView, {
            sessionId: 's-ui',
            engine: 'claude',
            cwd: '/tmp/repo',
            runtime: state,
            mode,
            onSendPrompt: vi.fn(),
            onCancelTurn: vi.fn(),
            onRespondPermission: vi.fn(),
            onRemoveQueuedPrompt: vi.fn(),
          }),
        ),
      );
      expect(zhHtml).toContain('data-block-kind="process_group"');
      expect(zhHtml).toContain('aria-expanded="false"');
      expect(zhHtml).toContain('执行过程 · 思考 1 次 · 工具 2 步');
      expect(zhHtml).toContain('1 失败');
      expect(zhHtml).toContain('Pipeline analyzed: 1 lint warning to fix.');
      expect(zhHtml).not.toContain('data-testid="acp-process-body"');
    }

    const enBlocks = groupTimelineItems(state.items, 'en-US');
    const enProcess = enBlocks[1];
    if (enProcess.kind !== 'process_group') throw new Error('expected process_group');

    const enExpandedHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'en-US' },
        React.createElement(AcpTimelineBlock, {
          block: enProcess,
          sessionId: 's-ui',
          mode: 'card',
          expanded: true,
          labels: getDictionary('en-US').acpSession,
          locale: 'en-US',
          onToggleGroup: vi.fn(),
          onRespondPermission: vi.fn(),
        }),
      ),
    );
    expect(enExpandedHtml).toContain('aria-expanded="true"');
    expect(enExpandedHtml).toContain('Process · 1 thought · 2 tools');
    expect(enExpandedHtml).toContain('1 failed');
    expect(enExpandedHtml).toContain('data-testid="acp-process-body"');
    expect(enExpandedHtml).toContain('data-process-entry-kind="thought"');
    expect(enExpandedHtml).toContain('data-process-entry-kind="tool"');
    expect(enExpandedHtml).toContain('data-process-entry-kind="permission"');
    expect(enExpandedHtml).not.toContain('data-process-entry-kind="assistant"');
    expect(enExpandedHtml).toContain('package.json:12');
    expect(enExpandedHtml).toContain('Found build and test scripts');
    expect(enExpandedHtml).toContain('Allowed once');
    expect(enExpandedHtml).not.toMatch(CJK_RE);
  });
});
