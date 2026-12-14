import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { AcpSessionRuntimeState } from '@features/agent';
import { AcpTimelineView } from '@features/agent/timeline/components/AcpTimelineView';
import { createInitialAcpRuntimeState } from '@features/agent/timeline/model/acp-timeline/hydration';
import { appendUserPrompt } from '@features/agent/timeline/model/acp-timeline/queue';
import { reduceAcpEvent } from '@features/agent/timeline/model/acp-timeline/reducer';
import { classifyTimelineScrollEvent } from '@features/agent/timeline/model/acpTimelineWindow';
import { I18nProvider } from '@shared/i18n';

function buildRuntimeWithTurns(turnCount: number): AcpSessionRuntimeState {
  let state = createInitialAcpRuntimeState();
  let ts = 1_000;
  for (let i = 1; i <= turnCount; i += 1) {
    state = appendUserPrompt(state, `User turn #${i}`, ts++);
    state = reduceAcpEvent(state, {
      sessionId: 'scroll-210',
      kind: 'textChunk',
      text: `Assistant reply #${i} with details.`,
      ts: ts++,
    });
    state = reduceAcpEvent(state, {
      sessionId: 'scroll-210',
      kind: 'turnFinished',
      stopReason: 'end_turn',
      ts: ts++,
    });
  }
  return state;
}

describe('L1: ACP Timeline Sticky-Bottom Submit Scroll & Clamping Classification (Issue #210)', () => {
  it('ignores downward scrollTop clamping when multi-line composer clears and clientHeight grows', () => {
    const result = classifyTimelineScrollEvent({
      prev: { scrollTop: 1700, scrollHeight: 2000, clientHeight: 300 },
      curr: { scrollTop: 1610, scrollHeight: 2000, clientHeight: 390 },
      wasStickyBottom: true,
      programmaticMode: null,
    });
    expect(result.userScrolledUp).toBe(false);
    expect(result.nearBottom).toBe(true);
    expect(result.nextStickyBottom).toBe(true);
    expect(result.clearUnread).toBe(true);
  });

  it('keeps sticky-bottom active when composer shrinks AND async new message grows scrollHeight before scroll fires', () => {
    const result = classifyTimelineScrollEvent({
      prev: { scrollTop: 1700, scrollHeight: 2000, clientHeight: 300 },
      curr: { scrollTop: 1610, scrollHeight: 2150, clientHeight: 390 },
      wasStickyBottom: true,
      programmaticMode: null,
    });
    expect(result.userScrolledUp).toBe(false);
    expect(result.nearBottom).toBe(false);
    expect(result.nextStickyBottom).toBe(true);
  });

  it('ignores downward scrollTop clamping when 30-item card sliding window trims a tall top block', () => {
    const result = classifyTimelineScrollEvent({
      prev: { scrollTop: 1700, scrollHeight: 2000, clientHeight: 300 },
      curr: { scrollTop: 1340, scrollHeight: 1640, clientHeight: 300 },
      wasStickyBottom: true,
      programmaticMode: null,
    });
    expect(result.userScrolledUp).toBe(false);
    expect(result.nearBottom).toBe(true);
    expect(result.nextStickyBottom).toBe(true);
  });

  it('does not falsely detach sticky-bottom when async content expands or queue bar shrinks clientHeight', () => {
    // Async image / Markdown expansion grows scrollHeight while scrollTop stays unchanged
    const afterImageLoad = classifyTimelineScrollEvent({
      prev: { scrollTop: 1700, scrollHeight: 2000, clientHeight: 300 },
      curr: { scrollTop: 1700, scrollHeight: 2220, clientHeight: 300 },
      wasStickyBottom: true,
      programmaticMode: null,
    });
    expect(afterImageLoad.userScrolledUp).toBe(false);
    expect(afterImageLoad.nearBottom).toBe(false);
    expect(afterImageLoad.nextStickyBottom).toBe(true);

    // Queued prompt bar appears in composer -> shrinks clientHeight by 54px while scrollTop stays unchanged
    const afterQueueBar = classifyTimelineScrollEvent({
      prev: { scrollTop: 1700, scrollHeight: 2000, clientHeight: 300 },
      curr: { scrollTop: 1700, scrollHeight: 2000, clientHeight: 246 },
      wasStickyBottom: true,
      programmaticMode: null,
    });
    expect(afterQueueBar.userScrolledUp).toBe(false);
    expect(afterQueueBar.nearBottom).toBe(false);
    expect(afterQueueBar.nextStickyBottom).toBe(true);
  });

  it('detaches sticky-bottom on genuine user upward scroll (both idle and interrupting programmatic scroll)', () => {
    const idleScrollUp = classifyTimelineScrollEvent({
      prev: { scrollTop: 1700, scrollHeight: 2000, clientHeight: 300 },
      curr: { scrollTop: 120, scrollHeight: 2000, clientHeight: 300 },
      wasStickyBottom: true,
      programmaticMode: null,
    });
    expect(idleScrollUp.userScrolledUp).toBe(true);
    expect(idleScrollUp.nearBottom).toBe(false);
    expect(idleScrollUp.nextStickyBottom).toBe(false);

    const interruptInstant = classifyTimelineScrollEvent({
      prev: { scrollTop: 1700, scrollHeight: 2000, clientHeight: 300 },
      curr: { scrollTop: 900, scrollHeight: 2000, clientHeight: 300 },
      wasStickyBottom: true,
      programmaticMode: 'instant',
    });
    expect(interruptInstant.userScrolledUp).toBe(true);
    expect(interruptInstant.nextStickyBottom).toBe(false);
    expect(interruptInstant.nextProgrammaticMode).toBeNull();

    const interruptSmooth = classifyTimelineScrollEvent({
      prev: { scrollTop: 900, scrollHeight: 2000, clientHeight: 300 },
      curr: { scrollTop: 500, scrollHeight: 2000, clientHeight: 300 },
      wasStickyBottom: true,
      programmaticMode: 'smooth',
    });
    expect(interruptSmooth.userScrolledUp).toBe(true);
    expect(interruptSmooth.nextStickyBottom).toBe(false);
    expect(interruptSmooth.nextProgrammaticMode).toBeNull();
  });

  it('prevents premature re-latching while wheeling up near bottom and re-latches cleanly when scrolling back down', () => {
    // Already detached via wheel deltaY < 0, first scroll tick only moved up 12px (still within 40px)
    const wheelUpNearBottom = classifyTimelineScrollEvent({
      prev: { scrollTop: 1700, scrollHeight: 2000, clientHeight: 300 },
      curr: { scrollTop: 1688, scrollHeight: 2000, clientHeight: 300 },
      wasStickyBottom: false,
      programmaticMode: null,
    });
    expect(wheelUpNearBottom.userScrolledUp).toBe(true);
    expect(wheelUpNearBottom.nearBottom).toBe(true);
    expect(wheelUpNearBottom.nextStickyBottom).toBe(false);

    // User scrolls back down into bottom zone -> re-latches and clears unread badge
    const scrollDownToBottom = classifyTimelineScrollEvent({
      prev: { scrollTop: 1600, scrollHeight: 2000, clientHeight: 300 },
      curr: { scrollTop: 1690, scrollHeight: 2000, clientHeight: 300 },
      wasStickyBottom: false,
      programmaticMode: null,
    });
    expect(scrollDownToBottom.userScrolledUp).toBe(false);
    expect(scrollDownToBottom.nearBottom).toBe(true);
    expect(scrollDownToBottom.nextStickyBottom).toBe(true);
    expect(scrollDownToBottom.clearUnread).toBe(true);
  });

  it('completes smooth scroll when reaching bottom and resets tailPinOffset', () => {
    const midSmooth = classifyTimelineScrollEvent({
      prev: { scrollTop: 200, scrollHeight: 2000, clientHeight: 300 },
      curr: { scrollTop: 950, scrollHeight: 2000, clientHeight: 300 },
      wasStickyBottom: true,
      programmaticMode: 'smooth',
    });
    expect(midSmooth.nextProgrammaticMode).toBe('smooth');
    expect(midSmooth.resetTailPinOffset).toBe(false);

    const reachedBottom = classifyTimelineScrollEvent({
      prev: { scrollTop: 1500, scrollHeight: 2000, clientHeight: 300 },
      curr: { scrollTop: 1698, scrollHeight: 2000, clientHeight: 300 },
      wasStickyBottom: true,
      programmaticMode: 'smooth',
    });
    expect(reachedBottom.nextProgrammaticMode).toBeNull();
    expect(reachedBottom.nextStickyBottom).toBe(true);
    expect(reachedBottom.clearUnread).toBe(true);
    expect(reachedBottom.resetTailPinOffset).toBe(true);
  });

  it('renders .acp-timeline-content wrapper across card/focus/drawer modes and enforces Issue #210 CSS & hook ordering guards', () => {
    const runtime = buildRuntimeWithTurns(5);
    for (const mode of ['card', 'focus', 'drawer'] as const) {
      const html = renderToStaticMarkup(
        React.createElement(
          I18nProvider,
          { locale: 'en-US' },
          React.createElement(AcpTimelineView, {
            sessionId: `scroll-210-${mode}`,
            engine: 'claude',
            cwd: '/tmp/repo',
            runtime,
            mode,
            onSendPrompt: vi.fn(),
            onCancelTurn: vi.fn(),
            onRespondPermission: vi.fn(),
            onRemoveQueuedPrompt: vi.fn(),
          }),
        ),
      );
      expect(html).toContain('class="acp-timeline-content"');
      expect(html).toContain('data-sticky-bottom="true"');
    }

    const css = fs.readFileSync(
      path.join(process.cwd(), 'src/features/agent/session/components/acp-session-card.css'),
      'utf8',
    );
    expect(css).not.toContain('content-visibility: auto;');
    expect(css).not.toContain('contain-intrinsic-size:');
    expect(css).toContain('overflow-anchor: none;');
    expect(css).toContain('.acp-timeline-content');

    const viewSrc = fs.readFileSync(
      path.join(process.cwd(), 'src/features/agent/timeline/components/AcpTimelineView.tsx'),
      'utf8',
    );
    expect(viewSrc.indexOf('syncComposerHeight();')).toBeLessThan(
      viewSrc.indexOf('useAcpTimelineScroll({'),
    );

    const hookSrc = fs.readFileSync(
      path.join(process.cwd(), 'src/features/agent/timeline/hooks/useAcpTimelineScroll.ts'),
      'utf8',
    );
    expect(hookSrc).toContain('observer.observe(contentEl)');
    expect(hookSrc).toContain('classifyTimelineScrollEvent');
  });
});
