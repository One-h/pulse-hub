import React from 'react';
import type { AcpSessionCardRecord } from '@contracts';
import type { SemanticCardSummaryModel } from '@features/canvas';

type SemanticCardTone = SemanticCardSummaryModel['tone'];
import { getCurrentLocale, getDictionary, type ResolvedLocale } from '@shared/i18n';
import {
  collapseWhitespace,
  firstMeaningfulSentence,
  truncateText,
} from '@shared/lib/textSummary';
import {
  deriveDefaultAcpCardTitle,
  extractCwdName,
  getAcpStatusMeta,
  getPendingPermissions,
  type AcpSessionRuntimeState,
} from '../../timeline/model/acpSessionTimeline';

export const AcpSemanticGlyph: React.FC<{ iconKind: string }> = ({ iconKind }) => {
  const size = 24;
  switch (iconKind) {
    case 'acp-running':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path
            d="M12 3.5l1.9 4.7 4.7 1.9-4.7 1.9-1.9 4.7-1.9-4.7-4.7-1.9 4.7-1.9L12 3.5Z"
            fill="currentColor"
          />
          <circle cx="18.5" cy="18.5" r="2.2" fill="currentColor" opacity="0.75" />
        </svg>
      );
    case 'acp-waiting':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <circle cx="12" cy="12" r="8.5" stroke="currentColor" strokeWidth="2.1" />
          <path
            d="M12 7.5v4.8l3.2 2"
            stroke="currentColor"
            strokeWidth="2.1"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );
    case 'acp-error':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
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
    case 'acp-unread':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <circle cx="12" cy="12" r="8.5" stroke="currentColor" strokeWidth="2.1" />
          <path
            d="m8.2 12.2 2.6 2.6 5-5.2"
            stroke="currentColor"
            strokeWidth="2.1"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );
    case 'acp-idle':
    default:
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path
            d="M5 6.5A2.5 2.5 0 0 1 7.5 4h9A2.5 2.5 0 0 1 19 6.5v7A2.5 2.5 0 0 1 16.5 16H10l-4.2 3.6c-.4.3-.8.1-.8-.4V6.5Z"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinejoin="round"
          />
          <circle cx="9.5" cy="10" r="1.2" fill="currentColor" />
          <circle cx="14.5" cy="10" r="1.2" fill="currentColor" />
        </svg>
      );
  }
};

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
  let iconKind = 'acp-idle';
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
    icon: <AcpSemanticGlyph iconKind={iconKind} />,
    title,
    badgeLabel: statusMeta.label,
    secondaryBadgeLabel: linkedArtifactsTotal > 0 ? sz.acpArtifactsCount(linkedArtifactsTotal) : null,
    summaryText,
    primaryMetricValue: null,
    primaryMetricLabel: null,
    metaText: metaParts.join(' · ') || null,
  };
}
