import type { DesktopSettings } from '../../generated/protocol';
import { isTauriRuntime } from '../../hooks/useDesktopSettings';
import { getDictionary } from '../../i18n';

export interface PickAndApplyDefaultCwdParams {
  currentCwd?: string | null;
  onPickDirectory?: (defaultPath?: string) => Promise<string | null>;
  onUpdateDesktopSettings: (
    next: DesktopSettings | ((prev: DesktopSettings) => DesktopSettings),
  ) => Promise<boolean>;
  onRecordRecentCwd?: (cwd: string) => void;
  onNotify?: (msg: string) => void;
  tauriRuntime?: boolean;
}

/**
 * Open the native folder picker (starting at currentCwd), persist the chosen
 * directory into DesktopSettings.defaultCwd, and record it into recent cwds.
 */
export async function pickAndApplyDefaultCwd({
  currentCwd,
  onPickDirectory,
  onUpdateDesktopSettings,
  onRecordRecentCwd,
  onNotify,
  tauriRuntime = isTauriRuntime(),
}: PickAndApplyDefaultCwdParams): Promise<string | null> {
  if (!tauriRuntime) {
    onNotify?.(getDictionary().toasts.acpBrowsePreviewUnsupported);
    return null;
  }
  if (!onPickDirectory) {
    return null;
  }
  const initialPath = currentCwd?.trim() || undefined;
  const pickedRaw = await onPickDirectory(initialPath);
  const picked = pickedRaw?.trim();
  if (!picked) {
    return null;
  }
  const saved = await onUpdateDesktopSettings((prev) => ({
    ...prev,
    defaultCwd: picked,
  }));
  if (saved !== false) {
    onRecordRecentCwd?.(picked);
  }
  return picked;
}

/**
 * Clear DesktopSettings.defaultCwd and persist the change.
 */
export async function clearDefaultCwd(
  onUpdateDesktopSettings: (
    next: DesktopSettings | ((prev: DesktopSettings) => DesktopSettings),
  ) => Promise<boolean>,
): Promise<boolean> {
  return onUpdateDesktopSettings((prev) => ({
    ...prev,
    defaultCwd: null,
  }));
}
