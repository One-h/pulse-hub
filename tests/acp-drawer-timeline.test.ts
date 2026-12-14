import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ACP_DRAWER_SESSION_ID, type AcpSessionCardRecord } from '@contracts';
import { AcpDrawer } from '@features/agent';
import { AcpTimelineBlock } from '@features/agent/timeline/components/AcpTimelineBlock';
import { groupTimelineItems } from '@features/agent/timeline/model/acp-timeline/grouping';
import {
  createInitialAcpRuntimeState,
  hydrateRuntimeFromSnapshot,
} from '@features/agent/timeline/model/acp-timeline/hydration';
import { reduceAcpEvent } from '@features/agent/timeline/model/acp-timeline/reducer';
import { stabilizeDisplayBlocks } from '@features/agent/timeline/model/acpTimelineWindow';
import { I18nProvider, getDictionary } from '@shared/i18n';

const CJK_RE = /[\u4e00-\u9fff]/;

function makeDrawerSession(overrides: Partial<AcpSessionCardRecord> = {}): AcpSessionCardRecord {
  return {
    sessionId: ACP_DRAWER_SESSION_ID,
    canvasId: 'default',
    title: 'Claude Code · pulse-hub',
    engine: 'claude',
    command: null,
    args: [],
    cwd: '/tmp/pulse-hub',
    remoteSessionId: 'remote-drawer-1',
    model: 'claude-sonnet-4',
    systemPrompt: null,
    parentSessionId: null,
    archived: false,
    x: 0,
    y: 0,
    w: 360,
    h: 280,
    visible: false,
    zIndex: 0,
    pinned: false,
    status: 'idle',
    lastError: null,
    modelId: 'claude-sonnet-4',
    availableModels: [
      { modelId: 'claude-sonnet-4', name: 'Claude Sonnet 4', description: null },
      { modelId: 'claude-opus-4', name: 'Claude Opus 4', description: null },
    ],
    modelSwitchSupported: true,
    permissionMode: 'ask',
    timeline: [],
    archivedAt: null,
    createdAt: 100,
    updatedAt: 100,
    ...overrides,
  };
}

describe('L1: Unified AcpDrawer Timeline, Controls, Snapshot Hydration & 0 FPS Safety (Issue #128)', () => {
  it('groups 20+ consecutive toolCall events and thought chunks for acp-drawer via shared acpSessionTimeline', () => {
    let state = createInitialAcpRuntimeState('running');
    state = reduceAcpEvent(state, {
      sessionId: ACP_DRAWER_SESSION_ID,
      kind: 'userPrompt',
      text: 'Audit repository health',
      ts: 100,
    });
    state = reduceAcpEvent(state, {
      sessionId: ACP_DRAWER_SESSION_ID,
      kind: 'thoughtChunk',
      text: 'Scanning files\nChecking configs',
      ts: 101,
    });

    for (let i = 1; i <= 22; i += 1) {
      state = reduceAcpEvent(state, {
        sessionId: ACP_DRAWER_SESSION_ID,
        kind: 'toolCall',
        toolCallId: `tool-${i}`,
        title: `Inspect file_${i}.ts`,
        status: 'in_progress',
        toolKind: 'read',
        ts: 200 + i * 2,
      });
      state = reduceAcpEvent(state, {
        sessionId: ACP_DRAWER_SESSION_ID,
        kind: 'toolCall',
        toolCallId: `tool-${i}`,
        title: `Inspect file_${i}.ts`,
        status: 'completed',
        toolKind: 'read',
        ts: 201 + i * 2,
      });
    }

    state = reduceAcpEvent(state, {
      sessionId: ACP_DRAWER_SESSION_ID,
      kind: 'textChunk',
      text: 'All 22 checks passed with zero regressions.',
      ts: 300,
    });
    state = reduceAcpEvent(state, {
      sessionId: ACP_DRAWER_SESSION_ID,
      kind: 'turnFinished',
      stopReason: 'end_turn',
      ts: 301,
    });

    const zhBlocks = groupTimelineItems(state.items, 'zh-CN');
    expect(zhBlocks.map((b) => b.kind)).toEqual([
      'user',
      'process_group',
      'assistant',
    ]);
    const zhProcess = zhBlocks[1];
    if (zhProcess.kind !== 'process_group') throw new Error('expected process_group');
    expect(zhProcess.thoughtCount).toBe(1);
    expect(zhProcess.toolCount).toBe(22);
    expect(zhProcess.summaryText).toContain('22');

    const enBlocks = groupTimelineItems(state.items, 'en-US');
    const enProcess = enBlocks[1];
    if (enProcess.kind !== 'process_group') throw new Error('expected process_group');
    expect(enProcess.thoughtCount).toBe(1);
    expect(enProcess.toolCount).toBe(22);
    expect(enProcess.summaryText).toContain('22 tools');
    expect(enProcess.summaryText).not.toMatch(CJK_RE);

    const enDict = getDictionary('en-US').acpSession;
    const collapsedHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'en-US' },
        React.createElement(
          'div',
          null,
          enBlocks.map((block) =>
            React.createElement(AcpTimelineBlock, {
              key: block.id,
              block,
              sessionId: ACP_DRAWER_SESSION_ID,
              mode: 'drawer',
              expanded: false,
              labels: enDict,
              locale: 'en-US',
              onToggleGroup: vi.fn(),
              onRespondPermission: vi.fn(),
            }),
          ),
        ),
      ),
    );
    expect(collapsedHtml).toContain('aria-expanded="false"');
    expect(collapsedHtml).not.toContain('acp-tool-step-row');
    expect(collapsedHtml).toContain('All 22 checks passed with zero regressions.');
    expect(collapsedHtml).not.toMatch(CJK_RE);

    const expandedHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'en-US' },
        React.createElement(AcpTimelineBlock, {
          block: enProcess,
          sessionId: ACP_DRAWER_SESSION_ID,
          mode: 'drawer',
          expanded: true,
          labels: enDict,
          locale: 'en-US',
          onToggleGroup: vi.fn(),
          onRespondPermission: vi.fn(),
        }),
      ),
    );
    expect(expandedHtml).toContain('aria-expanded="true"');
    expect((expandedHtml.match(/class="acp-tool-step-row"/g) ?? []).length).toBe(22);
  });

  it('hydrates drawer history snapshot, renders unified controls (model, permission, cwd, cancel, FIFO queue, new chat), and maintains reference stability', () => {
    const hydratedRuntime = hydrateRuntimeFromSnapshot({
      sessionId: ACP_DRAWER_SESSION_ID,
      status: 'running',
      lastError: null,
      queuedPrompts: [
        {
          id: 'q-1',
          text: 'Queued follow-up check',
          source: null,
        },
      ],
      items: [
        {
          kind: 'user',
          id: 'u-1',
          text: 'Initial audit prompt',
          ts: 100,
        },
        {
          kind: 'permission',
          id: 'perm-1',
          requestId: 'req-drawer-1',
          title: 'Write updated dashboard layout',
          toolKind: 'edit',
          rawInput: { file: 'layout.json' },
          options: [
            { optionId: 'allow_once', name: 'Allow Once', kind: 'allow_once' },
            { optionId: 'allow_session', name: 'Auto-Allow Session', kind: 'allow_session' },
            { optionId: 'reject', name: 'Reject', kind: 'reject' },
          ],
          resolution: null,
          ts: 120,
        },
      ],
      lastSeq: 8,
    });

    const blocks1 = stabilizeDisplayBlocks([], groupTimelineItems(hydratedRuntime.items, 'en-US'));
    expect(blocks1.map((b) => b.kind)).toEqual(['user', 'permission']);

    const streamed = reduceAcpEvent(hydratedRuntime, {
      sessionId: ACP_DRAWER_SESSION_ID,
      kind: 'textChunk',
      text: 'Applying change now…',
      ts: 130,
    });
    const blocks2 = stabilizeDisplayBlocks(blocks1, groupTimelineItems(streamed.items, 'en-US'));
    expect(blocks2[0]).toBe(blocks1[0]);
    expect(blocks2[1]).toBe(blocks1[1]);

    const drawerSession = makeDrawerSession({ status: 'running' });
    for (const locale of ['zh-CN', 'en-US'] as const) {
      const html = renderToStaticMarkup(
        React.createElement(
          I18nProvider,
          { locale },
          React.createElement(AcpDrawer, {
            open: true,
            runtime: null,
            agents: [
              { id: 'claude', label: 'Claude Code', command: 'claude', args: [], installed: true },
              { id: 'codex', label: 'Codex', command: 'codex', args: [], installed: true },
            ],
            agentPref: { selectedId: 'claude', customCommand: '', customArgs: '' },
            drawerSession,
            drawerRuntime: streamed,
            recentCwds: ['/tmp/pulse-hub'],
            targetWidget: {
              widgetId: 'w-radar',
              name: 'Pulse Radar',
              renderer: 'canvas-worker',
            },
            activeCanvasId: 'ops',
            activeCanvasName: 'Ops Canvas',
            acpSessions: [],
            onClearTarget: vi.fn(),
            onChangeAgentPref: vi.fn(),
            onSendPrompt: vi.fn(),
            onCancelTurn: vi.fn(),
            onRespondPermission: vi.fn(),
            onChangeModel: vi.fn(),
            onChangePermissionMode: vi.fn(),
            onUpdateConfig: vi.fn(),
            onPickDirectory: vi.fn(),
            onRemoveRecentCwd: vi.fn(),
            onRemoveQueuedPrompt: vi.fn(),
            onResetSession: vi.fn(),
            onOpenSettings: vi.fn(),
            onClose: vi.fn(),
          }),
        ),
      );
      expect(html).toContain('data-timeline-mode="drawer"');
      expect(html).toContain('data-testid="acp-drawer-messages"');
      expect(html).toContain('data-testid="acp-model-select"');
      expect(html).toContain('data-testid="acp-cwd-copy-btn"');
      expect(html).toContain('data-testid="acp-drawer-cwd-edit-btn"');
      expect(html).toContain('data-testid="acp-drawer-new-chat-btn"');
      expect(html).toContain('data-testid="drawer-acp-perm-segmented"');
      expect(html).toContain('class="acp-cancel-btn"');
      expect(html).toContain('class="acp-queue-list"');
      expect(html).toContain('Queued follow-up check');
      expect(html).toContain('Write updated dashboard layout');
      expect(html).toContain('class="acp-permission-raw"');
      expect(html).toContain('data-testid="acp-target-banner"');
      expect(html).toContain('Pulse Radar');
      if (locale === 'en-US') {
        expect(html).not.toMatch(CJK_RE);
      }
    }
  });

  it('removes standalone acpDrawerTimeline module and keeps CSS modular and 0 FPS idle safe without index keys', () => {
    expect(
      fs.existsSync(path.join(process.cwd(), 'src/canvas-runtime/acpDrawerTimeline.ts')),
    ).toBe(false);

    const drawerCss = fs.readFileSync(
      path.join(process.cwd(), 'src/features/agent/timeline/components/acp-drawer-timeline.css'),
      'utf8',
    );
    expect(drawerCss).not.toMatch(/\banimation\s*:/);

    const mainCss = fs.readFileSync(path.join(process.cwd(), 'src/app/styles.css'), 'utf8');
    expect(mainCss).not.toContain('acp-drawer-timeline');

    const drawerTsx = fs.readFileSync(
      path.join(process.cwd(), 'src/features/agent/drawer/components/AcpDrawer.tsx'),
      'utf8',
    );
    expect(drawerTsx).toContain('AcpTimelineView');
    expect(drawerTsx).not.toContain('acpDrawerTimeline');
    expect(drawerTsx).not.toMatch(/key=\{(?:idx|index|i)\}/);

    const emptyHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'en-US' },
        React.createElement(AcpDrawer, {
          open: true,
          runtime: null,
          agents: [],
          agentPref: { selectedId: 'claude', customCommand: '', customArgs: '' },
          targetWidget: null,
          activeCanvasId: 'default',
          activeCanvasName: 'Default',
          acpSessions: [],
          onClearTarget: vi.fn(),
          onChangeAgentPref: vi.fn(),
          onOpenSettings: vi.fn(),
          onClose: vi.fn(),
        }),
      ),
    );
    expect(emptyHtml).toContain('data-testid="acp-drawer-messages"');
    expect(emptyHtml).not.toMatch(CJK_RE);
  });
});
