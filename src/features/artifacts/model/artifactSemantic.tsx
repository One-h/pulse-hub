import React from 'react';
import type { WidgetArtifactKind, WidgetBundle } from '@contracts';
import type { SemanticCardSummaryModel } from '@features/canvas';
import {
  widgetSchemaHelpers,
  type SchemaBlock,
} from '@features/widgets';
import { getCurrentLocale, getDictionary, resolveWidgetName, type ResolvedLocale } from '@shared/i18n';
import { firstMeaningfulSentence, truncateText } from '@shared/lib/textSummary';
import { extractGraphSnapshotFromState } from '../graph/model/artifactGraph';
import { getArtifactKindBadgeLabel, getArtifactLiveStatus } from './artifactDeliverables';

type SemanticCardTone = SemanticCardSummaryModel['tone'];

function asRecord(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  return raw as Record<string, unknown>;
}

function mapArtifactKindToIcon(kind: WidgetArtifactKind): string {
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

export const ArtifactSemanticGlyph: React.FC<{ iconKind: string }> = ({ iconKind }) => {
  const size = 24;
  switch (iconKind) {
    case 'artifact-graph':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <circle cx="6" cy="7" r="2.5" stroke="currentColor" strokeWidth="2" />
          <circle cx="18" cy="7" r="2.5" stroke="currentColor" strokeWidth="2" />
          <circle cx="12" cy="18" r="2.5" stroke="currentColor" strokeWidth="2" />
          <path
            d="M8.2 8.4 10.6 15.6M15.8 8.4 13.4 15.6M8.5 7h7"
            stroke="currentColor"
            strokeWidth="1.9"
            strokeLinecap="round"
          />
        </svg>
      );
    case 'artifact-pr':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <circle cx="7" cy="6.5" r="2.3" stroke="currentColor" strokeWidth="2" />
          <circle cx="7" cy="17.5" r="2.3" stroke="currentColor" strokeWidth="2" />
          <circle cx="17" cy="17.5" r="2.3" stroke="currentColor" strokeWidth="2" />
          <path
            d="M7 8.8v6.4M9.3 6.5h4.2a3.5 3.5 0 0 1 3.5 3.5v5.2"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
          />
        </svg>
      );
    case 'artifact-markdown':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <rect x="4.5" y="3.5" width="15" height="17" rx="2.5" stroke="currentColor" strokeWidth="2" />
          <path
            d="M8 9h8M8 13h8M8 17h5"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
          />
        </svg>
      );
    case 'artifact-html':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <rect x="3.5" y="4.5" width="17" height="15" rx="2.5" stroke="currentColor" strokeWidth="2" />
          <path
            d="m9.5 10-2.5 2.5L9.5 15M14.5 10l2.5 2.5-2.5 2.5"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );
    case 'artifact-rich':
    default:
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <rect x="3.5" y="4.5" width="17" height="15" rx="2.5" stroke="currentColor" strokeWidth="2" />
          <path
            d="M8 15v-3M12 15V9M16 15v-5"
            stroke="currentColor"
            strokeWidth="2.2"
            strokeLinecap="round"
          />
        </svg>
      );
  }
};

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
      widgetSchemaHelpers.findFirstMarkdownOrCallout(blocks) ||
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
    const firstKpi = widgetSchemaHelpers.findFirstSchemaMetric(blocks);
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
      widgetSchemaHelpers.findFirstMarkdownOrCallout(blocks) ||
      (primaryMetricLabel && primaryMetricValue
        ? `${primaryMetricLabel}: ${primaryMetricValue}`
        : '') ||
      sz.artifactRichFallback;
    metaText = stateBadge;
  }

  const iconKind = mapArtifactKindToIcon(kind);

  return {
    category: 'artifact',
    tone,
    iconKind,
    icon: <ArtifactSemanticGlyph iconKind={iconKind} />,
    title,
    badgeLabel: kindLabel,
    secondaryBadgeLabel,
    summaryText,
    primaryMetricValue,
    primaryMetricLabel,
    metaText,
  };
}
