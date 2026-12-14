import {
  normalizeCalloutBlock,
  normalizeKpiBlock,
  type ConfigReadinessResult,
  type SchemaBlock,
} from '@features/widgets';
import type { AcpSessionCardRecord, RenderedBox, WidgetArtifactKind, WidgetBundle } from '@contracts';
import { getCurrentLocale, getDictionary, resolveWidgetName, type ResolvedLocale } from '@shared/i18n';
import {
  deriveDefaultAcpCardTitle,
  extractCwdName,
  getAcpStatusMeta,
  getPendingPermissions,
  type AcpSessionRuntimeState,
} from '@features/agent';
import { getArtifactKindBadgeLabel, getArtifactLiveStatus } from '@features/artifacts';
import { extractGraphSnapshotFromState } from '@features/artifacts';
import {
  computeCenterOnBoxViewport,
  FIT_MIN_SCALE,
  MAX_SCALE,
  MIN_SCALE,
  type FitToViewOptions,
  type ViewportState,
} from './Viewport';

export type SemanticZoomLod = 'detail' | 'summary' | 'overview';
export type SemanticCardTone =
  | 'accent'
  | 'warning'
  | 'danger'
  | 'success'
  | 'artifact'
  | 'neutral';
export type SemanticCardCategory = 'acp' | 'artifact' | 'widget';
export type SemanticIconKind =
  | 'acp-running'
  | 'acp-waiting'
  | 'acp-error'
  | 'acp-unread'
  | 'acp-idle'
  | 'artifact-graph'
  | 'artifact-rich'
  | 'artifact-markdown'
  | 'artifact-pr'
  | 'artifact-html'
  | 'widget-alert'
  | 'widget-monitor';

export const SEMANTIC_ZOOM_DETAIL_DEFAULT_MIN = 0.55;
export const SEMANTIC_ZOOM_DETAIL_EXIT_BELOW = 0.52;
export const SEMANTIC_ZOOM_DETAIL_ENTER_ABOVE = 0.56;

export const SEMANTIC_ZOOM_SUMMARY_DEFAULT_MIN = 0.28;
export const SEMANTIC_ZOOM_OVERVIEW_ENTER_BELOW = 0.26;
export const SEMANTIC_ZOOM_OVERVIEW_EXIT_ABOVE = 0.3;

export interface SemanticZoomCompensation {
  lod: SemanticZoomLod;
  scale: number;
  titleFontPx: number;
  summaryFontPx: number;
  badgeFontPx: number;
  metricFontPx: number;
  iconPx: number;
  paddingPx: number;
}

export interface SemanticCardSummaryModel {
  category: SemanticCardCategory;
  tone: SemanticCardTone;
  iconKind: SemanticIconKind;
  title: string;
  badgeLabel: string | null;
  secondaryBadgeLabel: string | null;
  summaryText: string;
  primaryMetricValue: string | null;
  primaryMetricLabel: string | null;
  metaText: string | null;
}

function clampNumber(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function round2(value: number): number {
  const rounded = Math.round(value * 100) / 100;
  return rounded === 0 ? 0 : rounded;
}

function collapseWhitespace(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim();
}

function stripLightMarkdown(raw: string): string {
  return collapseWhitespace(
    raw
      .replace(/```[\s\S]*?```/g, ' ')
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/^#{1,6}\s+/gm, '')
      .replace(/^>\s?/gm, '')
      .replace(/^[-*+]\s+/gm, '')
      .replace(/[*_`~]/g, ''),
  );
}

function truncateText(raw: string, maxChars: number): string {
  const clean = collapseWhitespace(raw);
  if (!clean) return '';
  const chars = Array.from(clean);
  if (chars.length <= maxChars) return clean;
  return `${chars.slice(0, Math.max(1, maxChars - 1)).join('').trimEnd()}…`;
}

function firstMeaningfulSentence(raw: string, maxChars = 110): string {
  const stripped = stripLightMarkdown(raw);
  if (!stripped) return '';
  const match = stripped.match(/^.+?[。！？.!?](?=\s|$)/);
  const candidate = match ? match[0] : stripped;
  return truncateText(candidate, maxChars);
}

/**
 * Resolve the current semantic zoom LOD tier (`detail` / `summary` / `overview`)
 * with hysteresis around boundaries to prevent flickering while zooming near cutoffs.
 */
export function resolveSemanticZoomLod(
  scale: number,
  previousLod?: SemanticZoomLod,
): SemanticZoomLod {
  if (!Number.isFinite(scale) || scale <= 0) {
    return previousLod ?? 'detail';
  }

  if (!previousLod) {
    if (scale >= SEMANTIC_ZOOM_DETAIL_DEFAULT_MIN) return 'detail';
    if (scale >= SEMANTIC_ZOOM_SUMMARY_DEFAULT_MIN) return 'summary';
    return 'overview';
  }

  switch (previousLod) {
    case 'detail':
      if (scale < SEMANTIC_ZOOM_OVERVIEW_ENTER_BELOW) return 'overview';
      if (scale < SEMANTIC_ZOOM_DETAIL_EXIT_BELOW) return 'summary';
      return 'detail';
    case 'summary':
      if (scale > SEMANTIC_ZOOM_DETAIL_ENTER_ABOVE) return 'detail';
      if (scale < SEMANTIC_ZOOM_OVERVIEW_ENTER_BELOW) return 'overview';
      return 'summary';
    case 'overview':
      if (scale > SEMANTIC_ZOOM_DETAIL_ENTER_ABOVE) return 'detail';
      if (scale > SEMANTIC_ZOOM_OVERVIEW_EXIT_ABOVE) return 'summary';
      return 'overview';
  }
}

/**
 * Compute clamped inverse-scale typography & spacing metrics for summary / overview LODs
 * so labels remain crisp at 12%–55% zoom without overflowing compact card bounds.
 */
export function computeSemanticZoomCompensation(
  scale: number,
  lod: SemanticZoomLod,
  cardSize?: { width?: number; height?: number },
): SemanticZoomCompensation {
  const safeScale = Number.isFinite(scale) && scale > 0
    ? clampNumber(scale, Math.min(FIT_MIN_SCALE, MIN_SCALE), MAX_SCALE)
    : 1;

  if (lod === 'detail') {
    return {
      lod,
      scale: safeScale,
      titleFontPx: 13,
      summaryFontPx: 12,
      badgeFontPx: 10,
      metricFontPx: 22,
      iconPx: 16,
      paddingPx: 12,
    };
  }

  const cardH =
    typeof cardSize?.height === 'number' && Number.isFinite(cardSize.height) && cardSize.height > 0
      ? cardSize.height
      : null;

  if (lod === 'summary') {
    const rawMetric = clampNumber(round2(19 / safeScale), 24, 54);
    const metricFontPx = cardH
      ? round2(Math.min(rawMetric, Math.max(20, cardH * 0.25)))
      : rawMetric;
    const rawTitle = clampNumber(round2(13.5 / safeScale), 18, 44);
    const titleFontPx = cardH
      ? round2(Math.min(rawTitle, Math.max(18, cardH * 0.2)))
      : rawTitle;
    return {
      lod,
      scale: safeScale,
      titleFontPx,
      summaryFontPx: clampNumber(round2(11.5 / safeScale), 14, 34),
      badgeFontPx: clampNumber(round2(10 / safeScale), 12, 26),
      metricFontPx,
      iconPx: clampNumber(round2(15 / safeScale), 18, 38),
      paddingPx: clampNumber(round2(10 / safeScale), 12, 26),
    };
  }

  // 'overview' (L3 bird's-eye kanban tile)
  const rawOverviewTitle = clampNumber(round2(11.5 / safeScale), 30, 74);
  const titleFontPx = cardH
    ? round2(Math.min(rawOverviewTitle, Math.max(28, cardH * 0.34)))
    : rawOverviewTitle;
  const rawOverviewIcon = clampNumber(round2(14 / safeScale), 26, 56);
  const iconPx = cardH
    ? round2(Math.min(rawOverviewIcon, Math.max(22, cardH * 0.28)))
    : rawOverviewIcon;

  return {
    lod,
    scale: safeScale,
    titleFontPx,
    summaryFontPx: 0,
    badgeFontPx: 0,
    metricFontPx: 0,
    iconPx,
    paddingPx: clampNumber(round2(9 / safeScale), 12, 26),
  };
}

/**
 * Compute the target viewport for double-clicking a card in `summary` or `overview` LOD:
 * smoothly centers on the card inside the dock-free safe area at `1.0x` (or the largest
 * safe scale that fits the whole card inside the viewport).
 */
export function computeDiveInViewport(
  box: RenderedBox,
  containerSize: { width: number; height: number },
  options: FitToViewOptions = {},
): ViewportState {
  return computeCenterOnBoxViewport(
    box,
    containerSize,
    { offsetX: 0, offsetY: 0, scale: 1 },
    {
      ...options,
      minComfortScale: 1.0,
      maxComfortScale: 1.0,
    },
  );
}

export interface ExtractAcpSemanticModelInput {
  session: AcpSessionCardRecord;
  runtime: AcpSessionRuntimeState;
  linkedArtifactsTotal?: number;
  childCount?: number;
  locale?: ResolvedLocale;
}

export function extractAcpSemanticModel({
  session,
  runtime,
  linkedArtifactsTotal = 0,
  childCount = 0,
  locale = getCurrentLocale(),
}: ExtractAcpSemanticModelInput): SemanticCardSummaryModel {
  const dict = getDictionary(locale);
  const sz = dict.semanticZoom;
  const effectiveStatus = runtime.status ?? session.status;
  const pendingPermissions = getPendingPermissions(runtime);
  const hasPendingPermission = pendingPermissions.length > 0;
  const isUnreadDone = effectiveStatus === 'done' && Boolean(runtime.hasUnreadReply);
  const statusMeta = getAcpStatusMeta(effectiveStatus, hasPendingPermission, locale, isUnreadDone);

  const defaultTitle = deriveDefaultAcpCardTitle(session.engine, session.cwd, locale);
  const title = session.title?.trim() || defaultTitle;

  let tone: SemanticCardTone = 'neutral';
  let iconKind: SemanticIconKind = 'acp-idle';
  if (effectiveStatus === 'error') {
    tone = 'danger';
    iconKind = 'acp-error';
  } else if (effectiveStatus === 'waiting' || hasPendingPermission) {
    tone = 'warning';
    iconKind = 'acp-waiting';
  } else if (effectiveStatus === 'running') {
    tone = 'accent';
    iconKind = 'acp-running';
  } else if (isUnreadDone) {
    tone = 'success';
    iconKind = 'acp-unread';
  }

  let summaryText = '';
  if (hasPendingPermission) {
    const permTitle = collapseWhitespace(pendingPermissions[0]?.title ?? '');
    summaryText = permTitle ? sz.acpPermissionPrefix(truncateText(permTitle, 80)) : statusMeta.label;
  } else if (effectiveStatus === 'error') {
    const lastErrItem = [...runtime.items].reverse().find((it) => it.kind === 'error');
    const errText =
      (lastErrItem && lastErrItem.kind === 'error' ? lastErrItem.summary : null) ??
      runtime.lastError ??
      session.lastError ??
      '';
    summaryText = errText ? truncateText(errText, 96) : sz.acpErrorFallback;
  } else {
    const items = runtime.items ?? [];
    for (let i = items.length - 1; i >= 0; i -= 1) {
      const item = items[i];
      if (item.kind === 'assistant' && item.text.trim()) {
        summaryText = firstMeaningfulSentence(item.text, 108);
        break;
      }
      if (item.kind === 'tool' && item.title.trim()) {
        summaryText = sz.acpToolPrefix(truncateText(item.title, 76));
        break;
      }
      if (item.kind === 'thought' && item.text.trim()) {
        summaryText = firstMeaningfulSentence(item.text, 96);
        break;
      }
      if (item.kind === 'user' && item.text.trim()) {
        summaryText = firstMeaningfulSentence(item.text, 96);
        break;
      }
    }
  }

  if (!summaryText) {
    summaryText = sz.acpEmptyProgress;
  }

  const metaParts: string[] = [];
  const cwdName = extractCwdName(session.cwd);
  if (cwdName) {
    metaParts.push(cwdName);
  }
  if (childCount > 0) {
    metaParts.push(sz.acpChildSessionsCount(childCount));
  }

  return {
    category: 'acp',
    tone,
    iconKind,
    title,
    badgeLabel: statusMeta.label,
    secondaryBadgeLabel: linkedArtifactsTotal > 0 ? sz.acpArtifactsCount(linkedArtifactsTotal) : null,
    summaryText,
    primaryMetricValue: null,
    primaryMetricLabel: null,
    metaText: metaParts.join(' · ') || null,
  };
}

function asRecord(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  return raw as Record<string, unknown>;
}

function findFirstSchemaMetric(
  blocks: readonly SchemaBlock[],
): { value: string; label: string } | null {
  for (const blk of blocks) {
    if (!blk || typeof blk !== 'object') continue;
    if (blk.type === 'kpi') {
      const normalizedKpi = normalizeKpiBlock(blk);
      if (normalizedKpi?.kind === 'single') {
        const { item } = normalizedKpi;
        if (typeof item.value === 'string' || typeof item.value === 'number') {
          const valText = item.unit ? `${item.value} ${item.unit}` : String(item.value);
          return { value: truncateText(valText, 24), label: truncateText(item.label || '', 32) };
        }
      } else if (normalizedKpi?.kind === 'group' && normalizedKpi.items.length > 0) {
        const first = normalizedKpi.items[0];
        const valText = first.unit ? `${first.value} ${first.unit}` : String(first.value);
        return { value: truncateText(valText, 24), label: truncateText(first.label || '', 32) };
      }
    }
    if (blk.type === 'progress' && typeof blk.value === 'number') {
      const max = typeof blk.max === 'number' && blk.max > 0 ? blk.max : 100;
      const pct = Math.round((blk.value / max) * 100);
      const valText = blk.valueLabel?.trim() || `${pct}%`;
      return { value: truncateText(valText, 24), label: truncateText(blk.label || '', 32) };
    }
    if (blk.type === 'row' || blk.type === 'grid') {
      const nested = [...(blk.children ?? []), ...(blk.blocks ?? [])];
      const found = findFirstSchemaMetric(nested);
      if (found) return found;
    }
    if (blk.type === 'tabs' && Array.isArray(blk.tabs) && blk.tabs.length > 0) {
      const found = findFirstSchemaMetric(blk.tabs[0]?.blocks ?? []);
      if (found) return found;
    }
  }
  return null;
}

function findFirstMarkdownOrCallout(blocks: readonly SchemaBlock[]): string {
  for (const blk of blocks) {
    if (!blk || typeof blk !== 'object') continue;
    if (blk.type === 'callout') {
      const normalizedCallout = normalizeCalloutBlock(blk);
      if (normalizedCallout) {
        const text = [normalizedCallout.title, normalizedCallout.detail].filter(Boolean).join(' · ');
        if (text) return firstMeaningfulSentence(text, 108);
      }
    }
    if (blk.type === 'markdown' && typeof blk.content === 'string' && blk.content.trim()) {
      const sentence = firstMeaningfulSentence(blk.content, 108);
      if (sentence) return sentence;
    }
    if (blk.type === 'sketch') {
      const title = typeof blk.title === 'string' ? blk.title.trim() : '';
      const sub = typeof blk.subtitle === 'string' ? blk.subtitle.trim() : '';
      const text = [title, sub].filter(Boolean).join(' · ');
      if (text) return firstMeaningfulSentence(text, 108);
    }
    if (blk.type === 'row' || blk.type === 'grid') {
      const found = findFirstMarkdownOrCallout([...(blk.children ?? []), ...(blk.blocks ?? [])]);
      if (found) return found;
    }
  }
  return '';
}

function mapArtifactKindToIcon(kind: WidgetArtifactKind): SemanticIconKind {
  switch (kind) {
    case 'graph':
      return 'artifact-graph';
    case 'pr':
      return 'artifact-pr';
    case 'markdown':
      return 'artifact-markdown';
    case 'html':
      return 'artifact-html';
    case 'rich':
    default:
      return 'artifact-rich';
  }
}

export interface ExtractArtifactSemanticModelInput {
  bundle: WidgetBundle;
  widgetState?: Record<string, unknown>;
  hasAlert?: boolean;
  locale?: ResolvedLocale;
}

export function extractArtifactSemanticModel({
  bundle,
  widgetState = {},
  hasAlert = false,
  locale = getCurrentLocale(),
}: ExtractArtifactSemanticModelInput): SemanticCardSummaryModel {
  const dict = getDictionary(locale);
  const sz = dict.semanticZoom;
  const manifest = bundle.package.manifest;
  const artifact = manifest.artifact;
  const kind: WidgetArtifactKind = artifact?.kind ?? 'rich';
  const liveStatus = getArtifactLiveStatus(artifact);
  const title = resolveWidgetName(manifest, locale);
  const kindLabel = getArtifactKindBadgeLabel(kind, locale);

  let tone: SemanticCardTone = 'artifact';
  if (hasAlert) {
    tone = 'danger';
  } else if (liveStatus === 'pending_approval') {
    tone = 'warning';
  } else if (liveStatus === 'active') {
    tone = 'accent';
  }

  const secondaryBadgeLabel =
    liveStatus === 'active'
      ? sz.artifactLiveActive
      : liveStatus === 'pending_approval'
        ? sz.artifactLivePending
        : null;

  const blocks = Array.isArray(widgetState.blocks) ? (widgetState.blocks as SchemaBlock[]) : [];
  const subtitle = typeof widgetState.subtitle === 'string' ? widgetState.subtitle.trim() : '';
  const stateBadge =
    typeof widgetState.badge === 'string' && widgetState.badge.trim()
      ? widgetState.badge.trim()
      : null;

  let summaryText = '';
  let primaryMetricValue: string | null = null;
  let primaryMetricLabel: string | null = null;
  let metaText: string | null = null;

  if (kind === 'graph') {
    const snapshot = extractGraphSnapshotFromState(widgetState, artifact?.artifactId);
    const nodes = snapshot?.projection.nodes ?? [];
    const steps = snapshot?.projection.totalSteps ?? 0;
    const statsLabel = sz.artifactGraphStats(nodes.length, steps);
    primaryMetricValue = `${nodes.length}`;
    primaryMetricLabel = statsLabel;

    const milestones = snapshot?.projection.milestones ?? [];
    const latestMilestone = milestones[milestones.length - 1];
    const activeNode =
      nodes.find((n) => n.status === 'active' || n.status === 'decided') ??
      nodes[nodes.length - 1];
    summaryText =
      truncateText(
        latestMilestone?.title ||
          snapshot?.projection.lastStep?.note ||
          activeNode?.title ||
          subtitle ||
          statsLabel,
        104,
      ) || statsLabel;
    metaText = statsLabel;
  } else if (kind === 'pr') {
    const pr = asRecord(widgetState.pr);
    const statusText = typeof pr?.status === 'string' ? pr.status.trim() : stateBadge ?? '';
    const branchText = typeof pr?.branch === 'string' ? pr.branch.trim() : '';
    const ciText = typeof pr?.ci === 'string' ? pr.ci.trim() : '';
    const prSummary = typeof pr?.summary === 'string' ? pr.summary.trim() : '';
    const filesChanged = typeof pr?.filesChanged === 'number' ? pr.filesChanged : null;
    const additions = typeof pr?.additions === 'number' ? pr.additions : null;
    const deletions = typeof pr?.deletions === 'number' ? pr.deletions : null;

    if (additions !== null || deletions !== null) {
      primaryMetricValue = `+${additions ?? 0} -${deletions ?? 0}`;
      primaryMetricLabel = statusText || branchText || kindLabel;
    } else if (statusText) {
      primaryMetricValue = truncateText(statusText.toUpperCase(), 18);
      primaryMetricLabel = branchText || kindLabel;
    }

    const changeLine =
      filesChanged !== null || additions !== null || deletions !== null
        ? sz.artifactPrChanges(filesChanged ?? 0, additions ?? 0, deletions ?? 0)
        : '';
    summaryText =
      firstMeaningfulSentence(prSummary || subtitle || changeLine || ciText, 108) ||
      sz.artifactPrFallback;
    metaText = [branchText, ciText].filter(Boolean).join(' · ') || null;
  } else if (kind === 'markdown') {
    const rawMd =
      typeof widgetState.markdown === 'string'
        ? widgetState.markdown
        : typeof widgetState.content === 'string'
          ? widgetState.content
          : '';
    summaryText =
      firstMeaningfulSentence(rawMd, 112) ||
      findFirstMarkdownOrCallout(blocks) ||
      firstMeaningfulSentence(subtitle, 104) ||
      sz.artifactMarkdownFallback;
    metaText = stateBadge;
  } else if (kind === 'html') {
    const htmlSummary =
      typeof widgetState.summary === 'string' ? widgetState.summary.trim() : '';
    const localeDesc = manifest.i18n?.[locale]?.description ?? '';
    summaryText =
      firstMeaningfulSentence(subtitle || htmlSummary || localeDesc, 108) ||
      sz.artifactHtmlFallback;
    metaText = stateBadge;
  } else {
    // 'rich'
    const firstKpi = findFirstSchemaMetric(blocks);
    const metricsArr = Array.isArray(widgetState.metrics) ? widgetState.metrics : [];
    const firstMetricRow = asRecord(metricsArr[0]);
    if (firstKpi) {
      primaryMetricValue = firstKpi.value;
      primaryMetricLabel = firstKpi.label || null;
    } else if (
      firstMetricRow &&
      typeof firstMetricRow.label === 'string' &&
      typeof firstMetricRow.value === 'string'
    ) {
      primaryMetricValue = truncateText(firstMetricRow.value, 24);
      primaryMetricLabel = truncateText(firstMetricRow.label, 32);
    }

    summaryText =
      firstMeaningfulSentence(subtitle, 104) ||
      findFirstMarkdownOrCallout(blocks) ||
      (primaryMetricLabel && primaryMetricValue
        ? `${primaryMetricLabel}: ${primaryMetricValue}`
        : '') ||
      sz.artifactRichFallback;
    metaText = stateBadge;
  }

  return {
    category: 'artifact',
    tone,
    iconKind: mapArtifactKindToIcon(kind),
    title,
    badgeLabel: kindLabel,
    secondaryBadgeLabel,
    summaryText,
    primaryMetricValue,
    primaryMetricLabel,
    metaText,
  };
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
  const iconKind: SemanticIconKind = hasAlert ? 'widget-alert' : 'widget-monitor';

  const blocks = Array.isArray(widgetState.blocks) ? (widgetState.blocks as SchemaBlock[]) : [];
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
    title,
    badgeLabel,
    secondaryBadgeLabel: null,
    summaryText,
    primaryMetricValue,
    primaryMetricLabel,
    metaText: null,
  };
}
