import type { AcpDispatchSource, AcpPromptAttachment } from '../../generated/protocol';
import { getCurrentLocale, getDictionary, type ResolvedLocale } from '../../i18n';
import type { AcpQueuedPromptItem, AcpSessionRuntimeState } from './types';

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

export function appendUserPrompt(
  prev: AcpSessionRuntimeState,
  text: string,
  ts = Date.now(),
  optionsOrLabel?:
    | string
    | {
        promptId?: string;
        source?: AcpDispatchSource | null;
        sourceLabel?: string | null;
        attachments?: AcpPromptAttachment[];
        keepStatus?: boolean;
      },
): AcpSessionRuntimeState {
  const clean = text.trim();
  const opts =
    typeof optionsOrLabel === 'string'
      ? { sourceLabel: optionsOrLabel }
      : (optionsOrLabel ?? {});
  const attachments = opts.attachments && opts.attachments.length > 0 ? opts.attachments : undefined;
  if (!clean && !attachments) return prev;
  if (
    opts.promptId &&
    prev.items.some((item) => item.kind === 'user' && item.promptId === opts.promptId)
  ) {
    return prev;
  }
  const cleanSourceLabel = opts.sourceLabel?.trim();
  const seq = prev.nextSeq;
  return {
    ...prev,
    status: opts.keepStatus ? prev.status : 'running',
    lastError: null,
    hasUnreadReply: false,
    nextSeq: seq + 1,
    items: [
      ...prev.items,
      {
        id: `u-${seq}`,
        kind: 'user',
        ...(opts.promptId ? { promptId: opts.promptId } : {}),
        text: clean,
        ...(opts.source ? { source: opts.source } : {}),
        ...(cleanSourceLabel ? { sourceLabel: cleanSourceLabel } : {}),
        ...(attachments ? { attachments } : {}),
        ts,
      },
    ],
  };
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

export function dequeuePromptAt(
  prev: AcpSessionRuntimeState,
  index: number,
): AcpSessionRuntimeState {
  if (index < 0 || index >= prev.queuedPrompts.length) return prev;
  const nextPrompts = prev.queuedPrompts.filter((_, i) => i !== index);
  const nextSources = prev.queuedPromptSources
    ? prev.queuedPromptSources.filter((_, i) => i !== index)
    : undefined;
  const nextAttachments = prev.queuedPromptAttachments
    ? prev.queuedPromptAttachments.filter((_, i) => i !== index)
    : undefined;
  return {
    ...prev,
    queuedPrompts: nextPrompts,
    ...(nextSources && nextSources.some(Boolean)
      ? { queuedPromptSources: nextSources }
      : { queuedPromptSources: undefined }),
    ...(nextAttachments && nextAttachments.some(Boolean)
      ? { queuedPromptAttachments: nextAttachments }
      : { queuedPromptAttachments: undefined }),
  };
}

export function promoteQueuedPromptAt(
  prev: AcpSessionRuntimeState,
  index: number,
): AcpSessionRuntimeState {
  if (index <= 0 || index >= prev.queuedPrompts.length) return prev;
  const targetPrompt = prev.queuedPrompts[index];
  const nextPrompts = [
    targetPrompt,
    ...prev.queuedPrompts.slice(0, index),
    ...prev.queuedPrompts.slice(index + 1),
  ];
  const nextSources = prev.queuedPromptSources
    ? [
        prev.queuedPromptSources[index] ?? null,
        ...prev.queuedPromptSources.slice(0, index),
        ...prev.queuedPromptSources.slice(index + 1),
      ]
    : undefined;
  const nextAttachments = prev.queuedPromptAttachments
    ? [
        prev.queuedPromptAttachments[index] ?? null,
        ...prev.queuedPromptAttachments.slice(0, index),
        ...prev.queuedPromptAttachments.slice(index + 1),
      ]
    : undefined;
  return {
    ...prev,
    queuedPrompts: nextPrompts,
    ...(nextSources && nextSources.some(Boolean)
      ? { queuedPromptSources: nextSources }
      : { queuedPromptSources: undefined }),
    ...(nextAttachments && nextAttachments.some(Boolean)
      ? { queuedPromptAttachments: nextAttachments }
      : { queuedPromptAttachments: undefined }),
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
