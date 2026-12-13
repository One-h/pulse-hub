import { getCurrentLocale, getDictionary, type ResolvedLocale } from '../i18n';

export interface ErrorFeedback {
  summary: string;
  suggestion: string;
  technicalDetails?: string;
}

const TECHNICAL_JARGON_PATTERNS: RegExp[] = [
  /\bserde\b/i,
  /\bjson-?rpc\b/i,
  /\btauri\b/i,
  /\bipc\b/i,
  /\bpanic(?:ked)?\b/i,
  /\bbacktrace\b/i,
  /\bstd::/i,
  /\banyhow\b/i,
  /\bsqlite\b/i,
  /\bsqlx\b/i,
  /\breqwest\b/i,
  /\bhyper\b/i,
  /\benoent\b/i,
  /\beconnrefused\b/i,
  /\btimeout after\b/i,
  /\bline \d+ column \d+\b/i,
  /\bhttp\s+\d{3}\b/i,
  /\[\s*object\s+\w+\]/i,
  /\bstack\s*:/i,
  /\.rs:\d+/i,
  /\{\s*"[a-z_]+"/i,
  /\bmissing field\b/i,
  /\binvalid type:\b/i,
  /\bunexpected token\b/i,
];

export function extractErrorMessage(raw: unknown): string {
  if (raw == null) {
    return '';
  }
  if (typeof raw === 'string') {
    return raw.trim();
  }
  if (raw instanceof Error) {
    return raw.message.trim();
  }
  if (typeof raw === 'object' && 'message' in raw) {
    const maybeMessage = (raw as { message?: unknown }).message;
    if (typeof maybeMessage === 'string') {
      return maybeMessage.trim();
    }
  }
  try {
    return String(raw).trim();
  } catch {
    return '';
  }
}

export function looksLikeTechnicalJargon(message: string): boolean {
  if (!message) {
    return false;
  }
  return TECHNICAL_JARGON_PATTERNS.some((pattern) => pattern.test(message));
}

function inferSuggestion(
  rawMessage: string,
  explicitSuggestion?: string,
  locale: ResolvedLocale = getCurrentLocale(),
): string {
  if (explicitSuggestion) {
    return explicitSuggestion;
  }
  const ef = getDictionary(locale).errorFeedback;
  const lower = rawMessage.toLowerCase();
  if (
    lower.includes('econnrefused') ||
    lower.includes('connection refused') ||
    lower.includes('network') ||
    lower.includes('fetch') ||
    lower.includes('connect')
  ) {
    return ef.networkSuggestion;
  }
  if (lower.includes('timeout') || lower.includes('timed out') || lower.includes('超时')) {
    return ef.timeoutSuggestion;
  }
  if (lower.includes('401') || lower.includes('403') || lower.includes('unauthorized') || lower.includes('token') || lower.includes('密钥') || lower.includes('secret')) {
    return ef.authSuggestion;
  }
  if (
    lower.includes('serde') ||
    lower.includes('missing field') ||
    lower.includes('invalid') ||
    lower.includes('parse') ||
    lower.includes('json')
  ) {
    return ef.validationSuggestion;
  }
  if (lower.includes('permission') || lower.includes('denied') || lower.includes('whitelist') || lower.includes('allow')) {
    return ef.permissionSuggestion;
  }
  if (lower.includes('worker') || lower.includes('canvas') || lower.includes('sandbox')) {
    return ef.runtimeSuggestion;
  }
  return ef.genericSuggestion;
}

/**
 * Wrap raw technical errors into a human-first summary + actionable suggestion,
 * keeping raw Rust / Serde / JSON-RPC diagnostics out of primary copy.
 */
export function formatErrorFeedback(
  summary: string,
  rawError?: unknown,
  explicitSuggestion?: string,
  locale: ResolvedLocale = getCurrentLocale(),
): ErrorFeedback {
  const technicalDetails = extractErrorMessage(rawError);
  const ef = getDictionary(locale).errorFeedback;
  const safeSummary = looksLikeTechnicalJargon(summary)
    ? ef.fallbackSummary
    : summary.trim() || ef.fallbackSummary;
  const suggestion = inferSuggestion(technicalDetails, explicitSuggestion, locale);

  if (!technicalDetails) {
    return {
      summary: safeSummary,
      suggestion,
    };
  }

  return {
    summary: safeSummary,
    suggestion,
    technicalDetails,
  };
}

/**
 * Normalize either explicit `{ details, suggestion }` toast calls or legacy
 * `"前缀：rawError"` strings so raw backend errors never appear in primary toast copy.
 */
export function normalizeErrorToastInput(
  message: string,
  options?: { suggestion?: string; details?: unknown; locale?: ResolvedLocale },
): ErrorFeedback {
  const locale = options?.locale ?? getCurrentLocale();
  if (options?.details !== undefined) {
    return formatErrorFeedback(message, options.details, options.suggestion, locale);
  }
  const colonIdx = message.search(/[：:]/);
  if (colonIdx > 0) {
    const prefix = message.slice(0, colonIdx).trim();
    const rest = message.slice(colonIdx + 1).trim();
    if (rest && (looksLikeTechnicalJargon(rest) || rest.length > 24)) {
      return formatErrorFeedback(prefix, rest, options?.suggestion, locale);
    }
    if (!looksLikeTechnicalJargon(message)) {
      return {
        summary: prefix,
        suggestion: options?.suggestion ?? rest,
      };
    }
  }
  return formatErrorFeedback(
    message,
    looksLikeTechnicalJargon(message) ? message : undefined,
    options?.suggestion,
    locale,
  );
}
