import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  createAcpRuntimeStore,
  HudAcpStatusMenu,
  type AcpSessionRuntimeState,
} from '@features/agent';
import {
  buildHudAcpStatusSummary,
  isHudTrackableAcpSession,
  resolveHudAcpClickOpenFocus,
} from '@features/agent/hud/model/hudAcpStatus';
import { createInitialAcpRuntimeState } from '@features/agent/timeline/model/acp-timeline/hydration';
import { reduceAcpEvent } from '@features/agent/timeline/model/acp-timeline/reducer';
import { AppHudHeader } from '@app/AppHudHeader';
import {
  ACP_DRAWER_SESSION_ID,
  type AcpSessionCardRecord,
  type CanvasInfo,
} from '@contracts';
import { I18nProvider } from '@shared/i18n';

const BANNED_DEFAULT_UI_JARGON = [
  'ACP',
  'MCP',
  'HITL',
  'com.pulsehub.',
  'canvas-worker',
  'html-sandbox',
  'iframe sandbox',
  '--ph-',
  'CSS Variables',
  'postMessage',
  '0 FPS',
  'http_poll',
  'local_command',
  'AES-256-GCM',
];

function makeCanvas(id: string, name: string, sortOrder: number): CanvasInfo {
  return { id, name, sortOrder };
}

function makeSession(overrides: Partial<AcpSessionCardRecord> = {}): AcpSessionCardRecord {
  return {
    sessionId: 'acp-default-1',
    canvasId: 'default',
    title: '默认会话',
    engine: 'claude',
    command: null,
    args: [],
    cwd: '/tmp/workspace/pulse-hub',
    remoteSessionId: null,
    model: 'claude-sonnet',
    systemPrompt: null,
    parentSessionId: null,
    archived: false,
    x: 60,
    y: 100,
    w: 360,
    h: 440,
    visible: true,
    zIndex: 1,
    pinned: false,
    status: 'idle',
    lastError: null,
    modelId: 'claude-sonnet',
    availableModels: [],
    modelSwitchSupported: true,
    thoughtLevel: null,
    availableThoughtLevels: [],
    thoughtLevelSwitchSupported: false,
    permissionMode: 'ask',
    timeline: [],
    archivedAt: null,
    createdAt: 1_000,
    updatedAt: 1_000,
    ...overrides,
  };
}

describe('Issue #352: Global HUD ACP Status Capsule & Cross-Canvas Command Model', () => {
  it('filters archived, hidden, acp-drawer, and observer sessions, aggregates multi-canvas counts, and sorts by urgency then updatedAt desc', () => {
    const canvases: CanvasInfo[] = [
      makeCanvas('default', '默认画布', 0),
      makeCanvas('req', '需求', 1),
      makeCanvas('gh', 'GitHub 研发流', 2),
    ];

    const sessions: AcpSessionCardRecord[] = [
      // Excluded sessions
      makeSession({
        sessionId: ACP_DRAWER_SESSION_ID,
        canvasId: 'default',
        visible: false,
        status: 'running',
        updatedAt: 99_000,
      }),
      makeSession({
        sessionId: 'acp-observer-001',
        canvasId: 'req',
        visible: true,
        status: 'running',
        updatedAt: 98_000,
      }),
      makeSession({
        sessionId: 'acp-archived-flag',
        canvasId: 'req',
        archived: true,
        visible: true,
        status: 'error',
        updatedAt: 97_000,
      }),
      makeSession({
        sessionId: 'acp-archived-ts',
        canvasId: 'gh',
        archivedAt: 50_000,
        visible: false,
        status: 'waiting',
        updatedAt: 96_000,
      }),
      // Trackable sessions across canvases
      makeSession({
        sessionId: 's-idle-old',
        canvasId: 'default',
        title: 'Idle Old',
        status: 'idle',
        updatedAt: 1_000,
      }),
      makeSession({
        sessionId: 's-idle-new',
        canvasId: 'gh',
        title: 'Done Read New',
        status: 'done',
        updatedAt: 9_000,
      }),
      makeSession({
        sessionId: 's-running-old',
        canvasId: 'req',
        title: 'Running Req',
        engine: 'codex',
        status: 'running',
        updatedAt: 2_000,
      }),
      makeSession({
        sessionId: 's-running-new',
        canvasId: 'default',
        title: 'Running Default',
        engine: 'claude',
        status: 'running',
        updatedAt: 7_000,
      }),
      makeSession({
        sessionId: 's-unread-done',
        canvasId: 'gh',
        title: 'Unread Done GH',
        engine: 'agy',
        status: 'done',
        updatedAt: 5_000,
      }),
      makeSession({
        sessionId: 's-error',
        canvasId: 'req',
        title: 'Error Req',
        engine: 'dsh',
        status: 'error',
        lastError: 'Serde JSON-RPC closed stdout unexpectedly',
        updatedAt: 4_000,
      }),
      makeSession({
        sessionId: 's-waiting',
        canvasId: 'gh',
        title: 'Waiting GH',
        engine: 'codex',
        status: 'waiting',
        updatedAt: 3_000,
      }),
      makeSession({
        sessionId: 's-perm',
        canvasId: 'req',
        title: 'Permission Req',
        engine: 'claude',
        status: 'waiting',
        updatedAt: 6_000,
      }),
    ];

    const runtimeById: Record<string, AcpSessionRuntimeState> = {
      's-idle-old': createInitialAcpRuntimeState('idle'),
      's-idle-new': {
        ...createInitialAcpRuntimeState('done', null, [
          { id: 'a1', kind: 'assistant', text: 'Completed earlier and read.', ts: 9_000 },
        ]),
        hasUnreadReply: false,
      },
      's-running-old': createInitialAcpRuntimeState('running', null, [
        { id: 't1', kind: 'tool', title: 'Run unit tests', status: 'running', ts: 2_000 },
      ]),
      's-running-new': createInitialAcpRuntimeState('running', null, [
        { id: 'a2', kind: 'assistant', text: 'Inspecting workspace files…', ts: 7_500 },
      ]),
      's-unread-done': {
        ...createInitialAcpRuntimeState('done', null, [
          { id: 'a3', kind: 'assistant', text: 'PR #352 plan ready for review.', ts: 5_000 },
        ]),
        hasUnreadReply: true,
      },
      's-error': createInitialAcpRuntimeState('error', 'ACP agent closed stdout unexpectedly', [
        {
          id: 'e1',
          kind: 'error',
          summary: 'AI 助手连接已中断',
          hint: '请重试',
          detail: 'raw closed stdout',
          ts: 4_000,
        },
      ]),
      's-waiting': createInitialAcpRuntimeState('waiting', null, [
        { id: 'a4', kind: 'assistant', text: 'Need confirmation on target branch.', ts: 3_000 },
      ]),
      's-perm': createInitialAcpRuntimeState('waiting', null, [
        {
          id: 'p1',
          kind: 'permission',
          requestId: 'req-1',
          title: 'Allow running git push',
          options: [{ optionId: 'allow_once', name: 'Allow', kind: 'allow_once' }],
          ts: 6_000,
        },
        {
          id: 'p2',
          kind: 'permission',
          requestId: 'req-2',
          title: 'Allow creating PR',
          options: [{ optionId: 'allow_once', name: 'Allow', kind: 'allow_once' }],
          ts: 6_100,
        },
      ]),
    };

    expect(isHudTrackableAcpSession(sessions[0])).toBe(false);
    expect(isHudTrackableAcpSession(sessions[1])).toBe(false);
    expect(isHudTrackableAcpSession(sessions[2])).toBe(false);
    expect(isHudTrackableAcpSession(sessions[3])).toBe(false);

    const allSummary = buildHudAcpStatusSummary({
      sessions,
      runtimeById,
      canvases,
      activeCanvasId: 'default',
      scope: 'all',
      locale: 'zh-CN',
    });

    expect(allSummary.allCounts).toEqual({
      needsAttentionCount: 2,
      errorCount: 1,
      runningCount: 2,
      unreadDoneCount: 1,
      idleCount: 2,
      totalCount: 8,
      hasActiveOrPending: true,
    });
    expect(allSummary.currentCounts).toEqual({
      needsAttentionCount: 0,
      errorCount: 0,
      runningCount: 1,
      unreadDoneCount: 0,
      idleCount: 1,
      totalCount: 2,
      hasActiveOrPending: true,
    });

    // Strict urgency ordering: attention (newest first) -> error -> unread_done -> running (newest first) -> idle (newest first)
    expect(allSummary.items.map((item) => item.sessionId)).toEqual([
      's-perm',
      's-waiting',
      's-error',
      's-unread-done',
      's-running-new',
      's-running-old',
      's-idle-new',
      's-idle-old',
    ]);
    expect(allSummary.items[0].pendingPermissionCount).toBe(2);
    expect(allSummary.items[0].canvasName).toBe('需求');
    expect(allSummary.items[2].summary).toBe('AI 助手连接已中断');
    expect(allSummary.urgentOrRunningItems).toHaveLength(6);
    expect(allSummary.idleItems).toHaveLength(2);

    // Scope switching to 'current' preserves allCounts for tabs while filtering items to activeCanvasId
    const currentSummary = buildHudAcpStatusSummary({
      sessions,
      runtimeById,
      canvases,
      activeCanvasId: 'default',
      scope: 'current',
      locale: 'zh-CN',
    });
    expect(currentSummary.allCounts.totalCount).toBe(8);
    expect(currentSummary.currentCounts.totalCount).toBe(2);
    expect(currentSummary.items.map((item) => item.sessionId)).toEqual([
      's-running-new',
      's-idle-old',
    ]);
  });

  it('keeps capsule restrained in idle state, avoids infinite animations, and obeys UI Copy Guidelines in zh-CN and en-US', () => {
    const canvases = [
      makeCanvas('default', '默认画布', 0),
      makeCanvas('gh', 'GitHub 研发流', 1),
    ];
    const idleSessions = [
      makeSession({ sessionId: 's-1', canvasId: 'default', title: 'Alpha', status: 'idle' }),
      makeSession({ sessionId: 's-2', canvasId: 'gh', title: 'Beta', status: 'done' }),
    ];

    const idleHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { localePreference: 'zh-CN', resolvedLocale: 'zh-CN', onChangeLocalePreference: vi.fn() },
        React.createElement(HudAcpStatusMenu, {
          sessions: idleSessions,
          canvases,
          activeCanvasId: 'default',
          resolvedLocale: 'zh-CN',
          runtimeById: {
            's-1': createInitialAcpRuntimeState('idle'),
            's-2': createInitialAcpRuntimeState('done'),
          },
          developerMode: false,
        }),
      ),
    );
    expect(idleHtml).toContain('data-state="idle"');
    expect(idleHtml).toContain('data-has-active="false"');
    expect(idleHtml).toContain('data-testid="hud-acp-idle-count"');

    const activeSessions = [
      makeSession({
        sessionId: 's-wait',
        canvasId: 'gh',
        title: 'Deploy Check',
        engine: 'codex',
        status: 'waiting',
      }),
      makeSession({
        sessionId: 's-err',
        canvasId: 'default',
        title: 'Build Fix',
        engine: 'claude',
        status: 'error',
        lastError: 'failed to spawn acp-agent: ENOENT',
      }),
    ];
    const activeRuntime: Record<string, AcpSessionRuntimeState> = {
      's-wait': createInitialAcpRuntimeState('waiting', null, [
        {
          id: 'perm-1',
          kind: 'permission',
          requestId: 'r1',
          title: 'Run release script',
          options: [],
          ts: 5000,
        },
      ]),
      's-err': createInitialAcpRuntimeState('error', 'failed to spawn acp-agent: ENOENT'),
    };

    for (const locale of ['zh-CN', 'en-US'] as const) {
      const defaultHtml = renderToStaticMarkup(
        React.createElement(
          I18nProvider,
          { localePreference: locale, resolvedLocale: locale, onChangeLocalePreference: vi.fn() },
          React.createElement(HudAcpStatusMenu, {
            sessions: activeSessions,
            canvases,
            activeCanvasId: 'default',
            resolvedLocale: locale,
            runtimeById: activeRuntime,
            developerMode: false,
            defaultOpen: true,
          }),
        ),
      );
      const visibleText = defaultHtml.replace(/<[^>]+>/g, ' ');
      for (const jargon of BANNED_DEFAULT_UI_JARGON) {
        expect(visibleText, `Default ${locale} HUD must not expose "${jargon}"`).not.toContain(
          jargon,
        );
      }
      // Raw error details should not leak into visible summary
      expect(visibleText).not.toContain('ENOENT');
      expect(defaultHtml).not.toContain('hud-acp-row-dev-id');
      expect(defaultHtml).toContain('data-testid="hud-acp-status-popover"');
      expect(defaultHtml).toContain('data-testid="hud-acp-row-s-wait"');
      expect(defaultHtml).toContain('GitHub 研发流');

      const devHtml = renderToStaticMarkup(
        React.createElement(
          I18nProvider,
          { localePreference: locale, resolvedLocale: locale, onChangeLocalePreference: vi.fn() },
          React.createElement(HudAcpStatusMenu, {
            sessions: activeSessions,
            canvases,
            activeCanvasId: 'default',
            resolvedLocale: locale,
            runtimeById: activeRuntime,
            developerMode: true,
            defaultOpen: true,
          }),
        ),
      );
      expect(devHtml).toContain('hud-acp-row-dev-id');
      expect(devHtml).toContain('s-wait');
    }
  });

  it('places HudAcpStatusMenu immediately left of Cmd+K in AppHudHeader and ignores streaming text deltas in AcpRuntimeStore statusVersion', () => {
    const hudHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { localePreference: 'zh-CN', resolvedLocale: 'zh-CN', onChangeLocalePreference: vi.fn() },
        React.createElement(AppHudHeader, {
          desktop: {
            activeEdge: null,
            resolvedLocale: 'zh-CN',
            desktopSettings: { framelessGlass: false, closeToTray: true },
            handleUpdateDesktopSettings: vi.fn(),
          } as unknown as React.ComponentProps<typeof AppHudHeader>['desktop'],
          edgeSummon: {
            handleSummonEdge: vi.fn(),
          } as unknown as React.ComponentProps<typeof AppHudHeader>['edgeSummon'],
          hitl: {
            hitlTrayOpen: false,
            toggleHitlTray: vi.fn(),
            setHitlTrayOpen: vi.fn(),
            hitlSnapshot: {
              pendingAsks: [],
              ephemeralCards: [],
              pendingAskCount: 0,
              totalCount: 0,
              hasAttention: false,
            },
          } as unknown as React.ComponentProps<typeof AppHudHeader>['hitl'],
          agent: {
            acpOpen: false,
            toggleAcpDrawer: vi.fn(),
          } as unknown as React.ComponentProps<typeof AppHudHeader>['agent'],
          notifications: {
            notificationCenterOpen: false,
            unreadNotificationCount: 0,
            notificationSettings: { notificationsMuted: false, autoRoutingPaused: false },
            toggleNotificationCenter: vi.fn(),
            handleToggleAutoRoutingPaused: vi.fn(),
          } as unknown as React.ComponentProps<typeof AppHudHeader>['notifications'],
        }),
      ),
    );

    const capsuleIdx = hudHtml.indexOf('data-testid="hud-acp-status-trigger"');
    const searchIdx = hudHtml.indexOf('data-testid="hud-command-palette-trigger"');
    expect(capsuleIdx).toBeGreaterThan(-1);
    expect(searchIdx).toBeGreaterThan(capsuleIdx);
    expect(hudHtml).toContain('data-tauri-drag-region="false"');

    // Verify AcpRuntimeStore statusVersion ignores streaming text/thought/tool deltas
    const store = createAcpRuntimeStore({
      's-stream': createInitialAcpRuntimeState('running'),
    });
    const statusListener = vi.fn();
    const unsub = store.subscribeStatus(statusListener);

    let rt = store.get('s-stream')!;
    for (let i = 0; i < 20; i += 1) {
      rt = reduceAcpEvent(rt, { sessionId: 's-stream', kind: 'thoughtChunk', text: `step ${i}` });
      store.set('s-stream', rt);
      rt = reduceAcpEvent(rt, { sessionId: 's-stream', kind: 'textChunk', text: `token ${i} ` });
      store.set('s-stream', rt);
    }
    expect(statusListener).not.toHaveBeenCalled();

    // Status transition to waiting or done unread triggers statusListener once
    rt = reduceAcpEvent(rt, { sessionId: 's-stream', kind: 'turnFinished', stopReason: 'end_turn' });
    store.set('s-stream', rt);
    expect(statusListener).toHaveBeenCalledTimes(1);
    unsub();

    expect(resolveHudAcpClickOpenFocus({})).toBe(false);
    expect(resolveHudAcpClickOpenFocus({ shiftKey: true })).toBe(true);
    expect(resolveHudAcpClickOpenFocus({ metaKey: true })).toBe(true);
    expect(resolveHudAcpClickOpenFocus({ ctrlKey: true })).toBe(true);
  });
});
