import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createAcpRuntimeStore } from '@features/agent';
import { createInitialAcpRuntimeState } from '@features/agent/timeline/model/acp-timeline/hydration';
import {
  getAcpStatusMeta,
  sanitizeAcpTitleInput,
} from '@features/agent/timeline/model/acp-timeline/metadata';
import { appendUserPrompt } from '@features/agent/timeline/model/acp-timeline/queue';
import {
  markAcpSessionRead,
  reduceAcpEvent,
} from '@features/agent/timeline/model/acp-timeline/reducer';
import { collectMinimapCards } from '../src/features/canvas/engine/minimapGeometry';
import type { AcpSessionCardRecord } from '@contracts';
import { getDictionary } from '@shared/i18n';

function makeSession(
  id: string,
  status: AcpSessionCardRecord['status'],
  title = `Session ${id}`,
): AcpSessionCardRecord {
  return {
    sessionId: id,
    canvasId: 'default',
    title,
    engine: 'claude',
    cwd: '/tmp/workspace/pulse-hub',
    x: 60,
    y: 80,
    w: 360,
    h: 440,
    visible: true,
    zIndex: 1,
    pinned: false,
    status,
    archived: false,
    archivedAt: null,
    createdAt: 1000,
    updatedAt: 1000,
  };
}

describe('Issue #262: ACP multi-status visuals, unread lifecycle & inline title sync', () => {
  it('sanitizes ACP session titles into clean single-line text', () => {
    expect(sanitizeAcpTitleInput('   \n\t  ')).toBeNull();
    expect(sanitizeAcpTitleInput('  Fix\n\rACP\tstatus   badges  ')).toBe('Fix ACP status badges');
    expect(sanitizeAcpTitleInput('a'.repeat(250))?.length).toBe(200);
  });

  it('returns bilingual status metadata including unread done state', () => {
    expect(getAcpStatusMeta('running', false, 'zh-CN')).toMatchObject({
      label: '执行中',
      isRunning: true,
      isUnread: false,
    });
    expect(getAcpStatusMeta('waiting', true, 'zh-CN')).toMatchObject({
      label: '待审批',
      isAttention: true,
      isUnread: false,
    });
    expect(getAcpStatusMeta('done', false, 'zh-CN', true)).toMatchObject({
      label: '新回复',
      isUnread: true,
    });
    expect(getAcpStatusMeta('done', false, 'zh-CN', false)).toMatchObject({
      label: '已完成',
      isUnread: false,
    });
    expect(getAcpStatusMeta('error', false, 'zh-CN')).toMatchObject({
      label: '出错',
      isUnread: false,
    });

    expect(getAcpStatusMeta('done', false, 'en-US', true)).toMatchObject({
      label: 'New reply',
      isUnread: true,
    });
    expect(getAcpStatusMeta('done', false, 'en-US', false)).toMatchObject({
      label: 'Done',
      isUnread: false,
    });
    expect(getAcpStatusMeta('waiting', true, 'en-US')).toMatchObject({
      label: 'Confirm',
      isAttention: true,
    });
  });

  it('tracks unread reply transitions and clears cleanly on read or new user turn', () => {
    let state = createInitialAcpRuntimeState('idle');
    expect(state.hasUnreadReply).toBeFalsy();

    state = appendUserPrompt(state, 'Analyze build performance', 100);
    expect(state.status).toBe('running');
    expect(state.hasUnreadReply).toBe(false);

    state = reduceAcpEvent(state, {
      sessionId: 's1',
      kind: 'textChunk',
      text: 'Build completed in 1.2s.',
      ts: 110,
    });
    state = reduceAcpEvent(state, {
      sessionId: 's1',
      kind: 'turnFinished',
      stopReason: 'end_turn',
      ts: 120,
    });
    expect(state.status).toBe('done');
    expect(state.hasUnreadReply).toBe(true);

    // Follow-up backend statusChanged('done') must preserve unread flag
    state = reduceAcpEvent(state, {
      sessionId: 's1',
      kind: 'statusChanged',
      status: 'done',
      ts: 125,
    });
    expect(state.hasUnreadReply).toBe(true);

    // Marking read clears unread flag and becomes idempotent
    const readState = markAcpSessionRead(state);
    expect(readState.hasUnreadReply).toBe(false);
    expect(markAcpSessionRead(readState)).toBe(readState);

    // Waiting -> done via statusChanged also marks unread
    let waitState = createInitialAcpRuntimeState('waiting');
    waitState = reduceAcpEvent(waitState, {
      sessionId: 's2',
      kind: 'statusChanged',
      status: 'done',
      ts: 200,
    });
    expect(waitState.status).toBe('done');
    expect(waitState.hasUnreadReply).toBe(true);

    // Replying clears unread immediately
    const replied = appendUserPrompt(waitState, 'Thanks, next step', 210);
    expect(replied.status).toBe('running');
    expect(replied.hasUnreadReply).toBe(false);

    // Cancelled turn or error does NOT set unread
    let errState = createInitialAcpRuntimeState('running');
    errState = reduceAcpEvent(errState, {
      sessionId: 's3',
      kind: 'error',
      message: 'connection lost',
      ts: 300,
    });
    expect(errState.status).toBe('error');
    expect(errState.hasUnreadReply).toBe(false);
  });

  it('notifies AcpRuntimeStore status subscribers on unread transitions and aligns minimap tones', async () => {
    const store = createAcpRuntimeStore({
      'acp-running': createInitialAcpRuntimeState('running'),
      'acp-waiting': createInitialAcpRuntimeState('waiting'),
      'acp-done-unread': { ...createInitialAcpRuntimeState('done'), hasUnreadReply: true },
      'acp-done-read': createInitialAcpRuntimeState('done'),
      'acp-error': createInitialAcpRuntimeState('error'),
      'acp-idle': createInitialAcpRuntimeState('idle'),
    });

    let statusBumps = 0;
    const unsub = store.subscribeStatus(() => {
      statusBumps += 1;
    });

    const minimapSessions = [
      makeSession('acp-running', 'running'),
      makeSession('acp-waiting', 'waiting'),
      makeSession('acp-done-unread', 'done'),
      makeSession('acp-done-read', 'done'),
      makeSession('acp-error', 'error'),
      makeSession('acp-idle', 'idle'),
    ];
    const { registerWorkspaceCardKinds } = await import('../src/app/workspace/registerWorkspaceCardKinds');
    const { resolveCardDescriptors } = await import('../src/features/canvas');
    registerWorkspaceCardKinds();
    const beforeCards = collectMinimapCards({
      canvasId: 'default',
      cards: resolveCardDescriptors(minimapSessions, {
        canvasId: 'default',
        locale: 'en-US',
        runtimeById: store.getSnapshot(),
      }),
    });
    const toneById = Object.fromEntries(beforeCards.map((c) => [c.id, c.tone]));
    expect(toneById).toEqual({
      'acp-running': 'accent',
      'acp-waiting': 'warning',
      'acp-done-unread': 'success',
      'acp-done-read': 'neutral',
      'acp-error': 'danger',
      'acp-idle': 'neutral',
    });

    // Clearing unread bumps statusVersion and turns minimap card back to neutral
    const unreadState = store.get('acp-done-unread')!;
    store.set('acp-done-unread', markAcpSessionRead(unreadState));
    expect(statusBumps).toBe(1);

    const afterCards = collectMinimapCards({
      canvasId: 'default',
      cards: resolveCardDescriptors([makeSession('acp-done-unread', 'done')], {
        canvasId: 'default',
        locale: 'en-US',
        runtimeById: store.getSnapshot(),
      }),
    });
    expect(afterCards[0]?.tone).toBe('neutral');
    unsub();
  });

  it('enforces modular CSS, 0 FPS hidden/reduced-motion gating, and bilingual i18n parity', () => {
    const mainCss = fs.readFileSync(path.join(process.cwd(), 'src/app/styles.css'), 'utf8');
    expect(mainCss).not.toContain('acp-status-bar');
    expect(mainCss).not.toContain('acp-title-input');

    const cardCss = fs.readFileSync(
      path.join(process.cwd(), 'src/features/agent/session/components/acp-session-card.css'),
      'utf8',
    );
    expect(cardCss).toContain('.acp-status-bar.status-running');
    expect(cardCss).toContain('.acp-status-bar.status-running::after');
    expect(cardCss).toContain('.acp-session-card.acp-status-waiting::after');
    expect(cardCss).toContain('@keyframes acp-running-shimmer');
    expect(cardCss).toContain('@keyframes acp-waiting-ring-pulse');
    expect(cardCss).toContain('translate3d(');
    expect(cardCss).toContain("[data-window-hidden='true'] .acp-status-bar.status-running::after");
    expect(cardCss).toContain("[data-low-power='true'] .acp-status-bar.status-running::after");
    expect(cardCss).toContain('.paused .acp-status-bar.status-running::after');
    expect(cardCss).toContain(
      "[data-window-hidden='true'] .acp-session-card.acp-status-waiting::after",
    );
    expect(cardCss).toContain(
      "[data-low-power='true'] .acp-session-card.acp-status-waiting::after",
    );
    expect(cardCss).toContain('.acp-session-card.paused.acp-status-waiting::after');
    expect(cardCss).toContain('@media (prefers-reduced-motion: reduce)');
    expect(cardCss).toContain('.acp-session-card.acp-status-done.acp-status-done-unread');

    const zh = getDictionary('zh-CN').acpSession;
    const en = getDictionary('en-US').acpSession;
    expect(zh.statusLabels.doneUnread).toBe('新回复');
    expect(en.statusLabels.doneUnread).toBe('New reply');
    expect(zh.renameTitleBtn).toBeTruthy();
    expect(en.renameTitleBtn).toBeTruthy();
    expect(en.renameTitleBtn).not.toMatch(/[\u4e00-\u9fff]/);
    expect(en.renameTitleSaveHint).not.toMatch(/[\u4e00-\u9fff]/);
  });
});
