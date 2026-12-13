import type {
  AcpDispatchSource,
  AcpModelOption,
  AcpPermissionDecision,
  AcpPermissionMode,
  AcpPermissionOption,
  AcpPromptAttachment,
  AcpPromptCapabilities,
  AcpSessionStatus,
  AcpThoughtLevelOption,
} from '@contracts';
import { getCurrentLocale, getDictionary, type ResolvedLocale } from '../i18n';

export const ACP_DRAWER_SESSION_ID = 'acp-drawer';
export const ACP_OBSERVER_SESSION_PREFIX = 'acp-observer-';

export function isAcpObserverSessionId(sessionId: string | null | undefined): boolean {
  return typeof sessionId === 'string' && sessionId.trim().startsWith(ACP_OBSERVER_SESSION_PREFIX);
}

export type AcpObserverRuntimeStatus = 'idle' | 'observing' | 'updating' | 'paused' | 'error';

export const DEFAULT_ACP_CARD_WIDTH = 360;
export const DEFAULT_ACP_CARD_HEIGHT = 440;

export const ACP_ENGINE_IDS = ['claude', 'codex', 'agy', 'opencode', 'dsh'] as const;
export type AcpEngineId = (typeof ACP_ENGINE_IDS)[number] | 'custom';

export interface AcpEngineMeta {
  id: AcpEngineId;
  label: string;
  shortLabel: string;
  toneClass: string;
}

export interface AcpQueuedPromptItem {
  id: string;
  text: string;
  source?: AcpDispatchSource | null;
  attachments?: AcpPromptAttachment[];
}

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
      options?: AcpPermissionOption[];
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
  | { kind: 'titleUpdated'; title: string }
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
      autoDeliverArtifacts?: boolean;
      observerPaused?: boolean;
    }
  | {
      kind: 'observerStatusChanged';
      status: AcpObserverRuntimeStatus;
      paused?: boolean;
      updateCount?: number | null;
      lastObservedSeq?: number | null;
      engine?: string | null;
      model?: string | null;
      message?: string | null;
    }
  | { kind: 'statusChanged'; status: AcpSessionStatus; message?: string | null }
  | { kind: 'error'; message: string }
);

export interface AcpTimelineHistoryMeta {
  totalTimelineCount?: number | null;
  hasMoreHistory?: boolean | null;
  oldestTimelineSeq?: number | null;
}

export interface AcpSessionRuntimeState {
  status: AcpSessionStatus;
  lastError: string | null;
  hasUnreadReply?: boolean;
  observerStatus?: AcpObserverRuntimeStatus;
  observerUpdateCount?: number;
  observerLastObservedSeq?: number;
  observerEngine?: string | null;
  observerModel?: string | null;
  observerLastError?: string | null;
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

export function deriveDefaultAcpCardTitle(
  engine: string,
  cwd: string,
  locale: ResolvedLocale = getCurrentLocale(),
): string {
  const meta = getAcpEngineMeta(engine, locale);
  const dirName = extractCwdName(cwd);
  return dirName ? `${meta.label} · ${dirName}` : meta.label;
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

export function getPreviewDefaultPromptCapabilities(engine: string): AcpPromptCapabilities {
  const norm = normalizeAcpEngineId(engine);
  if (norm === 'dsh') {
    return { image: false, audio: false, embeddedContext: true };
  }
  return { image: true, audio: false, embeddedContext: true };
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
