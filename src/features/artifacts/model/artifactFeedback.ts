import type {
  AcpSessionCardRecord,
  ArtifactAcpFeedbackProposal,
  ArtifactLiveProposal,
  WidgetManifest,
} from '@contracts';
import { getCurrentLocale, getDictionary, type ResolvedLocale } from '@shared/i18n';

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
