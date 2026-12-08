import { getCurrentLocale, getDictionary, type ResolvedLocale } from '../../i18n';
import { stripInjectedAcpPromptContext } from '../../theme/agentConfig';
import { isToolFailedStatus, isToolRunningStatus } from './metadata';
import type {
  AcpDisplayBlock,
  AcpProcessEntry,
  AcpProcessGroupBlock,
  AcpTimelineItem,
  GroupTimelineItemsOptions,
} from './types';

function truncateSingleLine(raw: string, maxChars = 64): string | null {
  const firstLine =
    raw
      .split('\n')
      .map((l) => l.trim())
      .find(Boolean) ?? raw.trim();
  const collapsed = firstLine.replace(/\s+/g, ' ').trim();
  if (!collapsed) return null;
  const chars = Array.from(collapsed);
  if (chars.length <= maxChars) return collapsed;
  return `${chars.slice(0, Math.max(1, maxChars - 1)).join('')}…`;
}

function buildThoughtPreview(text: string): { lineCount: number; preview: string } {
  const lines = text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  const lineCount = Math.max(1, lines.length);
  const preview = truncateSingleLine(lines[0] ?? text, 48) ?? '';
  return { lineCount, preview };
}

function mergeProcessEntries(rawItems: readonly AcpTimelineItem[]): AcpProcessEntry[] {
  const entries: AcpProcessEntry[] = [];
  let i = 0;

  while (i < rawItems.length) {
    const cur = rawItems[i];
    if (cur.kind === 'thought') {
      const group: Array<Extract<AcpTimelineItem, { kind: 'thought' }>> = [cur];
      while (i + 1 < rawItems.length && rawItems[i + 1].kind === 'thought') {
        i += 1;
        group.push(rawItems[i] as Extract<AcpTimelineItem, { kind: 'thought' }>);
      }
      const combined = group.map((g) => g.text).join('\n');
      const { lineCount, preview } = buildThoughtPreview(combined);
      entries.push({
        id: group[0].id,
        kind: 'thought',
        text: combined,
        lineCount,
        preview,
        ts: group[group.length - 1].ts,
      });
      i += 1;
      continue;
    }

    if (cur.kind === 'tool' || cur.kind === 'assistant' || cur.kind === 'permission') {
      entries.push(cur);
    }
    i += 1;
  }

  return entries;
}

function computeActivePreview(entries: readonly AcpProcessEntry[]): string | null {
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const entry = entries[i];
    if (entry.kind === 'tool' && isToolRunningStatus(entry.status)) {
      return truncateSingleLine(entry.title, 64);
    }
  }
  const latest = entries[entries.length - 1];
  if (!latest) return null;
  switch (latest.kind) {
    case 'thought':
      return latest.preview || null;
    case 'tool':
      return truncateSingleLine(latest.title, 64);
    case 'assistant':
      return truncateSingleLine(latest.text, 64);
    case 'permission':
      return truncateSingleLine(latest.title, 64);
  }
}

function buildProcessSummaryText(
  params: {
    thoughtCount: number;
    toolCount: number;
    isRunning: boolean;
  },
  locale: ResolvedLocale,
): string {
  const s = getDictionary(locale).acpSession;
  const parts: string[] = [params.isRunning ? s.processLabelRunning : s.processLabelDone];
  if (params.thoughtCount > 0) {
    parts.push(s.processThoughtCount(params.thoughtCount));
  }
  if (params.toolCount > 0) {
    parts.push(s.processToolCount(params.toolCount));
  }
  return parts.join(' · ');
}

function groupTurnItems(
  turnItems: readonly AcpTimelineItem[],
  locale: ResolvedLocale,
  isLastTurn: boolean,
  isSessionRunning: boolean,
): AcpDisplayBlock[] {
  if (turnItems.length === 0) return [];

  let firstWorkIdx = -1;
  let lastWorkIdx = -1;
  for (let i = 0; i < turnItems.length; i += 1) {
    const item = turnItems[i];
    if (item.kind === 'thought' || item.kind === 'tool') {
      if (firstWorkIdx === -1) firstWorkIdx = i;
      lastWorkIdx = i;
    }
  }

  if (firstWorkIdx === -1) {
    return turnItems as AcpDisplayBlock[];
  }

  const leadingMain: AcpDisplayBlock[] = [];
  const rawProcessItems: AcpTimelineItem[] = [];
  const trailingMain: AcpDisplayBlock[] = [];

  for (let i = 0; i < turnItems.length; i += 1) {
    const item = turnItems[i];
    if (item.kind === 'thought' || item.kind === 'tool') {
      rawProcessItems.push(item);
      continue;
    }
    if (item.kind === 'permission') {
      if (item.resolution != null) {
        rawProcessItems.push(item);
      } else if (i < firstWorkIdx) {
        leadingMain.push(item);
      } else {
        trailingMain.push(item);
      }
      continue;
    }
    if (item.kind === 'error') {
      if (i < firstWorkIdx) {
        leadingMain.push(item);
      } else {
        trailingMain.push(item);
      }
      continue;
    }
    if (item.kind === 'assistant') {
      if (i < lastWorkIdx) {
        rawProcessItems.push(item);
      } else {
        trailingMain.push(item);
      }
    }
  }

  const entries = mergeProcessEntries(rawProcessItems);
  if (entries.length === 0) {
    return [...leadingMain, ...trailingMain];
  }

  let thoughtCount = 0;
  let toolCount = 0;
  let noteCount = 0;
  let resolvedPermissionCount = 0;
  let failedToolCount = 0;
  let hasRunningTool = false;

  for (const entry of entries) {
    switch (entry.kind) {
      case 'thought':
        thoughtCount += 1;
        break;
      case 'tool':
        toolCount += 1;
        if (isToolRunningStatus(entry.status)) hasRunningTool = true;
        if (isToolFailedStatus(entry.status)) failedToolCount += 1;
        break;
      case 'assistant':
        noteCount += 1;
        break;
      case 'permission':
        resolvedPermissionCount += 1;
        break;
    }
  }

  const isRunning = hasRunningTool || (isSessionRunning && isLastTurn && trailingMain.length === 0);
  const anchorItem = turnItems[firstWorkIdx];
  const processBlock: AcpProcessGroupBlock = {
    id: `process-group-${anchorItem.id}`,
    kind: 'process_group',
    entries,
    thoughtCount,
    toolCount,
    noteCount,
    resolvedPermissionCount,
    failedToolCount,
    summaryText: buildProcessSummaryText({ thoughtCount, toolCount, isRunning }, locale),
    activePreview: isRunning ? computeActivePreview(entries) : null,
    isRunning,
    hasFailure: failedToolCount > 0,
    ts: entries[entries.length - 1].ts,
  };

  return [...leadingMain, processBlock, ...trailingMain];
}

/**
 * Groups timeline items per conversation turn:
 * - Each `user` message starts a new turn (leading non-`user` items form the initial turn).
 * - All alternating `thought`, `tool`, transitional `assistant` narration (before subsequent
 *   thought/tool work), and resolved `permission` items within a turn collapse into one
 *   chronological `process_group` with a stable ID anchored on the turn's first work item.
 * - Final `assistant` replies, pending `permission` prompts, and `error` cards always stay
 *   prominently visible in the main chat flow.
 */
export function groupTimelineItems(
  items: readonly AcpTimelineItem[],
  locale: ResolvedLocale = getCurrentLocale(),
  options?: GroupTimelineItemsOptions,
): AcpDisplayBlock[] {
  const isSessionRunning = Boolean(options?.isSessionRunning);
  const blocks: AcpDisplayBlock[] = [];
  let turnStart = 0;

  for (let i = 0; i < items.length; i += 1) {
    const cur = items[i];
    if (cur.kind !== 'user') continue;

    if (i > turnStart) {
      blocks.push(
        ...groupTurnItems(items.slice(turnStart, i), locale, false, isSessionRunning),
      );
    }
    const cleanText = stripInjectedAcpPromptContext(cur.text);
    blocks.push(cleanText === cur.text ? cur : { ...cur, text: cleanText });
    turnStart = i + 1;
  }

  if (turnStart < items.length) {
    blocks.push(
      ...groupTurnItems(items.slice(turnStart), locale, true, isSessionRunning),
    );
  }

  return blocks;
}
