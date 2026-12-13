import type {
  AcpRoutingHistoryEntry,
  AcpSessionCardRecord,
  ArtifactAcpFeedbackProposal,
  ArtifactLiveProposal,
  NotificationRule,
  WidgetManifest,
  WidgetPackage,
} from '@contracts';
import { getCurrentLocale, getDictionary, type ResolvedLocale } from '@shared/i18n';
import { isActiveVisibleAcpSession } from '../../../canvas-runtime/acpLineage'; // TODO(#378)
import { DEFAULT_ACP_PROMPT_TEMPLATE } from './notificationRules';

export const ARTIFACT_FEEDBACK_RULE_ID_PREFIX = 'artifact-fb:';
export const DEFAULT_ACP_FEEDBACK_COOLDOWN_SEC = 60;

export function artifactFeedbackRuleId(widgetId: string, index: number): string {
  return `${ARTIFACT_FEEDBACK_RULE_ID_PREFIX}${widgetId}:${index}`;
}

export function isArtifactFeedbackRuleId(ruleId: string): boolean {
  return ruleId.startsWith(ARTIFACT_FEEDBACK_RULE_ID_PREFIX);
}

export function isArtifactFeedbackRuleForWidget(ruleId: string, widgetId: string): boolean {
  if (!ruleId.startsWith(ARTIFACT_FEEDBACK_RULE_ID_PREFIX)) {
    return false;
  }
  const rest = ruleId.slice(ARTIFACT_FEEDBACK_RULE_ID_PREFIX.length);
  return rest.startsWith(`${widgetId}:`);
}

export function normalizeAcpFeedbackList(
  raw: ArtifactAcpFeedbackProposal | ArtifactAcpFeedbackProposal[] | null | undefined,
): ArtifactAcpFeedbackProposal[] {
  if (!raw) return [];
  if (Array.isArray(raw)) return raw.filter((item): item is ArtifactAcpFeedbackProposal => Boolean(item));
  return [raw];
}

export function resolvePrimaryFeedbackTopic(proposal: ArtifactLiveProposal): string {
  const firstSourceTopic = (proposal.sources ?? [])
    .map((s) => s.topic?.trim() ?? '')
    .find((t) => t.length > 0);
  if (firstSourceTopic) return firstSourceTopic;
  const firstTopic = (proposal.topics ?? [])
    .map((t) => t.trim())
    .find((t) => t.length > 0);
  return firstTopic ?? '';
}

export interface ArtifactLiveApprovalFeedbackItem {
  index: number;
  targetSessionId: string;
  targetSessionTitle: string;
  triggerSummary: string;
  cooldownSec: number;
  cooldownLabel: string;
  devMeta: string;
}

function resolveSessionTitle(
  sessionId: string,
  sessions: readonly AcpSessionCardRecord[],
  locale: ResolvedLocale,
): string {
  const cleanId = sessionId.trim();
  if (cleanId) {
    const matched = sessions.find((s) => s.sessionId === cleanId);
    if (matched?.title?.trim()) {
      return matched.title.trim();
    }
  }
  return getDictionary(locale).artifactCard.live.approvalFeedbackDefaultTarget;
}

export function describeArtifactFeedbackProposal(
  manifest: WidgetManifest,
  sessions: readonly AcpSessionCardRecord[],
  locale: ResolvedLocale = getCurrentLocale(),
): ArtifactLiveApprovalFeedbackItem[] {
  const proposal = manifest.artifact?.liveProposal;
  if (!proposal) return [];
  const entries = normalizeAcpFeedbackList(proposal.acpFeedback);
  if (entries.length === 0) return [];

  const liveCopy = getDictionary(locale).artifactCard.live;
  const defaultTopic = resolvePrimaryFeedbackTopic(proposal);
  const defaultSessionId = manifest.artifact?.sourceSessionId?.trim() ?? '';

  return entries.map((fb, index) => {
    const targetSessionId = fb.targetSessionId?.trim() || defaultSessionId;
    const targetSessionTitle = resolveSessionTitle(targetSessionId, sessions, locale);
    const topic = fb.topic?.trim() || defaultTopic;
    const cooldownSec =
      typeof fb.cooldownSec === 'number' && Number.isFinite(fb.cooldownSec) && fb.cooldownSec >= 0
        ? Math.round(fb.cooldownSec)
        : DEFAULT_ACP_FEEDBACK_COOLDOWN_SEC;
    const conditions = fb.conditions ?? [];
    const customSummary = fb.summary?.trim();
    const triggerSummary = customSummary
      ? customSummary
      : conditions.length > 0
        ? liveCopy.approvalFeedbackTriggerFiltered(conditions.length)
        : liveCopy.approvalFeedbackTriggerOnUpdate;
    const cooldownLabel =
      cooldownSec > 0
        ? liveCopy.approvalFeedbackCooldown(cooldownSec)
        : liveCopy.approvalFeedbackNoCooldown;

    const devParts = [
      `routeToAcpSession`,
      `topic=${topic || '(default)'}`,
      `target=${targetSessionId || '(sourceSessionId)'}`,
      `cooldown=${cooldownSec}s`,
    ];
    if (conditions.length > 0) {
      devParts.push(`conditions=${conditions.length}(${fb.matchMode ?? 'all'})`);
    }
    if (fb.dedupKeyTemplate?.trim()) {
      devParts.push(`dedupKeyTemplate=${fb.dedupKeyTemplate.trim()}`);
      if (fb.dedupTtlSec && fb.dedupTtlSec > 0) {
        devParts.push(`dedupTtl=${fb.dedupTtlSec}s`);
      }
    }

    return {
      index,
      targetSessionId,
      targetSessionTitle,
      triggerSummary,
      cooldownSec,
      cooldownLabel,
      devMeta: devParts.join(' · '),
    };
  });
}

export function buildPreviewManagedFeedbackRules(
  pkg: WidgetPackage,
  enabled = true,
  now = Date.now(),
): NotificationRule[] {
  const manifest = pkg.manifest;
  const artifact = manifest.artifact;
  const proposal = artifact?.liveProposal;
  if (!artifact || !proposal) return [];

  const entries = normalizeAcpFeedbackList(proposal.acpFeedback);
  if (entries.length === 0) return [];

  const defaultTopic = resolvePrimaryFeedbackTopic(proposal);
  const defaultSessionId = artifact.sourceSessionId?.trim() ?? '';
  const widgetId = manifest.id;
  const baseName = manifest.name.trim() || widgetId;

  const out: NotificationRule[] = [];
  entries.forEach((fb, index) => {
    const topic = fb.topic?.trim() || defaultTopic;
    const targetSessionId = fb.targetSessionId?.trim() || defaultSessionId;
    if (!topic || !targetSessionId) return;

    const cooldownSec =
      typeof fb.cooldownSec === 'number' && Number.isFinite(fb.cooldownSec) && fb.cooldownSec >= 0
        ? Math.round(fb.cooldownSec)
        : DEFAULT_ACP_FEEDBACK_COOLDOWN_SEC;

    const customSummary = fb.summary?.trim();
    const name = customSummary
      ? customSummary
      : entries.length > 1
        ? `${baseName} #${index + 1}`
        : baseName;

    out.push({
      id: artifactFeedbackRuleId(widgetId, index),
      name,
      enabled,
      topic,
      matchMode: fb.matchMode ?? 'all',
      conditions: [...(fb.conditions ?? [])],
      forSec: 0,
      cooldownSec,
      dedupKeyTemplate: fb.dedupKeyTemplate?.trim() || null,
      dedupTtlSec: typeof fb.dedupTtlSec === 'number' && fb.dedupTtlSec > 0 ? Math.round(fb.dedupTtlSec) : 0,
      actions: {
        routeToAcpSession: {
          enabled: true,
          targetSessionId,
          promptTemplate: fb.promptTemplate?.trim() || DEFAULT_ACP_PROMPT_TEMPLATE,
        },
      },
      sourceWidgetId: widgetId,
      createdAt: now,
      updatedAt: now,
    });
  });

  return out;
}

export type MonitorFeedbackPillStatus = 'active' | 'paused' | 'global_paused';

export interface MonitorFeedbackPillState {
  status: MonitorFeedbackPillStatus;
  enabled: boolean;
  targetSessionId: string;
  targetSessionTitle: string;
  targetSession: AcpSessionCardRecord | null;
  ruleCount: number;
  lastRoutedAt: number | null;
  devMeta: string;
}

export function deriveMonitorFeedbackPillState(params: {
  manifest: WidgetManifest;
  notificationRules: readonly NotificationRule[];
  acpRoutingHistory: readonly AcpRoutingHistoryEntry[];
  autoRoutingPaused: boolean;
  acpSessions: readonly AcpSessionCardRecord[];
  locale?: ResolvedLocale;
}): MonitorFeedbackPillState | null {
  const {
    manifest,
    notificationRules,
    acpRoutingHistory,
    autoRoutingPaused,
    acpSessions,
    locale = getCurrentLocale(),
  } = params;

  const artifact = manifest.artifact;
  if (!artifact) return null;

  const widgetId = manifest.id;
  const managedRules = notificationRules.filter((r) =>
    r.id ? isArtifactFeedbackRuleForWidget(r.id, widgetId) : false,
  );
  const proposedEntries = normalizeAcpFeedbackList(artifact.liveProposal?.acpFeedback);

  const isActiveLive = artifact.liveStatus === 'active';
  if (managedRules.length === 0 && !(isActiveLive && proposedEntries.length > 0)) {
    return null;
  }
  if (!isActiveLive && managedRules.every((r) => !r.enabled)) {
    return null;
  }

  const anyRuleEnabled = managedRules.some((r) => r.enabled);
  const status: MonitorFeedbackPillStatus = anyRuleEnabled
    ? autoRoutingPaused
      ? 'global_paused'
      : 'active'
    : 'paused';

  const primaryRule = managedRules.find((r) => r.enabled) ?? managedRules[0] ?? null;
  const primaryProposal = proposedEntries[0] ?? null;
  const targetSessionId =
    primaryRule?.actions?.routeToAcpSession?.targetSessionId?.trim() ||
    primaryProposal?.targetSessionId?.trim() ||
    artifact.sourceSessionId?.trim() ||
    '';

  const targetSessionRecord =
    targetSessionId.length > 0
      ? acpSessions.find((s) => s.sessionId === targetSessionId) ?? null
      : null;
  const targetSession =
    targetSessionRecord && isActiveVisibleAcpSession(targetSessionRecord)
      ? targetSessionRecord
      : null;
  const targetSessionTitle =
    targetSessionRecord?.title?.trim() ||
    getDictionary(locale).artifactCard.live.approvalFeedbackDefaultTarget;

  let lastRoutedAt: number | null = null;
  for (const entry of acpRoutingHistory) {
    if (
      entry.status === 'delivered' &&
      isArtifactFeedbackRuleForWidget(entry.ruleId, widgetId)
    ) {
      if (lastRoutedAt === null || entry.routedAt > lastRoutedAt) {
        lastRoutedAt = entry.routedAt;
      }
    }
  }

  const ruleCount = managedRules.length > 0 ? managedRules.length : proposedEntries.length;
  const primaryTopic =
    primaryRule?.topic ||
    primaryProposal?.topic?.trim() ||
    (artifact.liveProposal ? resolvePrimaryFeedbackTopic(artifact.liveProposal) : '');
  const devMeta = `rules=${ruleCount} · topic=${primaryTopic || '-'} · target=${targetSessionId || '-'}`;

  return {
    status,
    enabled: anyRuleEnabled,
    targetSessionId,
    targetSessionTitle,
    targetSession,
    ruleCount,
    lastRoutedAt,
    devMeta,
  };
}

export function formatFeedbackLastTime(
  ts: number,
  locale: ResolvedLocale = getCurrentLocale(),
  now = Date.now(),
): string {
  const live = getDictionary(locale).artifactCard.live;
  const diffSec = Math.max(0, Math.floor((now - ts) / 1000));
  if (diffSec < 60) {
    return live.feedbackPillLastJustNow;
  }
  const diffMins = Math.floor(diffSec / 60);
  if (diffMins < 60) {
    return live.feedbackPillLastMinutesAgo(diffMins);
  }
  const diffHours = Math.floor(diffMins / 60);
  return live.feedbackPillLastHoursAgo(diffHours);
}
