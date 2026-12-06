import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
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
  getPreviewEngineModelPreset,
  groupTimelineItems,
  isDblClickInteractiveTarget,
  MAX_RECENT_ACP_CWDS,
  recordRecentCwdList,
  reduceAcpEvent,
  removeRecentCwdList,
} from '../src/canvas-runtime/acpSessionTimeline';
import { AcpSessionControls } from '../src/components/AcpSessionControls';
import { AddAcpSessionSection } from '../src/components/AddAcpSessionSection';
import { ArchivedAcpSessionsSection } from '../src/components/ArchivedAcpSessionsSection';
import { I18nProvider } from '../src/i18n';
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

  it('dedups recent working directories (<=15), resolves model presets, guards double-click targets, and renders bilingual controls without jargon', () => {
    let cwds: string[] = [];
    for (let i = 0; i < 18; i++) {
      cwds = recordRecentCwdList(cwds, `/Users/dev/repo-${i}/`);
    }
    expect(cwds).toHaveLength(MAX_RECENT_ACP_CWDS);
    expect(cwds[0]).toBe('/Users/dev/repo-17');
    cwds = recordRecentCwdList(cwds, '/Users/dev/repo-10/');
    expect(cwds).toHaveLength(MAX_RECENT_ACP_CWDS);
    expect(cwds[0]).toBe('/Users/dev/repo-10');
    cwds = removeRecentCwdList(cwds, '/Users/dev/repo-10');
    expect(cwds).not.toContain('/Users/dev/repo-10');

    expect(getPreviewEngineModelPreset('claude').availableModels.length).toBeGreaterThan(1);
    expect(getPreviewEngineModelPreset('claude').modelSwitchSupported).toBe(true);
    expect(getPreviewEngineModelPreset('agy').modelSwitchSupported).toBe(false);

    expect(
      isDblClickInteractiveTarget({
        closest: (sel: string) => (sel.includes('button') ? {} : null),
      } as unknown as EventTarget),
    ).toBe(true);
    expect(
      isDblClickInteractiveTarget({
        closest: () => null,
      } as unknown as EventTarget),
    ).toBe(false);

    // Archived cards do not reserve canvas slots
    const bundles: WidgetBundleDto[] = [];
    const archivedRecord: AcpSessionCardRecord = {
      ...makeAcpRecord('acp-arch', 60, 80, 360, 280),
      visible: false,
      archivedAt: 12345,
    };
    const nextSlot = computeNextAcpCardLayout(bundles, [archivedRecord], 'default');
    expect(nextSlot.x).toBe(60);
    expect(nextSlot.y).toBe(80);

    const richSession: AcpSessionCardRecord = {
      ...makeAcpRecord('acp-rich'),
      modelId: 'claude-opus-4-1',
      availableModels: getPreviewEngineModelPreset('claude').availableModels,
      modelSwitchSupported: true,
      permissionMode: 'read_only',
      timeline: [{ id: 'u1', kind: 'user', text: 'Check tests', ts: 1 }],
    };

    const zhHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'zh-CN' },
        React.createElement(AcpSessionControls, {
          session: richSession,
          variant: 'card',
          onChangeModel: vi.fn(),
          onChangePermissionMode: vi.fn(),
        }),
        React.createElement(AddAcpSessionSection, {
          agents: [],
          defaultCwd: '/Users/dev/repo-1',
          recentCwds: ['/Users/dev/repo-1'],
          onCreateSessionCard: vi.fn(),
          onPickDirectory: vi.fn(),
          onRemoveRecentCwd: vi.fn(),
        }),
        React.createElement(ArchivedAcpSessionsSection, {
          archivedSessions: [{ ...richSession, visible: false, archivedAt: 100 }],
          onRestoreSession: vi.fn(),
          onDeleteArchivedSession: vi.fn(),
        }),
      ),
    );
    expect(zhHtml).toContain('每次询问');
    expect(zhHtml).toContain('自动允许');
    expect(zhHtml).toContain('只读规划');
    expect(zhHtml).toContain('已关闭 / 历史会话');
    expect(zhHtml).toContain('选择文件夹…');
    expect(zhHtml).toContain('claude-opus-4-1');
    expect(zhHtml).not.toContain('session/set_model');
    expect(zhHtml).not.toContain('session_auto_allow');

    const enHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'en-US' },
        React.createElement(AcpSessionControls, {
          session: { ...richSession, modelSwitchSupported: false },
          variant: 'focus',
          onChangeModel: vi.fn(),
          onChangePermissionMode: vi.fn(),
        }),
        React.createElement(ArchivedAcpSessionsSection, {
          archivedSessions: [{ ...richSession, visible: false, archivedAt: 100 }],
          onRestoreSession: vi.fn(),
          onDeleteArchivedSession: vi.fn(),
        }),
      ),
    );
    expect(enHtml).toContain('acp-model-readonly');
    expect(enHtml).toContain('Ask Every Time');
    expect(enHtml).toContain('Auto-Allow Session');
    expect(enHtml).toContain('Read-Only Plan');
    expect(enHtml).toContain('Closed / Recent Sessions');
  });
});
