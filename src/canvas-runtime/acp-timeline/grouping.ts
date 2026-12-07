import { getCurrentLocale, getDictionary, type ResolvedLocale } from '../../i18n';
import { stripInjectedAcpPromptContext } from '../../theme/agentConfig';
import { isToolFailedStatus, isToolRunningStatus } from './metadata';
import type { AcpDisplayBlock, AcpTimelineItem } from './types';

function summarizeToolSteps(
  steps: ReadonlyArray<Extract<AcpTimelineItem, { kind: 'tool' }>>,
  locale: ResolvedLocale = getCurrentLocale(),
): string {
  const s = getDictionary(locale).acpSession;
  const active = [...steps].reverse().find((st) => isToolRunningStatus(st.status));
  if (active) {
    return steps.length === 1
      ? s.toolSummarySingleRunning(active.title)
      : s.toolSummaryMultiRunning(steps.length, active.title);
  }
  if (steps.length === 1) {
    return steps[0].title;
  }
  const latest = steps[steps.length - 1];
  return s.toolSummaryMultiDone(steps.length, latest.title);
}

function buildThoughtPreview(text: string): { lineCount: number; preview: string } {
  const lines = text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  const lineCount = Math.max(1, lines.length);
  const first = lines[0] ?? text.trim();
  const preview = first.length > 44 ? `${first.slice(0, 43)}…` : first;
  return { lineCount, preview };
}

/**
 * Collapses consecutive thought chunks into single-line reasoning blocks and
 * consecutive tool calls into compact expandable step groups, keeping AI replies
 * and interactive permissions prominent.
 */
export function groupTimelineItems(
  items: readonly AcpTimelineItem[],
  locale: ResolvedLocale = getCurrentLocale(),
): AcpDisplayBlock[] {
  const blocks: AcpDisplayBlock[] = [];
  let i = 0;

  while (i < items.length) {
    const cur = items[i];

    if (cur.kind === 'thought') {
      const group: Array<Extract<AcpTimelineItem, { kind: 'thought' }>> = [cur];
      while (i + 1 < items.length && items[i + 1].kind === 'thought') {
        i += 1;
        group.push(items[i] as Extract<AcpTimelineItem, { kind: 'thought' }>);
      }
      const combined = group.map((g) => g.text).join('\n');
      const { lineCount, preview } = buildThoughtPreview(combined);
      blocks.push({
        id: `thought-group-${group[0].id}`,
        kind: 'thought_group',
        text: combined,
        lineCount,
        preview,
        ts: group[group.length - 1].ts,
      });
      i += 1;
      continue;
    }

    if (cur.kind === 'tool') {
      const steps: Array<Extract<AcpTimelineItem, { kind: 'tool' }>> = [cur];
      while (i + 1 < items.length && items[i + 1].kind === 'tool') {
        i += 1;
        steps.push(items[i] as Extract<AcpTimelineItem, { kind: 'tool' }>);
      }
      blocks.push({
        id: `tool-group-${steps[0].id}`,
        kind: 'tool_group',
        steps,
        summaryText: summarizeToolSteps(steps, locale),
        isRunning: steps.some((s) => isToolRunningStatus(s.status)),
        hasFailure: steps.some((s) => isToolFailedStatus(s.status)),
        ts: steps[steps.length - 1].ts,
      });
      i += 1;
      continue;
    }

    if (cur.kind === 'user') {
      const cleanText = stripInjectedAcpPromptContext(cur.text);
      blocks.push(cleanText === cur.text ? cur : { ...cur, text: cleanText });
    } else {
      blocks.push(cur);
    }
    i += 1;
  }

  return blocks;
}
