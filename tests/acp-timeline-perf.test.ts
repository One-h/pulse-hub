import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { AcpSessionRuntimeState } from '@features/agent';
import {
  AcpAssistantMessageBlock,
  AcpErrorBlock,
  AcpPermissionBlock,
  AcpProcessGroupBlock as AcpProcessGroupBlockView,
  AcpTimelineBlock,
  AcpTimelineHistoryList,
  AcpUserMessageBlock,
} from '@features/agent/timeline/components/AcpTimelineBlock';
import { AcpTimelineView } from '@features/agent/timeline/components/AcpTimelineView';
import { groupTimelineItems } from '@features/agent/timeline/model/acp-timeline/grouping';
import { createInitialAcpRuntimeState } from '@features/agent/timeline/model/acp-timeline/hydration';
import { appendUserPrompt } from '@features/agent/timeline/model/acp-timeline/queue';
import { reduceAcpEvent } from '@features/agent/timeline/model/acp-timeline/reducer';
import {
  ACP_CARD_WINDOW_DEFAULT,
  ACP_CARD_WINDOW_STEP,
  ACP_FOCUS_VIRTUALIZE_THRESHOLD,
  ACP_STICKY_BOTTOM_THRESHOLD_PX,
  computePrependScrollTop,
  computeVirtualBottomAnchorRange,
  computeVirtualLayout,
  computeVirtualRange,
  expandTimelineWindow,
  isNearTimelineBottom,
  partitionTimelineBlocks,
  sliceTimelineWindow,
  stabilizeDisplayBlocks,
} from '@features/agent/timeline/model/acpTimelineWindow';
import { I18nProvider, getDictionary } from '@shared/i18n';

const CJK_RE = /[\u4e00-\u9fff]/;

function buildLongRuntime(turnCount: number, withTrailingStream = false): AcpSessionRuntimeState {
  let state = createInitialAcpRuntimeState();
  let ts = 1000;
  for (let i = 1; i <= turnCount; i += 1) {
    state = appendUserPrompt(state, `Inspect module #${i}`, ts++);
    state = reduceAcpEvent(state, {
      sessionId: 'perf-s1',
      kind: 'thoughtChunk',
      text: `Checking dependencies for step ${i}\nLine 2 for step ${i}`,
      ts: ts++,
    });
    state = reduceAcpEvent(state, {
      sessionId: 'perf-s1',
      kind: 'toolCall',
      toolCallId: `tc-${i}-a`,
      title: `Read file_${i}.ts`,
      status: 'completed',
      toolKind: 'read',
      ts: ts++,
    });
    state = reduceAcpEvent(state, {
      sessionId: 'perf-s1',
      kind: 'toolCall',
      toolCallId: `tc-${i}-b`,
      title: `Run test_${i}`,
      status: 'completed',
      toolKind: 'execute',
      ts: ts++,
    });
    state = reduceAcpEvent(state, {
      sessionId: 'perf-s1',
      kind: 'textChunk',
      text: `Completed step ${i} analysis and verified output.`,
      ts: ts++,
    });
    state = reduceAcpEvent(state, {
      sessionId: 'perf-s1',
      kind: 'turnFinished',
      stopReason: 'end_turn',
      ts: ts++,
    });
  }

  if (withTrailingStream) {
    state = appendUserPrompt(state, 'Stream final report', ts++);
    state = reduceAcpEvent(state, {
      sessionId: 'perf-s1',
      kind: 'thoughtChunk',
      text: 'Preparing summary response',
      ts: ts++,
    });
    state = reduceAcpEvent(state, {
      sessionId: 'perf-s1',
      kind: 'textChunk',
      text: 'Token 0',
      ts: ts++,
    });
  }

  return state;
}

describe('L1: ACP Timeline Windowing, Sticky Scroll, React.memo Isolation & Virtual Layout (Issue #97)', () => {
  it('slices tail window of 30 blocks by default and expands incrementally in batches of 30', () => {
    const blocks = Array.from({ length: 75 }, (_, idx) => ({
      id: `blk-${idx}`,
      kind: 'assistant' as const,
      text: `Message ${idx}`,
      ts: 1000 + idx,
    }));

    const initial = sliceTimelineWindow(blocks, ACP_CARD_WINDOW_DEFAULT, ACP_CARD_WINDOW_STEP);
    expect(initial.visibleBlocks).toHaveLength(30);
    expect(initial.visibleBlocks[0]?.id).toBe('blk-45');
    expect(initial.visibleBlocks[29]?.id).toBe('blk-74');
    expect(initial.hiddenCount).toBe(45);
    expect(initial.nextBatchCount).toBe(30);

    const limitAfterOneClick = expandTimelineWindow(
      ACP_CARD_WINDOW_DEFAULT,
      blocks.length,
      ACP_CARD_WINDOW_STEP,
    );
    expect(limitAfterOneClick).toBe(60);
    const second = sliceTimelineWindow(blocks, limitAfterOneClick, ACP_CARD_WINDOW_STEP);
    expect(second.visibleBlocks).toHaveLength(60);
    expect(second.visibleBlocks[0]?.id).toBe('blk-15');
    expect(second.hiddenCount).toBe(15);
    expect(second.nextBatchCount).toBe(15);

    const limitAfterTwoClicks = expandTimelineWindow(
      limitAfterOneClick,
      blocks.length,
      ACP_CARD_WINDOW_STEP,
    );
    expect(limitAfterTwoClicks).toBe(75);
    const third = sliceTimelineWindow(blocks, limitAfterTwoClicks, ACP_CARD_WINDOW_STEP);
    expect(third.visibleBlocks).toHaveLength(75);
    expect(third.hiddenCount).toBe(0);
    expect(third.nextBatchCount).toBe(0);

    const small = sliceTimelineWindow(blocks.slice(0, 12), ACP_CARD_WINDOW_DEFAULT);
    expect(small.visibleBlocks).toHaveLength(12);
    expect(small.hiddenCount).toBe(0);
    expect(small.nextBatchCount).toBe(0);
  });

  it('determines sticky-bottom threshold (<= 40px) and computes prepend scroll compensation', () => {
    expect(ACP_STICKY_BOTTOM_THRESHOLD_PX).toBe(40);
    expect(
      isNearTimelineBottom({ scrollHeight: 1200, clientHeight: 300, scrollTop: 900 }),
    ).toBe(true);
    expect(
      isNearTimelineBottom({ scrollHeight: 1200, clientHeight: 300, scrollTop: 860 }),
    ).toBe(true);
    expect(
      isNearTimelineBottom({ scrollHeight: 1200, clientHeight: 300, scrollTop: 859 }),
    ).toBe(false);
    expect(
      isNearTimelineBottom({ scrollHeight: 1200, clientHeight: 300, scrollTop: 120 }),
    ).toBe(false);
    expect(
      isNearTimelineBottom({ scrollHeight: 220, clientHeight: 300, scrollTop: 0 }),
    ).toBe(true);

    expect(computePrependScrollTop(0, 1200, 3050)).toBe(1850);
    expect(computePrependScrollTop(140, 1200, 3050)).toBe(1990);
    expect(computePrependScrollTop(0, 1500, 1400)).toBe(0);
  });

  it('keeps historical block references and settled array stable across streaming text chunks and wraps all block types in React.memo', () => {
    let runtime = buildLongRuntime(10, true);
    let blocks = stabilizeDisplayBlocks([], groupTimelineItems(runtime.items, 'en-US'));
    let partitioned = partitionTimelineBlocks(blocks);

    const initialSettled = partitioned.settledBlocks;
    expect(initialSettled.length).toBeGreaterThan(30);
    expect(partitioned.activeBlock?.kind).toBe('assistant');

    for (let token = 1; token <= 25; token += 1) {
      runtime = reduceAcpEvent(runtime, {
        sessionId: 'perf-s1',
        kind: 'textChunk',
        text: ` chunk-${token}`,
        ts: 5000 + token,
      });
      const rawNext = groupTimelineItems(runtime.items, 'en-US');
      blocks = stabilizeDisplayBlocks(blocks, rawNext);
      partitioned = partitionTimelineBlocks(blocks, partitioned.settledBlocks);

      expect(partitioned.settledBlocks).toBe(initialSettled);
      for (let idx = 0; idx < initialSettled.length; idx += 1) {
        expect(partitioned.settledBlocks[idx]).toBe(initialSettled[idx]);
      }
      expect(partitioned.activeBlock?.kind).toBe('assistant');
      if (partitioned.activeBlock?.kind === 'assistant') {
        expect(partitioned.activeBlock.text).toContain(`chunk-${token}`);
      }
    }

    const memoType = Symbol.for('react.memo');
    expect((AcpTimelineView as unknown as { $$typeof?: symbol }).$$typeof).toBe(memoType);
    expect((AcpTimelineHistoryList as unknown as { $$typeof?: symbol }).$$typeof).toBe(memoType);
    expect((AcpTimelineBlock as unknown as { $$typeof?: symbol }).$$typeof).toBe(memoType);
    expect((AcpUserMessageBlock as unknown as { $$typeof?: symbol }).$$typeof).toBe(memoType);
    expect((AcpAssistantMessageBlock as unknown as { $$typeof?: symbol }).$$typeof).toBe(memoType);
    expect((AcpProcessGroupBlockView as unknown as { $$typeof?: symbol }).$$typeof).toBe(memoType);
    expect((AcpPermissionBlock as unknown as { $$typeof?: symbol }).$$typeof).toBe(memoType);
    expect((AcpErrorBlock as unknown as { $$typeof?: symbol }).$$typeof).toBe(memoType);
  });

  it('computes dynamic virtual layout and bounded visible ranges for long focus timelines', () => {
    const runtime = buildLongRuntime(70, false); // 70 * 3 = 210 display blocks
    const blocks = groupTimelineItems(runtime.items, 'en-US');
    expect(blocks.length).toBeGreaterThan(200);

    const measured = new Map<string, number>();
    measured.set(blocks[0]!.id, 52);
    measured.set(blocks[10]!.id, 180);
    measured.set(blocks[200]!.id, 240);

    const layout = computeVirtualLayout(blocks, measured, 10);
    expect(layout.offsets).toHaveLength(blocks.length);
    expect(layout.heights[0]).toBe(52);
    expect(layout.heights[10]).toBe(180);
    expect(layout.heights[200]).toBe(240);

    const topRange = computeVirtualRange(layout, 0, 560, 6);
    expect(topRange.startIndex).toBe(0);
    expect(topRange.endIndex).toBeLessThan(35);
    expect(topRange.topSpacerHeight).toBe(0);
    expect(topRange.bottomSpacerHeight).toBeGreaterThan(0);

    const midScrollTop = layout.offsets[100]!;
    const midRange = computeVirtualRange(layout, midScrollTop, 560, 6);
    expect(midRange.startIndex).toBeGreaterThan(80);
    expect(midRange.endIndex).toBeLessThan(140);
    const renderedSpan =
      layout.offsets[midRange.endIndex]! +
      layout.heights[midRange.endIndex]! -
      layout.offsets[midRange.startIndex]!;
    expect(
      midRange.topSpacerHeight + renderedSpan + midRange.bottomSpacerHeight,
    ).toBeCloseTo(layout.totalHeight, 4);

    const bottomRange = computeVirtualBottomAnchorRange(layout, 560, 6);
    expect(bottomRange.endIndex).toBe(blocks.length - 1);
    expect(bottomRange.bottomSpacerHeight).toBe(0);
    expect(bottomRange.endIndex - bottomRange.startIndex + 1).toBeLessThan(30);
  });

  it('renders tail-windowed card view and virtualized focus view with bilingual copy and zero CJK leaks in en-US', () => {
    const longRuntime = buildLongRuntime(30, true); // ~123 blocks
    const totalBlocks = groupTimelineItems(longRuntime.items, 'en-US').length;
    expect(totalBlocks).toBeGreaterThan(ACP_FOCUS_VIRTUALIZE_THRESHOLD);

    const cardZhHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'zh-CN' },
        React.createElement(AcpTimelineView, {
          sessionId: 'perf-s1',
          engine: 'claude',
          cwd: '/tmp/repo',
          runtime: longRuntime,
          mode: 'card',
          onSendPrompt: vi.fn(),
          onCancelTurn: vi.fn(),
          onRespondPermission: vi.fn(),
          onRemoveQueuedPrompt: vi.fn(),
        }),
      ),
    );
    const cardZhItemCount = (cardZhHtml.match(/class="acp-timeline-item"/g) ?? []).length;
    expect(cardZhItemCount).toBe(ACP_CARD_WINDOW_DEFAULT);
    expect(cardZhHtml).toContain('data-testid="acp-load-earlier-btn"');
    expect(cardZhHtml).toContain('加载更早 30 条');
    expect(cardZhHtml).toContain('data-virtualized="false"');

    const cardEnHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'en-US' },
        React.createElement(AcpTimelineView, {
          sessionId: 'perf-s1',
          engine: 'claude',
          cwd: '/tmp/repo',
          runtime: longRuntime,
          mode: 'card',
          onSendPrompt: vi.fn(),
          onCancelTurn: vi.fn(),
          onRespondPermission: vi.fn(),
          onRemoveQueuedPrompt: vi.fn(),
        }),
      ),
    );
    expect(cardEnHtml).toContain('Load 30 earlier');
    expect(cardEnHtml).not.toMatch(CJK_RE);

    const focusEnHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'en-US' },
        React.createElement(AcpTimelineView, {
          sessionId: 'perf-s1',
          engine: 'claude',
          cwd: '/tmp/repo',
          runtime: longRuntime,
          mode: 'focus',
          onSendPrompt: vi.fn(),
          onCancelTurn: vi.fn(),
          onRespondPermission: vi.fn(),
          onRemoveQueuedPrompt: vi.fn(),
        }),
      ),
    );
    const focusItemCount = (focusEnHtml.match(/class="acp-timeline-item"/g) ?? []).length;
    expect(focusEnHtml).toContain('data-virtualized="true"');
    expect(focusEnHtml).not.toContain('data-testid="acp-load-earlier-btn"');
    expect(focusItemCount).toBeGreaterThan(0);
    expect(focusItemCount).toBeLessThan(35);
    expect(focusEnHtml).not.toMatch(CJK_RE);

    // Below threshold (<= 80 blocks) focus mode renders normally without virtualization
    const shortRuntime = buildLongRuntime(10, false);
    const shortFocusHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'en-US' },
        React.createElement(AcpTimelineView, {
          sessionId: 'perf-s2',
          engine: 'codex',
          cwd: '/tmp/repo',
          runtime: shortRuntime,
          mode: 'focus',
          onSendPrompt: vi.fn(),
          onCancelTurn: vi.fn(),
          onRespondPermission: vi.fn(),
          onRemoveQueuedPrompt: vi.fn(),
        }),
      ),
    );
    expect(shortFocusHtml).toContain('data-virtualized="false"');
    expect((shortFocusHtml.match(/class="acp-timeline-item"/g) ?? []).length).toBe(
      groupTimelineItems(shortRuntime.items, 'en-US').length,
    );

    const zhDict = getDictionary('zh-CN').acpSession;
    const enDict = getDictionary('en-US').acpSession;
    expect(zhDict.scrollToBottomBtn).toBe('↓ 回到底部');
    expect(enDict.scrollToBottomBtn).toBe('↓ Back to bottom');
    expect(enDict.scrollToBottomTitle).not.toMatch(CJK_RE);
    expect(enDict.loadEarlierTitle(45)).not.toMatch(CJK_RE);
  });

  it('enforces stable scroll-anchoring CSS, stable id keys, and 0 FPS idle safety in timeline files', () => {
    const css = fs.readFileSync(
      path.join(process.cwd(), 'src/features/agent/session/components/acp-session-card.css'),
      'utf8',
    );
    expect(css).not.toContain('content-visibility: auto;');
    expect(css).toContain('overflow-anchor: none;');
    expect(css).toContain('.acp-timeline-content');
    expect(css).toContain('.acp-load-earlier-btn');
    expect(css).toContain('.acp-scroll-bottom-btn');
    const timelineCss = css.slice(css.indexOf('.acp-timeline-viewport'));
    expect(timelineCss).not.toMatch(/\banimation\s*:/);

    const blockTsx = fs.readFileSync(
      path.join(process.cwd(), 'src/features/agent/timeline/components/AcpTimelineBlock.tsx'),
      'utf8',
    );
    const viewTsx = fs.readFileSync(
      path.join(process.cwd(), 'src/features/agent/timeline/components/AcpTimelineView.tsx'),
      'utf8',
    );
    expect(blockTsx).toContain('key={block.id}');
    expect(blockTsx).toContain('key={step.id}');
    expect(viewTsx).toContain('key={block.id}');
    expect(viewTsx).toContain('key={activeBlock.id}');
    expect(blockTsx).not.toMatch(/key=\{(?:idx|index|i)\}/);
  });
});
