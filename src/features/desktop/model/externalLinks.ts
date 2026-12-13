import { openExternalUrlCommand } from '@platform/api/desktop';
import { isTauriRuntime } from '@platform/runtime';
import { isSafeExternalUrl, sanitizeExternalUrl } from '@shared/lib/externalUrl';

export { isSafeExternalUrl, sanitizeExternalUrl };

export function isTauriDesktopRuntime(): boolean {
  return isTauriRuntime();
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
