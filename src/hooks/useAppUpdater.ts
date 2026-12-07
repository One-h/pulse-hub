import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type { AcpSessionRuntimeState } from '../canvas-runtime/acpSessionTimeline';
import { openExternalUrl, sanitizeExternalUrl } from '../canvas-runtime/externalLinks';
import type {
  AcpSessionCardRecord,
  AppUpdateProgress,
  AppUpdateState,
  DesktopSettings,
  ResolvedLocale,
} from '../generated/protocol';
import { getDictionary } from '../i18n';
import { useAcpStatusVersion, type AcpRuntimeStore } from '../state/acpRuntimeStore';
import { isTauriRuntime } from './useDesktopSettings';
import type { ShowToastFn } from './useToast';

declare const __APP_VERSION__: string | undefined;

export const DEFAULT_APP_UPDATER_ENDPOINT =
  'https://github.com/One-h/pulse-hub/releases/latest/download/latest.json';
export const DEFAULT_GITHUB_RELEASES_URL = 'https://github.com/One-h/pulse-hub/releases/latest';
export const PREVIEW_UPDATE_STATE_EVENT = 'pulse-hub:preview-update-state';

export function getBundledAppVersion(): string {
  if (typeof __APP_VERSION__ === 'string' && __APP_VERSION__.trim()) {
    return normalizeVersionTag(__APP_VERSION__);
  }
  return '0.1.1';
}

export function normalizeVersionTag(raw?: string | null): string {
  if (!raw) return '';
  return raw.trim().replace(/^v/i, '').trim();
}

export function createInitialUpdateState(currentVersion = getBundledAppVersion()): AppUpdateState {
  return {
    currentVersion: normalizeVersionTag(currentVersion) || '0.1.1',
    status: 'idle',
    availableRelease: null,
    progress: null,
    lastCheckedAt: null,
    error: null,
    updaterConfigured: false,
    endpoint: DEFAULT_APP_UPDATER_ENDPOINT,
  };
}

/**
 * Determine whether the restrained HUD update pill should be shown in `AppHudHeader`.
 * - Shown during `downloading` and `ready_to_restart` regardless of skip preference
 * - Shown during `available` only when the discovered version does not match `skippedUpdateVersion`
 *   and the user has not dismissed it for the current session ("Remind Later")
 */
export function shouldShowUpdateHudPill(
  state: AppUpdateState,
  skippedUpdateVersion?: string | null,
  dismissedForSessionVersion?: string | null,
): boolean {
  if (state.status === 'downloading' || state.status === 'ready_to_restart') {
    return true;
  }
  if (state.status !== 'available' || !state.availableRelease) {
    return false;
  }
  const nextVer = normalizeVersionTag(state.availableRelease.version);
  if (!nextVer) return false;
  if (normalizeVersionTag(skippedUpdateVersion) === nextVer) {
    return false;
  }
  if (normalizeVersionTag(dismissedForSessionVersion) === nextVer) {
    return false;
  }
  return true;
}

export interface ActiveAcpSessionsSummary {
  count: number;
  runningCount: number;
  waitingCount: number;
  titles: string[];
}

/**
 * Count active (`running` or `waiting`) non-archived ACP sessions (including drawer session)
 * so restart confirmation protects in-flight AI work.
 */
export function countActiveAcpSessions(
  sessions: readonly AcpSessionCardRecord[],
  runtimeById: Readonly<Record<string, AcpSessionRuntimeState | undefined>>,
  drawerSession?: AcpSessionCardRecord | null,
): ActiveAcpSessionsSummary {
  const seen = new Set<string>();
  let runningCount = 0;
  let waitingCount = 0;
  const titles: string[] = [];

  const inspect = (session: AcpSessionCardRecord | null | undefined) => {
    if (!session || session.archived || seen.has(session.sessionId)) return;
    seen.add(session.sessionId);
    const effectiveStatus = runtimeById[session.sessionId]?.status ?? session.status;
    if (effectiveStatus === 'running') {
      runningCount += 1;
      titles.push(session.title || session.sessionId);
    } else if (effectiveStatus === 'waiting') {
      waitingCount += 1;
      titles.push(session.title || session.sessionId);
    }
  };

  for (const s of sessions) {
    inspect(s);
  }
  inspect(drawerSession);

  return {
    count: runningCount + waitingCount,
    runningCount,
    waitingCount,
    titles,
  };
}

export function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let value = bytes;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  const decimals = unitIndex === 0 ? 0 : value >= 100 ? 0 : 1;
  return `${value.toFixed(decimals)} ${units[unitIndex]}`;
}

export function formatReleasePubDate(
  raw: string | null | undefined,
  locale: ResolvedLocale,
): string | null {
  if (!raw || !raw.trim()) return null;
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) return null;
  try {
    return new Intl.DateTimeFormat(locale === 'zh-CN' ? 'zh-CN' : 'en-US', {
      year: 'numeric',
      month: locale === 'zh-CN' ? '2-digit' : 'short',
      day: locale === 'zh-CN' ? '2-digit' : 'numeric',
    }).format(parsed);
  } catch {
    return raw.slice(0, 10);
  }
}

export interface UseAppUpdaterParams {
  desktopSettings: DesktopSettings;
  resolvedLocale: ResolvedLocale;
  acpSessions: readonly AcpSessionCardRecord[];
  acpRuntimeStore?: AcpRuntimeStore;
  acpRuntimeById?: Readonly<Record<string, AcpSessionRuntimeState | undefined>>;
  drawerSession: AcpSessionCardRecord | null;
  onUpdateDesktopSettings: (
    next: DesktopSettings | ((prev: DesktopSettings) => DesktopSettings),
  ) => Promise<boolean>;
  showToast: ShowToastFn;
}

export interface PreviewUpdateEventDetail {
  state?: Partial<AppUpdateState>;
  openModal?: boolean;
  activeAcpOverride?: ActiveAcpSessionsSummary | null;
}

function isValidAppUpdateState(value: unknown): value is AppUpdateState {
  if (!value || typeof value !== 'object') return false;
  const obj = value as Partial<AppUpdateState>;
  return typeof obj.status === 'string' && typeof obj.currentVersion === 'string';
}

export function useAppUpdater({
  desktopSettings,
  resolvedLocale,
  acpSessions,
  acpRuntimeStore,
  acpRuntimeById,
  drawerSession,
  onUpdateDesktopSettings,
  showToast,
}: UseAppUpdaterParams) {
  const [updateState, setUpdateState] = useState<AppUpdateState>(() => createInitialUpdateState());
  const [modalOpen, setModalOpen] = useState(false);
  const [restarting, setRestarting] = useState(false);
  const [dismissedSessionVersion, setDismissedSessionVersion] = useState<string | null>(null);
  const [previewAcpOverride, setPreviewAcpOverride] = useState<ActiveAcpSessionsSummary | null>(
    null,
  );
  const resolvedLocaleRef = useRef(resolvedLocale);
  resolvedLocaleRef.current = resolvedLocale;
  const tauriMode = isTauriRuntime();

  useEffect(() => {
    if (!tauriMode) {
      const handlePreviewUpdate = (evt: Event) => {
        const detail = (evt as CustomEvent<PreviewUpdateEventDetail>).detail;
        if (!detail) return;
        if (detail.state) {
          setUpdateState((prev) => ({
            ...prev,
            ...detail.state,
          }));
          if (detail.state.availableRelease?.version) {
            setDismissedSessionVersion(null);
          }
        }
        if (detail.activeAcpOverride !== undefined) {
          setPreviewAcpOverride(detail.activeAcpOverride);
        }
        if (typeof detail.openModal === 'boolean') {
          setModalOpen(detail.openModal);
        }
      };
      window.addEventListener(PREVIEW_UPDATE_STATE_EVENT, handlePreviewUpdate);
      return () => {
        window.removeEventListener(PREVIEW_UPDATE_STATE_EVENT, handlePreviewUpdate);
      };
    }

    let disposed = false;
    const unlisteners: Array<() => void> = [];

    const hydrate = async () => {
      try {
        const initial = await invoke<AppUpdateState | null>('get_app_update_state');
        if (!disposed && isValidAppUpdateState(initial)) {
          setUpdateState(initial);
        }
      } catch {
        // Keep fallback initial state if command unavailable
      }

      try {
        const unState = await listen<AppUpdateState>('app-update-state-changed', (ev) => {
          if (!disposed && isValidAppUpdateState(ev.payload)) {
            setUpdateState(ev.payload);
          }
        });
        const unProgress = await listen<AppUpdateProgress>('app-update-progress', (ev) => {
          if (!disposed && ev.payload && typeof ev.payload === 'object') {
            setUpdateState((prev) => ({
              ...prev,
              status: prev.status === 'ready_to_restart' ? prev.status : 'downloading',
              progress: ev.payload,
            }));
          }
        });
        const unOpen = await listen<boolean>('open-app-update-modal', () => {
          if (!disposed) {
            setDismissedSessionVersion(null);
            setModalOpen(true);
          }
        });
        if (disposed) {
          unState();
          unProgress();
          unOpen();
        } else {
          unlisteners.push(unState, unProgress, unOpen);
        }
      } catch {
        // Ignore event registration issues outside desktop runtime
      }
    };

    void hydrate();
    return () => {
      disposed = true;
      for (const unlisten of unlisteners) {
        unlisten();
      }
    };
  }, [tauriMode]);

  // Subscribe only to ACP status transitions (never streaming text chunks), and only while modal is open.
  const acpStatusVersion = useAcpStatusVersion(modalOpen, acpRuntimeStore);

  const activeAcpSummary = useMemo(() => {
    void acpStatusVersion;
    if (!tauriMode && previewAcpOverride) {
      return previewAcpOverride;
    }
    const runtimeSnapshot = acpRuntimeById ?? acpRuntimeStore?.getSnapshot() ?? {};
    return countActiveAcpSessions(acpSessions, runtimeSnapshot, drawerSession);
  }, [
    acpRuntimeById,
    acpRuntimeStore,
    acpSessions,
    acpStatusVersion,
    drawerSession,
    previewAcpOverride,
    tauriMode,
  ]);

  const showHudPill = useMemo(
    () =>
      shouldShowUpdateHudPill(
        updateState,
        desktopSettings.skippedUpdateVersion,
        dismissedSessionVersion,
      ),
    [desktopSettings.skippedUpdateVersion, dismissedSessionVersion, updateState],
  );

  const openModal = useCallback(() => {
    setModalOpen(true);
  }, []);

  const closeModal = useCallback(() => {
    setModalOpen(false);
  }, []);

  const checkForUpdates = useCallback(
    async (options?: { openModal?: boolean; notifyUpToDate?: boolean }) => {
      const dict = getDictionary(resolvedLocaleRef.current).updater;
      if (options?.openModal) {
        setModalOpen(true);
      }
      if (!tauriMode) {
        showToast(dict.toastPreviewUnavailable, 'info');
        return null;
      }
      setDismissedSessionVersion(null);
      setUpdateState((prev) => ({
        ...prev,
        status:
          prev.status === 'downloading' || prev.status === 'ready_to_restart'
            ? prev.status
            : 'checking',
        error: null,
      }));
      try {
        const next = await invoke<AppUpdateState | null>('check_app_update');
        if (!isValidAppUpdateState(next)) {
          return null;
        }
        setUpdateState(next);
        if (next.status === 'up_to_date' && options?.notifyUpToDate) {
          showToast(dict.toastUpToDate(next.currentVersion), 'success');
        } else if (next.status === 'available' && options?.openModal !== false) {
          setModalOpen(true);
        }
        return next;
      } catch (err) {
        const rawMsg = err instanceof Error ? err.message : String(err);
        setUpdateState((prev) => ({
          ...prev,
          status: 'error',
          error: rawMsg,
        }));
        showToast(dict.toastCheckFailed, 'error', { details: rawMsg });
        return null;
      }
    },
    [showToast, tauriMode],
  );

  const startDownloadAndInstall = useCallback(async () => {
    const dict = getDictionary(resolvedLocaleRef.current).updater;
    if (!tauriMode) {
      if (updateState.status === 'available' && updateState.availableRelease?.canInAppInstall) {
        setUpdateState((prev) => ({
          ...prev,
          status: 'downloading',
          progress: {
            downloadedBytes: 16_384_000,
            totalBytes: 25_600_000,
            percent: 64,
          },
          error: null,
        }));
        return;
      }
      showToast(dict.toastPreviewUnavailable, 'info');
      return;
    }
    try {
      const next = await invoke<AppUpdateState | null>('download_and_install_app_update');
      if (isValidAppUpdateState(next)) {
        setUpdateState(next);
      }
    } catch (err) {
      const rawMsg = err instanceof Error ? err.message : String(err);
      setUpdateState((prev) => ({
        ...prev,
        status: 'error',
        error: rawMsg,
      }));
      showToast(dict.toastDownloadFailed, 'error', { details: rawMsg });
    }
  }, [showToast, tauriMode, updateState.availableRelease?.canInAppInstall, updateState.status]);

  const restartToApply = useCallback(async () => {
    const dict = getDictionary(resolvedLocaleRef.current).updater;
    if (!tauriMode) {
      showToast(dict.toastPreviewUnavailable, 'info');
      setModalOpen(false);
      return;
    }
    setRestarting(true);
    try {
      await invoke('restart_to_apply_update');
    } catch (err) {
      setRestarting(false);
      const rawMsg = err instanceof Error ? err.message : String(err);
      showToast(dict.toastRestartFailed, 'error', { details: rawMsg });
    }
  }, [showToast, tauriMode]);

  const remindLater = useCallback(() => {
    if (updateState.status === 'available' && updateState.availableRelease?.version) {
      setDismissedSessionVersion(normalizeVersionTag(updateState.availableRelease.version));
    }
    setModalOpen(false);
  }, [updateState.availableRelease?.version, updateState.status]);

  const skipVersion = useCallback(
    async (version: string) => {
      const clean = normalizeVersionTag(version);
      if (!clean) return;
      const dict = getDictionary(resolvedLocaleRef.current).updater;
      if (tauriMode) {
        try {
          await invoke<DesktopSettings>('skip_app_update_version', { version: clean });
          await onUpdateDesktopSettings((prev) => ({
            ...prev,
            skippedUpdateVersion: clean,
          }));
        } catch (err) {
          showToast(dict.toastCheckFailed, 'error', { details: err });
          return;
        }
      } else {
        await onUpdateDesktopSettings((prev) => ({
          ...prev,
          skippedUpdateVersion: clean,
        }));
      }
      setModalOpen(false);
      showToast(dict.toastVersionSkipped(clean), 'info');
    },
    [onUpdateDesktopSettings, showToast, tauriMode],
  );

  const clearSkippedVersion = useCallback(async () => {
    const dict = getDictionary(resolvedLocaleRef.current).updater;
    if (tauriMode) {
      try {
        await invoke<DesktopSettings>('skip_app_update_version', { version: null });
      } catch {
        // Fallback to settings patch
      }
    }
    await onUpdateDesktopSettings((prev) => ({
      ...prev,
      skippedUpdateVersion: null,
    }));
    setDismissedSessionVersion(null);
    showToast(dict.toastSkipCleared, 'info');
  }, [onUpdateDesktopSettings, showToast, tauriMode]);

  const openReleasePage = useCallback((url?: string | null) => {
    const candidate = url ? sanitizeExternalUrl(url) : null;
    const target =
      candidate && candidate.startsWith('https://') ? candidate : DEFAULT_GITHUB_RELEASES_URL;
    void openExternalUrl(target);
  }, []);

  return {
    tauriMode,
    updateState,
    modalOpen,
    restarting,
    showHudPill,
    activeAcpSummary,
    openModal,
    closeModal,
    checkForUpdates,
    startDownloadAndInstall,
    restartToApply,
    remindLater,
    skipVersion,
    clearSkippedVersion,
    openReleasePage,
  };
}
