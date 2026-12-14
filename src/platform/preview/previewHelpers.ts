import type {
  ActionSpec,
  AcpDispatchSource,
  AcpModelOption,
  AcpPermissionDecision,
  AcpPermissionMode,
  AcpPermissionOption,
  AcpPromptAttachment,
  AcpPromptCapabilities,
  AcpQueuedPromptItem,
  AcpSessionStatus,
  AcpThoughtLevelOption,
  CanvasLayoutItem,
  WidgetBundle,
} from '@contracts';
import { getCurrentLocale, getDictionary, type ResolvedLocale } from '@shared/i18n';

export const PREVIEW_ACP_DRAWER_SESSION_ID = 'acp-drawer';
export const PREVIEW_ACP_OBSERVER_SESSION_PREFIX = 'acp-observer-';
export const PREVIEW_DEFAULT_ACP_CARD_WIDTH = 360;
export const PREVIEW_DEFAULT_ACP_CARD_HEIGHT = 440;

export function isPreviewAcpObserverSessionId(sessionId: string | null | undefined): boolean {
  return (
    typeof sessionId === 'string' &&
    sessionId.trim().startsWith(PREVIEW_ACP_OBSERVER_SESSION_PREFIX)
  );
}

export interface PreviewViewportState {
  offsetX: number;
  offsetY: number;
  scale: number;
}

export function previewToPlainRecord(value: unknown): Record<string, unknown> {
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

export function previewProjectBundlesForCanvas(
  bundles: WidgetBundle[],
  layoutsByCanvas: Record<string, CanvasLayoutItem[]>,
  targetCanvasId: string,
): WidgetBundle[] {
  const canvasLayouts = layoutsByCanvas[targetCanvasId] ?? [];
  return bundles.map((bundle) => {
    const widgetId = bundle.package.manifest.id;
    const layout =
      canvasLayouts.find(
        (item) => item.widgetId === widgetId && item.canvasId === targetCanvasId,
      ) ?? null;
    return { ...bundle, layout };
  });
}

export function previewUpsertCanvasLayoutMap(
  layoutsByCanvas: Record<string, CanvasLayoutItem[]>,
  item: CanvasLayoutItem,
): Record<string, CanvasLayoutItem[]> {
  const cid = item.canvasId ?? 'default';
  const existing = layoutsByCanvas[cid] ?? [];
  const replaced = existing.some((entry) => entry.widgetId === item.widgetId);
  return {
    ...layoutsByCanvas,
    [cid]: replaced
      ? existing.map((entry) => (entry.widgetId === item.widgetId ? item : entry))
      : [...existing, item],
  };
}

export function previewSanitizeViewportState(raw: unknown): PreviewViewportState {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { offsetX: 0, offsetY: 0, scale: 1 };
  }
  const obj = raw as Partial<PreviewViewportState>;
  const offsetX = typeof obj.offsetX === 'number' && Number.isFinite(obj.offsetX) ? obj.offsetX : 0;
  const offsetY = typeof obj.offsetY === 'number' && Number.isFinite(obj.offsetY) ? obj.offsetY : 0;
  const scale =
    typeof obj.scale === 'number' && Number.isFinite(obj.scale)
      ? Math.min(5.0, Math.max(0.05, obj.scale))
      : 1;
  return { offsetX, offsetY, scale };
}

export function previewResolveActionKind(action: Pick<ActionSpec, 'type' | 'kind'>): string {
  const kind = typeof action.kind === 'string' ? action.kind.trim() : '';
  if (kind) return kind;
  return typeof action.type === 'string' ? action.type.trim() : '';
}

export function previewActionRequiresConfirm(
  action: Pick<ActionSpec, 'type' | 'kind' | 'requiresConfirm'>,
): boolean {
  if (typeof action.requiresConfirm === 'boolean') {
    return action.requiresConfirm;
  }
  return previewResolveActionKind(action) !== 'ai_prompt';
}

export function previewResolveWidgetConfig(
  schema: Record<string, unknown> | null | undefined,
  savedConfig?: Record<string, unknown> | null,
): Record<string, unknown> {
  const isPlain = (v: unknown): v is Record<string, unknown> =>
    typeof v === 'object' && v !== null && !Array.isArray(v);
  const resolved: Record<string, unknown> = {};
  if (isPlain(schema) && isPlain(schema.properties)) {
    const requiredSet = new Set<string>(
      Array.isArray(schema.required)
        ? schema.required.filter((item): item is string => typeof item === 'string')
        : [],
    );
    for (const [key, rawField] of Object.entries(schema.properties)) {
      if (!isPlain(rawField)) continue;
      const rawEnum = Array.isArray(rawField.enum)
        ? rawField.enum.filter(
            (v): v is string | number => typeof v === 'string' || typeof v === 'number',
          )
        : undefined;
      const rawType = typeof rawField.type === 'string' ? rawField.type : undefined;
      const defaultValue =
        typeof rawField.default === 'string' ||
        typeof rawField.default === 'number' ||
        typeof rawField.default === 'boolean'
          ? rawField.default
          : undefined;
      if (defaultValue !== undefined) {
        resolved[key] = defaultValue;
        continue;
      }
      const isSelect = Boolean(rawEnum && rawEnum.length > 0);
      const isBoolean =
        !isSelect && (rawType === 'boolean' || (!rawType && typeof rawField.default === 'boolean'));
      if (isBoolean) {
        resolved[key] = false;
      } else if (isSelect && !requiredSet.has(key) && rawEnum && rawEnum.length > 0) {
        resolved[key] = rawEnum[0];
      }
    }
  }
  if (isPlain(savedConfig)) {
    for (const [k, v] of Object.entries(savedConfig)) {
      if (v !== undefined && v !== null) {
        resolved[k] = v;
      }
    }
  }
  return resolved;
}

export type PreviewAcpEngineId = 'claude' | 'codex' | 'agy' | 'opencode' | 'dsh' | 'custom';

export function previewNormalizeAcpEngineId(raw: string): PreviewAcpEngineId {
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

export function previewExtractCwdName(cwd: string): string {
  const cleaned = cwd.trim().replace(/[\\/]+$/, '');
  if (!cleaned) return cwd.trim() || 'workspace';
  const parts = cleaned.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? cleaned;
}

export function previewDeriveDefaultAcpCardTitle(
  engine: string,
  cwd: string,
  locale: ResolvedLocale = getCurrentLocale(),
): string {
  const norm = previewNormalizeAcpEngineId(engine);
  const label =
    norm === 'claude'
      ? 'Claude Code'
      : norm === 'codex'
        ? 'Codex'
        : norm === 'agy'
          ? 'AGY'
          : norm === 'opencode'
            ? 'OpenCode'
            : norm === 'dsh'
              ? 'DSH'
              : engine.trim() || getDictionary(locale).acpSession.customAgentFallback;
  const dirName = previewExtractCwdName(cwd);
  return dirName ? `${label} · ${dirName}` : label;
}

export function previewGetEngineModelPreset(engine: string): {
  defaultModelId: string;
  availableModels: AcpModelOption[];
  modelSwitchSupported: boolean;
  defaultThoughtLevel: string | null;
  availableThoughtLevels: AcpThoughtLevelOption[];
  thoughtLevelSwitchSupported: boolean;
} {
  switch (previewNormalizeAcpEngineId(engine)) {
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

export function previewGetDefaultPromptCapabilities(engine: string): AcpPromptCapabilities {
  const norm = previewNormalizeAcpEngineId(engine);
  if (norm === 'dsh') {
    return { image: false, audio: false, embeddedContext: true };
  }
  return { image: true, audio: false, embeddedContext: true };
}

export type PreviewAcpTimelineItem =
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

export type PreviewAcpStreamEventPayload = {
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
      status: 'idle' | 'observing' | 'updating' | 'paused' | 'error';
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

export interface PreviewAcpRuntimeState {
  status: AcpSessionStatus;
  lastError: string | null;
  hasUnreadReply?: boolean;
  items: PreviewAcpTimelineItem[];
  queuedPrompts: string[];
  queuedPromptSources?: Array<AcpDispatchSource | null>;
  queuedPromptAttachments?: Array<AcpPromptAttachment[] | null>;
  nextSeq: number;
  totalTimelineCount?: number;
  hasMoreHistory?: boolean;
  oldestTimelineSeq?: number | null;
}

export function previewCreateInitialAcpRuntimeState(
  status: AcpSessionStatus = 'idle',
  lastError: string | null = null,
  initialItems: PreviewAcpTimelineItem[] = [],
  historyMeta?: {
    totalTimelineCount?: number | null;
    hasMoreHistory?: boolean | null;
    oldestTimelineSeq?: number | null;
  },
): PreviewAcpRuntimeState {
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

export function previewAppendUserPrompt<T extends PreviewAcpRuntimeState>(
  prev: T,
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
): T {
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

export function previewDequeuePromptAt<T extends PreviewAcpRuntimeState>(
  prev: T,
  index: number,
): T {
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

export function previewPromoteQueuedPromptAt<T extends PreviewAcpRuntimeState>(
  prev: T,
  index: number,
): T {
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
