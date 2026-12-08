import type {
  AcpModelOption,
  AcpSessionStatus,
  AcpThoughtLevelOption,
} from '../../generated/protocol';
import { getCurrentLocale, getDictionary, type ResolvedLocale } from '../../i18n';
import {
  MAX_RECENT_ACP_CWDS,
  type AcpEngineId,
  type AcpEngineMeta,
  type AcpStatusMeta,
  type CompactCwdDisplay,
  type FormatCompactCwdOptions,
  type FriendlyAcpError,
} from './types';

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

const MAX_ACP_TITLE_CHARS = 200;

/**
 * Normalize an ACP session title into a non-empty single-line string, matching
 * the Rust `sanitize_acp_session_title` helper.
 */
export function sanitizeAcpTitleInput(raw: string): string | null {
  let out = '';
  let prevWs = true;
  for (const ch of raw) {
    const code = ch.codePointAt(0) ?? 0;
    const isCtrlOrWs = code <= 0x1f || code === 0x7f || /\s/.test(ch);
    if (isCtrlOrWs) {
      if (!prevWs) {
        out += ' ';
        prevWs = true;
      }
    } else {
      out += ch;
      prevWs = false;
    }
  }
  const collapsed = out.trim();
  if (!collapsed) return null;
  const chars = Array.from(collapsed);
  const limited =
    chars.length > MAX_ACP_TITLE_CHARS ? chars.slice(0, MAX_ACP_TITLE_CHARS).join('').trim() : collapsed;
  return limited || null;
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

export function getAcpStatusMeta(
  status: AcpSessionStatus,
  hasPendingPermission = false,
  locale: ResolvedLocale = getCurrentLocale(),
  isUnread = false,
): AcpStatusMeta {
  const labels = getDictionary(locale).acpSession.statusLabels;
  switch (status) {
    case 'running':
      return { status, label: labels.running, isAttention: false, isRunning: true, isUnread: false };
    case 'waiting':
      return {
        status,
        label: hasPendingPermission ? labels.waitingConfirm : labels.waitingReply,
        isAttention: true,
        isRunning: false,
        isUnread: false,
      };
    case 'done':
      return {
        status,
        label: isUnread ? labels.doneUnread : labels.done,
        isAttention: false,
        isRunning: false,
        isUnread,
      };
    case 'error':
      return { status, label: labels.error, isAttention: false, isRunning: false, isUnread: false };
    case 'idle':
    default:
      return {
        status: 'idle',
        label: labels.idle,
        isAttention: false,
        isRunning: false,
        isUnread: false,
      };
  }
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

export function isToolRunningStatus(status: string): boolean {
  const s = status.trim().toLowerCase();
  return s === 'running' || s === 'in_progress' || s === 'pending' || s === 'started';
}

export function isToolFailedStatus(status: string): boolean {
  const s = status.trim().toLowerCase();
  return s === 'failed' || s === 'error' || s === 'cancelled' || s === 'rejected';
}

export function summarizeRawInput(rawInput: unknown): string | undefined {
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
