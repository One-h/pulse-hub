import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { AppHudHeader } from '../src/components/AppHudHeader';
import { HitlTray } from '../src/components/HitlTray';
import {
  applyPreviewAskSubmission,
  applyPreviewClearAllPresents,
  applyPreviewClearCompletedPresents,
  applyPreviewDismissPresent,
  buildAskSubmissionPayload,
  computeHitlHasAttention,
  detectNewAttentionCard,
  EMPTY_HITL_SNAPSHOT,
  isHitlStaleError,
  isPresentCardDismissible,
} from '../src/components/hitlHelpers';
import type { HitlInboxSnapshot, HitlPresentCard } from '../src/generated/protocol';
import { getDictionary, I18nProvider } from '../src/i18n';
import { buildSampleHitlSnapshot } from './helpers/hitlSampleSnapshot';

function makePresentCard(overrides: Partial<HitlPresentCard> & { cardId: string }): HitlPresentCard {
  return {
    title: overrides.cardId,
    sourceAgent: 'codex',
    status: 'success',
    urgency: 'normal',
    dismissible: true,
    body: { blocks: [] },
    createdAt: 1_000,
    updatedAt: 2_000,
    ...overrides,
  };
}

function renderHudWithHitl(snapshot: HitlInboxSnapshot, locale: 'zh-CN' | 'en-US' = 'zh-CN'): string {
  return renderToStaticMarkup(
    React.createElement(
      I18nProvider,
      { locale },
      React.createElement(AppHudHeader, {
        desktop: {
          activeEdge: null,
          resolvedLocale: locale,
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
          hitlSnapshot: snapshot,
        } as unknown as React.ComponentProps<typeof AppHudHeader>['hitl'],
        agent: {
          acpOpen: false,
          toggleAcpDrawer: vi.fn(),
        } as unknown as React.ComponentProps<typeof AppHudHeader>['agent'],
        notifications: {
          notificationCenterOpen: false,
          unreadNotificationCount: 0,
          notificationSettings: {
            notificationsMuted: false,
            autoRoutingPaused: false,
          },
          toggleNotificationCenter: vi.fn(),
          handleToggleAutoRoutingPaused: vi.fn(),
        } as unknown as React.ComponentProps<typeof AppHudHeader>['notifications'],
        toast: null,
        detailsExpanded: false,
        onToggleDetails: vi.fn(),
        onDismissToast: vi.fn(),
        onOpenSettings: vi.fn(),
        onShowToast: vi.fn(),
      }),
    ),
  );
}

describe('Issue #161: HITL top-bar badge, attention semantics, and batch clear helpers', () => {
  it('shows hud-hitl-count only when pendingAskCount > 0 and hides it when only ephemeral cards remain', () => {
    const sample = buildSampleHitlSnapshot();
    const withPendingHtml = renderHudWithHitl(sample);
    expect(withPendingHtml).toContain('data-testid="hud-hitl-count"');
    expect(withPendingHtml).toContain('>2<');
    expect(withPendingHtml).toContain('is-attention');

    const completedAttention = makePresentCard({
      cardId: 'done-attn',
      status: 'success',
      urgency: 'attention',
      dismissible: false,
    });
    const ephemeralOnlySnapshot: HitlInboxSnapshot = {
      pendingAsks: [],
      ephemeralCards: [completedAttention],
      pendingAskCount: 0,
      totalCount: 1,
      hasAttention: computeHitlHasAttention([], [completedAttention]),
    };

    expect(ephemeralOnlySnapshot.hasAttention).toBe(false);
    const ephemeralOnlyHtml = renderHudWithHitl(ephemeralOnlySnapshot);
    expect(ephemeralOnlyHtml).not.toContain('data-testid="hud-hitl-count"');
    expect(ephemeralOnlyHtml).not.toContain('hitl-hud-pulse-dot');
    expect(ephemeralOnlyHtml).not.toContain('is-attention');
  });

  it('tightens attention detection and allows dismissing any non-running card', () => {
    const runningAttn = makePresentCard({
      cardId: 'run-1',
      status: 'running',
      urgency: 'attention',
      dismissible: false,
    });
    const doneAttn = makePresentCard({
      cardId: 'done-1',
      status: 'success',
      urgency: 'attention',
      dismissible: false,
    });

    expect(computeHitlHasAttention([], [runningAttn])).toBe(true);
    expect(computeHitlHasAttention([], [doneAttn])).toBe(false);
    expect(isPresentCardDismissible(runningAttn)).toBe(false);
    expect(isPresentCardDismissible(doneAttn)).toBe(true);

    const nextDoneOnly: HitlInboxSnapshot = {
      pendingAsks: [],
      ephemeralCards: [doneAttn],
      pendingAskCount: 0,
      totalCount: 1,
      hasAttention: false,
    };
    expect(detectNewAttentionCard(EMPTY_HITL_SNAPSHOT, nextDoneOnly)).toBe(false);

    const afterDismissDone = applyPreviewDismissPresent(nextDoneOnly, 'done-1');
    expect(afterDismissDone.ephemeralCards).toHaveLength(0);

    expect(isHitlStaleError(new Error("HITL request 'ask-1' not found or already resolved"))).toBe(
      true,
    );
    expect(isHitlStaleError('validation error: field required')).toBe(false);
  });

  it('clears completed vs all present cards cleanly while preserving pending asks', () => {
    const sample = buildSampleHitlSnapshot();
    const lockedRunning = makePresentCard({
      cardId: 'run-locked',
      status: 'running',
      urgency: 'attention',
      dismissible: false,
    });
    const finishedOk = makePresentCard({
      cardId: 'done-ok',
      status: 'success',
      urgency: 'attention',
      dismissible: false,
    });
    const finishedErr = makePresentCard({
      cardId: 'done-err',
      status: 'error',
      urgency: 'normal',
      dismissible: true,
    });

    const mixed: HitlInboxSnapshot = {
      pendingAsks: [sample.pendingAsks[1]],
      ephemeralCards: [lockedRunning, finishedOk, finishedErr],
      pendingAskCount: 1,
      totalCount: 4,
      hasAttention: true,
    };

    const clearedCompleted = applyPreviewClearCompletedPresents(mixed);
    expect(clearedCompleted.clearedCount).toBe(2);
    expect(clearedCompleted.snapshot.pendingAskCount).toBe(1);
    expect(clearedCompleted.snapshot.ephemeralCards.map((c) => c.cardId)).toEqual(['run-locked']);
    expect(clearedCompleted.snapshot.hasAttention).toBe(true);

    const clearedAll = applyPreviewClearAllPresents(clearedCompleted.snapshot);
    expect(clearedAll.clearedCount).toBe(1);
    expect(clearedAll.snapshot.pendingAskCount).toBe(1);
    expect(clearedAll.snapshot.ephemeralCards).toHaveLength(0);
    expect(clearedAll.snapshot.hasAttention).toBe(false);

    const afterAskDone = applyPreviewAskSubmission(
      clearedAll.snapshot,
      buildAskSubmissionPayload(sample.pendingAsks[1].requestId, 'answered', {
        values: { env: 'prod' },
      }),
    );
    expect(afterAskDone.pendingAskCount).toBe(0);
    expect(afterAskDone.totalCount).toBe(0);
  });

  it('renders localized Clear Done / Clear All buttons in HitlTray and unlocks finished cards', () => {
    const lockedFinished = makePresentCard({
      cardId: 'finished-locked',
      title: 'Finished Job',
      status: 'warning',
      urgency: 'attention',
      dismissible: false,
    });
    const snap: HitlInboxSnapshot = {
      pendingAsks: [],
      ephemeralCards: [lockedFinished],
      pendingAskCount: 0,
      totalCount: 1,
      hasAttention: false,
    };

    const zhHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'zh-CN' },
        React.createElement(HitlTray, {
          open: true,
          snapshot: snap,
          busyId: null,
          onSubmitAsk: () => {},
          onDismissPresent: () => {},
          onClearCompleted: () => {},
          onClearAll: () => {},
          onClose: () => {},
        }),
      ),
    );
    expect(zhHtml).toContain('data-testid="hitl-clear-completed-btn"');
    expect(zhHtml).toContain('清理已完成');
    expect(zhHtml).toContain('data-testid="hitl-clear-all-btn"');
    expect(zhHtml).toContain('一键清空');
    expect(zhHtml).toContain('hitl-dismiss-btn');
    expect(zhHtml).not.toContain('hitl-locked-tag');

    const enHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'en-US' },
        React.createElement(HitlTray, {
          open: true,
          snapshot: snap,
          busyId: null,
          onSubmitAsk: () => {},
          onDismissPresent: () => {},
          onClearCompleted: () => {},
          onClearAll: () => {},
          onClose: () => {},
        }),
      ),
    );
    expect(enHtml).toContain('Clear Done');
    expect(enHtml).toContain('Clear All');
    expect(enHtml).not.toMatch(/[\u4e00-\u9fff]/);

    // Check bilingual toast templates for zero jargon and accurate counts
    const zhToasts = getDictionary('zh-CN').toasts;
    const enToasts = getDictionary('en-US').toasts;
    expect(zhToasts.hitlClearedCompleted(2)).toBe('已清理 2 张已完成卡片');
    expect(zhToasts.hitlClearedAll(3, 1)).toBe('已清空 3 张临时卡片（保留 1 项待确认）');
    expect(zhToasts.hitlClearedAll(3, 0)).toBe('已清空 3 张临时卡片');
    expect(enToasts.hitlClearedCompleted(1)).toBe('Cleared 1 completed card');
    expect(enToasts.hitlClearedAll(2, 1)).toBe('Cleared 2 temporary cards (1 pending request kept)');
    expect(enToasts.hitlClearedAll(2, 0)).toBe('Cleared 2 temporary cards');
  });
});
