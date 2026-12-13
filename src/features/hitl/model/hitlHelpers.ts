import type {
  HitlAskCard,
  HitlAskStatus,
  HitlAskSubmission,
  HitlClearResult,
  HitlFormField,
  HitlInboxSnapshot,
  HitlOption,
  HitlPresentCard,
  HitlPresentStatus,
  HitlResponseKind,
  HitlResponseSpec,
  HitlSelectOption,
} from '@contracts';
import { getDictionary, type ResolvedLocale } from '@shared/i18n';

export const HITL_BULK_BUSY_ID = '__hitl_bulk__';

export const EMPTY_HITL_SNAPSHOT: HitlInboxSnapshot = {
  pendingAsks: [],
  ephemeralCards: [],
  pendingAskCount: 0,
  totalCount: 0,
  hasAttention: false,
};

export interface SourceAgentMeta {
  label: string;
  key: 'claude' | 'codex' | 'agy' | 'opencode' | 'dsh' | 'default';
}

export function getSourceAgentMeta(raw: string): SourceAgentMeta {
  const clean = raw.trim();
  const lower = clean.toLowerCase();
  if (lower === 'claude-code' || lower === 'claude' || lower.includes('claude')) {
    return { label: 'Claude Code', key: 'claude' };
  }
  if (lower === 'codex' || lower.includes('codex')) {
    return { label: 'Codex', key: 'codex' };
  }
  if (lower === 'agy' || lower === 'antigravity') {
    return { label: 'AGY', key: 'agy' };
  }
  if (lower === 'opencode' || lower === 'open-code') {
    return { label: 'OpenCode', key: 'opencode' };
  }
  if (
    lower === 'dsh' ||
    lower === 'dsh-cli' ||
    lower === 'deepseek-harness' ||
    lower.includes('deepseek-harness')
  ) {
    return { label: 'DSH', key: 'dsh' };
  }
  if (!clean || lower === 'external-agent') {
    return { label: 'External Agent', key: 'default' };
  }
  return { label: clean, key: 'default' };
}

export function formatAskKindLabel(
  kind: HitlResponseKind,
  locale?: ResolvedLocale,
): string {
  return getDictionary(locale).hitl.kindLabels[kind];
}

export function formatPresentStatusMeta(
  status: HitlPresentStatus,
  locale?: ResolvedLocale,
): {
  label: string;
  tone: 'accent' | 'success' | 'warning' | 'danger';
} {
  const labels = getDictionary(locale).hitl.statusLabels;
  switch (status) {
    case 'running':
      return { label: labels.running, tone: 'accent' };
    case 'success':
      return { label: labels.success, tone: 'success' };
    case 'warning':
      return { label: labels.warning, tone: 'warning' };
    case 'error':
      return { label: labels.danger, tone: 'danger' };
  }
}

export function hasRichBodyContent(body: unknown): boolean {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return false;
  const rec = body as Record<string, unknown>;
  const blocks = Array.isArray(rec.blocks) ? rec.blocks : [];
  const metrics = Array.isArray(rec.metrics) ? rec.metrics : [];
  const items = Array.isArray(rec.items) ? rec.items : [];
  return blocks.length > 0 || metrics.length > 0 || items.length > 0;
}

export function buildSchemaStateForAskCard(card: HitlAskCard): Record<string, unknown> {
  const body =
    card.body && typeof card.body === 'object' && !Array.isArray(card.body)
      ? (card.body as Record<string, unknown>)
      : {};
  return {
    ...body,
    title: typeof body.title === 'string' ? body.title : card.title,
  };
}

export function buildSchemaStateForPresentCard(card: HitlPresentCard): Record<string, unknown> {
  const body =
    card.body && typeof card.body === 'object' && !Array.isArray(card.body)
      ? (card.body as Record<string, unknown>)
      : {};
  return {
    ...body,
    title: typeof body.title === 'string' ? body.title : card.title,
  };
}

export function resolveEffectiveAskOptions(response: HitlResponseSpec): HitlOption[] {
  if (Array.isArray(response.options) && response.options.length > 0) {
    return response.options;
  }
  if (response.kind === 'confirm') {
    return [
      { id: 'confirm', label: response.submitLabel?.trim() || 'Confirm', tone: 'primary' },
      { id: 'cancel', label: response.cancelLabel?.trim() || 'Cancel', tone: 'danger' },
    ];
  }
  return [];
}

export function extractSelectOption(opt: HitlSelectOption): { value: string; label: string } {
  if (typeof opt === 'string') {
    return { value: opt, label: opt };
  }
  return { value: opt.value, label: opt.label };
}

export function buildInitialFormDraft(fields: HitlFormField[]): Record<string, unknown> {
  const draft: Record<string, unknown> = {};
  for (const field of fields) {
    if (field.defaultValue !== undefined && field.defaultValue !== null) {
      draft[field.id] = field.defaultValue;
      continue;
    }
    if (field.type === 'boolean') {
      draft[field.id] = false;
    } else if (field.type === 'select' && field.options && field.options.length > 0) {
      draft[field.id] = extractSelectOption(field.options[0]).value;
    } else {
      draft[field.id] = '';
    }
  }
  return draft;
}

export function validateAndNormalizeFormDraft(
  fields: HitlFormField[],
  draft: Record<string, unknown>,
  locale?: ResolvedLocale,
): { ok: true; values: Record<string, unknown> } | { ok: false; errors: Record<string, string> } {
  const msgs = getDictionary(locale).hitl.formErrors;
  const values: Record<string, unknown> = {};
  const errors: Record<string, string> = {};

  for (const field of fields) {
    const raw = draft[field.id];

    if (field.type === 'boolean') {
      values[field.id] = Boolean(raw);
      continue;
    }

    if (field.type === 'number') {
      const text = raw === undefined || raw === null ? '' : String(raw).trim();
      if (!text) {
        if (field.required) {
          errors[field.id] = msgs.numberRequired;
        }
        continue;
      }
      const num = Number(text);
      if (!Number.isFinite(num)) {
        errors[field.id] = msgs.invalidNumber;
        continue;
      }
      if (typeof field.min === 'number' && num < field.min) {
        errors[field.id] = msgs.belowMin(field.min);
        continue;
      }
      if (typeof field.max === 'number' && num > field.max) {
        errors[field.id] = msgs.aboveMax(field.max);
        continue;
      }
      values[field.id] = num;
      continue;
    }

    if (field.type === 'select') {
      const val = typeof raw === 'string' ? raw.trim() : '';
      if (!val) {
        if (field.required) {
          errors[field.id] = msgs.choiceRequired;
        }
        continue;
      }
      const allowed = (field.options ?? []).map((o) => extractSelectOption(o).value);
      if (allowed.length > 0 && !allowed.includes(val)) {
        errors[field.id] = msgs.invalidChoice;
        continue;
      }
      values[field.id] = val;
      continue;
    }

    // text
    const textVal = typeof raw === 'string' ? raw.trim() : raw == null ? '' : String(raw).trim();
    if (!textVal) {
      if (field.required) {
        errors[field.id] = msgs.required;
      }
      continue;
    }
    values[field.id] = textVal;
  }

  if (Object.keys(errors).length > 0) {
    return { ok: false, errors };
  }
  return { ok: true, values };
}

export function isAttentionPresentCard(card: HitlPresentCard): boolean {
  return card.status === 'running' && card.urgency === 'attention';
}

export function isPresentCardDismissible(card: HitlPresentCard): boolean {
  return card.dismissible || card.status !== 'running';
}

export function computeHitlHasAttention(
  pendingAsks: readonly HitlAskCard[],
  ephemeralCards: readonly HitlPresentCard[],
): boolean {
  return (
    pendingAsks.some((a) => a.urgency === 'attention') ||
    ephemeralCards.some((c) => isAttentionPresentCard(c))
  );
}

export function isHitlStaleError(err: unknown): boolean {
  const message =
    err instanceof Error ? err.message : typeof err === 'string' ? err : String(err ?? '');
  return /not found|already resolved|hitlnotfound|already dismissed|expired/i.test(message);
}

export function detectNewAttentionCard(
  prev: HitlInboxSnapshot,
  next: HitlInboxSnapshot,
): boolean {
  const prevAttentionIds = new Set<string>();
  for (const ask of prev.pendingAsks ?? []) {
    if (ask.urgency === 'attention') prevAttentionIds.add(`ask:${ask.requestId}`);
  }
  for (const card of prev.ephemeralCards ?? []) {
    if (isAttentionPresentCard(card)) prevAttentionIds.add(`present:${card.cardId}`);
  }

  for (const ask of next.pendingAsks ?? []) {
    if (ask.urgency === 'attention' && !prevAttentionIds.has(`ask:${ask.requestId}`)) {
      return true;
    }
  }
  for (const card of next.ephemeralCards ?? []) {
    if (isAttentionPresentCard(card) && !prevAttentionIds.has(`present:${card.cardId}`)) {
      return true;
    }
  }
  return false;
}

export function applyPreviewAskSubmission(
  snapshot: HitlInboxSnapshot,
  submission: HitlAskSubmission,
): HitlInboxSnapshot {
  const ephemeralCards = snapshot.ephemeralCards ?? [];
  const pendingAsks = (snapshot.pendingAsks ?? []).filter((a) => a.requestId !== submission.requestId);
  const pendingAskCount = pendingAsks.length;
  const totalCount = pendingAskCount + ephemeralCards.length;
  const hasAttention = computeHitlHasAttention(pendingAsks, ephemeralCards);
  return {
    pendingAsks,
    ephemeralCards,
    pendingAskCount,
    totalCount,
    hasAttention,
  };
}

export function applyPreviewDismissPresent(
  snapshot: HitlInboxSnapshot,
  cardId: string,
): HitlInboxSnapshot {
  const pendingAsks = snapshot.pendingAsks ?? [];
  const ephemeralCards = (snapshot.ephemeralCards ?? []).filter(
    (c) => !(c.cardId === cardId && isPresentCardDismissible(c)),
  );
  const pendingAskCount = pendingAsks.length;
  const totalCount = pendingAskCount + ephemeralCards.length;
  const hasAttention = computeHitlHasAttention(pendingAsks, ephemeralCards);
  return {
    pendingAsks,
    ephemeralCards,
    pendingAskCount,
    totalCount,
    hasAttention,
  };
}

export function applyPreviewClearCompletedPresents(snapshot: HitlInboxSnapshot): HitlClearResult {
  const prevCards = snapshot.ephemeralCards ?? [];
  const pendingAsks = snapshot.pendingAsks ?? [];
  const ephemeralCards = prevCards.filter((c) => c.status === 'running');
  const clearedCount = prevCards.length - ephemeralCards.length;
  const pendingAskCount = pendingAsks.length;
  const totalCount = pendingAskCount + ephemeralCards.length;
  const hasAttention = computeHitlHasAttention(pendingAsks, ephemeralCards);
  return {
    clearedCount,
    snapshot: {
      pendingAsks,
      ephemeralCards,
      pendingAskCount,
      totalCount,
      hasAttention,
    },
  };
}

export function applyPreviewClearAllPresents(snapshot: HitlInboxSnapshot): HitlClearResult {
  const prevCards = snapshot.ephemeralCards ?? [];
  const pendingAsks = snapshot.pendingAsks ?? [];
  const clearedCount = prevCards.length;
  const pendingAskCount = pendingAsks.length;
  const hasAttention = computeHitlHasAttention(pendingAsks, []);
  return {
    clearedCount,
    snapshot: {
      pendingAsks,
      ephemeralCards: [],
      pendingAskCount,
      totalCount: pendingAskCount,
      hasAttention,
    },
  };
}

export function buildAskSubmissionPayload(
  requestId: string,
  status: Extract<HitlAskStatus, 'answered' | 'dismissed'>,
  opts?: {
    choice?: string;
    values?: Record<string, unknown>;
    comment?: string;
  },
): HitlAskSubmission {
  const trimmedComment = opts?.comment?.trim();
  return {
    requestId,
    status,
    ...(opts?.choice ? { choice: opts.choice } : {}),
    values: opts?.values ?? {},
    ...(trimmedComment ? { comment: trimmedComment } : {}),
  };
}
