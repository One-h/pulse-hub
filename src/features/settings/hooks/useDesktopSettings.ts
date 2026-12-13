import { useCallback, useEffect, useRef, useState } from 'react';
import { getDesktopState, setWindowHidden, updateDesktopSettings } from '@platform/api/desktop';
import { isTauriRuntime } from '@platform/runtime';
import { CanvasSyncCoordinator } from '../../../canvas-runtime/canvasSync'; // TODO(#378)
import { globalCanvasWorkerPool } from '../../../canvas-runtime/CanvasWorkerPool'; // TODO(#378)
import { globalHtmlSandboxPool } from '../../../canvas-runtime/HtmlSandboxPool'; // TODO(#378)
import type { CanvasInfo, DesktopSettings, EdgeDirection } from '@contracts';
import {
  getDictionary,
  normalizeLocalePreference,
  resolveLocale,
  setCurrentLocale,
} from '@shared/i18n';
import {
  applyFramelessGlassToDom,
  DEFAULT_DESKTOP_SETTINGS,
  findHotkeyConflict,
  getEdgeDirectionMeta,
  loadPreviewDesktopSettings,
  savePreviewDesktopSettings,
  type EdgeHotkeysStatus,
} from '../model/desktopConfig';
import {
  applyThemeTokensToDom,
  loadSavedThemeId,
  saveThemeId,
  THEMES,
  type ThemeId,
} from '@shared/theme/tokens';
import type { ShowToastFn } from '@shared/hooks/useToast';

export interface DesktopSettingsCoordinatorPort {
  emit(event: 'activeCanvasChanged', payload: { nextCanvasId: string }): void;
  emit(event: 'windowHidden'): void;
}

export interface UseDesktopSettingsParams {
  initialCanvases: CanvasInfo[];
  initialActiveEdge?: EdgeDirection | null;
  initialFramelessGlass?: boolean;
  coordinator: DesktopSettingsCoordinatorPort;
  showToast: ShowToastFn;
}

export function useDesktopSettings({
  initialCanvases,
  initialActiveEdge = null,
  initialFramelessGlass,
  coordinator,
  showToast,
}: UseDesktopSettingsParams) {
  const [themeId, setThemeId] = useState<ThemeId>(() => loadSavedThemeId());
  const activeTheme = THEMES[themeId];
  const activeThemeRef = useRef(activeTheme);
  activeThemeRef.current = activeTheme;

  const [desktopSettings, setDesktopSettings] = useState<DesktopSettings>(() => {
    const base = isTauriRuntime()
      ? DEFAULT_DESKTOP_SETTINGS
      : (() => {
          const loaded = loadPreviewDesktopSettings();
          return initialCanvases.some((c) => c.id === loaded.activeCanvasId)
            ? loaded
            : { ...loaded, activeCanvasId: initialCanvases[0]?.id ?? 'default' };
        })();
    return initialFramelessGlass !== undefined
      ? { ...base, framelessGlass: initialFramelessGlass }
      : base;
  });
  const desktopSettingsRef = useRef<DesktopSettings>(desktopSettings);
  const canvasSyncRef = useRef<CanvasSyncCoordinator | null>(null);
  if (!canvasSyncRef.current) {
    canvasSyncRef.current = new CanvasSyncCoordinator(desktopSettings.activeCanvasId ?? 'default');
  }
  const activeCanvasId = desktopSettings.activeCanvasId ?? 'default';
  const activeCanvasIdRef = useRef<string>(activeCanvasId);
  activeCanvasIdRef.current = activeCanvasId;
  const localePreference = normalizeLocalePreference(desktopSettings.locale);
  const resolvedLocale = resolveLocale(localePreference);
  const resolvedLocaleRef = useRef(resolvedLocale);
  resolvedLocaleRef.current = resolvedLocale;
  setCurrentLocale(resolvedLocale);

  const [hotkeyRegistered, setHotkeyRegistered] = useState(false);
  const [hotkeyError, setHotkeyError] = useState<string | null>(null);
  const [edgeHotkeys, setEdgeHotkeys] = useState<EdgeHotkeysStatus | null>(null);
  const [edgeErrors, setEdgeErrors] = useState<Partial<Record<EdgeDirection, string>>>({});
  const [activeEdge, setActiveEdge] = useState<EdgeDirection | null>(initialActiveEdge);

  const [documentHidden, setDocumentHidden] = useState(() =>
    typeof document !== 'undefined' ? document.hidden : false,
  );
  const [nativeWindowHidden, setNativeWindowHidden] = useState(false);
  const windowHidden = documentHidden || nativeWindowHidden;
  const windowHiddenRef = useRef(windowHidden);
  windowHiddenRef.current = windowHidden;
  const [lowPower, setLowPower] = useState(false);

  const commitDesktopSettingsState = useCallback(
    (next: DesktopSettings, prevCanvasId: string) => {
      desktopSettingsRef.current = next;
      setDesktopSettings(next);
      const nextCanvasId = next.activeCanvasId ?? 'default';
      if (nextCanvasId !== prevCanvasId) {
        coordinator.emit('activeCanvasChanged', { nextCanvasId });
      }
    },
    [coordinator],
  );

  const applyDesktopSettings = useCallback(
    (nextOrUpdater: DesktopSettings | ((prev: DesktopSettings) => DesktopSettings)) => {
      const prev = desktopSettingsRef.current;
      const next = typeof nextOrUpdater === 'function' ? nextOrUpdater(prev) : nextOrUpdater;
      canvasSyncRef.current?.syncActiveCanvasId(next.activeCanvasId ?? 'default');
      commitDesktopSettingsState(next, prev.activeCanvasId ?? 'default');
      return next;
    },
    [commitDesktopSettingsState],
  );

  useEffect(() => {
    applyThemeTokensToDom(activeTheme);
    saveThemeId(themeId);
  }, [activeTheme, themeId]);

  useEffect(() => {
    setCurrentLocale(resolvedLocale);
  }, [resolvedLocale]);

  useEffect(() => {
    applyFramelessGlassToDom(desktopSettings.framelessGlass ?? false);
    if (!isTauriRuntime()) {
      savePreviewDesktopSettings(desktopSettings);
    }
  }, [desktopSettings]);

  useEffect(() => {
    if (windowHidden) {
      globalCanvasWorkerPool.freezeAll();
      coordinator.emit('windowHidden');
    }
  }, [coordinator, windowHidden]);

  useEffect(() => {
    globalHtmlSandboxPool.setMaxActive(desktopSettings.maxActiveHtmlSandboxes ?? 4);
  }, [desktopSettings.maxActiveHtmlSandboxes]);

  const markWindowVisibleFromFrontend = useCallback(() => {
    if (typeof document !== 'undefined' && document.hidden) {
      return;
    }
    setDocumentHidden(false);
    setNativeWindowHidden(false);
    if (isTauriRuntime()) {
      void setWindowHidden(false).catch(() => {});
    }
  }, []);

  useEffect(() => {
    const syncFromDocument = () => {
      const hidden = document.hidden;
      setDocumentHidden(hidden);
      if (!hidden) {
        setNativeWindowHidden(false);
      }
      if (isTauriRuntime()) {
        void setWindowHidden(hidden).catch(() => {});
      }
    };
    const onWindowFocus = () => {
      setLowPower(false);
      markWindowVisibleFromFrontend();
    };
    syncFromDocument();
    document.addEventListener('visibilitychange', syncFromDocument);
    window.addEventListener('focus', onWindowFocus);
    return () => {
      document.removeEventListener('visibilitychange', syncFromDocument);
      window.removeEventListener('focus', onWindowFocus);
    };
  }, [markWindowVisibleFromFrontend]);

  const refreshDesktopState = useCallback(async () => {
    if (!isTauriRuntime()) return;
    const sync = canvasSyncRef.current;
    const reqSeq = sync?.nextSettingsSeq() ?? 0;
    try {
      const dto = await getDesktopState();
      if (!sync || sync.isLatestSettingsSeq(reqSeq)) {
        const resolved = sync ? sync.resolveEffectiveDesktopSettings(dto.settings) : dto.settings;
        commitDesktopSettingsState(resolved, desktopSettingsRef.current.activeCanvasId ?? 'default');
      }
      setHotkeyRegistered(dto.hotkeyRegistered);
      setHotkeyError(dto.hotkeyError ?? null);
      setEdgeHotkeys(dto.edgeHotkeys ?? null);
      setActiveEdge(dto.activeEdge ?? null);
      const hasDomFocus =
        typeof document !== 'undefined' &&
        !document.hidden &&
        typeof document.hasFocus === 'function' &&
        document.hasFocus();
      if (dto.windowHidden && hasDomFocus) {
        setDocumentHidden(false);
        setNativeWindowHidden(false);
        void setWindowHidden(false).catch(() => {});
        return { ...dto, windowHidden: false };
      }
      setNativeWindowHidden(dto.windowHidden);
      return dto;
    } catch {
      return undefined;
    }
  }, [commitDesktopSettingsState]);

  const handleUpdateDesktopSettings = useCallback(
    async (
      nextOrUpdater: DesktopSettings | ((prev: DesktopSettings) => DesktopSettings),
      targetEdge: EdgeDirection | null = null,
    ): Promise<boolean> => {
      const prevSnapshot = desktopSettingsRef.current;
      const rawNext =
        typeof nextOrUpdater === 'function' ? nextOrUpdater(prevSnapshot) : nextOrUpdater;
      const next: DesktopSettings = {
        ...rawNext,
        locale: normalizeLocalePreference(rawNext.locale),
      };
      const nextResolvedLocale = resolveLocale(next.locale);
      const nextDict = getDictionary(nextResolvedLocale);

      if (!isTauriRuntime()) {
        const conflict = findHotkeyConflict(next, nextResolvedLocale);
        if (conflict) {
          if (conflict.edge) {
            setEdgeErrors((prev) => ({ ...prev, [conflict.edge as EdgeDirection]: conflict.message }));
          } else {
            setHotkeyError(conflict.message);
          }
          showToast(conflict.message, 'error');
          return false;
        }

        applyDesktopSettings(next);
        setCurrentLocale(nextResolvedLocale);
        setHotkeyError(null);
        if (targetEdge) {
          setEdgeErrors((prev) => {
            const copy = { ...prev };
            delete copy[targetEdge];
            return copy;
          });
        } else {
          setEdgeErrors({});
        }

        if (next.locale !== prevSnapshot.locale) {
          showToast(nextDict.toasts.localeUpdated(nextDict.meta.nativeName), 'success');
        } else if (next.alwaysOnTop !== prevSnapshot.alwaysOnTop) {
          showToast(
            next.alwaysOnTop
              ? nextDict.toasts.alwaysOnTopEnabled
              : nextDict.toasts.alwaysOnTopDisabled,
          );
        } else if (next.framelessGlass !== prevSnapshot.framelessGlass) {
          showToast(
            next.framelessGlass
              ? nextDict.toasts.framelessEnabled
              : nextDict.toasts.framelessDisabled,
          );
        } else if (targetEdge) {
          const meta = getEdgeDirectionMeta(targetEdge, nextResolvedLocale);
          showToast(nextDict.toasts.edgeUpdated(meta.label), 'success');
        } else if (next.globalHotkey !== prevSnapshot.globalHotkey) {
          showToast(nextDict.toasts.hotkeyUpdated);
        }
        return true;
      }

      try {
        const saved = await updateDesktopSettings(next);
        const sync = canvasSyncRef.current;
        const prevCanvasId = desktopSettingsRef.current.activeCanvasId ?? 'default';
        const resolved = sync ? sync.resolveEffectiveDesktopSettings(saved) : saved;
        sync?.nextSettingsSeq();
        commitDesktopSettingsState(resolved, prevCanvasId);
        setCurrentLocale(resolveLocale(normalizeLocalePreference(resolved.locale)));
        setHotkeyError(null);
        if (targetEdge) {
          setEdgeErrors((prev) => {
            const copy = { ...prev };
            delete copy[targetEdge];
            return copy;
          });
        } else {
          setEdgeErrors({});
        }
        await refreshDesktopState();
        if (next.locale !== prevSnapshot.locale) {
          const savedDict = getDictionary(resolveLocale(normalizeLocalePreference(resolved.locale)));
          showToast(savedDict.toasts.localeUpdated(savedDict.meta.nativeName), 'success');
        }
        return true;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (targetEdge) {
          setEdgeErrors((prev) => ({ ...prev, [targetEdge]: msg }));
        } else {
          setHotkeyError(msg);
        }
        await refreshDesktopState();
        showToast(getDictionary(resolvedLocaleRef.current).toasts.desktopUpdateFailed, 'error', {
          details: msg,
        });
        return false;
      }
    },
    [applyDesktopSettings, commitDesktopSettingsState, refreshDesktopState, showToast],
  );

  return {
    themeId,
    setThemeId,
    activeTheme,
    activeThemeRef,
    desktopSettings,
    desktopSettingsRef,
    localePreference,
    resolvedLocale,
    resolvedLocaleRef,
    canvasSyncRef,
    activeCanvasId,
    activeCanvasIdRef,
    hotkeyRegistered,
    setHotkeyRegistered,
    hotkeyError,
    setHotkeyError,
    edgeHotkeys,
    setEdgeHotkeys,
    edgeErrors,
    activeEdge,
    setActiveEdge,
    setDocumentHidden,
    setNativeWindowHidden,
    windowHidden,
    windowHiddenRef,
    lowPower,
    setLowPower,
    markWindowVisibleFromFrontend,
    commitDesktopSettingsState,
    applyDesktopSettings,
    refreshDesktopState,
    handleUpdateDesktopSettings,
  };
}
