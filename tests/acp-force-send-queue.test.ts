import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  ACP_DRAWER_SESSION_ID,
  type AcpPromptAttachment,
  type AcpSessionCardRecord,
} from '@contracts';
import {
  AcpDrawer,
  AcpFocusModal,
  type AcpSessionRuntimeState,
} from '@features/agent';
import { AcpTimelineView } from '@features/agent/timeline/components/AcpTimelineView';
import { createInitialAcpRuntimeState } from '@features/agent/timeline/model/acp-timeline/hydration';
import {
  appendUserPrompt,
  enqueuePrompt,
  promoteQueuedPromptAt,
} from '@features/agent/timeline/model/acp-timeline/queue';
import { reduceAcpEvent } from '@features/agent/timeline/model/acp-timeline/reducer';
import type { AcpStreamEventPayload } from '@features/agent/timeline/model/acp-timeline/types';
import { runPreviewForceQueuedPrompt } from '@platform/preview/acpPreviewRuntime';
import { I18nProvider, getDictionary } from '@shared/i18n';

const SAMPLE_ATT_A: AcpPromptAttachment = {
  id: 'att-a',
  kind: 'file',
  name: 'spec.md',
  mimeType: 'text/markdown',
  sizeBytes: 128,
  path: '/tmp/spec.md',
};

const SAMPLE_ATT_B: AcpPromptAttachment = {
  id: 'att-b',
  kind: 'image',
  name: 'bug.png',
  mimeType: 'image/png',
  sizeBytes: 2048,
  path: '/tmp/bug.png',
};

function makeSessionRecord(overrides: Partial<AcpSessionCardRecord> = {}): AcpSessionCardRecord {
  return {
    sessionId: 'acp-force-1',
    canvasId: 'default',
    title: 'Claude · repo',
    engine: 'claude',
    command: null,
    args: [],
    cwd: '/tmp/repo',
    remoteSessionId: 'remote-1',
    model: 'claude-sonnet-4',
    systemPrompt: null,
    parentSessionId: null,
    archived: false,
    x: 60,
    y: 80,
    w: 380,
    h: 300,
    visible: true,
    zIndex: 1,
    pinned: false,
    status: 'running',
    lastError: null,
    modelId: 'claude-sonnet-4',
    availableModels: [],
    modelSwitchSupported: true,
    permissionMode: 'ask',
    timeline: [],
    archivedAt: null,
    createdAt: 100,
    updatedAt: 100,
    ...overrides,
  };
}

describe('L1: ACP Force-Send Queued Prompt (Issue #265)', () => {
  it('promotes non-head queued prompt to front while preserving remaining items, sources, and attachments', () => {
    let state = createInitialAcpRuntimeState('running');
    state = enqueuePrompt(
      state,
      'Queued #1 follow-up',
      { kind: 'acp_send', sessionId: 'parent-1', label: 'Coordinator' },
      [SAMPLE_ATT_A],
    );
    state = enqueuePrompt(state, 'Queued #2 urgent fix', null, [SAMPLE_ATT_B]);
    state = enqueuePrompt(state, 'Queued #3 cleanup');

    const promoted = promoteQueuedPromptAt(state, 1);
    expect(promoted.queuedPrompts).toEqual([
      'Queued #2 urgent fix',
      'Queued #1 follow-up',
      'Queued #3 cleanup',
    ]);
    expect(promoted.queuedPromptSources).toEqual([
      null,
      { kind: 'acp_send', sessionId: 'parent-1', label: 'Coordinator' },
      null,
    ]);
    expect(promoted.queuedPromptAttachments).toEqual([[SAMPLE_ATT_B], [SAMPLE_ATT_A], null]);

    // Index 0 or out-of-range returns exact same reference
    expect(promoteQueuedPromptAt(promoted, 0)).toBe(promoted);
    expect(promoteQueuedPromptAt(promoted, -1)).toBe(promoted);
    expect(promoteQueuedPromptAt(promoted, 99)).toBe(promoted);
  });

  it('runPreviewForceQueuedPrompt interrupts running turn, pops promoted #2 with attachments, and preserves remaining queue', async () => {
    const sid = 'acp-preview-force';
    let initial = appendUserPrompt(createInitialAcpRuntimeState('idle'), 'Initial slow job', 100);
    initial = enqueuePrompt(
      initial,
      'First queued item',
      { kind: 'acp_send', sessionId: 'parent-9', label: 'Lead' },
      [SAMPLE_ATT_A],
    );
    initial = enqueuePrompt(initial, 'Second urgent item', null, [SAMPLE_ATT_B]);
    initial = enqueuePrompt(initial, 'Third trailing item');

    const runtimeRef = { current: { [sid]: initial } as Record<string, AcpSessionRuntimeState> };
    const cancelledPreviewRef = { current: new Set<string>() };
    const suppressAutoQueueRef = { current: new Set<string>() };
    const clearPreviewTimers = vi.fn();
    const committed: AcpSessionRuntimeState[] = [];
    const dispatched: Array<{ text: string; attachments?: AcpPromptAttachment[] }> = [];
    const emittedEvents: AcpStreamEventPayload[] = [];

    const handleStreamEvent = (ev: AcpStreamEventPayload) => {
      emittedEvents.push(ev);
      const prev = runtimeRef.current[ev.sessionId] ?? createInitialAcpRuntimeState();
      const next = reduceAcpEvent(prev, ev);
      runtimeRef.current = { ...runtimeRef.current, [ev.sessionId]: next };
      committed.push(next);
    };

    const ok = await runPreviewForceQueuedPrompt({
      sessionId: sid,
      index: 1,
      runtimeRef,
      cancelledPreviewRef,
      suppressAutoQueueRef,
      clearPreviewTimers,
      commitRuntime: (_id, next) => committed.push(next),
      syncRunningState: vi.fn(),
      handleStreamEvent,
      dispatchNext: (text, attachments) => {
        dispatched.push({ text, attachments });
      },
      switchDelayMs: 0,
    });

    expect(ok).toBe(true);
    expect(clearPreviewTimers).toHaveBeenCalledWith(sid);
    expect(emittedEvents).toContainEqual({
      sessionId: sid,
      kind: 'turnFinished',
      stopReason: 'cancelled',
    });
    expect(dispatched).toHaveLength(1);
    expect(dispatched[0]).toEqual({
      text: 'Second urgent item',
      attachments: [SAMPLE_ATT_B],
    });

    const finalState = runtimeRef.current[sid];
    expect(finalState.status).toBe('running');
    expect(finalState.queuedPrompts).toEqual(['First queued item', 'Third trailing item']);
    expect(finalState.queuedPromptAttachments).toEqual([[SAMPLE_ATT_A], null]);
    expect(finalState.queuedPromptSources).toEqual([
      { kind: 'acp_send', sessionId: 'parent-9', label: 'Lead' },
      null,
    ]);
    const userItems = finalState.items.filter((i) => i.kind === 'user');
    expect(userItems.map((i) => i.text)).toEqual(['Initial slow job', 'Second urgent item']);
    expect(userItems[1].attachments).toEqual([SAMPLE_ATT_B]);
  });

  it('runPreviewForceQueuedPrompt aborts auto-continue if manual cancel intervenes during switch', async () => {
    const sid = 'acp-preview-cancel-override';
    let initial = appendUserPrompt(createInitialAcpRuntimeState('idle'), 'Initial slow job', 100);
    initial = enqueuePrompt(initial, 'First queued');
    initial = enqueuePrompt(initial, 'Second urgent');

    const runtimeRef = { current: { [sid]: initial } as Record<string, AcpSessionRuntimeState> };
    const cancelledPreviewRef = { current: new Set<string>() };
    const suppressAutoQueueRef = { current: new Set<string>() };
    const dispatchNext = vi.fn();

    const promise = runPreviewForceQueuedPrompt({
      sessionId: sid,
      index: 1,
      runtimeRef,
      cancelledPreviewRef,
      suppressAutoQueueRef,
      clearPreviewTimers: vi.fn(),
      commitRuntime: vi.fn(),
      syncRunningState: vi.fn(),
      handleStreamEvent: vi.fn(),
      dispatchNext,
      switchDelayMs: 15,
    });

    // Simulate user clicking regular Cancel during the switch window
    suppressAutoQueueRef.current.add(sid);
    const ok = await promise;
    expect(ok).toBe(false);
    expect(dispatchNext).not.toHaveBeenCalled();
    // Promoted item remains safely preserved in queue without loss
    expect(runtimeRef.current[sid].queuedPrompts).toEqual(['Second urgent', 'First queued']);
  });

  it('renders force-send button left of remove when running, and regular play button when idle across card, focus, and drawer views', () => {
    let runningRuntime = appendUserPrompt(createInitialAcpRuntimeState('idle'), 'Running task', 100);
    runningRuntime = enqueuePrompt(runningRuntime, 'Queued A');
    runningRuntime = enqueuePrompt(runningRuntime, 'Queued B');

    let idleRuntime = enqueuePrompt(createInitialAcpRuntimeState('idle'), 'Paused item');
    idleRuntime = { ...idleRuntime, status: 'idle' };

    const onRunQueued = vi.fn();

    // 1. Card mode running -> shows acp-queue-force-run before acp-queue-remove, hides acp-queue-run
    const cardRunningHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'zh-CN' },
        React.createElement(AcpTimelineView, {
          sessionId: 'acp-card-1',
          engine: 'claude',
          cwd: '/tmp/repo',
          runtime: runningRuntime,
          mode: 'card',
          onSendPrompt: vi.fn(),
          onCancelTurn: vi.fn(),
          onRespondPermission: vi.fn(),
          onRunQueuedPrompt: onRunQueued,
          onRemoveQueuedPrompt: vi.fn(),
        }),
      ),
    );
    expect(cardRunningHtml).toContain('data-testid="acp-queue-force-run"');
    expect(cardRunningHtml).toContain(getDictionary('zh-CN').acpSession.forceRunQueuedBtn);
    expect(cardRunningHtml).toContain(getDictionary('zh-CN').acpSession.forceRunQueuedTitle);
    expect(cardRunningHtml).not.toContain('class="acp-queue-run"');
    expect(cardRunningHtml.indexOf('data-testid="acp-queue-force-run"')).toBeLessThan(
      cardRunningHtml.indexOf('class="acp-queue-remove"'),
    );

    // 2. Card mode idle -> shows ▶ acp-queue-run, hides acp-queue-force-run
    const cardIdleHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'en-US' },
        React.createElement(AcpTimelineView, {
          sessionId: 'acp-card-1',
          engine: 'claude',
          cwd: '/tmp/repo',
          runtime: idleRuntime,
          mode: 'card',
          onSendPrompt: vi.fn(),
          onCancelTurn: vi.fn(),
          onRespondPermission: vi.fn(),
          onRunQueuedPrompt: onRunQueued,
          onRemoveQueuedPrompt: vi.fn(),
        }),
      ),
    );
    expect(cardIdleHtml).toContain('class="acp-queue-run"');
    expect(cardIdleHtml).not.toContain('data-testid="acp-queue-force-run"');

    // 3. Focus Modal running -> shows en-US Send Now force button
    const focusHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'en-US' },
        React.createElement(AcpFocusModal, {
          session: makeSessionRecord(),
          runtime: runningRuntime,
          onClose: vi.fn(),
          onSendPrompt: vi.fn(),
          onCancelTurn: vi.fn(),
          onRespondPermission: vi.fn(),
          onRunQueuedPrompt: onRunQueued,
          onRemoveQueuedPrompt: vi.fn(),
        }),
      ),
    );
    expect(focusHtml).toContain('data-testid="acp-queue-force-run"');
    expect(focusHtml).toContain(getDictionary('en-US').acpSession.forceRunQueuedBtn);
    expect(focusHtml).toContain(getDictionary('en-US').acpSession.forceRunQueuedTitle);

    // 4. Right Drawer running -> shows force button
    const drawerHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'zh-CN' },
        React.createElement(AcpDrawer, {
          open: true,
          runtime: null,
          agents: [],
          agentPref: { selectedId: 'claude', customCommand: '', customArgs: '' },
          drawerSession: makeSessionRecord({ sessionId: ACP_DRAWER_SESSION_ID }),
          drawerRuntime: runningRuntime,
          targetWidget: null,
          onClearTarget: vi.fn(),
          onChangeAgentPref: vi.fn(),
          onSendPrompt: vi.fn(),
          onCancelTurn: vi.fn(),
          onRespondPermission: vi.fn(),
          onRunQueuedPrompt: onRunQueued,
          onRemoveQueuedPrompt: vi.fn(),
          onOpenSettings: vi.fn(),
          onClose: vi.fn(),
        }),
      ),
    );
    expect(drawerHtml).toContain('data-testid="acp-queue-force-run"');
    expect(drawerHtml).toContain(getDictionary('zh-CN').acpSession.forceRunQueuedBtn);
  });

  it('settles in-progress tool steps to cancelled when a running turn is interrupted by turnFinished(cancelled)', () => {
    let state = appendUserPrompt(createInitialAcpRuntimeState('idle'), 'Long scan', 100);
    state = reduceAcpEvent(state, {
      sessionId: 'acp-force-1',
      kind: 'toolCall',
      toolCallId: 'tc-1',
      title: 'Scan repo',
      status: 'in_progress',
      toolKind: 'execute',
      ts: 110,
    });
    state = reduceAcpEvent(state, {
      sessionId: 'acp-force-1',
      kind: 'turnFinished',
      stopReason: 'cancelled',
      ts: 120,
    });
    expect(state.status).toBe('idle');
    const tool = state.items.find((i) => i.kind === 'tool');
    expect(tool && tool.kind === 'tool' ? tool.status : null).toBe('cancelled');
  });

  it('keeps zh-CN and en-US force-send labels concise and free of internal jargon', () => {
    const zh = getDictionary('zh-CN').acpSession;
    const en = getDictionary('en-US').acpSession;
    expect(zh.forceRunQueuedBtn.length).toBeLessThanOrEqual(6);
    expect(zh.forceRunQueuedBusyBtn.length).toBeLessThanOrEqual(6);
    expect(en.forceRunQueuedBtn.split(/\s+/).length).toBeLessThanOrEqual(3);
    for (const text of [
      zh.forceRunQueuedBtn,
      zh.forceRunQueuedBusyBtn,
      zh.forceRunQueuedTitle,
      en.forceRunQueuedBtn,
      en.forceRunQueuedBusyBtn,
      en.forceRunQueuedTitle,
    ]) {
      expect(text).not.toMatch(/ACP|MCP|JSON-RPC|Rust|Worker|FPS/i);
    }
  });
});
