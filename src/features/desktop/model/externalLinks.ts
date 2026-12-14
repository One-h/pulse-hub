import { openExternalUrlCommand } from '@platform/api/desktop';
import { isSafeExternalUrl, sanitizeExternalUrl } from '@shared/lib/externalUrl';

export { isSafeExternalUrl, sanitizeExternalUrl };

export interface OpenExternalUrlDeps {
  isTauri?: () => boolean;
  invokeCommand?: (cmd: string, args: { url: string }) => Promise<unknown>;
  windowOpen?: (url: string, target: string, features: string) => unknown;
}

/**
 * Open a validated external URL (`http:`, `https:`, or `mailto:`).
 * Delegates via platform transport (`open_external_url` in Tauri, `window.open` in preview),
 * with optional dependency injection for deterministic unit tests.
 */
export async function openExternalUrl(
  rawUrl: string,
  deps?: OpenExternalUrlDeps,
): Promise<boolean> {
  const safeUrl = sanitizeExternalUrl(rawUrl);
  if (!safeUrl) {
    return false;
  }

  if (deps?.isTauri) {
    const inTauri = deps.isTauri();
    if (inTauri) {
      try {
        if (deps.invokeCommand) {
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
      deps.windowOpen ??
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

  try {
    await openExternalUrlCommand(safeUrl);
    return true;
  } catch {
    return false;
  }
}
