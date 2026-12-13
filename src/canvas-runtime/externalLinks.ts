import { openExternalUrlCommand } from '@platform/api/desktop';
import { isTauriRuntime } from '@platform/runtime';

const MAX_EXTERNAL_URL_LEN = 8192;

function hasControlChars(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

export function isTauriDesktopRuntime(): boolean {
  return isTauriRuntime();
}

/**
 * Validate and normalize an external URL strictly against the allowed protocol whitelist
 * (`http:`, `https:`, `mailto:`), rejecting empty values, control characters, and unsafe schemes.
 */
export function sanitizeExternalUrl(rawUrl: string): string | null {
  if (typeof rawUrl !== 'string' || hasControlChars(rawUrl)) {
    return null;
  }
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > MAX_EXTERNAL_URL_LEN) {
    return null;
  }
  // Reject schemes with embedded whitespace tricks before WHATWG URL parsing
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*\s*:/.test(trimmed) && !/^(https?|mailto):/i.test(trimmed)) {
    return null;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
    const prefix = `${parsed.protocol}//`;
    if (
      !trimmed.slice(0, prefix.length).toLowerCase().startsWith(prefix) ||
      /^[\\/]/.test(trimmed.slice(prefix.length))
    ) {
      return null;
    }
    if (!parsed.hostname) {
      return null;
    }
  } else if (parsed.protocol === 'mailto:') {
    if (!parsed.pathname.trim()) {
      return null;
    }
  } else {
    return null;
  }

  const normalized = parsed.toString();
  if (hasControlChars(normalized)) {
    return null;
  }
  return normalized;
}

export function isSafeExternalUrl(rawUrl: string): boolean {
  return sanitizeExternalUrl(rawUrl) !== null;
}

export interface OpenExternalUrlDeps {
  isTauri?: () => boolean;
  invokeCommand?: (cmd: string, args: { url: string }) => Promise<unknown>;
  windowOpen?: (url: string, target: string, features: string) => unknown;
}

/**
 * Open a validated external URL (`http:`, `https:`, or `mailto:`).
 * - In Tauri desktop runtime: delegates to the controlled Rust `open_external_url` command.
 * - In browser preview mode: falls back to `window.open(url, '_blank', 'noopener,noreferrer')`.
 * Returns `true` when dispatched, or `false` when blocked or failed.
 */
export async function openExternalUrl(
  rawUrl: string,
  deps?: OpenExternalUrlDeps,
): Promise<boolean> {
  const safeUrl = sanitizeExternalUrl(rawUrl);
  if (!safeUrl) {
    return false;
  }

  const inTauri = deps?.isTauri ? deps.isTauri() : isTauriDesktopRuntime();
  if (inTauri) {
    try {
      if (deps?.invokeCommand) {
        await deps.invokeCommand('open_external_url', { url: safeUrl });
      } else {
        await openExternalUrlCommand(safeUrl);
      }
      return true;
    } catch {
      return false;
    }
  }

  const opener =
    deps?.windowOpen ??
    (typeof window !== 'undefined' && typeof window.open === 'function'
      ? (url: string, target: string, features: string) => window.open(url, target, features)
      : null);
  if (!opener) {
    return false;
  }

  try {
    opener(safeUrl, '_blank', 'noopener,noreferrer');
    return true;
  } catch {
    return false;
  }
}
