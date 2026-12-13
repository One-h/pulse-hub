import type {
  ActionSpec,
  WidgetManifest,
  WidgetPackage,
} from '@contracts';

export interface ActionExecutionResult {
  widgetId: string;
  actionId: string;
  label: string;
  status: number;
  ok: boolean;
  response: unknown;
}

export interface ActionExecutionOutcome {
  seq: number;
  widgetId: string;
  actionId: string;
  ok: boolean;
  status?: number;
  response?: unknown;
  error?: string;
}
import {
  getCurrentLocale,
  getDictionary,
  resolveWidgetActionLabel,
  resolveWidgetName,
  type ResolvedLocale,
} from '@shared/i18n';
import { resolveWidgetConfig } from './configSchema';

const CWD_CONFIG_KEYS = [
  'cwd',
  'workingDir',
  'workDir',
  'repoPath',
  'projectPath',
  'workspacePath',
] as const;

const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export type AiResultTargetParsed =
  | { kind: 'state' }
  | { kind: 'state_path'; segments: string[] }
  | { kind: 'preview' }
  | { kind: 'clipboard' }
  | { kind: 'topic' };

/** Return the canonical action kind (`kind` preferred when non-empty, falling back to `type`). */
export function resolveActionKind(action: Pick<ActionSpec, 'type' | 'kind'>): string {
  const kind = typeof action.kind === 'string' ? action.kind.trim() : '';
  if (kind) return kind;
  return typeof action.type === 'string' ? action.type.trim() : '';
}

/** Return whether an action requires user confirmation before execution (`ai_prompt` defaults to false). */
export function actionRequiresConfirm(
  action: Pick<ActionSpec, 'type' | 'kind' | 'requiresConfirm'>,
): boolean {
  if (typeof action.requiresConfirm === 'boolean') {
    return action.requiresConfirm;
  }
  return resolveActionKind(action) !== 'ai_prompt';
}

function hasControlChars(value: string, allowNewlines = false): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code === 0) return true;
    if (!allowNewlines && (code === 10 || code === 13)) return true;
  }
  return false;
}

function collectSecretFieldKeys(configSchema?: Record<string, unknown>): Set<string> {
  const secrets = new Set<string>();
  const props = configSchema?.properties;
  if (!props || typeof props !== 'object' || Array.isArray(props)) {
    return secrets;
  }
  for (const [key, rawSpec] of Object.entries(props as Record<string, unknown>)) {
    if (
      rawSpec &&
      typeof rawSpec === 'object' &&
      !Array.isArray(rawSpec) &&
      (rawSpec as Record<string, unknown>).format === 'secret'
    ) {
      secrets.add(key);
    }
  }
  return secrets;
}

/** Validate `resultTarget` for `ai_prompt` actions. */
export function validateAiResultTarget(
  raw: string,
  actionId = 'ai',
): { ok: true; target: AiResultTargetParsed } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (!trimmed || hasControlChars(trimmed)) {
    return {
      ok: false,
      error: `ai_prompt action '${actionId}' has empty or invalid 'resultTarget'`,
    };
  }
  if (trimmed === 'state') {
    return { ok: true, target: { kind: 'state' } };
  }
  if (trimmed === 'preview' || trimmed === 'panel') {
    return { ok: true, target: { kind: 'preview' } };
  }
  if (trimmed === 'clipboard') {
    return { ok: true, target: { kind: 'clipboard' } };
  }
  if (trimmed === 'topic') {
    return { ok: true, target: { kind: 'topic' } };
  }
  if (trimmed.startsWith('state.')) {
    const segments = trimmed.slice('state.'.length).split('.');
    if (segments.length === 0 || segments.length > 8) {
      return {
        ok: false,
        error: `ai_prompt action '${actionId}' resultTarget '${trimmed}' path depth must be 1..=8`,
      };
    }
    for (const seg of segments) {
      if (
        !seg ||
        seg.length > 64 ||
        DANGEROUS_KEYS.has(seg) ||
        !/^[a-zA-Z0-9_-]+$/.test(seg)
      ) {
        return {
          ok: false,
          error: `ai_prompt action '${actionId}' has invalid resultTarget segment '${seg}'`,
        };
      }
    }
    return { ok: true, target: { kind: 'state_path', segments } };
  }
  return {
    ok: false,
    error: `ai_prompt action '${actionId}' has unsupported resultTarget '${trimmed}'`,
  };
}

function validateTemplateAgainstSecrets(
  template: string,
  secretKeys: Set<string>,
  actionId: string,
  fieldName: string,
): { ok: true } | { ok: false; error: string } {
  if (/\{\{\s*secret:/i.test(template)) {
    return {
      ok: false,
      error: `ai_prompt action '${actionId}' ${fieldName} cannot reference {{secret:...}} placeholders`,
    };
  }
  const re = /\{\{\s*config\s*[:.]\s*([a-zA-Z0-9._-]+)\s*\}\}/g;
  let match: RegExpExecArray | null = re.exec(template);
  while (match) {
    const key = match[1];
    if (secretKeys.has(key)) {
      return {
        ok: false,
        error: `ai_prompt action '${actionId}' ${fieldName} cannot reference secret config field '${key}'`,
      };
    }
    match = re.exec(template);
  }
  return { ok: true };
}

function validateTopicInline(rawTopic: unknown): { ok: true; topic: string } | { ok: false; error: string } {
  const topic = typeof rawTopic === 'string' ? rawTopic.trim() : '';
  if (!topic) {
    return { ok: false, error: "topic must be a non-empty string" };
  }
  if (topic.startsWith('hub.')) {
    return { ok: false, error: `cannot target reserved system topic '${topic}'` };
  }
  if (topic.length > 128 || !/^[a-zA-Z0-9._-]+$/.test(topic)) {
    return { ok: false, error: `invalid topic '${topic}'` };
  }
  return { ok: true, topic };
}

/** Client-side mirror of `widget_pkg` validation for `ai_prompt` actions. */
export function validateAiActionSpec(
  action: ActionSpec,
  configSchema?: Record<string, unknown>,
): { ok: true } | { ok: false; error: string } {
  const typeStr = typeof action.type === 'string' ? action.type.trim() : '';
  const kindStr = typeof action.kind === 'string' ? action.kind.trim() : '';
  if (typeStr && kindStr && typeStr !== kindStr) {
    return {
      ok: false,
      error: `action '${action.id}' has conflicting 'type' ('${typeStr}') and 'kind' ('${kindStr}')`,
    };
  }

  const kind = resolveActionKind(action);
  if (kind !== 'ai_prompt') {
    return { ok: false, error: `expected ai_prompt action, got '${kind}'` };
  }

  const tpl = typeof action.promptTemplate === 'string' ? action.promptTemplate : '';
  if (!tpl.trim()) {
    return {
      ok: false,
      error: `ai_prompt action '${action.id}' must specify a non-empty 'promptTemplate'`,
    };
  }
  if (hasControlChars(tpl, true)) {
    return {
      ok: false,
      error: `ai_prompt action '${action.id}' promptTemplate contains null byte`,
    };
  }

  const secretKeys = collectSecretFieldKeys(configSchema);
  const tplSecCheck = validateTemplateAgainstSecrets(tpl, secretKeys, action.id, 'promptTemplate');
  if (!tplSecCheck.ok) return tplSecCheck;

  if (action.cwd !== undefined && action.cwd !== null) {
    const rawCwd = String(action.cwd);
    if (!rawCwd.trim() || hasControlChars(rawCwd)) {
      return {
        ok: false,
        error: `ai_prompt action '${action.id}' has empty or invalid 'cwd'`,
      };
    }
    const cwdSecCheck = validateTemplateAgainstSecrets(rawCwd, secretKeys, action.id, 'cwd');
    if (!cwdSecCheck.ok) return cwdSecCheck;
  }

  if (action.resultTopic !== undefined && action.resultTopic !== null) {
    const topicCheck = validateTopicInline(action.resultTopic);
    if (!topicCheck.ok) {
      return { ok: false, error: `ai_prompt action '${action.id}': ${topicCheck.error}` };
    }
  }

  if (action.resultTarget !== undefined && action.resultTarget !== null) {
    const targetCheck = validateAiResultTarget(String(action.resultTarget), action.id);
    if (!targetCheck.ok) return targetCheck;
    if (
      targetCheck.target.kind === 'topic' &&
      !(typeof action.resultTopic === 'string' && action.resultTopic.trim())
    ) {
      return {
        ok: false,
        error: `ai_prompt action '${action.id}' with resultTarget 'topic' must specify 'resultTopic'`,
      };
    }
  }

  return { ok: true };
}

function isAbsolutePathLike(p: string): boolean {
  return p.startsWith('/') || p.startsWith('~') || /^[a-zA-Z]:[\\/]/.test(p);
}

function joinRelativeCwd(base: string, rel: string): string {
  const cleanRel = rel.replace(/^\.[\\/]/, '');
  if (!cleanRel || cleanRel === '.') return base;
  if (base === '.') return cleanRel;
  const trimmedBase = base.replace(/[\\/]+$/, '');
  return `${trimmedBase}/${cleanRel}`;
}

function resolveCwdCandidate(raw: string, baseGlobal: string): string {
  const trimmed = raw.trim();
  if (!trimmed || trimmed === '.') return baseGlobal;
  if (isAbsolutePathLike(trimmed)) return trimmed;
  return joinRelativeCwd(baseGlobal, trimmed);
}

function formatScalarOrJson(val: unknown): string {
  if (val === null || val === undefined) return '';
  if (typeof val === 'string') return val;
  if (typeof val === 'number' || typeof val === 'boolean') return String(val);
  try {
    return JSON.stringify(val, null, 2);
  } catch {
    return '';
  }
}

function lookupDotPath(root: unknown, dotPath: string): unknown {
  let cur: unknown = root;
  for (const seg of dotPath.split('.')) {
    if (!seg || DANGEROUS_KEYS.has(seg)) return undefined;
    if (Array.isArray(cur)) {
      const idx = Number(seg);
      if (!Number.isInteger(idx) || idx < 0 || idx >= cur.length) return undefined;
      cur = cur[idx];
    } else if (cur && typeof cur === 'object') {
      cur = (cur as Record<string, unknown>)[seg];
    } else {
      return undefined;
    }
  }
  return cur;
}

/**
 * Resolve effective `cwd` for an `ai_prompt` action:
 * 1. `action.cwd` (resolving `{{config:...}}`)
 * 2. Card-configured working directory (`cwd`, `workingDir`, `workDir`, `repoPath`, `projectPath`, `workspacePath`, or `format: "directory"|"cwd"`)
 * 3. Global default working directory (`DesktopSettings.defaultCwd`) or fallback.
 */
export function resolveActionCwd(params: {
  action: ActionSpec;
  configSchema?: Record<string, unknown>;
  effectiveConfig?: Record<string, unknown>;
  globalDefaultCwd?: string | null;
  fallbackCwd?: string;
}): string {
  const {
    action,
    configSchema,
    effectiveConfig = {},
    globalDefaultCwd,
    fallbackCwd = '.',
  } = params;
  const secretKeys = collectSecretFieldKeys(configSchema);
  const baseGlobal =
    typeof globalDefaultCwd === 'string' && globalDefaultCwd.trim()
      ? globalDefaultCwd.trim()
      : fallbackCwd.trim() || '.';

  if (typeof action.cwd === 'string' && action.cwd.trim()) {
    const resolvedTpl = action.cwd.replace(
      /\{\{\s*config\s*[:.]\s*([a-zA-Z0-9._-]+)\s*\}\}/g,
      (_full, key: string) => {
        if (secretKeys.has(key)) return '';
        const val = formatScalarOrJson(effectiveConfig[key]);
        return hasControlChars(val) ? '' : val;
      },
    );
    const trimmed = resolvedTpl.trim();
    if (trimmed) {
      return resolveCwdCandidate(trimmed, baseGlobal);
    }
  }

  for (const key of CWD_CONFIG_KEYS) {
    if (secretKeys.has(key)) continue;
    const raw = effectiveConfig[key];
    if (typeof raw === 'string' && raw.trim() && !hasControlChars(raw)) {
      return resolveCwdCandidate(raw, baseGlobal);
    }
  }

  const props = configSchema?.properties;
  if (props && typeof props === 'object' && !Array.isArray(props)) {
    for (const [key, spec] of Object.entries(props as Record<string, unknown>)) {
      if (secretKeys.has(key) || !spec || typeof spec !== 'object') continue;
      const fmt = (spec as Record<string, unknown>).format;
      if (fmt === 'directory' || fmt === 'cwd') {
        const raw = effectiveConfig[key];
        if (typeof raw === 'string' && raw.trim() && !hasControlChars(raw)) {
          return resolveCwdCandidate(raw, baseGlobal);
        }
      }
    }
  }

  return baseGlobal;
}

/** Redact secret config fields and long inline `data:image/*` blobs before sending into prompts. */
export function sanitizeValueForPrompt(
  value: unknown,
  secretKeys?: Set<string>,
): unknown {
  if (typeof value === 'string') {
    if (value.startsWith('data:image/') && value.length > 256) {
      return '[inline data:image redacted]';
    }
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeValueForPrompt(item));
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (DANGEROUS_KEYS.has(k)) continue;
      if (secretKeys?.has(k)) continue;
      out[k] = sanitizeValueForPrompt(v);
    }
    return out;
  }
  return value;
}

/** Build readable card context (`{{toContext}}` / `{{context}}`) from widget manifest, state, config & cwd. */
export function buildWidgetContextSummary(params: {
  manifest: Pick<WidgetManifest, 'id' | 'name' | 'renderer' | 'configSchema'>;
  state: Record<string, unknown>;
  effectiveConfig?: Record<string, unknown>;
  cwd: string;
  payload?: Record<string, unknown>;
}): string {
  const { manifest, state, effectiveConfig = {}, cwd, payload } = params;
  const secretKeys = collectSecretFieldKeys(manifest.configSchema);
  const cleanState = sanitizeValueForPrompt(state) as Record<string, unknown>;
  const cleanConfig = sanitizeValueForPrompt(effectiveConfig, secretKeys) as Record<string, unknown>;

  const lines: string[] = [
    `Widget: ${manifest.name} (${manifest.id}, renderer: ${manifest.renderer})`,
    `Working Directory (cwd): ${cwd}`,
  ];

  if (typeof cleanState.toContext === 'string' && cleanState.toContext.trim()) {
    lines.push('', 'Card Context:', cleanState.toContext.trim());
  }

  if (Object.keys(cleanConfig).length > 0) {
    lines.push(`Config: ${JSON.stringify(cleanConfig)}`);
  }

  if (typeof cleanState.title === 'string') {
    const sub = typeof cleanState.subtitle === 'string' && cleanState.subtitle ? ` — ${cleanState.subtitle}` : '';
    const badge = typeof cleanState.badge === 'string' && cleanState.badge ? ` [${cleanState.badge}]` : '';
    lines.push(`Title: ${cleanState.title}${sub}${badge}`);
  }

  if (Array.isArray(cleanState.metrics)) {
    for (const m of cleanState.metrics.slice(0, 12)) {
      if (m && typeof m === 'object' && 'label' in m && 'value' in m) {
        lines.push(`- ${String((m as { label: unknown }).label)}: ${String((m as { value: unknown }).value)}`);
      }
    }
  }

  if (Array.isArray(cleanState.items) && cleanState.items.length > 0) {
    lines.push('Items:');
    for (const item of cleanState.items.slice(0, 20)) {
      if (item && typeof item === 'object' && typeof (item as { title?: unknown }).title === 'string') {
        const it = item as { title: string; detail?: string };
        lines.push(it.detail ? `  * ${it.title} (${it.detail})` : `  * ${it.title}`);
      }
    }
  }

  if (Array.isArray(cleanState.notes)) {
    const activeId = typeof cleanState.activeNoteId === 'string' ? cleanState.activeNoteId : '';
    lines.push('Notes:');
    for (const rawNote of cleanState.notes.slice(0, 10)) {
      if (!rawNote || typeof rawNote !== 'object') continue;
      const n = rawNote as { id?: string; tag?: string; title?: string; content?: string };
      const marker = activeId && n.id === activeId ? ' [ACTIVE]' : '';
      lines.push(`- [${n.tag ?? 'note'}] ${n.title ?? ''}${marker}:\n${n.content ?? ''}`);
    }
  }

  if (payload && Object.keys(payload).length > 0) {
    lines.push(`Action Payload: ${JSON.stringify(sanitizeValueForPrompt(payload))}`);
  }

  const stateJson = JSON.stringify(cleanState, null, 2);
  const boundedJson =
    stateJson.length > 6000 ? `${stateJson.slice(0, 6000)}\n...[truncated]` : stateJson;
  lines.push(`State JSON:\n${boundedJson}`);

  return lines.join('\n');
}

/** Single-pass template renderer for `ai_prompt` `promptTemplate`. */
export function renderAiPromptTemplate(params: {
  template: string;
  manifest: Pick<WidgetManifest, 'id' | 'name' | 'renderer' | 'configSchema'>;
  state: Record<string, unknown>;
  effectiveConfig?: Record<string, unknown>;
  cwd: string;
  payload?: Record<string, unknown>;
}): { ok: true; prompt: string } | { ok: false; error: string } {
  const { template, manifest, state, effectiveConfig = {}, cwd, payload } = params;
  if (!template.trim()) {
    return { ok: false, error: 'ai_prompt promptTemplate cannot be empty' };
  }
  if (hasControlChars(template, true)) {
    return { ok: false, error: 'ai_prompt promptTemplate contains null byte' };
  }
  const secretKeys = collectSecretFieldKeys(manifest.configSchema);
  const secCheck = validateTemplateAgainstSecrets(template, secretKeys, manifest.id, 'promptTemplate');
  if (!secCheck.ok) return secCheck;

  const cleanState = sanitizeValueForPrompt(state) as Record<string, unknown>;
  const cleanPayload = payload ? (sanitizeValueForPrompt(payload) as Record<string, unknown>) : undefined;
  let cachedContext: string | null = null;

  let out = '';
  let cursor = 0;
  while (cursor < template.length) {
    const start = template.indexOf('{{', cursor);
    if (start === -1) {
      out += template.slice(cursor);
      break;
    }
    out += template.slice(cursor, start);
    const end = template.indexOf('}}', start + 2);
    if (end === -1) {
      out += template.slice(start);
      break;
    }

    const expr = template.slice(start + 2, end).trim();
    const nextCursor = end + 2;

    if (expr.toLowerCase().startsWith('secret:')) {
      return { ok: false, error: 'ai_prompt promptTemplate cannot reference {{secret:...}} placeholders' };
    } else if (expr === 'cwd') {
      out += cwd;
    } else if (expr === 'widget.id') {
      out += manifest.id;
    } else if (expr === 'widget.name') {
      out += manifest.name;
    } else if (expr === 'widget.renderer') {
      out += manifest.renderer;
    } else if (expr === 'toContext' || expr === 'context') {
      if (cachedContext === null) {
        cachedContext = buildWidgetContextSummary({
          manifest,
          state,
          effectiveConfig,
          cwd,
          payload,
        });
      }
      out += cachedContext;
    } else if (expr === 'state') {
      out += JSON.stringify(cleanState, null, 2);
    } else if (expr.startsWith('state.')) {
      const found = lookupDotPath(cleanState, expr.slice('state.'.length));
      out += formatScalarOrJson(found);
    } else if (expr.startsWith('config:') || expr.startsWith('config.')) {
      const key = expr.slice('config:'.length).trim();
      if (secretKeys.has(key)) {
        return { ok: false, error: `ai_prompt cannot read secret config field '${key}'` };
      }
      out += formatScalarOrJson(effectiveConfig[key]);
    } else if (expr === 'payload') {
      if (cleanPayload) {
        out += JSON.stringify(cleanPayload, null, 2);
      }
    } else if (expr.startsWith('payload.')) {
      if (cleanPayload) {
        const found = lookupDotPath(cleanPayload, expr.slice('payload.'.length));
        out += formatScalarOrJson(found);
      }
    } else {
      out += template.slice(start, nextCursor);
    }

    cursor = nextCursor;
  }

  return { ok: true, prompt: out };
}

/** Extract structured JSON object/array if raw text is JSON or contains a fenced ````json` block. */
export function extractStructuredAiResult(rawText: string): unknown | null {
  const trimmed = rawText.trim();
  if (!trimmed) return null;

  if (
    (trimmed.startsWith('{') && trimmed.endsWith('}')) ||
    (trimmed.startsWith('[') && trimmed.endsWith(']'))
  ) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (parsed && typeof parsed === 'object') return parsed;
    } catch {
      // Fall through to fenced block extraction
    }
  }

  const fenceRe = /```(?:json)?\s*\n([\s\S]*?)```/gi;
  let match: RegExpExecArray | null = fenceRe.exec(trimmed);
  while (match) {
    const body = match[1]?.trim() ?? '';
    if (body.startsWith('{') || body.startsWith('[')) {
      try {
        const parsed: unknown = JSON.parse(body);
        if (parsed && typeof parsed === 'object') return parsed;
      } catch {
        // Keep searching
      }
    }
    match = fenceRe.exec(trimmed);
  }
  return null;
}

function setNestedPath(root: Record<string, unknown>, segments: string[], value: unknown): void {
  let cursor = root;
  for (let i = 0; i < segments.length - 1; i += 1) {
    const seg = segments[i];
    if (DANGEROUS_KEYS.has(seg)) return;
    const existing = cursor[seg];
    if (!existing || typeof existing !== 'object' || Array.isArray(existing)) {
      cursor[seg] = {};
    }
    cursor = cursor[seg] as Record<string, unknown>;
  }
  const leaf = segments[segments.length - 1];
  if (leaf && !DANGEROUS_KEYS.has(leaf)) {
    cursor[leaf] = value;
  }
}

/** Compute next widget `state` by applying `resultTarget` backfill rules cleanly. */
export function applyAiResultToWidgetState(params: {
  currentState: Record<string, unknown>;
  action: ActionSpec;
  cwd: string;
  rawText: string;
  structured: unknown | null;
  adopted?: boolean;
  forceWriteState?: boolean;
  now?: number;
}): { nextState: Record<string, unknown>; writtenToState: boolean } {
  const {
    currentState,
    action,
    cwd,
    rawText,
    structured,
    adopted = false,
    forceWriteState = false,
    now = Date.now(),
  } = params;

  const parsedTarget = action.resultTarget
    ? validateAiResultTarget(action.resultTarget, action.id)
    : ({ ok: true, target: { kind: 'state' } } as const);
  if (!parsedTarget.ok) {
    throw new Error(parsedTarget.error);
  }
  const target = parsedTarget.target;

  const shouldWrite =
    forceWriteState || target.kind === 'state' || target.kind === 'state_path';
  if (!shouldWrite) {
    return { nextState: currentState, writtenToState: false };
  }

  const nextState: Record<string, unknown> = { ...currentState };
  const resultValue = structured !== null && structured !== undefined ? structured : rawText;

  if (target.kind === 'state_path') {
    setNestedPath(nextState, target.segments, resultValue);
  } else if (structured && typeof structured === 'object' && !Array.isArray(structured)) {
    for (const [k, v] of Object.entries(structured as Record<string, unknown>)) {
      if (DANGEROUS_KEYS.has(k)) continue;
      nextState[k] = v;
    }
    if (!('aiResult' in nextState)) {
      nextState.aiResult = rawText;
    }
  } else {
    nextState.aiResult = rawText;
  }

  nextState.aiActionMeta = {
    actionId: action.id,
    label: action.label,
    cwd,
    adopted,
    updatedAt: now,
  };

  return { nextState, writtenToState: true };
}

export function buildAiResultTopicPayload(params: {
  widgetId: string;
  action: ActionSpec;
  cwd: string;
  rawText: string;
  structured: unknown | null;
  adopted?: boolean;
  ts?: number;
}): Record<string, unknown> {
  const { widgetId, action, cwd, rawText, structured, adopted = false, ts = Date.now() } = params;
  const boundedText =
    rawText.length > 40 * 1024 ? `${rawText.slice(0, 40 * 1024)}\n...[truncated]` : rawText;
  return {
    widgetId,
    actionId: action.id,
    label: action.label,
    cwd,
    text: boundedText,
    result: structured ?? boundedText,
    structured,
    adopted,
    ts,
  };
}

export interface PreviewAiStreamCallbacks {
  onThoughtChunk: (text: string) => void;
  onToolCall: (title: string, status: string) => void;
  onTextChunk: (text: string) => void;
}

export interface PreviewAiMockConfig {
  chunks?: string[];
  chunkDelayMs?: number;
  toolCall?: { title: string; status: string };
  thought?: string;
}

declare global {
  interface Window {
    __PULSE_HUB_PREVIEW_AI_MOCK__?: PreviewAiMockConfig;
  }
}

function buildPreviewResponseText(
  pkg: Pick<WidgetPackage, 'manifest'>,
  action: ActionSpec,
  cwd: string,
  state: Record<string, unknown>,
  locale: ResolvedLocale = getCurrentLocale(),
): string {
  const ai = getDictionary(locale).aiActions;
  const widgetDisplayName = resolveWidgetName(pkg.manifest, locale);
  const actionDisplayLabel = resolveWidgetActionLabel(pkg.manifest, action, locale);
  const widgetId = pkg.manifest.id.toLowerCase();
  const actionMeta = `${action.id} ${action.label} ${actionDisplayLabel}`.toLowerCase();

  if (
    widgetId.includes('quick-scratchpad') ||
    actionMeta.includes('待办') ||
    actionMeta.includes('todo')
  ) {
    const notes = Array.isArray(state.notes)
      ? (state.notes as Array<{ id?: string; title?: string; content?: string }>)
      : [];
    const activeId = typeof state.activeNoteId === 'string' ? state.activeNoteId : '';
    const active = notes.find((n) => n.id === activeId) ?? notes[0];
    const sourceLines = String(active?.content ?? '')
      .split(/\r?\n/)
      .map((l) =>
        l
          .trim()
          .replace(/^(?:[-#>]+|\*(?!\*))\s*/, '')
          .replace(/^\[[ xX]\]\s*/, '')
          .trim(),
      )
      .filter((l) => l.length > 2 && !l.startsWith('```'))
      .slice(0, 4);
    const todos =
      sourceLines.length > 0
        ? sourceLines.map((line, i) => `- [ ] **[P${Math.min(i, 2)}]** ${line}`)
        : ai.previewTodoFallback;
    return [
      ai.previewTodoHeading(active?.title ?? widgetDisplayName),
      ...todos,
    ].join('\n');
  }

  if (
    widgetId.includes('github-dev-watcher') ||
    actionMeta.includes('review_latest_pr') ||
    actionMeta.includes('diagnose_ci')
  ) {
    const repo = typeof state.repoSlug === 'string' ? state.repoSlug : 'One-h/pulse-hub';
    const prs = Array.isArray(state.prs)
      ? (state.prs as Array<{ number?: number; title?: string; hasConflict?: boolean; ciStatus?: string }>)
      : [];
    const topPr = prs[0];
    const prLabel = topPr ? `#${topPr.number ?? 1} ${topPr.title ?? ''}` : repo;
    if (locale === 'zh-CN') {
      return [
        `### AI 巡检结论（${repo}）`,
        `- **重点关注 PR**：${prLabel}`,
        `- **工作目录**：\`${cwd}\``,
        '- **合并前建议**：确认冲突分支已同步 `origin/main`，并复核失败 CI 的日志输出。',
      ].join('\n');
    }
    return [
      `### AI Review Summary (${repo})`,
      `- **Top PR**: ${prLabel}`,
      `- **Working Dir**: \`${cwd}\``,
      '- **Pre-Merge Check**: Rebase conflicting branches onto `origin/main` and inspect failed CI logs.',
    ].join('\n');
  }

  if (actionMeta.includes('站会') || actionMeta.includes('standup')) {
    const focusMin = typeof state.focusMin === 'number' ? state.focusMin : 86;
    const openTasks = typeof state.openTasks === 'number' ? state.openTasks : 4;
    const doneTasks = typeof state.doneTasks === 'number' ? state.doneTasks : 5;
    const snippet =
      typeof state.latestSnippet === 'string'
        ? state.latestSnippet
        : ai.previewStandupSnippetFallback;
    return ai.previewStandupLines(cwd, doneTasks, focusMin, openTasks, snippet).join('\n');
  }

  if (
    widgetId.includes('git-status') ||
    actionMeta.includes('commit') ||
    actionMeta.includes('git')
  ) {
    const items = Array.isArray(state.items)
      ? (state.items as Array<{ title?: string; detail?: string }>)
      : [];
    const branchRow = Array.isArray(state.metrics)
      ? (state.metrics as Array<{ label?: string; value?: string }>).find(
          (m) => m.label === 'Branch' || m.label === '分支',
        )
      : undefined;
    const branch =
      branchRow?.value ??
      (typeof state.branch === 'string' && state.branch.trim() ? state.branch : 'main');
    const fileBullets =
      items.length > 0
        ? items
            .slice(0, 5)
            .map((it) => `- \`${it.title ?? 'file'}\` (${it.detail ?? 'modified'})`)
            .join('\n')
        : ai.previewGitNoItems;
    return [
      ai.previewGitHeading(branch, cwd),
      fileBullets,
      '',
      ai.previewGitCommitHeading,
      '```text',
      `feat(widgets): update ${items[0]?.title ? items[0].title.split('/').pop() : 'workspace changes'}`,
      '```',
    ].join('\n');
  }

  return [
    `### ${actionDisplayLabel}（\`${cwd}\`）`,
    ai.previewGenericCardLine(widgetDisplayName),
    ai.previewGenericSummary,
  ].join('\n');
}

/** Cancellable browser-preview ACP streaming executor used when running outside Tauri desktop. */
export function executePreviewAiPromptStream(params: {
  package: Pick<WidgetPackage, 'manifest'>;
  action: ActionSpec;
  state: Record<string, unknown>;
  config: Record<string, unknown>;
  globalDefaultCwd?: string | null;
  payload?: Record<string, unknown>;
  callbacks: PreviewAiStreamCallbacks;
}): {
  cwd: string;
  renderedPrompt: string;
  promise: Promise<{ text: string; structured: unknown | null; cancelled: boolean }>;
  cancel: () => void;
} {
  const { package: pkg, action, state, config, globalDefaultCwd, payload, callbacks } = params;
  const resolvedCfg = resolveWidgetConfig(pkg.manifest.configSchema, config);
  const cwd = resolveActionCwd({
    action,
    configSchema: pkg.manifest.configSchema,
    effectiveConfig: resolvedCfg,
    globalDefaultCwd,
    fallbackCwd: '/workspace/pulse-hub',
  });
  const rendered = renderAiPromptTemplate({
    template: action.promptTemplate ?? '',
    manifest: pkg.manifest,
    state,
    effectiveConfig: resolvedCfg,
    cwd,
    payload,
  });
  if (!rendered.ok) {
    throw new Error(rendered.error);
  }

  let cancelled = false;
  const timers = new Set<ReturnType<typeof setTimeout>>();
  let resolveDone!: (value: { text: string; structured: unknown | null; cancelled: boolean }) => void;

  const promise = new Promise<{ text: string; structured: unknown | null; cancelled: boolean }>(
    (resolve) => {
      resolveDone = resolve;
    },
  );

  const mockCfg = typeof window !== 'undefined' ? window.__PULSE_HUB_PREVIEW_AI_MOCK__ : undefined;
  const fullText =
    mockCfg?.chunks && mockCfg.chunks.length > 0
      ? mockCfg.chunks.join('')
      : buildPreviewResponseText(pkg, action, cwd, state);

  const chunks =
    mockCfg?.chunks && mockCfg.chunks.length > 0
      ? mockCfg.chunks
      : [
          fullText.slice(0, Math.ceil(fullText.length * 0.35)),
          fullText.slice(Math.ceil(fullText.length * 0.35), Math.ceil(fullText.length * 0.72)),
          fullText.slice(Math.ceil(fullText.length * 0.72)),
        ].filter((c) => c.length > 0);

  const locale = getCurrentLocale();
  const ai = getDictionary(locale).aiActions;
  const stepDelay = typeof mockCfg?.chunkDelayMs === 'number' ? mockCfg.chunkDelayMs : 45;
  const thought =
    mockCfg?.thought ?? ai.previewThought(cwd);
  const toolCall = mockCfg?.toolCall ?? {
    title:
      pkg.manifest.id.includes('git-status') || action.id.includes('summarize')
        ? `git diff (${cwd})`
        : ai.previewReadContext(resolveWidgetName(pkg.manifest, locale)),
    status: 'completed',
  };

  const schedule = (ms: number, fn: () => void) => {
    const id = setTimeout(() => {
      timers.delete(id);
      if (!cancelled) fn();
    }, ms);
    timers.add(id);
  };

  schedule(15, () => callbacks.onThoughtChunk(thought));
  schedule(15 + stepDelay, () => callbacks.onToolCall(toolCall.title, toolCall.status));

  let emitted = '';
  chunks.forEach((chunk, idx) => {
    schedule(15 + stepDelay * (idx + 2), () => {
      emitted += chunk;
      callbacks.onTextChunk(chunk);
      if (idx === chunks.length - 1) {
        resolveDone({
          text: emitted,
          structured: extractStructuredAiResult(emitted),
          cancelled: false,
        });
      }
    });
  });

  if (chunks.length === 0) {
    schedule(15 + stepDelay * 2, () => {
      resolveDone({ text: '', structured: null, cancelled: false });
    });
  }

  return {
    cwd,
    renderedPrompt: rendered.prompt,
    promise,
    cancel: () => {
      if (cancelled) return;
      cancelled = true;
      for (const id of timers) clearTimeout(id);
      timers.clear();
      resolveDone({ text: emitted, structured: null, cancelled: true });
    },
  };
}
