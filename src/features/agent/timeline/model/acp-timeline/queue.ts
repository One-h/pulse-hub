import type { AcpDispatchSource, AcpPromptAttachment, AcpQueuedPromptItem } from '@contracts';
import { getCurrentLocale, getDictionary, type ResolvedLocale } from '@shared/i18n';
import {
  appendUserPrompt,
  dequeuePromptAt,
  promoteQueuedPromptAt,
} from '@shared/lib/acpPrimitives';
import type { AcpSessionRuntimeState } from './types';

export { appendUserPrompt, dequeuePromptAt, promoteQueuedPromptAt };

export function formatDispatchSourceLabel(
  source: AcpDispatchSource | null | undefined,
  locale: ResolvedLocale = getCurrentLocale(),
): string | null {
  if (!source) return null;
  const s = getDictionary(locale).acpSession;
  if (source.kind === 'app_restart' || source.kind === 'app_restart_resume') {
    return s.resumedOnRestartSource;
  }
  const sid = source.sessionId?.trim();
  const label = source.label?.trim();
  if (sid) {
    const target = label && label !== sid ? `${label} (${sid})` : sid;
    return s.dispatchedBySession(target);
  }
  if (label) {
    return s.dispatchedByLabel(label);
  }
  return s.dispatchedExternally;
}

export function enqueuePrompt(
  prev: AcpSessionRuntimeState,
  text: string,
  source: AcpDispatchSource | null = null,
  attachments?: AcpPromptAttachment[],
): AcpSessionRuntimeState {
  const clean = text.trim();
  const validAttachments = attachments && attachments.length > 0 ? attachments : null;
  if (!clean && !validAttachments) return prev;
  const nextSources = [
    ...(prev.queuedPromptSources ?? prev.queuedPrompts.map(() => null)),
    source,
  ];
  const nextAttachments = [
    ...(prev.queuedPromptAttachments ?? prev.queuedPrompts.map(() => null)),
    validAttachments,
  ];
  return {
    ...prev,
    queuedPrompts: [...prev.queuedPrompts, clean],
    ...(nextSources.some(Boolean) ? { queuedPromptSources: nextSources } : {}),
    ...(nextAttachments.some(Boolean) ? { queuedPromptAttachments: nextAttachments } : {}),
  };
}

export function applyQueuedPromptUpdate(
  prev: AcpSessionRuntimeState,
  queuedPrompts: readonly AcpQueuedPromptItem[],
): AcpSessionRuntimeState {
  const nextPrompts = queuedPrompts.map((q) => q.text);
  const nextSources = queuedPrompts.map((q) => q.source ?? null);
  const nextAttachments = queuedPrompts.map((q) =>
    q.attachments && q.attachments.length > 0 ? q.attachments : null,
  );
  return {
    ...prev,
    queuedPrompts: nextPrompts,
    queuedPromptSources: nextSources.some(Boolean) ? nextSources : undefined,
    queuedPromptAttachments: nextAttachments.some(Boolean) ? nextAttachments : undefined,
  };
}
