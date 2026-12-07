import type {
  AcpDispatchSource,
  AcpListResult,
  AcpMcpSessionSummary,
  AcpModelOption,
  AcpPendingPermissionInfo,
  AcpPermissionDecision,
  AcpPermissionMode,
  AcpPermissionOption,
  AcpPromptAttachment,
  AcpPromptCapabilities,
  AcpReadResult,
  AcpReadTimelineMessage,
  AcpSessionCardRecord,
  AcpSessionStatus,
  AcpThoughtLevelOption,
  AcpTimelineEntry,
  AcpTimelineItem as ProtocolAcpTimelineItem,
  AcpTimelinePage,
  CanvasInfo,
  CanvasLayoutItem,
  RenderedBox,
  WidgetBundleDto,
} from '../generated/protocol';
import { getCurrentLocale, getDictionary, resolveCanvasDisplayName, type ResolvedLocale } from '../i18n';
import { stripInjectedAcpPromptContext } from '../theme/agentConfig';
import {
  ACP_DRAWER_SESSION_ID,
  CANVAS_GRID_SNAP,
  CANVAS_RECOMMENDED_GAP,
  CANVAS_SAFE_ORIGIN_X,
  CANVAS_SAFE_ORIGIN_Y,
  computeAcpCardRenderedBox,
  computeRenderedBox,
} from './cardGeometry';
import { isLayoutVisibleOnCanvas } from './canvasSync';
import { snapToGrid } from './Viewport';

export { ACP_DRAWER_SESSION_ID };

export const DEFAULT_ACP_CARD_WIDTH = 360;
export const DEFAULT_ACP_CARD_HEIGHT = 440;
export const ACP_TIMELINE_PAGE_LIMIT = 80;

export const ACP_ENGINE_IDS = ['claude', 'codex', 'agy', 'opencode', 'dsh'] as const;
export type AcpEngineId = (typeof ACP_ENGINE_IDS)[number] | 'custom';

export interface AcpEngineMeta {
  id: AcpEngineId;
  label: string;
  shortLabel: string;
  toneClass: string;
}

export function normalizeAcpEngineId(raw: string): AcpEngineId {
  const s = raw.trim().toLowerCase();
  if (s === 'claude' || s === 'claude-code' || s === 'claude_code' || s === 'claude-agent-acp') {
    return 'claude';
  }
  if (s === 'codex' || s === 'codex-cli' || s === 'codex-acp') {
    return 'codex';
  }
  if (s === 'agy' || s === 'antigravity') {
    return 'agy';
  }
  if (s === 'opencode' || s === 'open-code' || s === 'opencode-cli') {
    return 'opencode';
  }
  if (s === 'dsh' || s === 'deepseek-harness' || s === 'dsh-cli') {
    return 'dsh';
  }
  return 'custom';
}

export function getAcpEngineMeta(
  engine: string,
  locale: ResolvedLocale = getCurrentLocale(),
): AcpEngineMeta {
  switch (normalizeAcpEngineId(engine)) {
    case 'claude':
      return { id: 'claude', label: 'Claude Code', shortLabel: 'Claude', toneClass: 'claude' };
    case 'codex':
      return { id: 'codex', label: 'Codex', shortLabel: 'Codex', toneClass: 'codex' };
    case 'agy':
      return { id: 'agy', label: 'AGY', shortLabel: 'AGY', toneClass: 'agy' };
    case 'opencode':
      return { id: 'opencode', label: 'OpenCode', shortLabel: 'OpenCode', toneClass: 'opencode' };
    case 'dsh':
      return { id: 'dsh', label: 'DSH', shortLabel: 'DSH', toneClass: 'dsh' };
    default:
      return {
        id: 'custom',
        label: engine.trim() || getDictionary(locale).acpSession.customAgentFallback,
        shortLabel: engine.trim() || 'Agent',
        toneClass: 'custom',
      };
  }
}

export function extractCwdName(cwd: string): string {
  const cleaned = cwd.trim().replace(/[\\/]+$/, '');
  if (!cleaned) return cwd.trim() || 'workspace';
  const parts = cleaned.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? cleaned;
}

export interface FormatCompactCwdOptions {
  maxLength?: number;
  preferFullWhenFits?: boolean;
}

export interface CompactCwdDisplay {
  full: string;
  compact: string;
  prefix: string;
  leaf: string;
}

function tailChars(text: string, maxChars: number): string {
  if (maxChars <= 0) return '';
  const chars = Array.from(text);
  if (chars.length <= maxChars) return text;
  return chars.slice(chars.length - maxChars).join('');
}

/**
 * Formats a working directory path into a compact display string that
 * prioritizes preserving the trailing directory segment(s), eliding from the left.
 */
export function formatCompactCwdPath(
  cwd: string,
  options: FormatCompactCwdOptions = {},
): string {
  const maxLength = Math.max(8, Math.floor(options.maxLength ?? 34));
  const preferFullWhenFits = Boolean(options.preferFullWhenFits);
  const trimmed = cwd.trim();
  if (!trimmed) return '.';

  const isRootSlash = trimmed === '/' || trimmed === '\\';
  const isDriveRoot = /^[A-Za-z]:[\\/]$/.test(trimmed);
  const isTildeRoot = trimmed === '~' || trimmed === '~/' || trimmed === '~\\';
  if (isRootSlash || isDriveRoot) return trimmed;
  if (isTildeRoot) return '~';

  const cleaned = trimmed.replace(/[\\/]+$/, '') || trimmed;
  const cleanedLen = Array.from(cleaned).length;
  const usesBackslash =
    /^[A-Za-z]:\\/.test(cleaned) || (cleaned.includes('\\') && !cleaned.includes('/'));
  const sep = usesBackslash ? '\\' : '/';
  const parts = cleaned.split(/[\\/]/).filter(Boolean);

  if (parts.length === 0) return cleaned;

  if (parts.length === 1) {
    if (cleanedLen <= maxLength) return cleaned;
    return `…${tailChars(parts[0], maxLength - 1)}`;
  }

  if ((preferFullWhenFits || parts.length <= 3) && cleanedLen <= maxLength) {
    return cleaned;
  }

  if (parts.length >= 2) {
    const twoSeg = `…${sep}${parts[parts.length - 2]}${sep}${parts[parts.length - 1]}`;
    if (Array.from(twoSeg).length <= maxLength) {
      return twoSeg;
    }
  }

  const leaf = parts[parts.length - 1];
  const oneSeg = `…${sep}${leaf}`;
  if (Array.from(oneSeg).length <= maxLength) {
    return oneSeg;
  }

  return `…${tailChars(leaf, maxLength - 1)}`;
}

/**
 * Splits a compact cwd path into prefix + trailing leaf so CSS flexbox can
 * shrink/elide the prefix before ever clipping the trailing directory name.
 */
export function splitCompactCwdDisplay(
  cwd: string,
  options: FormatCompactCwdOptions = {},
): CompactCwdDisplay {
  const full = cwd.trim() || '.';
  const compact = formatCompactCwdPath(cwd, options);
  const lastSep = Math.max(compact.lastIndexOf('/'), compact.lastIndexOf('\\'));
  if (lastSep >= 0 && lastSep < compact.length - 1) {
    return {
      full,
      compact,
      prefix: compact.slice(0, lastSep + 1),
      leaf: compact.slice(lastSep + 1),
    };
  }
  return {
    full,
    compact,
    prefix: '',
    leaf: compact,
  };
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  if (!text) return false;
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall through to execCommand fallback
  }
  if (typeof document !== 'undefined') {
    try {
      const textarea = document.createElement('textarea');
      textarea.value = text;
      textarea.setAttribute('readonly', '');
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      textarea.style.pointerEvents = 'none';
      document.body.appendChild(textarea);
      textarea.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(textarea);
      return ok;
    } catch {
      return false;
    }
  }
  return false;
}

export function deriveDefaultAcpCardTitle(
  engine: string,
  cwd: string,
  locale: ResolvedLocale = getCurrentLocale(),
): string {
  const meta = getAcpEngineMeta(engine, locale);
  const dirName = extractCwdName(cwd);
  return dirName ? `${meta.label} · ${dirName}` : meta.label;
}

export interface AcpStatusMeta {
  status: AcpSessionStatus;
  label: string;
  isAttention: boolean;
  isRunning: boolean;
}

export function getAcpStatusMeta(
  status: AcpSessionStatus,
  hasPendingPermission = false,
  locale: ResolvedLocale = getCurrentLocale(),
): AcpStatusMeta {
  const labels = getDictionary(locale).acpSession.statusLabels;
  switch (status) {
    case 'running':
      return { status, label: labels.running, isAttention: false, isRunning: true };
    case 'waiting':
      return {
        status,
        label: hasPendingPermission ? labels.waitingConfirm : labels.waitingReply,
        isAttention: true,
        isRunning: false,
      };
    case 'done':
      return { status, label: labels.done, isAttention: false, isRunning: false };
    case 'error':
      return { status, label: labels.error, isAttention: false, isRunning: false };
    case 'idle':
    default:
      return { status: 'idle', label: labels.idle, isAttention: false, isRunning: false };
  }
}

export interface FriendlyAcpError {
  summary: string;
  hint: string;
  technicalDetail: string;
}

export function formatFriendlyAcpError(
  raw: string,
  locale: ResolvedLocale = getCurrentLocale(),
): FriendlyAcpError {
  const s = getDictionary(locale).acpSession;
  const text = raw.trim();
  const lower = text.toLowerCase();
  if (
    lower.includes('invalid working directory') ||
    lower.includes('no such file or directory') ||
    text.includes('工作目录不存在')
  ) {
    return {
      summary: s.errInvalidDir.summary,
      hint: s.errInvalidDir.hint,
      technicalDetail: text,
    };
  }
  if (
    lower.includes('failed to spawn') ||
    lower.includes('enoent') ||
    lower.includes('not found')
  ) {
    return {
      summary: s.errMissingCli.summary,
      hint: s.errMissingCli.hint,
      technicalDetail: text,
    };
  }
  if (lower.includes('closed stdout') || lower.includes('acp agent closed')) {
    return {
      summary: s.errClosed.summary,
      hint: s.errClosed.hint,
      technicalDetail: text,
    };
  }
  return {
    summary: s.errUnknown.summary,
    hint: s.errUnknown.hint,
    technicalDetail: text || s.errUnknownDetail,
  };
}

export interface AcpQueuedPromptItem {
  id: string;
  text: string;
  source?: AcpDispatchSource | null;
  attachments?: AcpPromptAttachment[];
}

export type AcpTimelineSnapshotItem =
  | {
      id: string;
      kind: 'user';
      promptId?: string | null;
      text: string;
      source?: AcpDispatchSource | null;
      attachments?: AcpPromptAttachment[];
      ts: number;
    }
  | { id: string; kind: 'thought'; text: string; ts: number }
  | {
      id: string;
      kind: 'tool';
      toolCallId?: string | null;
      title: string;
      status: string;
      toolKind?: string | null;
      detail?: string | null;
      ts: number;
    }
  | { id: string; kind: 'assistant'; text: string; ts: number }
  | {
      id: string;
      kind: 'permission';
      requestId: string;
      title: string;
      toolKind?: string | null;
      rawInput?: unknown;
      options: AcpPermissionOption[];
      resolution?: AcpPermissionDecision | null;
      ts: number;
    }
  | { id: string; kind: 'error'; message: string; ts: number };

export interface AcpSessionTimelineSnapshot {
  sessionId: string;
  status: AcpSessionStatus;
  lastError?: string | null;
  items: AcpTimelineSnapshotItem[];
  queuedPrompts: AcpQueuedPromptItem[];
  lastSeq: number;
  totalTimelineCount?: number;
  hasMoreHistory?: boolean;
  oldestTimelineSeq?: number | null;
}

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

export type AcpStreamEventPayload = {
  sessionId: string;
  engine?: string;
  seq?: number;
  ts?: number;
} & (
  | {
      kind: 'userPrompt';
      promptId?: string;
      text: string;
      source?: AcpDispatchSource | null;
      sourceLabel?: string | null;
      source_label?: string | null;
      attachments?: AcpPromptAttachment[];
    }
  | { kind: 'queueUpdated'; queuedPrompts: AcpQueuedPromptItem[] }
  | { kind: 'textChunk'; text: string }
  | { kind: 'thoughtChunk'; text: string }
  | {
      kind: 'toolCall';
      toolCallId?: string;
      title: string;
      status: string;
      toolKind?: string;
      detail?: string;
      rawInput?: unknown;
      rawOutput?: unknown;
      locations?: string[];
    }
  | { kind: 'modelUpdated'; model: string }
  | {
      kind: 'permissionRequest';
      requestId: string;
      toolCallId?: string;
      title: string;
      toolKind?: string;
      rawInput?: unknown;
      options: AcpPermissionOption[];
    }
  | { kind: 'permissionApproved'; title: string }
  | {
      kind: 'permissionResolved';
      requestId: string;
      decision: AcpPermissionDecision;
      title: string;
    }
  | { kind: 'turnFinished'; stop_reason?: string; stopReason?: string }
  | {
      kind: 'sessionMetaUpdated';
      remoteSessionId?: string;
      modelId?: string;
      availableModels?: AcpModelOption[];
      modelSwitchSupported?: boolean;
      thoughtLevel?: string | null;
      availableThoughtLevels?: AcpThoughtLevelOption[];
      thoughtLevelSwitchSupported?: boolean;
      permissionMode?: AcpPermissionMode;
      modeId?: string;
      promptCapabilities?: AcpPromptCapabilities | null;
    }
  | { kind: 'statusChanged'; status: AcpSessionStatus; message?: string | null }
  | { kind: 'error'; message: string }
);

export type AcpTimelineItem =
  | {
      id: string;
      kind: 'user';
      promptId?: string;
      text: string;
      source?: AcpDispatchSource | null;
      sourceLabel?: string;
      attachments?: AcpPromptAttachment[];
      ts: number;
    }
  | { id: string; kind: 'thought'; text: string; ts: number }
  | {
      id: string;
      kind: 'tool';
      toolCallId?: string | null;
      title: string;
      status: string;
      toolKind?: string | null;
      detail?: string | null;
      rawInput?: unknown;
      rawOutput?: unknown;
      locations?: string[];
      ts: number;
    }
  | { id: string; kind: 'assistant'; text: string; ts: number }
  | {
      id: string;
      kind: 'permission';
      requestId: string;
      toolCallId?: string | null;
      title: string;
      toolKind?: string | null;
      rawInput?: unknown;
      rawInputSummary?: string | null;
      options: AcpPermissionOption[];
      resolution?: AcpPermissionDecision | null;
      ts: number;
    }
  | {
      id: string;
      kind: 'error';
      summary: string;
      hint: string;
      detail: string;
      ts: number;
    };

export type { ProtocolAcpTimelineItem };

export interface AcpSessionRuntimeState {
  status: AcpSessionStatus;
  lastError: string | null;
  items: AcpTimelineItem[];
  queuedPrompts: string[];
  queuedPromptSources?: Array<AcpDispatchSource | null>;
  queuedPromptAttachments?: Array<AcpPromptAttachment[] | null>;
  hydratedSeq?: number;
  nextSeq: number;
  totalTimelineCount?: number;
  hasMoreHistory?: boolean;
  oldestTimelineSeq?: number | null;
  loadingEarlierHistory?: boolean;
}

export interface AcpTimelineHistoryMeta {
  totalTimelineCount?: number | null;
  hasMoreHistory?: boolean | null;
  oldestTimelineSeq?: number | null;
}

export function createInitialAcpRuntimeState(
  status: AcpSessionStatus = 'idle',
  lastError: string | null = null,
  initialItems: AcpTimelineItem[] = [],
  historyMeta?: AcpTimelineHistoryMeta,
): AcpSessionRuntimeState {
  const totalCount =
    typeof historyMeta?.totalTimelineCount === 'number'
      ? Math.max(historyMeta.totalTimelineCount, initialItems.length)
      : undefined;
  const hasMore =
    typeof historyMeta?.hasMoreHistory === 'boolean' ? historyMeta.hasMoreHistory : undefined;
  const oldestSeq =
    historyMeta?.oldestTimelineSeq !== undefined ? historyMeta.oldestTimelineSeq : undefined;
  return {
    status,
    lastError,
    items: initialItems,
    queuedPrompts: [],
    nextSeq: initialItems.length + 1,
    ...(totalCount !== undefined ? { totalTimelineCount: totalCount } : {}),
    ...(hasMore !== undefined ? { hasMoreHistory: hasMore } : {}),
    ...(oldestSeq !== undefined ? { oldestTimelineSeq: oldestSeq } : {}),
  };
}

export function isToolRunningStatus(status: string): boolean {
  const s = status.trim().toLowerCase();
  return s === 'running' || s === 'in_progress' || s === 'pending' || s === 'started';
}

export function isToolFailedStatus(status: string): boolean {
  const s = status.trim().toLowerCase();
  return s === 'failed' || s === 'error' || s === 'cancelled' || s === 'rejected';
}

function summarizeRawInput(rawInput: unknown): string | undefined {
  if (rawInput == null) return undefined;
  if (typeof rawInput === 'string') {
    const trimmed = rawInput.trim();
    return trimmed ? trimmed.slice(0, 320) : undefined;
  }
  try {
    const text = JSON.stringify(rawInput);
    if (!text || text === '{}' || text === '[]') return undefined;
    return text.length > 320 ? `${text.slice(0, 319)}…` : text;
  } catch {
    return undefined;
  }
}

export function inferPreviewTurnFinishedStatus(
  stopReason: string,
  assistantText: string,
): AcpSessionStatus {
  const reason = stopReason.trim().toLowerCase();
  if (reason === 'cancelled' || reason === 'canceled') return 'idle';
  if (
    reason === 'waiting' ||
    reason === 'pause_turn' ||
    reason === 'requires_action' ||
    reason === 'input_required'
  ) {
    return 'waiting';
  }
  const trimmed = assistantText.trim();
  if (!trimmed) return 'done';
  const lines = trimmed
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  const lastLine = lines[lines.length - 1] ?? trimmed;
  if (lastLine.endsWith('?') || lastLine.endsWith('？')) {
    return 'waiting';
  }
  const tail = trimmed.slice(-240).toLowerCase();
  const cues = [
    '请确认',
    '请选择',
    '请告诉我',
    '请回复',
    '是否继续',
    '是否需要',
    '需要我',
    'would you like',
    'do you want',
    'should i',
    'please confirm',
    'let me know',
  ];
  return cues.some((c) => tail.includes(c)) ? 'waiting' : 'done';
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

export function hydrateRuntimeFromSnapshot(
  snapshot: AcpSessionTimelineSnapshot,
  locale: ResolvedLocale = getCurrentLocale(),
): AcpSessionRuntimeState {
  const items: AcpTimelineItem[] = snapshot.items.map((item) => {
    switch (item.kind) {
      case 'user':
        return {
          id: item.id,
          kind: 'user',
          ...(item.promptId ? { promptId: item.promptId } : {}),
          text: item.text,
          ...(item.source ? { source: item.source } : {}),
          ...(item.attachments && item.attachments.length > 0
            ? { attachments: item.attachments }
            : {}),
          ts: item.ts,
        };
      case 'thought':
        return { id: item.id, kind: 'thought', text: item.text, ts: item.ts };
      case 'tool':
        return {
          id: item.id,
          kind: 'tool',
          ...(item.toolCallId ? { toolCallId: item.toolCallId } : {}),
          title: item.title,
          status: item.status,
          ...(item.toolKind ? { toolKind: item.toolKind } : {}),
          ...(item.detail ? { detail: item.detail } : {}),
          ts: item.ts,
        };
      case 'assistant':
        return { id: item.id, kind: 'assistant', text: item.text, ts: item.ts };
      case 'permission':
        return {
          id: item.id,
          kind: 'permission',
          requestId: item.requestId,
          title: item.title,
          ...(item.toolKind ? { toolKind: item.toolKind } : {}),
          ...(item.rawInput !== undefined ? { rawInputSummary: summarizeRawInput(item.rawInput) } : {}),
          options: item.options,
          ...(item.resolution ? { resolution: item.resolution } : {}),
          ts: item.ts,
        };
      case 'error': {
        const friendly = formatFriendlyAcpError(item.message, locale);
        return {
          id: item.id,
          kind: 'error',
          summary: friendly.summary,
          hint: friendly.hint,
          detail: friendly.technicalDetail,
          ts: item.ts,
        };
      }
    }
  });
  const queuedPrompts = snapshot.queuedPrompts.map((q) => q.text);
  const queuedSources = snapshot.queuedPrompts.map((q) => q.source ?? null);
  const queuedAttachments = snapshot.queuedPrompts.map((q) =>
    q.attachments && q.attachments.length > 0 ? q.attachments : null,
  );
  return {
    status: snapshot.status,
    lastError: snapshot.lastError ?? null,
    items,
    queuedPrompts,
    ...(queuedSources.some(Boolean) ? { queuedPromptSources: queuedSources } : {}),
    ...(queuedAttachments.some(Boolean) ? { queuedPromptAttachments: queuedAttachments } : {}),
    hydratedSeq: snapshot.lastSeq,
    nextSeq: items.length + 1,
    totalTimelineCount:
      typeof snapshot.totalTimelineCount === 'number'
        ? Math.max(snapshot.totalTimelineCount, items.length)
        : items.length,
    hasMoreHistory: Boolean(snapshot.hasMoreHistory),
    oldestTimelineSeq: snapshot.oldestTimelineSeq ?? null,
    loadingEarlierHistory: false,
  };
}

export function timelineEntryToUiItem(
  entry: AcpTimelineEntry,
  locale: ResolvedLocale = getCurrentLocale(),
): AcpTimelineItem {
  switch (entry.kind) {
    case 'user':
      return {
        id: entry.id,
        kind: 'user',
        ...(entry.promptId ? { promptId: entry.promptId } : {}),
        text: entry.text ?? '',
        ...(entry.source ? { source: entry.source } : {}),
        ...(entry.attachments && entry.attachments.length > 0
          ? { attachments: entry.attachments }
          : {}),
        ts: entry.ts,
      };
    case 'thought':
      return {
        id: entry.id,
        kind: 'thought',
        text: entry.text ?? '',
        ts: entry.ts,
      };
    case 'tool':
      return {
        id: entry.id,
        kind: 'tool',
        ...(entry.toolCallId ? { toolCallId: entry.toolCallId } : {}),
        title: entry.title ?? 'tool',
        status: entry.status ?? 'completed',
        ...(entry.toolKind ? { toolKind: entry.toolKind } : {}),
        ...(entry.detail ? { detail: entry.detail } : {}),
        ...(entry.rawInput !== undefined ? { rawInput: entry.rawInput } : {}),
        ...(entry.rawOutput !== undefined ? { rawOutput: entry.rawOutput } : {}),
        ...(entry.locations && entry.locations.length > 0 ? { locations: entry.locations } : {}),
        ts: entry.ts,
      };
    case 'assistant':
      return {
        id: entry.id,
        kind: 'assistant',
        text: entry.text ?? '',
        ts: entry.ts,
      };
    case 'permission':
      return {
        id: entry.id,
        kind: 'permission',
        requestId: entry.requestId ?? entry.id,
        ...(entry.toolCallId ? { toolCallId: entry.toolCallId } : {}),
        title: entry.title ?? '',
        ...(entry.toolKind ? { toolKind: entry.toolKind } : {}),
        ...(entry.rawInput !== undefined
          ? { rawInput: entry.rawInput, rawInputSummary: summarizeRawInput(entry.rawInput) }
          : {}),
        options: entry.options ?? [],
        ...(entry.decision ? { resolution: entry.decision } : {}),
        ts: entry.ts,
      };
    case 'error': {
      const rawMessage = entry.detail ?? entry.text ?? entry.errorSummary ?? '';
      const friendly = formatFriendlyAcpError(rawMessage, locale);
      return {
        id: entry.id,
        kind: 'error',
        summary: friendly.summary,
        hint: friendly.hint,
        detail: friendly.technicalDetail,
        ts: entry.ts,
      };
    }
  }
}

export function prependEarlierTimelinePage(
  prev: AcpSessionRuntimeState,
  page: AcpTimelinePage,
  locale: ResolvedLocale = getCurrentLocale(),
): AcpSessionRuntimeState {
  const existingIds = new Set(prev.items.map((item) => item.id));
  const prepended: AcpTimelineItem[] = [];
  for (const entry of page.entries) {
    const uiItem = timelineEntryToUiItem(entry, locale);
    if (!existingIds.has(uiItem.id)) {
      existingIds.add(uiItem.id);
      prepended.push(uiItem);
    }
  }
  const mergedItems = prepended.length > 0 ? [...prepended, ...prev.items] : prev.items;
  const nextTotal = Math.max(page.totalCount, mergedItems.length);
  return {
    ...prev,
    items: mergedItems,
    nextSeq: Math.max(prev.nextSeq, mergedItems.length + 1),
    totalTimelineCount: nextTotal,
    hasMoreHistory: page.hasMore,
    oldestTimelineSeq: page.oldestSeq ?? prev.oldestTimelineSeq ?? null,
    loadingEarlierHistory: false,
  };
}

export function reduceAcpEvent(
  prev: AcpSessionRuntimeState,
  ev: AcpStreamEventPayload,
): AcpSessionRuntimeState {
  if (typeof ev.seq === 'number' && typeof prev.hydratedSeq === 'number' && ev.seq <= prev.hydratedSeq) {
    return prev;
  }
  const ts = typeof ev.ts === 'number' && ev.ts > 0 ? ev.ts : Date.now();
  const seq = prev.nextSeq;

  switch (ev.kind) {
    case 'userPrompt': {
      const sourceLabel = (ev.sourceLabel ?? ev.source_label ?? '').trim() || undefined;
      return appendUserPrompt(prev, ev.text, ts, {
        promptId: ev.promptId,
        source: ev.source ?? null,
        sourceLabel,
        attachments: ev.attachments,
      });
    }

    case 'queueUpdated': {
      const nextPrompts = ev.queuedPrompts.map((q) => q.text);
      const nextSources = ev.queuedPrompts.map((q) => q.source ?? null);
      const nextAttachments = ev.queuedPrompts.map((q) =>
        q.attachments && q.attachments.length > 0 ? q.attachments : null,
      );
      return {
        ...prev,
        queuedPrompts: nextPrompts,
        queuedPromptSources: nextSources.some(Boolean) ? nextSources : undefined,
        queuedPromptAttachments: nextAttachments.some(Boolean) ? nextAttachments : undefined,
      };
    }

    case 'thoughtChunk': {
      if (!ev.text) return prev;
      const last = prev.items[prev.items.length - 1];
      if (last && last.kind === 'thought') {
        return {
          ...prev,
          items: [
            ...prev.items.slice(0, -1),
            { ...last, text: last.text + ev.text, ts },
          ],
        };
      }
      return {
        ...prev,
        nextSeq: seq + 1,
        items: [
          ...prev.items,
          { id: `th-${seq}`, kind: 'thought', text: ev.text, ts },
        ],
      };
    }

    case 'textChunk': {
      if (!ev.text) return prev;
      const last = prev.items[prev.items.length - 1];
      if (last && last.kind === 'assistant') {
        return {
          ...prev,
          items: [
            ...prev.items.slice(0, -1),
            { ...last, text: last.text + ev.text, ts },
          ],
        };
      }
      return {
        ...prev,
        nextSeq: seq + 1,
        items: [
          ...prev.items,
          { id: `a-${seq}`, kind: 'assistant', text: ev.text, ts },
        ],
      };
    }

    case 'toolCall': {
      const items = [...prev.items];
      let matchIdx = -1;
      for (let i = items.length - 1; i >= 0; i--) {
        const cur = items[i];
        if (cur.kind === 'user') break;
        if (cur.kind !== 'tool') continue;
        if (ev.toolCallId && cur.toolCallId === ev.toolCallId) {
          matchIdx = i;
          break;
        }
        if (
          !ev.toolCallId &&
          cur.title === ev.title &&
          isToolRunningStatus(cur.status) &&
          i === items.length - 1
        ) {
          matchIdx = i;
          break;
        }
      }

      if (matchIdx >= 0) {
        const existing = items[matchIdx] as Extract<AcpTimelineItem, { kind: 'tool' }>;
        items[matchIdx] = {
          ...existing,
          title: ev.title || existing.title,
          status: ev.status || existing.status,
          toolKind: ev.toolKind ?? existing.toolKind,
          detail: ev.detail ?? existing.detail,
          rawInput: ev.rawInput ?? existing.rawInput,
          rawOutput: ev.rawOutput ?? existing.rawOutput,
          locations:
            ev.locations && ev.locations.length > 0 ? ev.locations : existing.locations,
          ts,
        };
        return { ...prev, items };
      }

      return {
        ...prev,
        nextSeq: seq + 1,
        items: [
          ...items,
          {
            id: `tc-${seq}`,
            kind: 'tool',
            toolCallId: ev.toolCallId,
            title: ev.title,
            status: ev.status,
            toolKind: ev.toolKind,
            detail: ev.detail,
            rawInput: ev.rawInput,
            rawOutput: ev.rawOutput,
            locations: ev.locations,
            ts,
          },
        ],
      };
    }

    case 'modelUpdated':
      return prev;

    case 'permissionRequest': {
      const alreadyExists = prev.items.some(
        (item) => item.kind === 'permission' && item.requestId === ev.requestId,
      );
      if (alreadyExists) {
        return { ...prev, status: 'waiting' };
      }
      return {
        ...prev,
        status: 'waiting',
        nextSeq: seq + 1,
        items: [
          ...prev.items,
          {
            id: `perm-${seq}`,
            kind: 'permission',
            requestId: ev.requestId,
            toolCallId: ev.toolCallId,
            title: ev.title,
            toolKind: ev.toolKind,
            rawInput: ev.rawInput,
            rawInputSummary: summarizeRawInput(ev.rawInput),
            options: ev.options,
            ts,
          },
        ],
      };
    }

    case 'permissionResolved': {
      const nextItems = prev.items.map((item) =>
        item.kind === 'permission' && item.requestId === ev.requestId
          ? { ...item, resolution: ev.decision }
          : item,
      );
      const stillPending = nextItems.some(
        (item) => item.kind === 'permission' && !item.resolution,
      );
      return {
        ...prev,
        items: nextItems,
        status: !stillPending && prev.status === 'waiting' ? 'running' : prev.status,
      };
    }

    case 'permissionApproved':
      return prev;

    case 'turnFinished': {
      const lastUserIdx = prev.items.reduce(
        (acc, item, idx) => (item.kind === 'user' ? idx : acc),
        -1,
      );
      const turnText = prev.items
        .slice(lastUserIdx + 1)
        .filter((item): item is Extract<AcpTimelineItem, { kind: 'assistant' }> => item.kind === 'assistant')
        .map((item) => item.text)
        .join('');
      const stopReason = ev.stopReason ?? ev.stop_reason ?? 'end_turn';
      const inferred = inferPreviewTurnFinishedStatus(stopReason, turnText);
      const nextStatus =
        prev.status === 'error'
          ? 'error'
          : prev.status === 'running'
            ? inferred
            : prev.status;
      return {
        ...prev,
        status: nextStatus,
      };
    }

    case 'statusChanged': {
      return {
        ...prev,
        status: ev.status,
        lastError:
          ev.message !== undefined
            ? ev.message ?? null
            : ev.status === 'error'
              ? prev.lastError
              : null,
      };
    }

    case 'error': {
      const friendly = formatFriendlyAcpError(ev.message);
      return {
        ...prev,
        status: 'error',
        lastError: ev.message,
        nextSeq: seq + 1,
        items: [
          ...prev.items,
          {
            id: `err-${seq}`,
            kind: 'error',
            summary: friendly.summary,
            hint: friendly.hint,
            detail: friendly.technicalDetail,
            ts,
          },
        ],
      };
    }

    default:
      return prev;
  }
}

export type AcpDisplayBlock =
  | Extract<AcpTimelineItem, { kind: 'user' }>
  | { id: string; kind: 'assistant'; text: string; ts: number }
  | {
      id: string;
      kind: 'thought_group';
      text: string;
      lineCount: number;
      preview: string;
      ts: number;
    }
  | {
      id: string;
      kind: 'tool_group';
      steps: Array<Extract<AcpTimelineItem, { kind: 'tool' }>>;
      summaryText: string;
      isRunning: boolean;
      hasFailure: boolean;
      ts: number;
    }
  | Extract<AcpTimelineItem, { kind: 'permission' }>
  | Extract<AcpTimelineItem, { kind: 'error' }>;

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

export function getPendingPermissions(
  state: AcpSessionRuntimeState | undefined,
): Array<Extract<AcpTimelineItem, { kind: 'permission' }>> {
  if (!state) return [];
  return state.items.filter(
    (item): item is Extract<AcpTimelineItem, { kind: 'permission' }> =>
      item.kind === 'permission' && !item.resolution,
  );
}

function snapAfter(target: number, minExclusiveOrEqual: number): number {
  const step = CANVAS_GRID_SNAP;
  let snapped = Math.round(target / step) * step;
  if (snapped < minExclusiveOrEqual - 0.5) {
    snapped = Math.ceil(target / step) * step;
  }
  return snapped;
}

function snapBefore(target: number, maxExclusiveOrEqual: number): number {
  const step = CANVAS_GRID_SNAP;
  let snapped = Math.round(target / step) * step;
  if (snapped > maxExclusiveOrEqual + 0.5) {
    snapped = Math.floor(target / step) * step;
  }
  return snapped;
}

function findOverlappingBox(
  x: number,
  y: number,
  width: number,
  height: number,
  occupied: readonly RenderedBox[],
  gap: number,
): RenderedBox | null {
  for (const box of occupied) {
    const overlapX = x < box.x + box.width + gap - 0.5 && x + width + gap - 0.5 > box.x;
    const overlapY = y < box.y + box.height + gap - 0.5 && y + height + gap - 0.5 > box.y;
    if (overlapX && overlapY) {
      return box;
    }
  }
  return null;
}

function boxesRoughlyMatch(a: RenderedBox, b: RenderedBox): boolean {
  return (
    Math.abs(a.x - b.x) < 1 &&
    Math.abs(a.y - b.y) < 1 &&
    Math.abs(a.width - b.width) < 1 &&
    Math.abs(a.height - b.height) < 1
  );
}

function dedupSortedCoords(coords: number[]): number[] {
  coords.sort((a, b) => a - b);
  const out: number[] = [];
  for (const v of coords) {
    if (out.length === 0 || Math.abs(out[out.length - 1] - v) > 0.5) {
      out.push(v);
    }
  }
  return out;
}

function findNonOverlappingChildCardSlot(
  occupied: readonly RenderedBox[],
  parentBox: RenderedBox,
  parentPinned: boolean,
  siblingBoxes: readonly RenderedBox[],
  cardW: number,
  cardH: number,
  gap = CANVAS_RECOMMENDED_GAP,
): { x: number; y: number } | null {
  const candBox = computeAcpCardRenderedBox({ x: 0, y: 0, w: cardW, h: cardH });
  const candW = candBox.width;
  const candH = candBox.height;

  const minSafeX =
    !parentPinned && parentBox.x < CANVAS_SAFE_ORIGIN_X
      ? snapToGrid(parentBox.x)
      : CANVAS_SAFE_ORIGIN_X;
  const minSafeY =
    !parentPinned && parentBox.y < CANVAS_SAFE_ORIGIN_Y
      ? snapToGrid(parentBox.y)
      : CANVAS_SAFE_ORIGIN_Y;

  const parentX = parentPinned
    ? Math.max(CANVAS_SAFE_ORIGIN_X, snapToGrid(parentBox.x))
    : snapToGrid(parentBox.x);
  const parentY =
    parentPinned || parentBox.y >= 0
      ? Math.max(CANVAS_SAFE_ORIGIN_Y, snapToGrid(parentBox.y))
      : snapToGrid(parentBox.y);

  const rightX = snapAfter(parentBox.x + parentBox.width + gap, parentBox.x + parentBox.width + gap);
  const belowY = snapAfter(parentBox.y + parentBox.height + gap, parentBox.y + parentBox.height + gap);

  // 1. Prefer right column of parent, cascading downward aligned with existing siblings
  let rightY = parentY;
  for (let i = 0; i < 4; i++) {
    const blocker = findOverlappingBox(rightX, rightY, candW, candH, occupied, gap);
    if (!blocker) {
      return { x: rightX, y: rightY };
    }
    if (siblingBoxes.some((sib) => boxesRoughlyMatch(blocker, sib))) {
      rightY = snapAfter(blocker.y + blocker.height + gap, blocker.y + blocker.height + gap);
      continue;
    }
    break;
  }

  // 2. Fallback below parent when right column is occupied
  let downY = belowY;
  for (let i = 0; i < 3; i++) {
    const blocker = findOverlappingBox(parentX, downY, candW, candH, occupied, gap);
    if (!blocker) {
      return { x: parentX, y: downY };
    }
    if (siblingBoxes.some((sib) => boxesRoughlyMatch(blocker, sib))) {
      downY = snapAfter(blocker.y + blocker.height + gap, blocker.y + blocker.height + gap);
      continue;
    }
    break;
  }

  // 3. Nearest collision-free ring slots surrounding the parent
  const leftX = snapBefore(parentBox.x - gap - candW, parentBox.x - gap - candW);
  const left2X = snapBefore(leftX - gap - candW, leftX - gap - candW);
  const right2X = snapAfter(rightX + candW + gap, rightX + candW + gap);
  const right3X = snapAfter(right2X + candW + gap, right2X + candW + gap);

  const aboveY = snapBefore(parentBox.y - gap - candH, parentBox.y - gap - candH);
  const above2Y = snapBefore(aboveY - gap - candH, aboveY - gap - candH);
  const below2Y = snapAfter(belowY + candH + gap, belowY + candH + gap);
  const below3Y = snapAfter(below2Y + candH + gap, below2Y + candH + gap);

  const candXs = dedupSortedCoords([
    left2X,
    leftX,
    parentX,
    rightX,
    right2X,
    right3X,
    ...occupied.map((b) => snapAfter(b.x + b.width + gap, b.x + b.width + gap)),
  ]);
  const candYs = dedupSortedCoords([
    above2Y,
    aboveY,
    parentY,
    belowY,
    below2Y,
    below3Y,
    ...occupied.map((b) => snapAfter(b.y + b.height + gap, b.y + b.height + gap)),
  ]);

  const parentCx = parentBox.x + parentBox.width / 2;
  const parentCy = parentBox.y + parentBox.height / 2;

  let best: {
    outOfSafe: boolean;
    distSq: number;
    preferLeft: boolean;
    preferAbove: boolean;
    y: number;
    x: number;
  } | null = null;

  for (const x of candXs) {
    for (const y of candYs) {
      if (findOverlappingBox(x, y, candW, candH, occupied, gap)) continue;
      const outOfSafe = x < minSafeX || y < minSafeY;
      const cx = x + candW / 2;
      const cy = y + candH / 2;
      const distSq = (cx - parentCx) ** 2 + (cy - parentCy) ** 2;
      const preferLeft = x < parentBox.x;
      const preferAbove = y < parentBox.y;
      if (
        !best ||
        (outOfSafe !== best.outOfSafe
          ? !outOfSafe
          : Math.abs(distSq - best.distSq) > 0.5
            ? distSq < best.distSq
            : preferLeft !== best.preferLeft
              ? !preferLeft
              : preferAbove !== best.preferAbove
                ? !preferAbove
                : y !== best.y
                  ? y < best.y
                  : x < best.x)
      ) {
        best = { outOfSafe, distSq, preferLeft, preferAbove, y, x };
      }
    }
  }

  return best ? { x: best.x, y: best.y } : null;
}

/**
 * Compute a non-overlapping placement for a new ACP session card on `canvasId`,
 * taking both Widget cards and existing ACP session cards into account.
 * When `parentSessionId` resolves to an active visible parent card on the same canvas,
 * prefers placing the child card directly to the right (or nearest surrounding ring) of the parent.
 */
export function computeNextAcpCardLayout(
  bundles: readonly WidgetBundleDto[],
  acpCards: readonly AcpSessionCardRecord[],
  canvasId: string,
  w = DEFAULT_ACP_CARD_WIDTH,
  h = DEFAULT_ACP_CARD_HEIGHT,
  parentSessionId?: string | null,
): { x: number; y: number; w: number; h: number; zIndex: number } {
  const occupied: Array<RenderedBox & { zIndex: number }> = [];

  for (const b of bundles) {
    if (!isLayoutVisibleOnCanvas(b.layout, canvasId) || b.layout.pinned) continue;
    const box = computeRenderedBox(b.layout, b.package);
    occupied.push({
      ...box,
      zIndex: b.layout.zIndex,
    });
  }

  let parentCard: AcpSessionCardRecord | null = null;
  const siblingBoxes: RenderedBox[] = [];

  for (const card of acpCards) {
    if (
      !card.visible ||
      card.archived ||
      card.archivedAt != null ||
      card.sessionId === ACP_DRAWER_SESSION_ID ||
      card.canvasId !== canvasId
    ) {
      continue;
    }
    const cardBox = computeAcpCardRenderedBox(card);
    if (parentSessionId && card.sessionId === parentSessionId) {
      parentCard = card;
    }
    if (card.pinned) continue;
    if (parentSessionId && card.parentSessionId === parentSessionId) {
      siblingBoxes.push(cardBox);
    }
    occupied.push({
      ...cardBox,
      zIndex: card.zIndex,
    });
  }

  const maxZ = occupied.reduce((acc, box) => Math.max(acc, box.zIndex), 0);

  if (parentCard) {
    const parentSlot = findNonOverlappingChildCardSlot(
      occupied,
      computeAcpCardRenderedBox(parentCard),
      Boolean(parentCard.pinned),
      siblingBoxes,
      w,
      h,
      CANVAS_RECOMMENDED_GAP,
    );
    if (parentSlot) {
      return { x: parentSlot.x, y: parentSlot.y, w, h, zIndex: maxZ + 1 };
    }
  }

  const gap = CANVAS_RECOMMENDED_GAP;
  const candidateCols = [CANVAS_SAFE_ORIGIN_X, 460, 860];
  const candBox = computeAcpCardRenderedBox({ x: 0, y: 0, w, h });
  const candidateW = candBox.width;
  const candidateH = candBox.height;

  const candidateYs = [CANVAS_SAFE_ORIGIN_Y];
  for (const box of occupied) {
    const bottom = box.y + box.height;
    const nextY = snapAfter(bottom + gap, bottom + gap);
    if (nextY >= CANVAS_SAFE_ORIGIN_Y) {
      candidateYs.push(nextY);
    }
  }
  const sortedCandidateYs = dedupSortedCoords(candidateYs);

  for (const y of sortedCandidateYs) {
    for (const rawX of candidateCols) {
      const x = snapToGrid(rawX);
      if (!findOverlappingBox(x, y, candidateW, candidateH, occupied, gap)) {
        return { x, y, w, h, zIndex: maxZ + 1 };
      }
    }
  }

  const fallbackStep = snapAfter(candidateH + gap, candidateH + gap);
  return {
    x: CANVAS_SAFE_ORIGIN_X,
    y: snapAfter(CANVAS_SAFE_ORIGIN_Y + occupied.length * fallbackStep, CANVAS_SAFE_ORIGIN_Y),
    w,
    h,
    zIndex: maxZ + 1,
  };
}

export function acpRecordToCanvasLayoutItem(card: AcpSessionCardRecord): CanvasLayoutItem {
  return {
    canvasId: card.canvasId,
    widgetId: card.sessionId,
    x: card.x,
    y: card.y,
    w: card.w,
    h: card.h,
    visible: card.visible,
    zIndex: card.zIndex,
    pinned: Boolean(card.pinned),
  };
}

export const MAX_RECENT_ACP_CWDS = 15;

export function normalizeCwdForHistory(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed || trimmed === '/' || trimmed === '\\') {
    return trimmed;
  }
  if (/^[A-Za-z]:[\\/]$/.test(trimmed)) {
    return trimmed;
  }
  return trimmed.replace(/[\\/]+$/, '') || trimmed;
}

function sameCwdEntry(a: string, b: string): boolean {
  if (/^[A-Za-z]:/.test(a) || /^[A-Za-z]:/.test(b)) {
    return a.toLowerCase() === b.toLowerCase();
  }
  return a === b;
}

export function recordRecentCwdList(
  existing: readonly string[],
  cwd: string,
  maxItems = MAX_RECENT_ACP_CWDS,
): string[] {
  const clean = normalizeCwdForHistory(cwd);
  if (!clean) return [...existing].slice(0, maxItems);
  const out = [clean];
  for (const item of existing) {
    const candidate = normalizeCwdForHistory(item);
    if (!candidate || out.some((seen) => sameCwdEntry(seen, candidate))) {
      continue;
    }
    out.push(candidate);
    if (out.length >= maxItems) break;
  }
  return out;
}

export function removeRecentCwdList(existing: readonly string[], target: string): string[] {
  const cleanTarget = normalizeCwdForHistory(target);
  return existing.filter((item) => !sameCwdEntry(normalizeCwdForHistory(item), cleanTarget));
}

export function getPreviewEngineModelPreset(engine: string): {
  defaultModelId: string;
  availableModels: AcpModelOption[];
  modelSwitchSupported: boolean;
  defaultThoughtLevel: string | null;
  availableThoughtLevels: AcpThoughtLevelOption[];
  thoughtLevelSwitchSupported: boolean;
} {
  switch (normalizeAcpEngineId(engine)) {
    case 'claude':
      return {
        defaultModelId: 'claude-sonnet-4-5',
        availableModels: [
          { modelId: 'claude-sonnet-4-5', name: 'Claude Sonnet 4.5' },
          { modelId: 'claude-opus-4-1', name: 'Claude Opus 4.1' },
          { modelId: 'claude-haiku-3-5', name: 'Claude Haiku 3.5' },
        ],
        modelSwitchSupported: true,
        defaultThoughtLevel: 'medium',
        availableThoughtLevels: [
          { value: 'low', name: 'Low' },
          { value: 'medium', name: 'Medium' },
          { value: 'high', name: 'High' },
          { value: 'max', name: 'Max' },
        ],
        thoughtLevelSwitchSupported: true,
      };
    case 'codex':
      return {
        defaultModelId: 'gpt-5.4',
        availableModels: [
          { modelId: 'gpt-5.4', name: 'GPT-5.4' },
          { modelId: 'gpt-5.4-mini', name: 'GPT-5.4 Mini' },
        ],
        modelSwitchSupported: true,
        defaultThoughtLevel: 'medium',
        availableThoughtLevels: [
          { value: 'low', name: 'Low' },
          { value: 'medium', name: 'Medium' },
          { value: 'high', name: 'High' },
          { value: 'xhigh', name: 'Extra High' },
        ],
        thoughtLevelSwitchSupported: true,
      };
    case 'opencode':
      return {
        defaultModelId: 'opencode/big-pickle',
        availableModels: [
          { modelId: 'opencode/big-pickle', name: 'Big Pickle' },
          { modelId: 'opencode/glm-4.7-free', name: 'GLM-4.7' },
        ],
        modelSwitchSupported: true,
        defaultThoughtLevel: 'medium',
        availableThoughtLevels: [
          { value: 'low', name: 'Low' },
          { value: 'medium', name: 'Medium' },
          { value: 'high', name: 'High' },
        ],
        thoughtLevelSwitchSupported: true,
      };
    case 'dsh':
      return {
        defaultModelId: '["deepseek-official","deepseek-v4-flash"]',
        availableModels: [
          { modelId: '["deepseek-official","deepseek-v4-flash"]', name: 'DeepSeek-V4-Flash' },
          { modelId: '["deepseek-official","deepseek-flash"]', name: 'DeepSeek-V4.1-Flash' },
          { modelId: '["deepseek-official","deepseek-v4-pro"]', name: 'DeepSeek-V4-Pro' },
        ],
        modelSwitchSupported: true,
        defaultThoughtLevel: 'high',
        availableThoughtLevels: [
          { value: 'off', name: 'Off' },
          { value: 'low', name: 'Low' },
          { value: 'high', name: 'High' },
          { value: 'max', name: 'Max' },
        ],
        thoughtLevelSwitchSupported: true,
      };
    case 'agy':
    default:
      return {
        defaultModelId: 'agy-default',
        availableModels: [{ modelId: 'agy-default', name: 'AGY Default' }],
        modelSwitchSupported: false,
        defaultThoughtLevel: null,
        availableThoughtLevels: [],
        thoughtLevelSwitchSupported: false,
      };
  }
}

export function isDblClickInteractiveTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') return false;
  const el = target as { closest?: (selector: string) => unknown };
  if (typeof el.closest !== 'function') return false;
  return Boolean(
    el.closest(
      'button, a, input, textarea, select, option, label, [role="button"], [role="radio"], [role="combobox"], [role="option"], [contenteditable="true"], .acp-model-readonly, .acp-thought-level-readonly',
    ),
  );
}

export function summarizeAcpPreviewText(raw: string, maxChars: number): string | null {
  const collapsed = raw.trim().replace(/\s+/g, ' ');
  if (!collapsed) return null;
  const chars = Array.from(collapsed);
  if (chars.length <= maxChars) return collapsed;
  return `${chars.slice(0, Math.max(1, maxChars - 1)).join('')}…`;
}

export interface SortAcpSessionsOptions {
  canvasId?: string;
  includeArchived?: boolean;
  excludeSessionId?: string;
}

export function sortAcpSessionsByCanvasPriority(
  sessions: readonly AcpSessionCardRecord[],
  activeCanvasId: string,
  options: SortAcpSessionsOptions = {},
): AcpSessionCardRecord[] {
  const filterCanvasId = options.canvasId?.trim() || null;
  const includeArchived = Boolean(options.includeArchived);
  const excludeSessionId = options.excludeSessionId?.trim() || null;

  return sessions
    .filter((s) => {
      if (excludeSessionId && s.sessionId === excludeSessionId) return false;
      if (!includeArchived && (s.archived || s.archivedAt != null)) return false;
      if (filterCanvasId && s.canvasId !== filterCanvasId) return false;
      return true;
    })
    .slice()
    .sort((a, b) => {
      const aCur = a.canvasId === activeCanvasId ? 1 : 0;
      const bCur = b.canvasId === activeCanvasId ? 1 : 0;
      if (bCur !== aCur) return bCur - aCur;
      if (b.updatedAt !== a.updatedAt) return b.updatedAt - a.updatedAt;
      return a.sessionId.localeCompare(b.sessionId);
    });
}

export interface BuildAcpListSnapshotParams {
  sessions: readonly AcpSessionCardRecord[];
  runtimeById: Readonly<Record<string, AcpSessionRuntimeState>>;
  canvases: readonly CanvasInfo[];
  activeCanvasId: string;
  canvasId?: string;
  includeArchived?: boolean;
  excludeSessionId?: string;
  locale?: ResolvedLocale;
}

export function buildAcpListSnapshot(params: BuildAcpListSnapshotParams): AcpListResult {
  const locale = params.locale ?? getCurrentLocale();
  const canvasMap = new Map<string, CanvasInfo>();
  for (const c of params.canvases) {
    canvasMap.set(c.id, c);
  }
  const activeCanvasInfo = canvasMap.get(params.activeCanvasId);
  const activeCanvasName = activeCanvasInfo
    ? resolveCanvasDisplayName(activeCanvasInfo, locale)
    : params.activeCanvasId;

  const sorted = sortAcpSessionsByCanvasPriority(params.sessions, params.activeCanvasId, {
    canvasId: params.canvasId,
    includeArchived: params.includeArchived,
    excludeSessionId: params.excludeSessionId,
  });

  const summaries: AcpMcpSessionSummary[] = sorted.map((rec) => {
    const rt = params.runtimeById[rec.sessionId];
    const items = rt?.items ?? [];
    const lastUser = [...items].reverse().find((i) => i.kind === 'user');
    const lastReply = [...items]
      .reverse()
      .find((i) => i.kind === 'assistant' || i.kind === 'error');
    const lastItemTs = items.length > 0 ? items[items.length - 1].ts : 0;
    const cInfo = canvasMap.get(rec.canvasId);
    const canvasName = cInfo ? resolveCanvasDisplayName(cInfo, locale) : rec.canvasId;

    return {
      sessionId: rec.sessionId,
      canvasId: rec.canvasId,
      canvasName,
      isCurrentCanvas: rec.canvasId === params.activeCanvasId,
      title: rec.title,
      engine: rec.engine,
      model: rec.modelId ?? rec.model ?? null,
      cwd: rec.cwd,
      remoteSessionId: rec.remoteSessionId ?? null,
      status: rt?.status ?? rec.status,
      archived: Boolean(rec.archived || rec.archivedAt != null),
      lastUserPrompt: lastUser
        ? summarizeAcpPreviewText(stripInjectedAcpPromptContext(lastUser.text), 160)
        : null,
      lastAssistantSummary: lastReply
        ? summarizeAcpPreviewText(
            lastReply.kind === 'assistant' ? lastReply.text : lastReply.summary,
            200,
          )
        : null,
      messageCount: items.length,
      updatedAt: Math.max(rec.updatedAt, lastItemTs),
    };
  });

  summaries.sort((a, b) => {
    if (a.isCurrentCanvas !== b.isCurrentCanvas) {
      return b.isCurrentCanvas ? 1 : -1;
    }
    if (b.updatedAt !== a.updatedAt) {
      return b.updatedAt - a.updatedAt;
    }
    return a.sessionId.localeCompare(b.sessionId);
  });

  return {
    activeCanvasId: params.activeCanvasId,
    activeCanvasName,
    count: summaries.length,
    sessions: summaries,
  };
}

export interface BuildAcpReadSnapshotParams {
  session: AcpSessionCardRecord;
  runtime: AcpSessionRuntimeState | undefined;
  canvases: readonly CanvasInfo[];
  activeCanvasId: string;
  limit?: number;
  includeToolCalls?: boolean;
  locale?: ResolvedLocale;
}

export function buildAcpReadSnapshot(params: BuildAcpReadSnapshotParams): AcpReadResult {
  const { session, runtime } = params;
  const locale = params.locale ?? getCurrentLocale();
  const limit = Math.min(200, Math.max(1, Math.floor(params.limit ?? 30)));
  const includeToolCalls = Boolean(params.includeToolCalls);
  const canvasInfo = params.canvases.find((c) => c.id === session.canvasId);
  const canvasName = canvasInfo
    ? resolveCanvasDisplayName(canvasInfo, locale)
    : session.canvasId;

  const items = runtime?.items ?? [];
  const totalMessages = items.length;
  const truncated = totalMessages > limit;
  const tail = items.slice(Math.max(0, totalMessages - limit));

  const pendingPermissions: AcpPendingPermissionInfo[] = items
    .filter(
      (item): item is Extract<AcpTimelineItem, { kind: 'permission' }> =>
        item.kind === 'permission' && !item.resolution,
    )
    .map((item) => ({
      requestId: item.requestId,
      toolCallId: item.toolCallId ?? null,
      title: item.title,
      toolKind: item.toolKind ?? null,
      rawInput: item.rawInput,
      options: item.options,
      ts: item.ts,
    }));

  const startSeq = Math.max(1, totalMessages - tail.length + 1);
  const messages: AcpReadTimelineMessage[] = tail.map((item, idx) => {
    const seq = startSeq + idx;
    switch (item.kind) {
      case 'user':
        return {
          id: item.id,
          seq,
          kind: 'user',
          role: 'user',
          text: stripInjectedAcpPromptContext(item.text),
          ts: item.ts,
        };
      case 'thought':
        return {
          id: item.id,
          seq,
          kind: 'thought',
          role: 'thought',
          text: item.text,
          ts: item.ts,
        };
      case 'assistant':
        return {
          id: item.id,
          seq,
          kind: 'assistant',
          role: 'assistant',
          text: item.text,
          ts: item.ts,
        };
      case 'tool': {
        const prefix = item.toolKind?.trim() || 'tool';
        const status = item.status?.trim() || 'running';
        const oneLineDetail = item.detail ? summarizeAcpPreviewText(item.detail, 100) : null;
        const summary = oneLineDetail
          ? `[${prefix}] ${item.title} (${status}) — ${oneLineDetail}`
          : `[${prefix}] ${item.title} (${status})`;
        return {
          id: item.id,
          seq,
          kind: 'tool',
          role: 'tool',
          toolCallId: item.toolCallId ?? null,
          toolKind: item.toolKind ?? null,
          title: item.title,
          status,
          summary,
          ...(includeToolCalls
            ? {
                input: item.rawInput,
                output: item.rawOutput,
                detail: item.detail ?? null,
                locations: item.locations ?? [],
              }
            : {}),
          ts: item.ts,
        };
      }
      case 'permission': {
        const status = item.resolution ? 'resolved' : 'pending';
        const summary = item.resolution
          ? `[permission] ${item.title} (${item.resolution})`
          : `[permission] ${item.title} (pending)`;
        return {
          id: item.id,
          seq,
          kind: 'permission',
          role: 'permission',
          requestId: item.requestId,
          toolCallId: item.toolCallId ?? null,
          toolKind: item.toolKind ?? null,
          title: item.title,
          status,
          summary,
          decision: item.resolution ?? null,
          options: !item.resolution || includeToolCalls ? item.options : [],
          ...(includeToolCalls ? { input: item.rawInput } : {}),
          ts: item.ts,
        };
      }
      case 'error':
        return {
          id: item.id,
          seq,
          kind: 'error',
          role: 'error',
          text: item.detail,
          summary: summarizeAcpPreviewText(item.summary, 200),
          status: 'error',
          ...(includeToolCalls ? { detail: item.detail } : {}),
          ts: item.ts,
        };
    }
  });

  const lastItemTs = items.length > 0 ? items[items.length - 1].ts : 0;
  return {
    sessionId: session.sessionId,
    canvasId: session.canvasId,
    canvasName,
    isCurrentCanvas: session.canvasId === params.activeCanvasId,
    title: session.title,
    engine: session.engine,
    model: session.modelId ?? session.model ?? null,
    cwd: session.cwd,
    remoteSessionId: session.remoteSessionId ?? null,
    status: runtime?.status ?? session.status,
    lastError: runtime?.lastError ?? session.lastError ?? null,
    archived: Boolean(session.archived || session.archivedAt != null),
    includeToolCalls,
    totalMessages,
    truncated,
    pendingPermissions,
    messages,
    createdAt: session.createdAt,
    updatedAt: Math.max(session.updatedAt, lastItemTs),
  };
}
