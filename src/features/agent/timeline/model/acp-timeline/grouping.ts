import { getCurrentLocale, getDictionary, type ResolvedLocale } from '@shared/i18n';
import { stripInjectedAcpPromptContext } from '../../../model/agentConfig';
import { isToolFailedStatus, isToolRunningStatus } from './metadata';
import type {
  AcpDisplayBlock,
  AcpProcessEntry,
  AcpProcessGroupBlock,
  AcpRuntimeTimelineItem,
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

function mergeProcessEntries(rawItems: readonly AcpRuntimeTimelineItem[]): AcpProcessEntry[] {
  const entries: AcpProcessEntry[] = [];
  let i = 0;

  while (i < rawItems.length) {
    const cur = rawItems[i];
    if (cur.kind === 'thought') {
      const group: Array<Extract<AcpRuntimeTimelineItem, { kind: 'thought' }>> = [cur];
      while (i + 1 < rawItems.length && rawItems[i + 1].kind === 'thought') {
        i += 1;
        group.push(rawItems[i] as Extract<AcpRuntimeTimelineItem, { kind: 'thought' }>);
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

    if (cur.kind === 'tool' || cur.kind === 'permission') {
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

function isProcessCollapsibleItem(item: AcpRuntimeTimelineItem): boolean {
  if (item.kind === 'thought' || item.kind === 'tool') return true;
  if (item.kind === 'permission') return Boolean(item.resolution);
  return false;
}

function flushProcessRun(
  rawProcessItems: readonly AcpRuntimeTimelineItem[],
  locale: ResolvedLocale,
  isTrailing: boolean,
  isSessionRunning: boolean,
): AcpDisplayBlock[] {
  if (rawProcessItems.length === 0) return [];

  const entries = mergeProcessEntries(rawProcessItems);
  if (entries.length === 0) return [];

  let thoughtCount = 0;
  let toolCount = 0;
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
      case 'permission':
        resolvedPermissionCount += 1;
        break;
    }
  }

  // Standalone resolved permissions without any thought/tool work stay as regular
  // resolved permission blocks so their title and decision remain visible.
  if (thoughtCount === 0 && toolCount === 0) {
    return rawProcessItems.filter(
      (item): item is Extract<AcpRuntimeTimelineItem, { kind: 'permission' }> =>
        item.kind === 'permission',
    );
  }

  const isRunning = hasRunningTool || (isTrailing && isSessionRunning);
  const anchorItem = rawProcessItems[0];
  const processBlock: AcpProcessGroupBlock = {
    id: `process-group-${anchorItem.id}`,
    kind: 'process_group',
    entries,
    thoughtCount,
    toolCount,
    resolvedPermissionCount,
    failedToolCount,
    summaryText: buildProcessSummaryText({ thoughtCount, toolCount, isRunning }, locale),
    activePreview: isRunning ? computeActivePreview(entries) : null,
    isRunning,
    hasFailure: failedToolCount > 0,
    ts: entries[entries.length - 1].ts,
  };

  return [processBlock];
}

/**
 * Groups timeline items in strict chronological order:
 * - Only adjacent `thought`, `tool`, and resolved `permission` (`Boolean(item.resolution)`)
 *   items collapse into a compact `process_group` anchored on the run's first item ID.
 * - `user`, `assistant`, pending `permission`, and `error` items always render directly in the
 *   main conversation flow and naturally split surrounding `process_group` runs.
 * - A trailing `process_group` (or one containing a running tool) stays marked `isRunning: true`.
 */
export function groupTimelineItems(
  items: readonly AcpRuntimeTimelineItem[],
  locale: ResolvedLocale = getCurrentLocale(),
  options?: GroupTimelineItemsOptions,
): AcpDisplayBlock[] {
  const isSessionRunning = Boolean(options?.isSessionRunning);
  const blocks: AcpDisplayBlock[] = [];
  let pendingProcess: AcpRuntimeTimelineItem[] = [];

  for (let i = 0; i < items.length; i += 1) {
    const cur = items[i];
    if (isProcessCollapsibleItem(cur)) {
      pendingProcess.push(cur);
      continue;
    }

    if (pendingProcess.length > 0) {
      blocks.push(...flushProcessRun(pendingProcess, locale, false, isSessionRunning));
      pendingProcess = [];
    }

    if (cur.kind === 'user') {
      const cleanText = stripInjectedAcpPromptContext(cur.text);
      blocks.push(cleanText === cur.text ? cur : { ...cur, text: cleanText });
    } else if (cur.kind === 'assistant' || cur.kind === 'permission' || cur.kind === 'error') {
      blocks.push(cur);
    }
  }

  if (pendingProcess.length > 0) {
    blocks.push(...flushProcessRun(pendingProcess, locale, true, isSessionRunning));
  }

  return blocks;
}
