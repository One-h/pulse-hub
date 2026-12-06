import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../src/i18n';
import { AcpSessionCard } from '../src/components/AcpSessionCard';
import {
  appendUserPrompt,
  computeNextAcpCardLayout,
  createInitialAcpRuntimeState,
  dequeuePromptAt,
  deriveDefaultAcpCardTitle,
  enqueuePrompt,
  extractCwdName,
  formatFriendlyAcpError,
  getAcpEngineMeta,
  getAcpStatusMeta,
  getPendingPermissions,
  groupTimelineItems,
  reduceAcpEvent,
} from '../src/canvas-runtime/acpSessionTimeline';
import type { AcpSessionCardRecord, WidgetBundleDto } from '../src/generated/protocol';

function makeWidgetBundle(id: string, x: number, y: number, w = 320, h = 220): WidgetBundleDto {
  return {
    package: {
      manifest: {
        schemaVersion: '1.0',
        id,
        name: id,
        version: '0.1.0',
        author: 'test',
        renderer: 'svg',
        defaultSize: { w, h },
        topics: [],
        sources: [],
        permissions: { network: [], commands: [] },
        configSchema: {},
        actions: [],
      },
      logicJs: null,
      viewHtml: '<svg></svg>',
    },
    state: null,
    config: null,
    layout: {
      canvasId: 'default',
      widgetId: id,
      x,
      y,
      w,
      h,
      visible: true,
      zIndex: 1,
    },
  };
}

function makeAcpRecord(
  sessionId: string,
  x = 60,
  y = 80,
  w = 360,
  h = 280,
): AcpSessionCardRecord {
  return {
    sessionId,
    canvasId: 'default',
    title: 'Claude Code · repo',
    engine: 'claude',
    command: null,
    args: [],
    cwd: '/tmp/repo',
    x,
    y,
    w,
    h,
    visible: true,
    zIndex: 2,
    status: 'idle',
    lastError: null,
    createdAt: 1,
    updatedAt: 1,
  };
}

describe('L1: ACP Multi-Session Timeline, Collapsing, Queueing & Layout', () => {
  it('derives readable 1-second glanceable metadata and #80 friendly errors', () => {
    expect(extractCwdName('/Users/dev/projects/pulse-hub/')).toBe('pulse-hub');
    expect(extractCwdName('C:\\work\\api-gateway\\')).toBe('api-gateway');
    expect(getAcpEngineMeta('claude-agent-acp')).toMatchObject({
      id: 'claude',
      label: 'Claude Code',
      shortLabel: 'Claude',
    });
    expect(getAcpEngineMeta('opencode').label).toBe('OpenCode');
    expect(deriveDefaultAcpCardTitle('codex', '/tmp/service-a')).toBe('Codex · service-a');

    expect(getAcpStatusMeta('waiting', true, 'zh-CN')).toMatchObject({
      label: '待确认',
      isAttention: true,
    });
    expect(getAcpStatusMeta('waiting', false, 'zh-CN')).toMatchObject({
      label: '待回复',
      isAttention: true,
    });
    expect(getAcpStatusMeta('waiting', true, 'en-US')).toMatchObject({
      label: 'Confirm',
      isAttention: true,
    });

    const friendly = formatFriendlyAcpError('ENOENT failed to spawn binary', 'zh-CN');
    expect(friendly.summary).toBe('未检测到本地 Agent 命令');
    expect(friendly.hint).toContain('CLI');
    expect(friendly.technicalDetail).toContain('ENOENT');

    const friendlyEn = formatFriendlyAcpError('ENOENT failed to spawn binary', 'en-US');
    expect(friendlyEn.summary).toBe('Local Agent CLI not found');
    expect(friendlyEn.summary).not.toMatch(/[\u4e00-\u9fff]/);
  });

  it('reduces streaming chunks, updates matching toolCallId, and handles inline permissions', () => {
    let state = createInitialAcpRuntimeState();
    state = appendUserPrompt(state, '重构认证中间件', 100);
    expect(state.status).toBe('running');

    state = reduceAcpEvent(state, { sessionId: 's1', kind: 'thoughtChunk', text: '先检查', ts: 101 });
    state = reduceAcpEvent(state, { sessionId: 's1', kind: 'thoughtChunk', text: '目录结构\n再分析依赖', ts: 102 });
    state = reduceAcpEvent(state, {
      sessionId: 's1',
      kind: 'toolCall',
      toolCallId: 'tc-1',
      title: '读取 auth.rs',
      status: 'in_progress',
      toolKind: 'read',
      ts: 103,
    });
    state = reduceAcpEvent(state, {
      sessionId: 's1',
      kind: 'toolCall',
      toolCallId: 'tc-1',
      title: '读取 auth.rs',
      status: 'completed',
      toolKind: 'read',
      ts: 104,
    });
    state = reduceAcpEvent(state, {
      sessionId: 's1',
      kind: 'toolCall',
      toolCallId: 'tc-2',
      title: '运行 cargo test',
      status: 'completed',
      toolKind: 'execute',
      ts: 105,
    });
    state = reduceAcpEvent(state, {
      sessionId: 's1',
      kind: 'permissionRequest',
      requestId: 'perm-1',
      title: '允许写入 Cargo.toml 吗？',
      options: [{ optionId: 'allow_once', name: '允许一次', kind: 'allow_once' }],
      ts: 106,
    });

    expect(state.status).toBe('waiting');
    expect(getPendingPermissions(state)).toHaveLength(1);

    const blocksBefore = groupTimelineItems(state.items, 'zh-CN');
    expect(blocksBefore.map((b) => b.kind)).toEqual([
      'user',
      'thought_group',
      'tool_group',
      'permission',
    ]);
    const toolGroup = blocksBefore[2];
    if (toolGroup.kind !== 'tool_group') throw new Error('expected tool_group');
    expect(toolGroup.steps).toHaveLength(2);
    expect(toolGroup.summaryText).toContain('已执行 2 步');

    const blocksEn = groupTimelineItems(state.items, 'en-US');
    const toolGroupEn = blocksEn[2];
    if (toolGroupEn.kind !== 'tool_group') throw new Error('expected tool_group');
    expect(toolGroupEn.summaryText).toContain('2 steps');

    state = reduceAcpEvent(state, {
      sessionId: 's1',
      kind: 'permissionResolved',
      requestId: 'perm-1',
      decision: 'allow_once',
      title: '允许写入 Cargo.toml 吗？',
      ts: 107,
    });
    expect(state.status).toBe('running');
    expect(getPendingPermissions(state)).toHaveLength(0);

    state = reduceAcpEvent(state, {
      sessionId: 's1',
      kind: 'textChunk',
      text: '已完成重构，需要继续补充集成测试吗？',
      ts: 108,
    });
    state = reduceAcpEvent(state, {
      sessionId: 's1',
      kind: 'turnFinished',
      stopReason: 'end_turn',
      ts: 109,
    });
    expect(state.status).toBe('waiting');
  });

  it('supports FIFO queued prompts while running and computes non-overlapping card slots', () => {
    let state = createInitialAcpRuntimeState('running');
    state = enqueuePrompt(state, '  第一步  ');
    state = enqueuePrompt(state, '第二步');
    expect(state.queuedPrompts).toEqual(['第一步', '第二步']);
    state = dequeuePromptAt(state, 0);
    expect(state.queuedPrompts).toEqual(['第二步']);

    const bundles = [makeWidgetBundle('w1', 60, 80, 320, 220)];
    const acpCards = [makeAcpRecord('acp-1', 460, 80, 360, 280)];
    const nextSlot = computeNextAcpCardLayout(bundles, acpCards, 'default');
    expect(nextSlot.x).toBe(860);
    expect(nextSlot.y).toBe(80);
    expect(nextSlot.zIndex).toBe(3);
  });

  it('keeps ACP styles modular and enforces 0 FPS idle / hidden motion safety rules', () => {
    const mainCss = fs.readFileSync(path.join(process.cwd(), 'src/styles.css'), 'utf8');
    expect(mainCss).not.toContain('acp-session-card');

    const cardCss = fs.readFileSync(
      path.join(process.cwd(), 'src/styles/acp-session-card.css'),
      'utf8',
    );
    expect(cardCss).toContain("[data-window-hidden='true'] .acp-status-dot");
    expect(cardCss).toContain('.paused .acp-status-dot');
    expect(cardCss).toContain('@media (prefers-reduced-motion: reduce)');
    expect(cardCss).not.toContain('.acp-status-dot.status-done {\n  animation');
    expect(cardCss).not.toContain('.acp-status-dot.status-idle {\n  animation');
  });

  it('reduces routed userPrompt events with sourceLabel attribution and supports pulse arrival highlight', () => {
    let state = createInitialAcpRuntimeState('idle');
    state = reduceAcpEvent(state, {
      sessionId: 'acp-route-1',
      kind: 'userPrompt',
      text: 'Investigate error #42',
      sourceLabel: 'Error Triage Rule',
      ts: 1000,
    });
    expect(state.status).toBe('running');
    expect(state.items[0]).toMatchObject({
      kind: 'user',
      text: 'Investigate error #42',
      sourceLabel: 'Error Triage Rule',
    });

    const blocks = groupTimelineItems(state.items, 'en-US');
    expect(blocks[0]).toMatchObject({
      kind: 'user',
      text: 'Investigate error #42',
      sourceLabel: 'Error Triage Rule',
    });

    const card = makeAcpRecord('acp-route-1', 100, 100, 440, 360);
    const html = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'en-US' },
        React.createElement(AcpSessionCard, {
          session: card,
          runtime: state,
          isSelected: false,
          arrivingColor: '#38bdf8',
          dragPreview: null,
          resizingPreview: null,
          onShiftSelectPointerDown: vi.fn(),
          onDragStart: vi.fn(),
          onResizeStart: vi.fn(),
          onOpenFocus: vi.fn(),
          onDelete: vi.fn(),
          onSendPrompt: vi.fn(),
          onCancelTurn: vi.fn(),
          onRespondPermission: vi.fn(),
          onRemoveQueuedPrompt: vi.fn(),
        }),
      ),
    );
    expect(html).toContain('widget-frame-pulse-arrival');
    expect(html).toContain('data-pulse-arrival="true"');
    expect(html).toContain('⚡ Error Triage Rule');
    expect(html).toContain('Investigate error #42');
  });
});
