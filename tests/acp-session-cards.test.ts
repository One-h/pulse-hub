import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  AcpDrawer,
  AcpFocusModal,
  AddAcpSessionSection,
  ArchivedAcpSessionsSection,
} from '@features/agent';
import {
  buildAcpSessionCardPrompt,
  buildDefaultAcpContextPrompt,
  buildTargetedAgentPrompt,
  stripInjectedAcpPromptContext,
} from '@features/agent/model/agentConfig';
import { AcpSessionCard } from '@features/agent/session/components/AcpSessionCard';
import { AcpSessionControls } from '@features/agent/session/components/AcpSessionControls';
import { groupTimelineItems } from '@features/agent/timeline/model/acp-timeline/grouping';
import {
  buildAcpListSnapshot,
  buildAcpReadSnapshot,
  createInitialAcpRuntimeState,
  hydrateRuntimeFromSnapshot,
  sortAcpSessionsByCanvasPriority,
} from '@features/agent/timeline/model/acp-timeline/hydration';
import { computeNextAcpCardLayout } from '@features/agent/timeline/model/acp-timeline/layout';
import {
  deriveDefaultAcpCardTitle,
  extractCwdName,
  formatCompactCwdPath,
  formatFriendlyAcpError,
  getAcpEngineMeta,
  getAcpStatusMeta,
  getPreviewEngineModelPreset,
  isDblClickInteractiveTarget,
  recordRecentCwdList,
  removeRecentCwdList,
  splitCompactCwdDisplay,
} from '@features/agent/timeline/model/acp-timeline/metadata';
import {
  appendUserPrompt,
  dequeuePromptAt,
  enqueuePrompt,
  formatDispatchSourceLabel,
} from '@features/agent/timeline/model/acp-timeline/queue';
import {
  getPendingPermissions,
  reduceAcpEvent,
} from '@features/agent/timeline/model/acp-timeline/reducer';
import { MAX_RECENT_ACP_CWDS } from '@features/agent/timeline/model/acp-timeline/types';
import { I18nProvider } from '@shared/i18n';
import { DeveloperModeContext } from '@shared/lib/developerMode';
import { dispatchHubSystemEvent } from '../src/app/useBusEvents';
import { SettingsModal } from '@features/settings';
import { DEFAULT_DESKTOP_SETTINGS } from '@shared/config/desktopSettings';
import { THEMES } from '@shared/theme/tokens';
import type { AcpSessionCardRecord, WidgetBundle } from '@contracts';

function makeWidgetBundle(id: string, x: number, y: number, w = 320, h = 220): WidgetBundle {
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
    allowAiRead: true,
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
      label: '待审批',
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
      'process_group',
      'permission',
    ]);
    const processGroup = blocksBefore[1];
    if (processGroup.kind !== 'process_group') throw new Error('expected process_group');
    expect(processGroup.thoughtCount).toBe(1);
    expect(processGroup.toolCount).toBe(2);
    expect(processGroup.summaryText).toContain('工具 2 步');

    const blocksEn = groupTimelineItems(state.items, 'en-US');
    const processGroupEn = blocksEn[1];
    if (processGroupEn.kind !== 'process_group') throw new Error('expected process_group');
    expect(processGroupEn.summaryText).toContain('2 tools');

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
    const mainCss = fs.readFileSync(path.join(process.cwd(), 'src/app/styles.css'), 'utf8');
    expect(mainCss).not.toContain('acp-session-card');

    const cardCss = fs.readFileSync(
      path.join(process.cwd(), 'src/features/agent/session/components/acp-session-card.css'),
      'utf8',
    );
    expect(cardCss).toContain("[data-window-hidden='true'] .acp-status-dot");
    expect(cardCss).toContain('.paused .acp-status-dot');
    expect(cardCss).toContain('@media (prefers-reduced-motion: reduce)');
    expect(cardCss).not.toContain('.acp-status-dot.status-done {\n  animation');
    expect(cardCss).not.toContain('.acp-status-dot.status-idle {\n  animation');
  });

  it('tracks dispatch sources on user prompts, queues, snapshot hydration, and bilingual labels', () => {
    const hydrated = hydrateRuntimeFromSnapshot(
      {
        sessionId: 'acp-child',
        status: 'running',
        lastError: null,
        items: [
          {
            id: 'm1',
            kind: 'user',
            promptId: 'p1',
            text: 'Run audit',
            source: { kind: 'acp_spawn', sessionId: 'acp-coord', label: 'Coordinator' },
            ts: 100,
          },
        ],
        queuedPrompts: [
          {
            id: 'p2',
            text: 'Follow-up verification',
            source: { kind: 'acp_send', sessionId: 'acp-coord', label: 'Coordinator' },
          },
        ],
        lastSeq: 5,
      },
      'en-US',
    );

    expect(hydrated.items).toHaveLength(1);
    expect(hydrated.queuedPrompts).toEqual(['Follow-up verification']);
    expect(hydrated.queuedPromptSources).toEqual([
      { kind: 'acp_send', sessionId: 'acp-coord', label: 'Coordinator' },
    ]);

    // Events at or below lastSeq are deduplicated
    const deduped = reduceAcpEvent(hydrated, {
      sessionId: 'acp-child',
      seq: 5,
      kind: 'userPrompt',
      promptId: 'p1',
      text: 'Run audit',
    });
    expect(deduped.items).toHaveLength(1);

    // Events after lastSeq apply and preserve dispatch source metadata
    const withNewPrompt = reduceAcpEvent(deduped, {
      sessionId: 'acp-child',
      seq: 6,
      kind: 'userPrompt',
      promptId: 'p3',
      text: 'Second command',
      source: { kind: 'acp_send', sessionId: 'acp-coord', label: 'Coordinator' },
    });
    expect(withNewPrompt.items).toHaveLength(2);
    const secondBlock = groupTimelineItems(withNewPrompt.items, 'en-US')[1];
    expect(secondBlock.kind).toBe('user');
    if (secondBlock.kind === 'user') {
      expect(formatDispatchSourceLabel(secondBlock.source, 'zh-CN')).toBe(
        '由会话 Coordinator (acp-coord) 派发',
      );
      expect(formatDispatchSourceLabel(secondBlock.source, 'en-US')).toBe(
        'Dispatched by session Coordinator (acp-coord)',
      );
    }

    const updatedQueue = reduceAcpEvent(withNewPrompt, {
      sessionId: 'acp-child',
      seq: 7,
      kind: 'queueUpdated',
      queuedPrompts: [],
    });
    expect(updatedQueue.queuedPrompts).toEqual([]);
    expect(updatedQueue.queuedPromptSources).toBeUndefined();

    expect(formatDispatchSourceLabel({ kind: 'acp_send', label: 'Scheduler' }, 'en-US')).toBe(
      'Dispatched by Scheduler',
    );
    expect(formatDispatchSourceLabel({ kind: 'acp_send' }, 'zh-CN')).toBe('由外部助手派发');
    expect(formatDispatchSourceLabel({ kind: 'acp_send' }, 'en-US')).toContain('Dispatched');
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
    const bundles: WidgetBundle[] = [];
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

  it('sorts cross-canvas ACP sessions with current canvas pinned first, supports exclusions/archives, and toggles tool detail in read snapshot', () => {
    const canvases = [
      { id: 'default', name: '默认画布', sortOrder: 0 },
      { id: 'canvas-api', name: 'Backend API', sortOrder: 1 },
      { id: 'canvas-ui', name: 'Design UI', sortOrder: 2 },
    ];

    const sessions: AcpSessionCardRecord[] = [
      {
        ...makeAcpRecord('sess-default-newest'),
        canvasId: 'default',
        engine: 'claude',
        model: 'claude-sonnet-4',
        remoteSessionId: 'remote-default',
        updatedAt: 9000,
      },
      {
        ...makeAcpRecord('sess-api-older'),
        canvasId: 'canvas-api',
        engine: 'codex',
        model: 'gpt-5-codex',
        remoteSessionId: 'remote-api-1',
        status: 'waiting',
        updatedAt: 2000,
      },
      {
        ...makeAcpRecord('sess-api-newer'),
        canvasId: 'canvas-api',
        engine: 'opencode',
        model: 'deepseek-r1',
        remoteSessionId: 'remote-api-2',
        status: 'running',
        updatedAt: 5000,
      },
      {
        ...makeAcpRecord('sess-api-archived'),
        canvasId: 'canvas-api',
        engine: 'agy',
        archived: true,
        updatedAt: 8000,
      },
      {
        ...makeAcpRecord('sess-ui-mid'),
        canvasId: 'canvas-ui',
        engine: 'claude',
        updatedAt: 4000,
      },
    ];

    // Seed timelines including an injected Pulse Hub coordinate header and rich tool call
    const injectedWirePrompt = buildAcpSessionCardPrompt('Audit token validation', {
      activeCanvasId: 'canvas-api',
      canvasId: 'canvas-api',
      activeCanvasName: 'Backend API',
      sessionId: 'sess-api-older',
    });
    const defaultCtx = buildDefaultAcpContextPrompt({
      activeCanvasId: 'canvas-api',
      canvasId: 'canvas-api',
      sessionId: 'sess-api-older',
    });
    expect(defaultCtx.split('\n').length).toBeLessThanOrEqual(3);
    expect(injectedWirePrompt).toContain('canvasId: canvas-api');
    expect(injectedWirePrompt).toContain('activeCanvasId: canvas-api');
    expect(injectedWirePrompt).toContain('sessionId: sess-api-older');
    for (const tool of ['acp_list', 'acp_read', 'acp_spawn', 'acp_send', 'canvas_context', 'ui_ask']) {
      expect(defaultCtx).toContain(tool);
      expect(injectedWirePrompt).toContain(tool);
    }
    expect(stripInjectedAcpPromptContext(injectedWirePrompt)).toBe('Audit token validation');

    let apiOlderRt = createInitialAcpRuntimeState('running');
    apiOlderRt = appendUserPrompt(apiOlderRt, injectedWirePrompt, 2100);
    apiOlderRt = reduceAcpEvent(apiOlderRt, {
      sessionId: 'sess-api-older',
      kind: 'thoughtChunk',
      text: 'Checking middleware',
      ts: 2150,
    });
    apiOlderRt = reduceAcpEvent(apiOlderRt, {
      sessionId: 'sess-api-older',
      kind: 'toolCall',
      toolCallId: 'tc-1',
      title: 'Run vitest',
      status: 'completed',
      toolKind: 'execute',
      detail: '32 passed',
      rawInput: { cmd: 'pnpm test' },
      rawOutput: { exitCode: 0 },
      locations: ['src/auth.ts'],
      ts: 2200,
    });
    apiOlderRt = reduceAcpEvent(apiOlderRt, {
      sessionId: 'sess-api-older',
      kind: 'permissionRequest',
      requestId: 'perm-1',
      toolCallId: 'tc-2',
      title: 'Apply migration',
      toolKind: 'edit',
      rawInput: { path: 'migrations/001.sql' },
      options: [{ optionId: 'allow', name: 'Allow once', kind: 'allow_once' }],
      ts: 2250,
    });
    apiOlderRt = reduceAcpEvent(apiOlderRt, {
      sessionId: 'sess-api-older',
      kind: 'textChunk',
      text: 'All checks green.',
      ts: 2300,
    });

    const runtimeById = {
      'sess-api-older': apiOlderRt,
    };

    // Active canvas is 'canvas-api': sess-api-newer (5000) & sess-api-older (2300) pin ahead of sess-default-newest (9000)
    const listDefault = buildAcpListSnapshot({
      sessions,
      runtimeById,
      canvases,
      activeCanvasId: 'canvas-api',
      locale: 'en-US',
    });
    expect(listDefault.activeCanvasId).toBe('canvas-api');
    expect(listDefault.activeCanvasName).toBe('Backend API');
    expect(listDefault.sessions.map((s) => s.sessionId)).toEqual([
      'sess-api-newer',
      'sess-api-older',
      'sess-default-newest',
      'sess-ui-mid',
    ]);
    expect(listDefault.sessions[0].isCurrentCanvas).toBe(true);
    expect(listDefault.sessions[2].isCurrentCanvas).toBe(false);
    expect(listDefault.sessions[2].canvasName).toBe('Default Canvas');
    expect(listDefault.sessions[1].lastUserPrompt).toBe('Audit token validation');
    expect(listDefault.sessions[1].lastAssistantSummary).toBe('All checks green.');
    expect(listDefault.sessions[1].messageCount).toBe(5);

    // excludeSessionId + includeArchived
    const filtered = sortAcpSessionsByCanvasPriority(sessions, 'canvas-api', {
      excludeSessionId: 'sess-api-newer',
      includeArchived: true,
    });
    expect(filtered.map((s) => s.sessionId)).toEqual([
      'sess-api-archived',
      'sess-api-older',
      'sess-default-newest',
      'sess-ui-mid',
    ]);

    // acp_read summary mode vs expanded tool calls + limit truncation
    const compactRead = buildAcpReadSnapshot({
      session: sessions[1],
      runtime: apiOlderRt,
      canvases,
      activeCanvasId: 'canvas-api',
      includeToolCalls: false,
      locale: 'en-US',
    });
    expect(compactRead.includeToolCalls).toBe(false);
    expect(compactRead.pendingPermissions).toHaveLength(1);
    const compactToolMsg = compactRead.messages.find((m) => m.kind === 'tool');
    expect(compactToolMsg?.summary).toContain('[execute] Run vitest (completed)');
    expect(compactToolMsg?.input).toBeUndefined();
    expect(compactToolMsg?.output).toBeUndefined();

    const fullRead = buildAcpReadSnapshot({
      session: sessions[1],
      runtime: apiOlderRt,
      canvases,
      activeCanvasId: 'canvas-api',
      includeToolCalls: true,
      limit: 3,
      locale: 'en-US',
    });
    expect(fullRead.truncated).toBe(true);
    expect(fullRead.totalMessages).toBe(5);
    expect(fullRead.messages).toHaveLength(3);
    const fullToolMsg = fullRead.messages.find((m) => m.kind === 'tool');
    expect(fullToolMsg?.input).toEqual({ cmd: 'pnpm test' });
    expect(fullToolMsg?.output).toEqual({ exitCode: 0 });
    expect(fullToolMsg?.locations).toEqual(['src/auth.ts']);

    // AcpDrawer targeted & general coordinate prompt injection preserves 2-arg backward compatibility
    const drawerPrompt = buildTargetedAgentPrompt('Summarize sibling cards', null, {
      activeCanvasId: 'canvas-api',
      activeCanvasName: 'Backend API',
      sessionId: 'acp-drawer',
    });
    expect(drawerPrompt).toContain('activeCanvasId: canvas-api');
    expect(drawerPrompt).toContain('sessionId: acp-drawer');
    expect(stripInjectedAcpPromptContext(drawerPrompt)).toBe('Summarize sibling cards');
  });

  it('keeps platform default context <= 3 lines, merges systemPrompt, and strips injected headers from card timeline bubbles', () => {
    const defaultPrefix = buildDefaultAcpContextPrompt({
      activeCanvasId: 'canvas-main\nnewline',
      canvasId: 'canvas-ops',
      sessionId: 'acp-patrol',
    });
    const lines = defaultPrefix.split('\n');
    expect(lines.length).toBeLessThanOrEqual(3);
    expect(defaultPrefix).toContain('canvasId: canvas-ops');
    expect(defaultPrefix).toContain('activeCanvasId: canvas-main newline');
    expect(defaultPrefix).toContain('sessionId: acp-patrol');
    for (const tool of ['acp_list', 'acp_read', 'acp_spawn', 'acp_send', 'canvas_context', 'ui_ask']) {
      expect(defaultPrefix).toContain(tool);
    }

    const withSys = buildAcpSessionCardPrompt('Check PR #106', {
      activeCanvasId: 'canvas-main',
      canvasId: 'canvas-ops',
      sessionId: 'acp-patrol',
      systemPrompt: 'Role: Release Guard.\nAlways verify tests.',
    });
    expect(withSys).toContain('[Pulse Hub Context]');
    expect(withSys).toContain('[System Prompt]\nRole: Release Guard.\nAlways verify tests.');
    expect(withSys.endsWith('User request: Check PR #106')).toBe(true);
    expect(stripInjectedAcpPromptContext(withSys)).toBe('Check PR #106');
    expect(
      stripInjectedAcpPromptContext(
        `${withSys.replace(/\n\nUser request: Check PR #106$/, '')}\n\n[Resumed session context from earlier messages]\nUser: prev\n\n[Current user request]\nResume check`,
      ),
    ).toBe('Resume check');
    expect(
      stripInjectedAcpPromptContext('[System Prompt]\nStay brief.\n\nUser request: Ping'),
    ).toBe('Ping');

    // Timeline bubble & groupTimelineItems & queued prompt strip injected prefixes cleanly
    let rt = createInitialAcpRuntimeState('running');
    rt = appendUserPrompt(rt, withSys, 100);
    rt = enqueuePrompt(rt, withSys);
    const grouped = groupTimelineItems(rt.items, 'en-US');
    expect(grouped[0]).toMatchObject({ kind: 'user', text: 'Check PR #106' });

    const card: AcpSessionCardRecord = {
      ...makeAcpRecord('acp-patrol'),
      canvasId: 'canvas-ops',
      systemPrompt: 'Role: Release Guard.\nAlways verify tests.',
    };
    const html = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'en-US' },
        React.createElement(AcpSessionCard, {
          session: card,
          runtime: rt,
          isSelected: false,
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
    expect(html).toContain('Check PR #106');
    expect(html).not.toContain('[Pulse Hub Context]');
    expect(html).not.toContain('[System Prompt]');
    expect(html).not.toContain('Role: Release Guard');

    const readSnap = buildAcpReadSnapshot({
      session: card,
      runtime: rt,
      canvases: [{ id: 'canvas-ops', name: 'Ops', sortOrder: 1 }],
      activeCanvasId: 'canvas-ops',
      locale: 'en-US',
    });
    expect(readSnap.messages[0]).toMatchObject({ kind: 'user', text: 'Check PR #106' });
  });

  it('pre-selects global defaultAcpPermissionMode in Settings -> Agent, AddAcpSessionSection, and AcpDrawer across zh-CN and en-US', () => {
    for (const [defaultMode, expectedAcpMode] of [
      ['ask', 'ask'],
      ['auto_allow', 'auto_session'],
      ['plan', 'read_only'],
    ] as const) {
      const zhHtml = renderToStaticMarkup(
        React.createElement(
          I18nProvider,
          { locale: 'zh-CN' },
          React.createElement(SettingsModal, {
            open: true,
            tab: 'agent',
            runtime: null,
            activeTheme: THEMES.obsidian,
            desktopSettings: {
              ...DEFAULT_DESKTOP_SETTINGS,
              defaultAcpPermissionMode: defaultMode,
            },
            hotkeyRegistered: true,
            hotkeyError: null,
            canvases: [{ id: 'default', name: '默认画布', sortOrder: 0 }],
            agents: [],
            agentPref: { selectedId: 'claude', customCommand: '', customArgs: '' },
            installedWidgetIds: new Set<string>(),
            galleryBusyId: null,
            onSelectTab: vi.fn(),
            onSelectTheme: vi.fn(),
            onUpdateDesktopSettings: vi.fn().mockResolvedValue(true),
            onSwitchCanvas: vi.fn(),
            onCreateCanvas: vi.fn(),
            onDeleteCanvas: vi.fn(),
            onToggleWindowVisibility: vi.fn(),
            onChangeAgentPref: vi.fn(),
            onDisconnectAgent: vi.fn(),
            onInstallBuiltinWidget: vi.fn().mockResolvedValue(undefined),
            onInstallAllBuiltinWidgets: vi.fn().mockResolvedValue(undefined),
            onRemoveBuiltinWidget: vi.fn().mockResolvedValue(undefined),
            onWidgetInstalled: vi.fn(),
            onSimulatePush: vi.fn(),
            onNotify: vi.fn(),
            onClose: vi.fn(),
          }),
          React.createElement(AddAcpSessionSection, {
            agents: [],
            defaultCwd: '/tmp/repo',
            defaultPermissionMode: defaultMode,
            onCreateSessionCard: vi.fn(),
          }),
          React.createElement(AcpDrawer, {
            open: true,
            runtime: null,
            agents: [],
            agentPref: { selectedId: 'claude', customCommand: '', customArgs: '' },
            defaultPermissionMode: defaultMode,
            targetWidget: null,
            onClearTarget: vi.fn(),
            onChangeAgentPref: vi.fn(),
            onOpenSettings: vi.fn(),
            onClose: vi.fn(),
          }),
        ),
      );
      expect(zhHtml).toContain(
        `data-testid="default-acp-permission-option-${defaultMode}" data-permission-mode="${defaultMode}" data-active="true"`,
      );
      expect(zhHtml).toContain(
        `data-testid="add-acp-perm-mode-${expectedAcpMode}" data-permission-mode="${expectedAcpMode}" data-active="true"`,
      );
      expect(zhHtml).toContain(
        `data-testid="drawer-acp-perm-mode-${expectedAcpMode}" data-permission-mode="${expectedAcpMode}" data-active="true"`,
      );
      expect(zhHtml).toContain(`data-permission-mode="${expectedAcpMode}"`);
      expect(zhHtml).toContain('新会话默认权限');
      expect(zhHtml).toContain('每次询问');
      expect(zhHtml).toContain('自动允许');
      expect(zhHtml).toContain('只读规划');

      const enHtml = renderToStaticMarkup(
        React.createElement(
          I18nProvider,
          { locale: 'en-US' },
          React.createElement(AddAcpSessionSection, {
            agents: [],
            defaultCwd: '/tmp/repo',
            defaultPermissionMode: defaultMode,
            onCreateSessionCard: vi.fn(),
          }),
          React.createElement(AcpDrawer, {
            open: true,
            runtime: null,
            agents: [],
            agentPref: { selectedId: 'claude', customCommand: '', customArgs: '' },
            defaultPermissionMode: defaultMode,
            targetWidget: null,
            onClearTarget: vi.fn(),
            onChangeAgentPref: vi.fn(),
            onOpenSettings: vi.fn(),
            onClose: vi.fn(),
          }),
        ),
      );
      expect(enHtml).toContain(
        `data-testid="add-acp-perm-mode-${expectedAcpMode}" data-permission-mode="${expectedAcpMode}" data-active="true"`,
      );
      expect(enHtml).toContain(
        `data-testid="drawer-acp-perm-mode-${expectedAcpMode}" data-permission-mode="${expectedAcpMode}" data-active="true"`,
      );
      expect(enHtml).not.toMatch(/[\u4e00-\u9fff]/);
    }
  });

  it('renders autoResumeAcpSessionsOnRestart setting, formats restart source badge, and dispatches hub.acp.auto_resumed', async () => {
    for (const [locale, enabledPill, disabledPill, sourceText] of [
      ['zh-CN', '已开启', '已关闭', '应用重启自动恢复'],
      ['en-US', 'Enabled', 'Disabled', 'Auto-resumed on restart'],
    ] as const) {
      for (const enabled of [true, false]) {
        const html = renderToStaticMarkup(
          React.createElement(
            I18nProvider,
            { locale },
            React.createElement(
              DeveloperModeContext.Provider,
              { value: false },
              React.createElement(SettingsModal, {
                open: true,
                tab: 'agent',
                runtime: null,
                activeTheme: THEMES.obsidian,
                desktopSettings: {
                  ...DEFAULT_DESKTOP_SETTINGS,
                  autoResumeAcpSessionsOnRestart: enabled,
                },
                hotkeyRegistered: true,
                hotkeyError: null,
                canvases: [{ id: 'default', name: 'Default', sortOrder: 0 }],
                agents: [],
                agentPref: { selectedId: 'claude', customCommand: '', customArgs: '' },
                installedWidgetIds: new Set<string>(),
                galleryBusyId: null,
                onSelectTab: vi.fn(),
                onSelectTheme: vi.fn(),
                onUpdateDesktopSettings: vi.fn().mockResolvedValue(true),
                onSwitchCanvas: vi.fn(),
                onCreateCanvas: vi.fn(),
                onDeleteCanvas: vi.fn(),
                onToggleWindowVisibility: vi.fn(),
                onChangeAgentPref: vi.fn(),
                onDisconnectAgent: vi.fn(),
                onInstallBuiltinWidget: vi.fn().mockResolvedValue(undefined),
                onInstallAllBuiltinWidgets: vi.fn().mockResolvedValue(undefined),
                onRemoveBuiltinWidget: vi.fn().mockResolvedValue(undefined),
                onWidgetInstalled: vi.fn(),
                onSimulatePush: vi.fn(),
                onNotify: vi.fn(),
                onClose: vi.fn(),
              }),
            ),
          ),
        );
        expect(html).toContain('data-testid="auto-resume-acp-setting"');
        expect(html).toContain('data-testid="auto-resume-acp-toggle"');
        expect(html).toContain(enabled ? enabledPill : disabledPill);
        if (enabled) {
          expect(html).toContain('checked=""');
        }
        if (locale === 'en-US') {
          expect(html).not.toMatch(/[\u4e00-\u9fff]/);
        }
      }

      const devHtml = renderToStaticMarkup(
        React.createElement(
          I18nProvider,
          { locale },
          React.createElement(
            DeveloperModeContext.Provider,
            { value: true },
            React.createElement(SettingsModal, {
              open: true,
              tab: 'agent',
              runtime: null,
              activeTheme: THEMES.obsidian,
              desktopSettings: DEFAULT_DESKTOP_SETTINGS,
              hotkeyRegistered: true,
              hotkeyError: null,
              canvases: [{ id: 'default', name: 'Default', sortOrder: 0 }],
              agents: [],
              agentPref: { selectedId: 'claude', customCommand: '', customArgs: '' },
              installedWidgetIds: new Set<string>(),
              galleryBusyId: null,
              onSelectTab: vi.fn(),
              onSelectTheme: vi.fn(),
              onUpdateDesktopSettings: vi.fn().mockResolvedValue(true),
              onSwitchCanvas: vi.fn(),
              onCreateCanvas: vi.fn(),
              onDeleteCanvas: vi.fn(),
              onToggleWindowVisibility: vi.fn(),
              onChangeAgentPref: vi.fn(),
              onDisconnectAgent: vi.fn(),
              onInstallBuiltinWidget: vi.fn().mockResolvedValue(undefined),
              onInstallAllBuiltinWidgets: vi.fn().mockResolvedValue(undefined),
              onRemoveBuiltinWidget: vi.fn().mockResolvedValue(undefined),
              onWidgetInstalled: vi.fn(),
              onSimulatePush: vi.fn(),
              onNotify: vi.fn(),
              onClose: vi.fn(),
            }),
          ),
        ),
      );
      expect(devHtml).toContain('autoResumeAcpSessionsOnRestart');

      expect(formatDispatchSourceLabel({ kind: 'app_restart' }, locale)).toBe(sourceText);
    }

    const onAcpAutoResumed = vi.fn();
    const loadAcpSessions = vi.fn().mockResolvedValue(undefined);
    const handled = await dispatchHubSystemEvent(
      {
        topic: 'hub.acp.auto_resumed',
        payload: { count: 2, sessionIds: ['acp-1', 'acp-2'] },
        source: 'acp:auto_resume',
        ts: 1234,
      },
      {
        applyHitlSnapshot: vi.fn(),
        loadCanvases: vi.fn().mockResolvedValue(undefined),
        loadWidgets: vi.fn().mockResolvedValue(undefined),
        loadAcpSessions,
        onAcpAutoResumed,
        refreshNotificationData: vi.fn().mockResolvedValue(undefined),
      },
    );
    expect(handled).toBe(true);
    expect(onAcpAutoResumed).toHaveBeenCalledWith(['acp-1', 'acp-2']);
    expect(loadAcpSessions).toHaveBeenCalledTimes(1);
  });

  it('formats compact cwd paths preserving trailing segments and renders copyable cwd bars on AcpSessionCard and AcpFocusModal', () => {
    expect(formatCompactCwdPath('')).toBe('.');
    expect(formatCompactCwdPath('/')).toBe('/');
    expect(formatCompactCwdPath('C:\\')).toBe('C:\\');
    expect(formatCompactCwdPath('pulse-hub')).toBe('pulse-hub');
    expect(formatCompactCwdPath('/tmp/repo')).toBe('/tmp/repo');
    expect(formatCompactCwdPath('~/workspace/pulse-hub')).toBe('~/workspace/pulse-hub');
    expect(
      formatCompactCwdPath('/Users/hongan/Documents/super/runtimes/worktrees/issue-120/'),
    ).toBe('…/worktrees/issue-120');
    expect(
      formatCompactCwdPath('/Users/dev/extremely-long-intermediate-directory-name/issue-120'),
    ).toBe('…/issue-120');
    expect(
      formatCompactCwdPath('/a/b/super-extremely-long-worktree-directory-name-issue-122', {
        maxLength: 24,
      }),
    ).toBe('…irectory-name-issue-122');
    expect(
      formatCompactCwdPath('C:\\Users\\dev\\worktrees\\pulse-hub\\issue-120'),
    ).toBe('…\\pulse-hub\\issue-120');
    expect(
      formatCompactCwdPath(
        '/Users/hongan/Documents/super/runtimes/worktrees/pulse-hub/issue-120',
        { maxLength: 96, preferFullWhenFits: true },
      ),
    ).toBe('/Users/hongan/Documents/super/runtimes/worktrees/pulse-hub/issue-120');

    const split = splitCompactCwdDisplay(
      '/Users/hongan/Documents/super/runtimes/worktrees/pulse-hub/issue-120',
    );
    expect(split).toEqual({
      full: '/Users/hongan/Documents/super/runtimes/worktrees/pulse-hub/issue-120',
      compact: '…/pulse-hub/issue-120',
      prefix: '…/pulse-hub/',
      leaf: 'issue-120',
    });

    const deepCwd = '/Users/hongan/Documents/super/runtimes/worktrees/pulse-hub/issue-122-acp-card-cwd';
    const session: AcpSessionCardRecord = {
      ...makeAcpRecord('acp-cwd-1', 60, 80, 280, 260),
      cwd: deepCwd,
      title: 'Worker',
    };
    const rt = createInitialAcpRuntimeState('idle');

    for (const locale of ['zh-CN', 'en-US'] as const) {
      const cardAndFocusHtml = renderToStaticMarkup(
        React.createElement(
          I18nProvider,
          { locale },
          React.createElement(AcpSessionCard, {
            session,
            runtime: rt,
            isSelected: false,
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
          React.createElement(AcpFocusModal, {
            session,
            runtime: rt,
            onClose: vi.fn(),
            onSendPrompt: vi.fn(),
            onCancelTurn: vi.fn(),
            onRespondPermission: vi.fn(),
            onRemoveQueuedPrompt: vi.fn(),
          }),
        ),
      );

      expect(cardAndFocusHtml).toContain('data-testid="acp-card-cwd-bar"');
      expect(cardAndFocusHtml).toContain('data-testid="acp-focus-cwd-row"');
      expect(cardAndFocusHtml).toContain(`data-cwd="${deepCwd}"`);
      expect(cardAndFocusHtml).toContain('…/pulse-hub/');
      expect(cardAndFocusHtml).toContain('issue-122-acp-card-cwd');
      expect(cardAndFocusHtml).toContain('acp-cwd-icon');

      if (locale === 'zh-CN') {
        expect(cardAndFocusHtml).toContain(`工作目录：${deepCwd}`);
        expect(cardAndFocusHtml).toContain('复制');
      } else {
        expect(cardAndFocusHtml).toContain(`Working directory: ${deepCwd}`);
        expect(cardAndFocusHtml).toContain('Copy');
        expect(cardAndFocusHtml).not.toMatch(/[\u4e00-\u9fff]/);
      }
    }

    const cardCss = fs.readFileSync(
      path.join(process.cwd(), 'src/features/agent/session/components/acp-session-card.css'),
      'utf8',
    );
    expect(cardCss).toContain('.acp-cwd-copy-btn');
    expect(cardCss).not.toContain('.acp-cwd-copy-btn {\n  animation');
  });
});
