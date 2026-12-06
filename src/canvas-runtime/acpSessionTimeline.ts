import type {
  AcpModelOption,
  AcpPermissionDecision,
  AcpPermissionMode,
  AcpPermissionOption,
  AcpSessionCardRecord,
  AcpSessionStatus,
  AcpTimelineItem as ProtocolAcpTimelineItem,
  CanvasLayoutItem,
  WidgetBundleDto,
} from '../generated/protocol';
import { getCurrentLocale, getDictionary, type ResolvedLocale } from '../i18n';
import {
  CANVAS_SAFE_ORIGIN_X,
  CANVAS_SAFE_ORIGIN_Y,
  computeRenderedBox,
  totalChromeHeight,
  WIDGET_FRAME_BORDER_PX,
  WIDGET_HEADER_HEIGHT,
} from './cardGeometry';
import { isLayoutVisibleOnCanvas } from './canvasSync';
import { snapToGrid } from './Viewport';

export const DEFAULT_ACP_CARD_WIDTH = 360;
export const DEFAULT_ACP_CARD_HEIGHT = 280;

export const ACP_ENGINE_IDS = ['claude', 'codex', 'agy', 'opencode'] as const;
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

export type AcpStreamEventPayload = {
  sessionId: string;
  engine?: string;
  seq?: number;
  ts?: number;
} & (
  | { kind: 'textChunk'; text: string }
  | { kind: 'thoughtChunk'; text: string }
  | {
      kind: 'toolCall';
      toolCallId?: string;
      title: string;
      status: string;
      toolKind?: string;
      detail?: string;
    }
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
      permissionMode?: AcpPermissionMode;
      modeId?: string;
    }
  | { kind: 'statusChanged'; status: AcpSessionStatus; message?: string | null }
  | { kind: 'error'; message: string }
);

export type AcpTimelineItem = ProtocolAcpTimelineItem;

export interface AcpSessionRuntimeState {
  status: AcpSessionStatus;
  lastError: string | null;
  items: AcpTimelineItem[];
  queuedPrompts: string[];
  nextSeq: number;
}

export function createInitialAcpRuntimeState(
  status: AcpSessionStatus = 'idle',
  lastError: string | null = null,
  initialItems: AcpTimelineItem[] = [],
): AcpSessionRuntimeState {
  return {
    status,
    lastError,
    items: initialItems,
    queuedPrompts: [],
    nextSeq: initialItems.length + 1,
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
): AcpSessionRuntimeState {
  const clean = text.trim();
  if (!clean) return prev;
  const seq = prev.nextSeq;
  return {
    ...prev,
    status: 'running',
    lastError: null,
    nextSeq: seq + 1,
    items: [
      ...prev.items,
      { id: `u-${seq}`, kind: 'user', text: clean, ts },
    ],
  };
}

export function enqueuePrompt(prev: AcpSessionRuntimeState, text: string): AcpSessionRuntimeState {
  const clean = text.trim();
  if (!clean) return prev;
  return {
    ...prev,
    queuedPrompts: [...prev.queuedPrompts, clean],
  };
}

export function dequeuePromptAt(
  prev: AcpSessionRuntimeState,
  index: number,
): AcpSessionRuntimeState {
  if (index < 0 || index >= prev.queuedPrompts.length) return prev;
  return {
    ...prev,
    queuedPrompts: prev.queuedPrompts.filter((_, i) => i !== index),
  };
}

export function reduceAcpEvent(
  prev: AcpSessionRuntimeState,
  ev: AcpStreamEventPayload,
): AcpSessionRuntimeState {
  const ts = typeof ev.ts === 'number' && ev.ts > 0 ? ev.ts : Date.now();
  const seq = prev.nextSeq;

  switch (ev.kind) {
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
            ts,
          },
        ],
      };
    }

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
            title: ev.title,
            toolKind: ev.toolKind,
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
  | { id: string; kind: 'user'; text: string; ts: number }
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

    blocks.push(cur);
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

const SLOT_GAP_PX = 20;

/**
 * Compute a non-overlapping placement for a new ACP session card on `canvasId`,
 * taking both Widget cards and existing ACP session cards into account.
 */
export function computeNextAcpCardLayout(
  bundles: readonly WidgetBundleDto[],
  acpCards: readonly AcpSessionCardRecord[],
  canvasId: string,
  w = DEFAULT_ACP_CARD_WIDTH,
  h = DEFAULT_ACP_CARD_HEIGHT,
): { x: number; y: number; w: number; h: number; zIndex: number } {
  const occupied: Array<{ x: number; y: number; w: number; h: number; zIndex: number }> = [];

  for (const b of bundles) {
    if (!isLayoutVisibleOnCanvas(b.layout, canvasId)) continue;
    const box = computeRenderedBox(b.layout, b.package);
    occupied.push({
      x: box.x,
      y: box.y,
      w: box.width,
      h: box.height,
      zIndex: b.layout.zIndex,
    });
  }

  for (const card of acpCards) {
    if (!card.visible || card.canvasId !== canvasId) continue;
    occupied.push({
      x: card.x,
      y: card.y,
      w: card.w + WIDGET_FRAME_BORDER_PX,
      h:
        card.h +
        totalChromeHeight({
          headerHeight: WIDGET_HEADER_HEIGHT,
          actionBarHeight: 0,
          borderPx: WIDGET_FRAME_BORDER_PX,
        }),
      zIndex: card.zIndex,
    });
  }

  const maxZ = occupied.reduce((acc, box) => Math.max(acc, box.zIndex), 0);
  const candidateCols = [CANVAS_SAFE_ORIGIN_X, 460, 860];
  const candidateW = w + WIDGET_FRAME_BORDER_PX;
  const candidateH = h + WIDGET_HEADER_HEIGHT + WIDGET_FRAME_BORDER_PX;

  for (let row = 0; row < 12; row++) {
    const y = snapToGrid(CANVAS_SAFE_ORIGIN_Y + row * 340);
    for (const rawX of candidateCols) {
      const x = snapToGrid(rawX);
      const overlaps = occupied.some(
        (box) =>
          x < box.x + box.w + SLOT_GAP_PX &&
          x + candidateW + SLOT_GAP_PX > box.x &&
          y < box.y + box.h + SLOT_GAP_PX &&
          y + candidateH + SLOT_GAP_PX > box.y,
      );
      if (!overlaps) {
        return { x, y, w, h, zIndex: maxZ + 1 };
      }
    }
  }

  return {
    x: CANVAS_SAFE_ORIGIN_X,
    y: snapToGrid(CANVAS_SAFE_ORIGIN_Y + occupied.length * 40),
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
      };
    case 'codex':
      return {
        defaultModelId: 'gpt-5.4',
        availableModels: [
          { modelId: 'gpt-5.4', name: 'GPT-5.4' },
          { modelId: 'gpt-5.4-mini', name: 'GPT-5.4 Mini' },
        ],
        modelSwitchSupported: true,
      };
    case 'opencode':
      return {
        defaultModelId: 'opencode/big-pickle',
        availableModels: [
          { modelId: 'opencode/big-pickle', name: 'Big Pickle' },
          { modelId: 'opencode/glm-4.7-free', name: 'GLM-4.7' },
        ],
        modelSwitchSupported: true,
      };
    case 'agy':
    default:
      return {
        defaultModelId: 'agy-default',
        availableModels: [{ modelId: 'agy-default', name: 'AGY Default' }],
        modelSwitchSupported: false,
      };
  }
}

export function isDblClickInteractiveTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') return false;
  const el = target as { closest?: (selector: string) => unknown };
  if (typeof el.closest !== 'function') return false;
  return Boolean(
    el.closest(
      'button, a, input, textarea, select, option, label, [role="button"], [role="radio"], [role="combobox"], [role="option"], [contenteditable="true"], .acp-model-readonly',
    ),
  );
}
