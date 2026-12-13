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

export interface ExternalLinkRuntimeBridge {
  isTauriDesktopRuntime: () => boolean;
  openExternalUrl: (rawUrl: string) => Promise<boolean>;
}

let registeredBridge: ExternalLinkRuntimeBridge | null = null;

/**
 * Register the platform-backed external link opener from the app composition root
 * so `shared/ui` components stay decoupled from `platform/` and `features/`.
 */
export function registerExternalLinkRuntime(bridge: ExternalLinkRuntimeBridge): void {
  registeredBridge = bridge;
}

export function isTauriDesktopRuntimeFromBridge(): boolean {
  return registeredBridge ? registeredBridge.isTauriDesktopRuntime() : false;
}

export async function openExternalUrlFromBridge(rawUrl: string): Promise<boolean> {
  if (registeredBridge) {
    return registeredBridge.openExternalUrl(rawUrl);
  }
  const safeUrl = sanitizeExternalUrl(rawUrl);
  if (!safeUrl) {
    return false;
  }
  if (typeof window !== 'undefined' && typeof window.open === 'function') {
    try {
      window.open(safeUrl, '_blank', 'noopener,noreferrer');
      return true;
    } catch {
      return false;
    }
  }
  return false;
}
