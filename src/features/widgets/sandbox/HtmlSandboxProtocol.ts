import type { ActionSpec, WidgetPackage } from '@contracts';
import { getThemeCssVariables, type DesignTokens } from '@shared/theme/tokens';
import { actionRequiresConfirm } from '../ai-actions/aiActionRuntime';

/**
 * Strict iframe sandbox attribute: only scripts are enabled.
 * `allow-same-origin`, `allow-top-navigation`, and `allow-popups` are strictly forbidden.
 */
export const HTML_SANDBOX_ATTRIBUTE = 'allow-scripts';

/**
 * Strict Content Security Policy injected at the top of every html-sandbox `srcdoc`.
 * Blocks all outbound network requests (`connect-src 'none'`), external scripts/styles,
 * nested frames, plugins, workers, and form submissions.
 */
export const HTML_SANDBOX_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  'img-src data: blob:',
  'font-src data:',
  "connect-src 'none'",
  "object-src 'none'",
  "child-src 'none'",
  "frame-src 'none'",
  "worker-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
].join('; ');

const MAX_STATE_UPDATE_BYTES = 256 * 1024;
const DANGEROUS_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const FORBIDDEN_STATIC_PATTERNS: ReadonlyArray<readonly [string, string]> = [
  ['importScripts', 'importScripts is forbidden in widget sandbox'],
  ['XMLHttpRequest', 'XMLHttpRequest is forbidden in widget sandbox'],
  ['WebSocket', 'WebSocket is forbidden in widget sandbox'],
  ['EventSource', 'EventSource is forbidden in widget sandbox'],
  ['localStorage', 'localStorage is forbidden in widget sandbox'],
  ['sessionStorage', 'sessionStorage is forbidden in widget sandbox'],
  ['indexedDB', 'indexedDB is forbidden in widget sandbox'],
  ['__TAURI__', 'direct Tauri IPC access is forbidden in widget sandbox'],
  ['eval(', 'eval() is forbidden in widget sandbox'],
];

export interface HtmlSandboxActionMeta {
  id: string;
  label: string;
  requiresConfirm: boolean;
}

export interface HtmlSandboxBootPayload {
  widgetId: string;
  state: Record<string, unknown>;
  tokens: DesignTokens;
  size: { width: number; height: number };
  hidden: boolean;
  actions: ActionSpec[];
  locale?: string;
}

function sanitizeLocaleTag(raw: unknown): string {
  if (typeof raw !== 'string') return 'en-US';
  const cleaned = raw.trim().replace(/[^a-zA-Z0-9-]/g, '');
  return cleaned || 'en-US';
}

export type SandboxInboundMessage =
  | { type: 'ph:ready' }
  | { type: 'ph:action'; actionId: string; payload?: Record<string, unknown> }
  | { type: 'ph:state-update'; state: Record<string, unknown>; merge: boolean }
  | { type: 'ph:runtime-error'; error: string; stack?: string };

/** Resolve the single-file HTML payload from `viewHtml` (preferred) or fallback `viewJs`. */
export function resolvePackageHtml(
  pkg: Pick<WidgetPackage, 'viewHtml' | 'viewJs'>,
): string {
  if (typeof pkg.viewHtml === 'string' && pkg.viewHtml.trim().length > 0) {
    return pkg.viewHtml;
  }
  return typeof pkg.viewJs === 'string' ? pkg.viewJs : '';
}

/** Static guardrail scan mirroring `widget_pkg::scan_sandbox_code` for frontend verification. */
export function scanHtmlSandboxStatic(
  html: string,
): { ok: true } | { ok: false; reason: string } {
  if (!html || !html.trim()) {
    return {
      ok: false,
      reason: 'html-sandbox widget requires non-empty view.html (viewHtml) or viewJs',
    };
  }
  for (const [needle, reason] of FORBIDDEN_STATIC_PATTERNS) {
    if (html.includes(needle)) {
      return { ok: false, reason };
    }
  }
  return { ok: true };
}

function stripDangerousKeys(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(stripDangerousKeys);
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (DANGEROUS_OBJECT_KEYS.has(k)) continue;
      out[k] = stripDangerousKeys(v);
    }
    return out;
  }
  return value;
}

/** Validate and sanitize an untrusted JSON state patch posted from the sandbox iframe. */
export function sanitizeSandboxStatePatch(
  raw: unknown,
  maxBytes = MAX_STATE_UPDATE_BYTES,
): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  let serialized: string;
  try {
    serialized = JSON.stringify(raw);
  } catch {
    return null;
  }
  if (!serialized || serialized.length > maxBytes) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(serialized);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return null;
    }
    return stripDangerousKeys(parsed) as Record<string, unknown>;
  } catch {
    return null;
  }
}

/** Strictly parse and allowlist inbound `postMessage` frames from an isolated HTML sandbox. */
export function parseSandboxInboundMessage(data: unknown): SandboxInboundMessage | null {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return null;
  }
  const rec = data as Record<string, unknown>;
  switch (rec.type) {
    case 'ph:ready':
      return { type: 'ph:ready' };
    case 'ph:action': {
      if (typeof rec.actionId !== 'string' || !rec.actionId.trim()) {
        return null;
      }
      if (rec.payload !== undefined) {
        const sanitizedPayload = sanitizeSandboxStatePatch(rec.payload, 64 * 1024);
        if (!sanitizedPayload) {
          return null;
        }
        return { type: 'ph:action', actionId: rec.actionId.trim(), payload: sanitizedPayload };
      }
      return { type: 'ph:action', actionId: rec.actionId.trim() };
    }
    case 'ph:state-update': {
      const sanitized = sanitizeSandboxStatePatch(rec.state);
      if (!sanitized) {
        return null;
      }
      return {
        type: 'ph:state-update',
        state: sanitized,
        merge: rec.merge !== false,
      };
    }
    case 'ph:runtime-error': {
      if (typeof rec.error !== 'string' || !rec.error.trim()) {
        return null;
      }
      return {
        type: 'ph:runtime-error',
        error: rec.error,
        stack: typeof rec.stack === 'string' ? rec.stack : undefined,
      };
    }
    default:
      return null;
  }
}

function safeInlineJson(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function sanitizeCssTokenValue(value: string): string {
  return value.replace(/[<>]/g, '').replace(/<\/style/gi, '');
}

/**
 * Strip untrusted `<meta http-equiv="Content-Security-Policy|refresh">` and `<base>` tags
 * and extract optional `<head>` / `<body>` structure so our strict CSP meta and bridge script
 * ALWAYS precede every user-authored element.
 */
function partitionUserHtml(rawHtml: string): {
  headInner: string;
  bodyAttrs: string;
  bodyInner: string;
} {
  let cleaned = rawHtml
    .replace(/^\uFEFF/, '')
    .replace(/<!doctype\b[^>]*>/gi, '')
    .replace(/<base\b[^>]*>/gi, '')
    .replace(
      /<meta\b[^>]*http-equiv\s*=\s*(?:"[^"]*(?:content-security-policy|refresh)[^"]*"|'[^']*(?:content-security-policy|refresh)[^']*'|[^\s>]*(?:content-security-policy|refresh)[^\s>]*)[^>]*>/gi,
      '',
    )
    .trim();

  const htmlStart = cleaned.match(/^(?:<!--[\s\S]*?-->\s*)*<html\b[^>]*>/i);
  if (htmlStart) {
    cleaned = cleaned.slice(htmlStart[0].length).replace(/<\/html>\s*$/i, '').trim();
  }

  let headInner = '';
  let remainder = cleaned;
  const headMatch = cleaned.match(/^(?:<!--[\s\S]*?-->\s*)*<head\b[^>]*>([\s\S]*?)<\/head>/i);
  if (headMatch) {
    headInner = headMatch[1];
    remainder = cleaned.slice(headMatch[0].length).trim();
  }

  let bodyAttrs = '';
  let bodyInner = remainder;
  const bodyMatch = remainder.match(/^<body(\b[^>]*)>([\s\S]*)<\/body>$/i);
  if (bodyMatch) {
    bodyAttrs = bodyMatch[1] ?? '';
    bodyInner = bodyMatch[2] ?? '';
  }

  return { headInner, bodyAttrs, bodyInner };
}

function buildTokensCssRule(tokens: DesignTokens): string {
  const vars = getThemeCssVariables(tokens);
  const declarations = Object.entries(vars)
    .map(([k, v]) => `  ${k}: ${sanitizeCssTokenValue(v)};`)
    .join('\n');
  return [
    `:root {\n${declarations}\n}`,
    `html[data-visibility="hidden"] *, html[data-visibility="hidden"] *::before, html[data-visibility="hidden"] *::after {`,
    `  animation-play-state: paused !important;`,
    `  transition: none !important;`,
    `}`,
  ].join('\n');
}

function buildBridgeScript(boot: HtmlSandboxBootPayload): string {
  const sanitizedActions: HtmlSandboxActionMeta[] = boot.actions.map((a) => ({
    id: a.id,
    label: a.label,
    requiresConfirm: actionRequiresConfirm(a),
  }));

  const bootLocale = sanitizeLocaleTag(boot.locale);
  const bootPayload = {
    widgetId: boot.widgetId,
    state: boot.state ?? {},
    tokens: boot.tokens,
    cssVars: getThemeCssVariables(boot.tokens),
    size: boot.size,
    hidden: Boolean(boot.hidden),
    actions: sanitizedActions,
    locale: bootLocale,
  };

  return `(() => {
  const BOOT = ${safeInlineJson(bootPayload)};
  const root = document.documentElement;
  let currentState = BOOT.state && typeof BOOT.state === 'object' ? BOOT.state : {};
  let currentTokens = BOOT.tokens;
  let currentSize = BOOT.size || { width: 320, height: 180 };
  let currentHidden = Boolean(BOOT.hidden);
  let currentLocale = typeof BOOT.locale === 'string' && BOOT.locale ? BOOT.locale : 'en-US';
  const allowedActions = Array.isArray(BOOT.actions) ? BOOT.actions : [];

  const listeners = {
    state: new Set(),
    tokens: new Set(),
    visibility: new Set(),
    resize: new Set(),
    locale: new Set(),
    actionResult: new Set(),
    actionAdopt: new Set(),
  };

  function emit(kind, payload) {
    for (const fn of listeners[kind]) {
      try {
        fn(payload);
      } catch (err) {
        reportRuntimeError(err);
      }
    }
  }

  function subscribe(kind, fn) {
    if (typeof fn !== 'function') return () => {};
    listeners[kind].add(fn);
    return () => listeners[kind].delete(fn);
  }

  function applyTokens(tokens, cssVars) {
    if (tokens && typeof tokens === 'object') {
      currentTokens = tokens;
      if (tokens.id) root.dataset.theme = String(tokens.id);
      if (tokens.mode) root.dataset.mode = String(tokens.mode);
    }
    if (cssVars && typeof cssVars === 'object') {
      for (const [key, val] of Object.entries(cssVars)) {
        if (typeof key === 'string' && key.startsWith('--ph-') && typeof val === 'string') {
          root.style.setProperty(key, val);
        }
      }
    }
  }

  function applySize(size) {
    if (size && typeof size.width === 'number' && typeof size.height === 'number') {
      currentSize = { width: size.width, height: size.height };
      root.style.setProperty('--ph-widget-width', size.width + 'px');
      root.style.setProperty('--ph-widget-height', size.height + 'px');
    }
  }

  const nativeRaf = window.requestAnimationFrame ? window.requestAnimationFrame.bind(window) : null;
  const nativeCancelRaf = window.cancelAnimationFrame ? window.cancelAnimationFrame.bind(window) : null;
  let nextRafId = 1;
  const deferredRaf = new Map();
  const activeNativeRaf = new Map();

  function flushDeferredRaf() {
    if (!nativeRaf || currentHidden || deferredRaf.size === 0) return;
    const entries = Array.from(deferredRaf.entries());
    deferredRaf.clear();
    for (const [id, cb] of entries) {
      const nativeId = nativeRaf((ts) => {
        activeNativeRaf.delete(id);
        if (currentHidden) {
          deferredRaf.set(id, cb);
          return;
        }
        cb(ts);
      });
      activeNativeRaf.set(id, nativeId);
    }
  }

  if (nativeRaf && nativeCancelRaf) {
    window.requestAnimationFrame = (cb) => {
      const id = nextRafId++;
      if (currentHidden) {
        deferredRaf.set(id, cb);
        return id;
      }
      const nativeId = nativeRaf((ts) => {
        activeNativeRaf.delete(id);
        if (currentHidden) {
          deferredRaf.set(id, cb);
          return;
        }
        cb(ts);
      });
      activeNativeRaf.set(id, nativeId);
      return id;
    };
    window.cancelAnimationFrame = (id) => {
      deferredRaf.delete(id);
      const nativeId = activeNativeRaf.get(id);
      if (nativeId !== undefined) {
        activeNativeRaf.delete(id);
        nativeCancelRaf(nativeId);
      }
    };
  }

  function applyLocale(locale) {
    if (typeof locale === 'string' && locale.trim()) {
      currentLocale = locale.trim();
      root.lang = currentLocale;
      root.dataset.locale = currentLocale;
    }
  }

  function applyVisibility(hidden) {
    const nextHidden = Boolean(hidden);
    const prevHidden = currentHidden;
    currentHidden = nextHidden;
    root.dataset.visibility = nextHidden ? 'hidden' : 'visible';
    if (nextHidden && nativeCancelRaf) {
      for (const nativeId of activeNativeRaf.values()) {
        nativeCancelRaf(nativeId);
      }
      activeNativeRaf.clear();
    } else if (prevHidden && !nextHidden) {
      flushDeferredRaf();
    }
  }

  function reportRuntimeError(err, fallbackMsg) {
    const message =
      err instanceof Error
        ? err.message
        : typeof err === 'string'
          ? err
          : fallbackMsg || 'Sandbox script error';
    const stack = err instanceof Error ? err.stack : undefined;
    try {
      window.parent.postMessage({ type: 'ph:runtime-error', error: String(message), stack }, '*');
    } catch {
      // Ignore bridge post failure
    }
  }

  window.addEventListener('error', (ev) => {
    reportRuntimeError(ev.error, ev.message || 'Uncaught runtime error');
  });
  window.addEventListener('unhandledrejection', (ev) => {
    reportRuntimeError(ev.reason, 'Unhandled promise rejection');
  });
  window.addEventListener('securitypolicyviolation', (ev) => {
    reportRuntimeError(
      null,
      'CSP blocked ' + (ev.violatedDirective || 'directive') + (ev.blockedURI ? ' (' + ev.blockedURI + ')' : ''),
    );
  });

  applyTokens(BOOT.tokens, BOOT.cssVars);
  applySize(BOOT.size);
  applyVisibility(BOOT.hidden);
  applyLocale(BOOT.locale);

  window.addEventListener('message', (ev) => {
    if (ev.source !== window.parent) return;
    const msg = ev.data;
    if (!msg || typeof msg !== 'object') return;

    if (msg.type === 'ph:init') {
      if (msg.state && typeof msg.state === 'object') {
        currentState = msg.state;
        emit('state', currentState);
      }
      if (msg.tokens || msg.cssVars) {
        applyTokens(msg.tokens, msg.cssVars);
        emit('tokens', currentTokens);
      }
      if (msg.size) {
        applySize(msg.size);
        emit('resize', currentSize);
      }
      if (typeof msg.hidden === 'boolean') {
        applyVisibility(msg.hidden);
        emit('visibility', { hidden: currentHidden, visibility: currentHidden ? 'hidden' : 'visible' });
      }
      if (typeof msg.locale === 'string' && msg.locale.trim()) {
        applyLocale(msg.locale);
        emit('locale', currentLocale);
      }
      return;
    }

    if (msg.type === 'ph:state') {
      if (msg.state && typeof msg.state === 'object') {
        currentState = msg.state;
        emit('state', currentState);
      }
      return;
    }

    if (msg.type === 'ph:tokens') {
      applyTokens(msg.tokens, msg.cssVars);
      emit('tokens', currentTokens);
      return;
    }

    if (msg.type === 'ph:visibility') {
      applyVisibility(Boolean(msg.hidden));
      const detail = { hidden: currentHidden, visibility: currentHidden ? 'hidden' : 'visible' };
      try {
        window.dispatchEvent(new CustomEvent('pulsehub:visibility', { detail }));
      } catch {
        // Ignore
      }
      emit('visibility', detail);
      return;
    }

    if (msg.type === 'ph:resize') {
      applySize({ width: msg.width, height: msg.height });
      emit('resize', currentSize);
      return;
    }

    if (msg.type === 'ph:locale') {
      if (typeof msg.locale === 'string' && msg.locale.trim()) {
        applyLocale(msg.locale);
        emit('locale', currentLocale);
      }
      return;
    }

    if (msg.type === 'ph:action-result') {
      emit('actionResult', msg);
      return;
    }

    if (msg.type === 'ph:action-adopt') {
      emit('actionAdopt', msg);
    }
  });

  Object.defineProperty(window, 'pulseHub', {
    value: Object.freeze({
      getState: () => currentState,
      getTokens: () => currentTokens,
      getSize: () => currentSize,
      getLocale: () => currentLocale,
      isHidden: () => currentHidden,
      getActions: () => allowedActions.slice(),
      setState: (nextState, options) => {
        window.parent.postMessage(
          { type: 'ph:state-update', state: nextState, merge: Boolean(options && options.merge) },
          '*',
        );
      },
      updateState: (patch) => {
        window.parent.postMessage({ type: 'ph:state-update', state: patch, merge: true }, '*');
      },
      triggerAction: (actionId, payload) => {
        const msg = { type: 'ph:action', actionId: String(actionId || '') };
        if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
          msg.payload = payload;
        }
        window.parent.postMessage(msg, '*');
      },
      onState: (fn) => subscribe('state', fn),
      onTokens: (fn) => subscribe('tokens', fn),
      onVisibility: (fn) => subscribe('visibility', fn),
      onResize: (fn) => subscribe('resize', fn),
      onLocale: (fn) => subscribe('locale', fn),
      onActionResult: (fn) => subscribe('actionResult', fn),
      onActionAdopt: (fn) => subscribe('actionAdopt', fn),
    }),
    writable: false,
    configurable: false,
  });

  window.addEventListener('load', () => {
    window.parent.postMessage({ type: 'ph:ready' }, '*');
  });
})();`;
}

/**
 * Wrap a widget's `view.html` into a strictly isolated `srcdoc` document with
 * `<meta http-equiv="Content-Security-Policy">` first in `<head>`, injected `--ph-*`
 * Design Tokens, and the bidirectional `postMessage` bridge (`window.pulseHub`).
 */
export function buildHtmlSandboxSrcdoc(
  rawHtml: string,
  boot: HtmlSandboxBootPayload,
): string {
  const { headInner, bodyAttrs, bodyInner } = partitionUserHtml(rawHtml);
  const bootLocale = sanitizeLocaleTag(boot.locale);
  const cspMeta = `<meta http-equiv="Content-Security-Policy" content="${HTML_SANDBOX_CSP}" />`;
  const tokenStyle = `<style id="ph-design-tokens">\n${buildTokensCssRule(boot.tokens)}\n</style>`;
  const bridgeScript = `<script id="ph-sandbox-bridge">\n${buildBridgeScript(boot)}\n</script>`;

  return [
    '<!doctype html>',
    `<html lang="${bootLocale}">`,
    '<head>',
    '<meta charset="utf-8" />',
    cspMeta,
    tokenStyle,
    bridgeScript,
    headInner,
    '</head>',
    `<body${bodyAttrs}>`,
    bodyInner,
    '</body>',
    '</html>',
  ].join('\n');
}
