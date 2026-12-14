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

describe('L1: ACP Timeline collapses only consecutive thought/tool/resolved-permission (Issue #336)', () => {
  it('preserves multi-wave assistant replies when scheduled/background ticks trigger new thought/tool without a new user prompt', () => {
    const longReport = `${'详细巡检结论：各项核心指标正常，未发现异常告警。'.repeat(120)}\n\n- 服务延迟 P95: 42ms\n- 错误率: 0.00%`;
    const items: AcpRuntimeTimelineItem[] = [
      { id: 'u-1', kind: 'user', text: '开启每 5 分钟服务巡检', ts: 100 },
      { id: 'th-1', kind: 'thought', text: '检查第一轮集群状态', ts: 101 },
      { id: 'tc-1', kind: 'tool', title: '查询集群监控指标', status: 'completed', ts: 102 },
      { id: 'a-1', kind: 'assistant', text: longReport, ts: 103 },
      { id: 'tc-2', kind: 'tool', title: '拉取 Tick 2 增量日志', status: 'completed', ts: 200 },
      { id: 'th-2', kind: 'thought', text: '分析 Tick 2 日志输出', ts: 201 },
      { id: 'a-2', kind: 'assistant', text: 'Tick 2 巡检完成：新增 0 条异常。', ts: 202 },
    ];

    const blocks = groupTimelineItems(items, 'zh-CN');
    expect(blocks.map((b) => b.kind)).toEqual([
      'user',
      'process_group',
      'assistant',
      'process_group',
      'assistant',
    ]);

    const firstGroup = blocks[1];
    const firstAssistant = blocks[2];
    const secondGroup = blocks[3];
    const secondAssistant = blocks[4];

    if (
      firstGroup.kind !== 'process_group' ||
      firstAssistant.kind !== 'assistant' ||
      secondGroup.kind !== 'process_group' ||
      secondAssistant.kind !== 'assistant'
    ) {
      throw new Error('unexpected display block sequence');
    }

    expect(firstGroup.id).toBe('process-group-th-1');
    expect(firstGroup.thoughtCount).toBe(1);
    expect(firstGroup.toolCount).toBe(1);
    expect(firstGroup.summaryText).toBe('执行过程 · 思考 1 次 · 工具 1 步');
    expect(firstGroup.entries.map((e) => e.kind)).toEqual(['thought', 'tool']);

    expect(firstAssistant.id).toBe('a-1');
    expect(firstAssistant.text).toBe(longReport);
    expect(firstAssistant.text.length).toBeGreaterThan(2500);
    expect(estimateTimelineBlockHeight(firstAssistant)).toBeGreaterThan(100);

    expect(secondGroup.id).toBe('process-group-tc-2');
    expect(secondGroup.thoughtCount).toBe(1);
    expect(secondGroup.toolCount).toBe(1);
    expect(secondGroup.entries.map((e) => e.kind)).toEqual(['tool', 'thought']);

    expect(secondAssistant.id).toBe('a-2');
    expect(secondAssistant.text).toBe('Tick 2 巡检完成：新增 0 条异常。');

    const html = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'zh-CN' },
        React.createElement(
          'div',
          null,
          blocks.map((block) =>
            React.createElement(AcpTimelineBlock, {
              key: block.id,
              block,
              sessionId: 's-tick',
              mode: 'card',
              expanded: false,
              labels: getDictionary('zh-CN').acpSession,
              locale: 'zh-CN',
              onToggleGroup: vi.fn(),
              onRespondPermission: vi.fn(),
            }),
          ),
        ),
      ),
    );
    expect(html).toContain('详细巡检结论：各项核心指标正常');
    expect(html).toContain('Tick 2 巡检完成：新增 0 条异常。');
  });

  it('keeps transitional assistant narration between tool calls visible in main chat flow', () => {
    const items: AcpRuntimeTimelineItem[] = [
      { id: 'u-1', kind: 'user', text: '排查线上报错原因', ts: 100 },
      { id: 'th-1', kind: 'thought', text: '先检查错误栈和最近提交', ts: 101 },
      { id: 'tc-1', kind: 'tool', title: '读取错误堆栈', status: 'completed', ts: 102 },
      { id: 'a-1', kind: 'assistant', text: '下面查日志', ts: 103 },
      { id: 'tc-2', kind: 'tool', title: '检索近 15 分钟服务日志', status: 'completed', ts: 104 },
      { id: 'a-2', kind: 'assistant', text: '结论：数据库连接池短暂耗尽后已自动恢复。', ts: 105 },
    ];

    const blocks = groupTimelineItems(items, 'zh-CN');
    expect(blocks.map((b) => b.kind)).toEqual([
      'user',
      'process_group',
      'assistant',
      'process_group',
      'assistant',
    ]);
    expect(blocks[2]).toMatchObject({ kind: 'assistant', id: 'a-1', text: '下面查日志' });
    expect(blocks[4]).toMatchObject({
      kind: 'assistant',
      id: 'a-2',
      text: '结论：数据库连接池短暂耗尽后已自动恢复。',
    });

    const p1 = blocks[1];
    const p2 = blocks[3];
    if (p1.kind !== 'process_group' || p2.kind !== 'process_group') {
      throw new Error('expected process_group blocks');
    }
    expect(p1.id).toBe('process-group-th-1');
    expect(p1.entries.map((e) => e.kind)).toEqual(['thought', 'tool']);
    expect(p2.id).toBe('process-group-tc-2');
    expect(p2.entries.map((e) => e.kind)).toEqual(['tool']);
  });

  it('merges pure consecutive thought/tool/resolved-permission runs into one process_group and never puts assistant inside process_group', () => {
    const items: AcpRuntimeTimelineItem[] = [
      { id: 'u-1', kind: 'user', text: '执行检查并应用补丁', ts: 100 },
      { id: 'th-1', kind: 'thought', text: '思考 1', ts: 101 },
      { id: 'tc-1', kind: 'tool', title: '步骤 1', status: 'completed', ts: 102 },
      { id: 'th-2', kind: 'thought', text: '思考 2', ts: 103 },
      { id: 'tc-2', kind: 'tool', title: '步骤 2', status: 'completed', ts: 104 },
      {
        id: 'perm-1',
        kind: 'permission',
        requestId: 'req-1',
        title: '允许写入配置文件',
        options: [{ optionId: 'allow_once', name: 'Allow Once', kind: 'allow_once' }],
        resolution: 'allow_once',
        ts: 105,
      },
      { id: 'a-1', kind: 'assistant', text: '补丁已应用并验证通过。', ts: 106 },
    ];

    const blocks = groupTimelineItems(items, 'zh-CN');
    expect(blocks.map((b) => b.kind)).toEqual(['user', 'process_group', 'assistant']);

    const proc = blocks[1];
    if (proc.kind !== 'process_group') throw new Error('expected process_group');
    expect(proc.id).toBe('process-group-th-1');
    expect(proc.thoughtCount).toBe(2);
    expect(proc.toolCount).toBe(2);
    expect(proc.resolvedPermissionCount).toBe(1);
    expect(proc.summaryText).toBe('执行过程 · 思考 2 次 · 工具 2 步');
    expect(proc.entries.map((e) => e.kind)).toEqual([
      'thought',
      'tool',
      'thought',
      'tool',
      'permission',
    ]);

    const expandedHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'zh-CN' },
        React.createElement(AcpTimelineBlock, {
          block: proc,
          sessionId: 's-pure',
          mode: 'card',
          expanded: true,
          labels: getDictionary('zh-CN').acpSession,
          locale: 'zh-CN',
          onToggleGroup: vi.fn(),
          onRespondPermission: vi.fn(),
        }),
      ),
    );
    expect(expandedHtml).toContain('data-process-entry-kind="thought"');
    expect(expandedHtml).toContain('data-process-entry-kind="tool"');
    expect(expandedHtml).toContain('data-process-entry-kind="permission"');
    expect(expandedHtml).not.toContain('data-process-entry-kind="assistant"');
    expect(expandedHtml).not.toContain('过程说明');
  });

  it('keeps pending permission and error visible in main flow and naturally splits surrounding process_groups', () => {
    const items: AcpRuntimeTimelineItem[] = [
      { id: 'u-1', kind: 'user', text: '发布构建并检查权限', ts: 100 },
      { id: 'th-1', kind: 'thought', text: '准备环境', ts: 101 },
      { id: 'tc-1', kind: 'tool', title: '检查构建产物', status: 'completed', ts: 102 },
      {
        id: 'perm-pending',
        kind: 'permission',
        requestId: 'req-pending',
        title: '允许执行生产发布脚本？',
        options: [{ optionId: 'allow_once', name: 'Allow Once', kind: 'allow_once' }],
        ts: 103,
      },
      { id: 'th-2', kind: 'thought', text: '尝试续跑后续校验', ts: 104 },
      { id: 'tc-2', kind: 'tool', title: '执行冒烟测试', status: 'failed', ts: 105 },
      {
        id: 'err-1',
        kind: 'error',
        summary: '执行中断',
        hint: '请检查目标服务状态',
        detail: 'Connection refused',
        ts: 106,
      },
      { id: 'a-1', kind: 'assistant', text: '本次校验在冒烟步骤失败，请先恢复服务。', ts: 107 },
    ];

    const blocks = groupTimelineItems(items, 'zh-CN');
    expect(blocks.map((b) => b.kind)).toEqual([
      'user',
      'process_group',
      'permission',
      'process_group',
      'error',
      'assistant',
    ]);

    const firstGroup = blocks[1];
    const secondGroup = blocks[3];
    if (firstGroup.kind !== 'process_group' || secondGroup.kind !== 'process_group') {
      throw new Error('expected process_group blocks');
    }
    expect(firstGroup.id).toBe('process-group-th-1');
    expect(secondGroup.id).toBe('process-group-th-2');
    expect(secondGroup.hasFailure).toBe(true);
    expect(secondGroup.failedToolCount).toBe(1);

    // Standalone resolved permission without adjacent thought/tool remains a resolved permission block
    const standaloneResolvedPerm: AcpRuntimeTimelineItem[] = [
      { id: 'u-2', kind: 'user', text: '确认授权状态', ts: 200 },
      {
        id: 'perm-solo',
        kind: 'permission',
        requestId: 'req-solo',
        title: '读取受保护配置文件',
        options: [],
        resolution: 'allow_once',
        ts: 201,
      },
      { id: 'a-2', kind: 'assistant', text: '已确认权限。', ts: 202 },
    ];
    expect(groupTimelineItems(standaloneResolvedPerm, 'zh-CN').map((b) => b.kind)).toEqual([
      'user',
      'permission',
      'assistant',
    ]);
  });

  it('tracks isRunning, activePreview, anchor ID stability, and reference reuse across multi-wave streaming', () => {
    let state = createInitialAcpRuntimeState('running');
    state = appendUserPrompt(state, '持续观察构建并回报进度', 100);

    // Wave 1 starts
    state = reduceAcpEvent(state, {
      sessionId: 's-wave',
      kind: 'thoughtChunk',
      text: '第一波检查源码改动',
      ts: 101,
    });
    state = reduceAcpEvent(state, {
      sessionId: 's-wave',
      kind: 'toolCall',
      toolCallId: 'tc-w1',
      title: '读取变更文件',
      status: 'completed',
      ts: 102,
    });

    let stabilized = stabilizeDisplayBlocks(
      [],
      groupTimelineItems(state.items, 'zh-CN', { isSessionRunning: true }),
    );
    expect(stabilized.map((b) => b.kind)).toEqual(['user', 'process_group']);
    const wave1Group = stabilized[1];
    if (wave1Group.kind !== 'process_group') throw new Error('expected wave1 process_group');
    const wave1Id = wave1Group.id;
    expect(wave1Group.isRunning).toBe(true);
    expect(wave1Group.activePreview).toBe('读取变更文件');

    // Wave 1 emits assistant report -> wave 1 process_group settles and keeps reference stability across chunks
    state = reduceAcpEvent(state, {
      sessionId: 's-wave',
      kind: 'textChunk',
      text: '第一波结论：变更范围可控。',
      ts: 103,
    });
    stabilized = stabilizeDisplayBlocks(
      stabilized,
      groupTimelineItems(state.items, 'zh-CN', { isSessionRunning: true }),
    );
    expect(stabilized.map((b) => b.kind)).toEqual(['user', 'process_group', 'assistant']);
    const settledWave1 = stabilized[1];
    if (settledWave1.kind !== 'process_group') throw new Error('expected settled wave1');
    expect(settledWave1.id).toBe(wave1Id);
    expect(settledWave1.isRunning).toBe(false);
    expect(settledWave1.activePreview).toBeNull();

    let partitioned = partitionTimelineBlocks(stabilized);
    const settledBefore = partitioned.settledBlocks;

    state = reduceAcpEvent(state, {
      sessionId: 's-wave',
      kind: 'textChunk',
      text: '继续等待定时任务回调。',
      ts: 104,
    });
    stabilized = stabilizeDisplayBlocks(
      stabilized,
      groupTimelineItems(state.items, 'zh-CN', { isSessionRunning: true }),
    );
    partitioned = partitionTimelineBlocks(stabilized, partitioned.settledBlocks);
    expect(partitioned.settledBlocks).toBe(settledBefore);
    expect(stabilized[1]).toBe(settledWave1);

    // Wave 2 starts without a new user prompt -> wave 1 stays settled, wave 2 becomes trailing running process_group
    state = reduceAcpEvent(state, {
      sessionId: 's-wave',
      kind: 'thoughtChunk',
      text: '第二波后台唤醒复检',
      ts: 200,
    });
    stabilized = stabilizeDisplayBlocks(
      stabilized,
      groupTimelineItems(state.items, 'zh-CN', { isSessionRunning: true }),
    );
    expect(stabilized.map((b) => b.kind)).toEqual([
      'user',
      'process_group',
      'assistant',
      'process_group',
    ]);
    expect(stabilized[1]).toBe(settledWave1);

    const wave2GroupStart = stabilized[3];
    if (wave2GroupStart.kind !== 'process_group') throw new Error('expected wave2 process_group');
    const wave2Id = wave2GroupStart.id;
    expect(wave2GroupStart.isRunning).toBe(true);
    expect(wave2GroupStart.activePreview).toBe('第二波后台唤醒复检');

    state = reduceAcpEvent(state, {
      sessionId: 's-wave',
      kind: 'toolCall',
      toolCallId: 'tc-w2',
      title: '运行回归测试',
      status: 'in_progress',
      ts: 201,
    });
    stabilized = stabilizeDisplayBlocks(
      stabilized,
      groupTimelineItems(state.items, 'zh-CN', { isSessionRunning: true }),
    );
    const wave2GroupRunning = stabilized[3];
    if (wave2GroupRunning.kind !== 'process_group') throw new Error('expected running wave2');
    expect(wave2GroupRunning.id).toBe(wave2Id);
    expect(wave2GroupRunning.isRunning).toBe(true);
    expect(wave2GroupRunning.activePreview).toBe('运行回归测试');

    // Wave 2 finishes and emits final reply
    state = reduceAcpEvent(state, {
      sessionId: 's-wave',
      kind: 'toolCall',
      toolCallId: 'tc-w2',
      title: '运行回归测试',
      status: 'completed',
      ts: 202,
    });
    state = reduceAcpEvent(state, {
      sessionId: 's-wave',
      kind: 'textChunk',
      text: '第二波结论：全部回归测试通过。',
      ts: 203,
    });
    state = reduceAcpEvent(state, {
      sessionId: 's-wave',
      kind: 'turnFinished',
      stopReason: 'end_turn',
      ts: 204,
    });
    stabilized = stabilizeDisplayBlocks(
      stabilized,
      groupTimelineItems(state.items, 'zh-CN', { isSessionRunning: false }),
    );
    expect(stabilized.map((b) => b.kind)).toEqual([
      'user',
      'process_group',
      'assistant',
      'process_group',
      'assistant',
    ]);
    const wave2GroupSettled = stabilized[3];
    if (wave2GroupSettled.kind !== 'process_group') throw new Error('expected settled wave2');
    expect(wave2GroupSettled.id).toBe(wave2Id);
    expect(wave2GroupSettled.isRunning).toBe(false);
    expect(wave2GroupSettled.activePreview).toBeNull();

    const viewHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'zh-CN' },
        React.createElement(AcpTimelineView, {
          sessionId: 's-wave',
          engine: 'claude',
          cwd: '/tmp/repo',
          runtime: state,
          mode: 'card',
          onSendPrompt: vi.fn(),
          onCancelTurn: vi.fn(),
          onRespondPermission: vi.fn(),
          onRemoveQueuedPrompt: vi.fn(),
        }),
      ),
    );
    expect(viewHtml).toContain('第一波结论：变更范围可控。继续等待定时任务回调。');
    expect(viewHtml).toContain('第二波结论：全部回归测试通过。');
  });
});
