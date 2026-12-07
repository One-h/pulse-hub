import { describe, expect, it } from 'vitest';
import {
  createInitialAcpRuntimeState,
  hydrateRuntimeFromSnapshot,
  prependEarlierTimelinePage,
  timelineEntryToUiItem,
} from '../src/canvas-runtime/acpSessionTimeline';
import type { AcpTimelineEntry, AcpTimelinePage } from '../src/generated/protocol';

function makeEntry(seq: number, kind: AcpTimelineEntry['kind'], text: string): AcpTimelineEntry {
  return {
    id: `entry-${seq}`,
    seq,
    kind,
    text,
    ts: 1000 + seq * 10,
  };
}

describe('ACP timeline windowed hydration & earlier history pagination', () => {
  it('propagates window history metadata in createInitialAcpRuntimeState and hydrateRuntimeFromSnapshot', () => {
    const initial = createInitialAcpRuntimeState(
      'idle',
      null,
      [{ id: 'entry-81', kind: 'user', text: 'Latest question', ts: 2000 }],
      {
        totalTimelineCount: 240,
        hasMoreHistory: true,
        oldestTimelineSeq: 161,
      },
    );
    expect(initial.totalTimelineCount).toBe(240);
    expect(initial.hasMoreHistory).toBe(true);
    expect(initial.oldestTimelineSeq).toBe(161);

    const hydrated = hydrateRuntimeFromSnapshot({
      sessionId: 'acp-long',
      status: 'done',
      lastError: null,
      items: [
        { id: 'entry-161', kind: 'user', text: 'Msg 161', ts: 2610 },
        { id: 'entry-162', kind: 'assistant', text: 'Reply 162', ts: 2620 },
      ],
      queuedPrompts: [],
      lastSeq: 500,
      totalTimelineCount: 240,
      hasMoreHistory: true,
      oldestTimelineSeq: 161,
    });
    expect(hydrated.totalTimelineCount).toBe(240);
    expect(hydrated.hasMoreHistory).toBe(true);
    expect(hydrated.oldestTimelineSeq).toBe(161);
    expect(hydrated.loadingEarlierHistory).toBe(false);
    expect(hydrated.items).toHaveLength(2);
  });

  it('prepends older timeline pages in ascending order with deduplication and cursor update', () => {
    const base = hydrateRuntimeFromSnapshot({
      sessionId: 'acp-long',
      status: 'idle',
      lastError: null,
      items: [
        { id: 'entry-101', kind: 'user', text: 'Msg 101', ts: 2010 },
        { id: 'entry-102', kind: 'assistant', text: 'Msg 102', ts: 2020 },
      ],
      queuedPrompts: [],
      lastSeq: 10,
      totalTimelineCount: 102,
      hasMoreHistory: true,
      oldestTimelineSeq: 101,
    });

    const page1: AcpTimelinePage = {
      sessionId: 'acp-long',
      entries: [
        makeEntry(51, 'user', 'Msg 51'),
        makeEntry(52, 'assistant', 'Msg 52'),
        // Overlap duplicate id should be skipped cleanly
        makeEntry(101, 'user', 'Msg 101'),
      ],
      totalCount: 102,
      hasMore: true,
      oldestSeq: 51,
      newestSeq: 100,
    };

    const afterPage1 = prependEarlierTimelinePage(
      { ...base, loadingEarlierHistory: true },
      page1,
      'en-US',
    );
    expect(afterPage1.loadingEarlierHistory).toBe(false);
    expect(afterPage1.hasMoreHistory).toBe(true);
    expect(afterPage1.oldestTimelineSeq).toBe(51);
    expect(afterPage1.totalTimelineCount).toBe(102);
    expect(afterPage1.items.map((item) => item.id)).toEqual([
      'entry-51',
      'entry-52',
      'entry-101',
      'entry-102',
    ]);

    const page2: AcpTimelinePage = {
      sessionId: 'acp-long',
      entries: [makeEntry(1, 'user', 'Very first message')],
      totalCount: 102,
      hasMore: false,
      oldestSeq: 1,
      newestSeq: 50,
    };
    const afterPage2 = prependEarlierTimelinePage(afterPage1, page2, 'en-US');
    expect(afterPage2.hasMoreHistory).toBe(false);
    expect(afterPage2.oldestTimelineSeq).toBe(1);
    expect(afterPage2.items[0].id).toBe('entry-1');
  });

  it('converts all AcpTimelineEntry kinds into UI timeline items cleanly', () => {
    const toolItem = timelineEntryToUiItem({
      id: 'tc-1',
      seq: 3,
      kind: 'tool',
      toolCallId: 'call-1',
      title: 'Read file',
      status: 'completed',
      toolKind: 'read',
      detail: 'src/main.rs',
      ts: 1200,
    });
    expect(toolItem).toMatchObject({
      id: 'tc-1',
      kind: 'tool',
      toolCallId: 'call-1',
      title: 'Read file',
      status: 'completed',
    });

    const permItem = timelineEntryToUiItem({
      id: 'perm-1',
      seq: 4,
      kind: 'permission',
      requestId: 'req-1',
      title: 'Run shell',
      rawInput: { cmd: 'ls' },
      options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }],
      decision: 'allow_once',
      ts: 1300,
    });
    expect(permItem).toMatchObject({
      id: 'perm-1',
      kind: 'permission',
      requestId: 'req-1',
      resolution: 'allow_once',
    });

    const errItem = timelineEntryToUiItem(
      {
        id: 'err-1',
        seq: 5,
        kind: 'error',
        detail: 'failed to spawn mock-cli',
        ts: 1400,
      },
      'en-US',
    );
    expect(errItem.kind).toBe('error');
    if (errItem.kind === 'error') {
      expect(errItem.detail).toContain('failed to spawn');
      expect(errItem.summary.length).toBeGreaterThan(0);
    }
  });
});
