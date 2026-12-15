import React from 'react';
import type {
  RichBlock,
  RichCalloutBlock,
  RichGridBlock,
  RichKpiBlock,
  RichMarkdownBlock,
  RichProgressBlock,
  RichRowBlock,
  RichSketchBlock,
  RichTabsBlock,
  WidgetBundle,
} from '@contracts';
import type { SemanticCardSummaryModel } from '@features/canvas';

type SemanticCardTone = SemanticCardSummaryModel['tone'];
import { getCurrentLocale, getDictionary, resolveWidgetName, type ResolvedLocale } from '@shared/i18n';
import { firstMeaningfulSentence, truncateText } from '@shared/lib/textSummary';
import type { ConfigReadinessResult } from '../catalog/configSchema';
import { coerceRichBlocks } from '../renderers/schemaBlocks';

export const WidgetAlertGlyph: React.FC = () => (
  <svg width={24} height={24} viewBox="0 0 24 24" fill="none" aria-hidden="true">
    <path
      d="M12 3.5 21 19.5H3L12 3.5Z"
      stroke="currentColor"
      strokeWidth="2.1"
      strokeLinejoin="round"
    />
    <path d="M12 10v4.2" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" />
    <circle cx="12" cy="16.8" r="1.1" fill="currentColor" />
  </svg>
);

export const WidgetMonitorGlyph: React.FC = () => (
  <svg width={24} height={24} viewBox="0 0 24 24" fill="none" aria-hidden="true">
    <path
      d="M3.5 12h4l2.3-5 4.2 10 2.5-5h4"
      stroke="currentColor"
      strokeWidth="2.1"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

function asRecord(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  return raw as Record<string, unknown>;
}

export function findFirstSchemaMetric(
  blocks: readonly RichBlock[],
): { value: string; label: string } | null {
  for (const blk of blocks) {
    if (!blk || typeof blk !== 'object') continue;
    if (blk.type === 'kpi') {
      const kpi = blk as RichKpiBlock;
      if (Array.isArray(kpi.items) && kpi.items.length > 0) {
        const first = kpi.items.find(
          (item) =>
            item &&
            typeof item.label === 'string' &&
            (typeof item.value === 'string' || typeof item.value === 'number'),
        );
        if (first) {
          const valText = first.unit ? `${first.value} ${first.unit}` : String(first.value);
          return { value: truncateText(valText, 24), label: truncateText(first.label || '', 32) };
        }
      } else if (
        typeof kpi.label === 'string' &&
        (typeof kpi.value === 'string' || typeof kpi.value === 'number')
      ) {
        const valText = kpi.unit ? `${kpi.value} ${kpi.unit}` : String(kpi.value);
        return { value: truncateText(valText, 24), label: truncateText(kpi.label || '', 32) };
      }
    }
    if (blk.type === 'progress') {
      const progress = blk as RichProgressBlock;
      if (typeof progress.value === 'number') {
        const max = typeof progress.max === 'number' && progress.max > 0 ? progress.max : 100;
        const pct = Math.round((progress.value / max) * 100);
        const valText = progress.valueLabel?.trim() || `${pct}%`;
        return { value: truncateText(valText, 24), label: truncateText(progress.label || '', 32) };
      }
    }
    if (blk.type === 'row' || blk.type === 'grid') {
      const container = blk as RichRowBlock | RichGridBlock;
      const found = findFirstSchemaMetric(container.children ?? []);
      if (found) return found;
    }
    if (blk.type === 'tabs') {
      const tabs = blk as RichTabsBlock;
      if (Array.isArray(tabs.tabs) && tabs.tabs.length > 0) {
        const found = findFirstSchemaMetric(tabs.tabs[0]?.blocks ?? []);
        if (found) return found;
      }
    }
  }
  return null;
}

export function findFirstMarkdownOrCallout(blocks: readonly RichBlock[]): string {
  for (const blk of blocks) {
    if (!blk || typeof blk !== 'object') continue;
    if (blk.type === 'callout') {
      const callout = blk as RichCalloutBlock;
      const text = [callout.title?.trim(), callout.detail?.trim()].filter(Boolean).join(' · ');
      if (text) return firstMeaningfulSentence(text, 108);
    }
    if (blk.type === 'markdown') {
      const md = blk as RichMarkdownBlock;
      if (typeof md.content === 'string' && md.content.trim()) {
        const sentence = firstMeaningfulSentence(md.content, 108);
        if (sentence) return sentence;
      }
    }
    if (blk.type === 'sketch') {
      const sketch = blk as RichSketchBlock;
      const title = typeof sketch.title === 'string' ? sketch.title.trim() : '';
      const sub = typeof sketch.subtitle === 'string' ? sketch.subtitle.trim() : '';
      const text = [title, sub].filter(Boolean).join(' · ');
      if (text) return firstMeaningfulSentence(text, 108);
    }
    if (blk.type === 'row' || blk.type === 'grid') {
      const container = blk as RichRowBlock | RichGridBlock;
      const found = findFirstMarkdownOrCallout(container.children ?? []);
      if (found) return found;
    }
  }
  return '';
}

function classifyWidgetStateTone(
  widgetState: Record<string, unknown>,
  hasAlert: boolean,
  needsSetup: boolean,
): SemanticCardTone {
  if (hasAlert) return 'danger';
  const rawTokens = [widgetState.status, widgetState.badgeTone, widgetState.badge]
    .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
    .map((v) => v.trim().toLowerCase());

  for (const token of rawTokens) {
    if (
      token === 'error' ||
      token === 'danger' ||
      token === 'down' ||
      token === 'failed' ||
      token === 'critical' ||
      token === '异常'
    ) {
      return 'danger';
    }
  }
  for (const token of rawTokens) {
    if (
      token === 'warning' ||
      token === 'warn' ||
      token === 'degraded' ||
      token === 'pending' ||
      token.includes('dirty') ||
      token === '降级'
    ) {
      return 'warning';
    }
  }
  if (needsSetup) return 'warning';
  for (const token of rawTokens) {
    if (token === 'running' || token === 'active' || token === 'focus') {
      return 'accent';
    }
  }
  for (const token of rawTokens) {
    if (
      token === 'ok' ||
      token === 'healthy' ||
      token === 'success' ||
      token === 'pass' ||
      token === 'passed' ||
      token === '健康'
    ) {
      return 'success';
    }
  }
  return 'neutral';
}

function formatSecondsCompact(sec: number): string {
  const safe = Math.max(0, Math.round(sec));
  const mins = Math.floor(safe / 60);
  const rem = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

export interface ExtractWidgetSemanticModelInput {
  bundle: WidgetBundle;
  widgetState?: Record<string, unknown>;
  hasAlert?: boolean;
  readiness?: ConfigReadinessResult;
  locale?: ResolvedLocale;
}

export function extractWidgetSemanticModel({
  bundle,
  widgetState = {},
  hasAlert = false,
  readiness,
  locale = getCurrentLocale(),
}: ExtractWidgetSemanticModelInput): SemanticCardSummaryModel {
  const dict = getDictionary(locale);
  const sz = dict.semanticZoom;
  const manifest = bundle.package.manifest;
  const needsSetup = readiness ? !readiness.ready : false;
  const title = resolveWidgetName(manifest, locale);
  const tone = classifyWidgetStateTone(widgetState, hasAlert, needsSetup);
  const iconKind = hasAlert ? 'widget-alert' : 'widget-monitor';

  const blocks = coerceRichBlocks(widgetState.blocks);
  const metricsArr = Array.isArray(widgetState.metrics) ? widgetState.metrics : [];
  const firstMetricRow = asRecord(metricsArr[0]);
  const itemsArr = Array.isArray(widgetState.items) ? widgetState.items : [];
  const firstFeedItem = asRecord(itemsArr[0]);

  let primaryMetricValue: string | null = null;
  let primaryMetricLabel: string | null = null;

  const firstSchemaKpi = findFirstSchemaMetric(blocks);
  if (firstSchemaKpi) {
    primaryMetricValue = firstSchemaKpi.value;
    primaryMetricLabel = firstSchemaKpi.label || null;
  } else if (
    firstMetricRow &&
    typeof firstMetricRow.value === 'string' &&
    typeof firstMetricRow.label === 'string'
  ) {
    primaryMetricValue = truncateText(firstMetricRow.value, 24);
    primaryMetricLabel = truncateText(firstMetricRow.label, 32);
  } else if (typeof widgetState.value === 'number' && Number.isFinite(widgetState.value)) {
    const unit = typeof widgetState.unit === 'string' ? widgetState.unit.trim() : '';
    const isPercentWidget = manifest.id.includes('pulse-radar') || unit === '%';
    primaryMetricValue = isPercentWidget
      ? `${Math.round(widgetState.value)}%`
      : unit
        ? `${Math.round(widgetState.value * 10) / 10} ${unit}`
        : `${Math.round(widgetState.value * 10) / 10}`;
    primaryMetricLabel =
      typeof widgetState.title === 'string' && widgetState.title.trim()
        ? truncateText(widgetState.title.trim(), 28)
        : null;
  } else if (typeof widgetState.diskPercent === 'number' && Number.isFinite(widgetState.diskPercent)) {
    primaryMetricValue = `${Math.round(widgetState.diskPercent)}%`;
    if (typeof widgetState.batteryPercent === 'number' && Number.isFinite(widgetState.batteryPercent)) {
      primaryMetricLabel = `${Math.round(widgetState.batteryPercent)}%`;
    }
  } else if (typeof widgetState.remainingSec === 'number' && Number.isFinite(widgetState.remainingSec)) {
    primaryMetricValue = formatSecondsCompact(widgetState.remainingSec);
    primaryMetricLabel =
      typeof widgetState.label === 'string' && widgetState.label.trim()
        ? truncateText(widgetState.label.trim(), 28)
        : null;
  } else if (typeof widgetState.statusCode === 'number' && Number.isFinite(widgetState.statusCode)) {
    primaryMetricValue = String(widgetState.statusCode);
  } else if (typeof widgetState.totalRunning === 'number' && Number.isFinite(widgetState.totalRunning)) {
    primaryMetricValue = String(widgetState.totalRunning);
  }

  const rawBadge =
    typeof widgetState.badge === 'string' &&
    widgetState.badge.trim() &&
    widgetState.badge.trim().toLowerCase() !== 'ready'
      ? truncateText(widgetState.badge.trim(), 24)
      : null;

  const badgeLabel = hasAlert
    ? sz.widgetAlertActive
    : needsSetup
      ? sz.widgetNeedsSetup
      : rawBadge;

  const subtitle =
    typeof widgetState.subtitle === 'string' ? widgetState.subtitle.trim() : '';
  const feedTitle =
    firstFeedItem && typeof firstFeedItem.title === 'string' ? firstFeedItem.title.trim() : '';
  const hasAnyState = Object.keys(widgetState).length > 0;

  const summaryText =
    firstMeaningfulSentence(subtitle || feedTitle, 96) ||
    findFirstMarkdownOrCallout(blocks) ||
    (needsSetup ? sz.widgetNeedsSetup : hasAnyState ? sz.widgetReadyFallback : sz.widgetWaitingData);

  return {
    category: 'widget',
    tone,
    iconKind,
    icon: hasAlert ? <WidgetAlertGlyph /> : <WidgetMonitorGlyph />,
    title,
    badgeLabel,
    secondaryBadgeLabel: null,
    summaryText,
    primaryMetricValue,
    primaryMetricLabel,
    metaText: null,
  };
}
