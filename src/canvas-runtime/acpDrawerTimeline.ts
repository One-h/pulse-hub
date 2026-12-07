import {
  appendUserPrompt,
  createInitialAcpRuntimeState,
  groupTimelineItems,
  reduceAcpEvent,
  type AcpDisplayBlock,
  type AcpSessionRuntimeState,
  type AcpStreamEventPayload,
} from './acpSessionTimeline';
import { stabilizeDisplayBlocks } from './acpTimelineWindow';
import { getCurrentLocale, type ResolvedLocale } from '../i18n';

export interface AcpDrawerNoticeEntry {
  id: string;
  text: string;
  ts: number;
  atRuntimeCount: number;
}

export interface AcpDrawerNoticeBlock {
  id: string;
  kind: 'notice';
  text: string;
  ts: number;
}

export type AcpDrawerDisplayBlock = AcpDisplayBlock | AcpDrawerNoticeBlock;

export interface AcpDrawerTimelineState {
  runtime: AcpSessionRuntimeState;
  notices: AcpDrawerNoticeEntry[];
  nextNoticeSeq: number;
}

export function createInitialAcpDrawerTimelineState(): AcpDrawerTimelineState {
  return {
    runtime: createInitialAcpRuntimeState('idle'),
    notices: [],
    nextNoticeSeq: 1,
  };
}

export function appendDrawerUserPrompt(
  prev: AcpDrawerTimelineState,
  text: string,
  ts = Date.now(),
  options?: { keepStatus?: boolean },
): AcpDrawerTimelineState {
  const nextRuntime = appendUserPrompt(prev.runtime, text, ts, {
    keepStatus: options?.keepStatus,
  });
  if (nextRuntime === prev.runtime) return prev;
  return {
    ...prev,
    runtime: nextRuntime,
  };
}

export function appendDrawerNotice(
  prev: AcpDrawerTimelineState,
  text: string,
  ts = Date.now(),
): AcpDrawerTimelineState {
  const clean = text.trim();
  if (!clean) return prev;
  const seq = prev.nextNoticeSeq;
  return {
    ...prev,
    nextNoticeSeq: seq + 1,
    notices: [
      ...prev.notices,
      {
        id: `drawer-notice-${seq}`,
        text: clean,
        ts,
        atRuntimeCount: prev.runtime.items.length,
      },
    ],
  };
}

export function appendDrawerFriendlyError(
  prev: AcpDrawerTimelineState,
  summary: string,
  hint: string,
  detail: string,
  ts = Date.now(),
): AcpDrawerTimelineState {
  const seq = prev.runtime.nextSeq;
  return {
    ...prev,
    runtime: {
      ...prev.runtime,
      status: 'error',
      lastError: detail,
      nextSeq: seq + 1,
      items: [
        ...prev.runtime.items,
        {
          id: `drawer-err-${seq}`,
          kind: 'error',
          summary,
          hint,
          detail,
          ts,
        },
      ],
    },
  };
}

export function reduceAcpDrawerEvent(
  prev: AcpDrawerTimelineState,
  ev: AcpStreamEventPayload,
): AcpDrawerTimelineState {
  const nextRuntime = reduceAcpEvent(prev.runtime, ev);
  if (nextRuntime === prev.runtime) return prev;
  return {
    ...prev,
    runtime: nextRuntime,
  };
}

/**
 * Groups consecutive drawer protocol items using `groupTimelineItems` so consecutive
 * tool calls and reasoning chunks collapse into compact single-line summary groups while
 * preserving chronological drawer notices.
 */
export function groupDrawerDisplayBlocks(
  state: AcpDrawerTimelineState,
  locale: ResolvedLocale = getCurrentLocale(),
): AcpDrawerDisplayBlock[] {
  const items = state.runtime.items;
  if (state.notices.length === 0) {
    return groupTimelineItems(items, locale);
  }

  const out: AcpDrawerDisplayBlock[] = [];
  let cursor = 0;

  for (const notice of state.notices) {
    const splitAt = Math.max(cursor, Math.min(items.length, notice.atRuntimeCount));
    if (splitAt > cursor) {
      out.push(...groupTimelineItems(items.slice(cursor, splitAt), locale));
      cursor = splitAt;
    }
    out.push({
      id: notice.id,
      kind: 'notice',
      text: notice.text,
      ts: notice.ts,
    });
  }

  if (cursor < items.length) {
    out.push(...groupTimelineItems(items.slice(cursor), locale));
  }

  return out;
}

/**
 * Preserves object references for unchanged protocol blocks and drawer notices across
 * streaming chunks so `React.memo` timeline rows avoid unnecessary re-renders.
 */
export function stabilizeDrawerDisplayBlocks(
  prevBlocks: readonly AcpDrawerDisplayBlock[],
  nextBlocks: readonly AcpDrawerDisplayBlock[],
): readonly AcpDrawerDisplayBlock[] {
  if (prevBlocks.length === 0) return nextBlocks;

  const prevNoticeById = new Map<string, AcpDrawerNoticeBlock>();
  const prevProtocol: AcpDisplayBlock[] = [];
  for (const b of prevBlocks) {
    if (b.kind === 'notice') {
      prevNoticeById.set(b.id, b);
    } else {
      prevProtocol.push(b);
    }
  }

  const nextProtocol: AcpDisplayBlock[] = [];
  for (const b of nextBlocks) {
    if (b.kind !== 'notice') {
      nextProtocol.push(b);
    }
  }

  const stabilizedProtocol = stabilizeDisplayBlocks(prevProtocol, nextProtocol);
  let protocolIdx = 0;
  let anyChanged = stabilizedProtocol.length !== prevProtocol.length;

  const merged = nextBlocks.map((b) => {
    if (b.kind === 'notice') {
      const prev = prevNoticeById.get(b.id);
      if (prev && prev.text === b.text && prev.ts === b.ts) {
        return prev;
      }
      anyChanged = true;
      return b;
    }
    const nextProto = stabilizedProtocol[protocolIdx++];
    if (nextProto !== b) {
      return nextProto;
    }
    return b;
  });

  if (
    !anyChanged &&
    merged.length === prevBlocks.length &&
    merged.every((b, idx) => b === prevBlocks[idx])
  ) {
    return prevBlocks;
  }
  return merged;
}
