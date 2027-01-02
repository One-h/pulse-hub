import { useCallback, useEffect, useRef, useState } from 'react';
import { getDesktopState, setWindowHidden, updateDesktopSettings } from '@platform/api/desktop';
import { CanvasSyncCoordinator } from '@features/canvas';
import { widgetSandbox } from '@features/widgets';
import type { CanvasInfo, DesktopSettings, EdgeDirection, EdgeHotkeysStatus } from '@contracts';
import {
  getDictionary,
  normalizeLocalePreference,
  resolveLocale,
  setCurrentLocale,
} from '@shared/i18n';
import { DEFAULT_DESKTOP_SETTINGS } from '@shared/config/desktopSettings';
import { applyFramelessGlassToDom } from '../model/desktopConfig';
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
    const base = {
      ...DEFAULT_DESKTOP_SETTINGS,
      activeCanvasId: initialCanvases[0]?.id ?? DEFAULT_DESKTOP_SETTINGS.activeCanvasId,
    };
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
  const [quickCaptureHotkeyRegistered, setQuickCaptureHotkeyRegistered] = useState(false);
  const [quickCaptureHotkeyError, setQuickCaptureHotkeyError] = useState<string | null>(null);
  const [edgeHotkeys, setEdgeHotkeys] = useState<EdgeHotkeysStatus | null>(null);
  const [edgeErrors, setEdgeErrors] = useState<Partial<Record<EdgeDirection, string>>>({});
  const [activeEdge, setActiveEdge] = useState<EdgeDirection | null>(initialActiveEdge);

  const [documentHidden, setDocumentHidden] = useState(() =>
    typeof document !== 'undefined' ? document.hidden : false,
  );
  const [windowHiddenFallback, setNativeWindowHidden] = useState(false);
  const windowHidden = documentHidden || windowHiddenFallback;
  const windowHiddenRef = useRef(windowHidden);
  windowHiddenRef.current = windowHidden;
  const [lowPower, setLowPower] = useState(false);
  const [settingsHydrated, setSettingsHydrated] = useState(false);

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
  }, [desktopSettings]);

  useEffect(() => {
    if (windowHidden) {
      widgetSandbox.globalCanvasWorkerPool.freezeAll();
      coordinator.emit('windowHidden');
    }
  }, [coordinator, windowHidden]);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const root = document.documentElement;
    if (windowHidden) {
      root.setAttribute('data-window-hidden', 'true');
    } else {
      root.removeAttribute('data-window-hidden');
    }
    return () => {
      root.removeAttribute('data-window-hidden');
    };
  }, [windowHidden]);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const root = document.documentElement;
    if (lowPower) {
      root.setAttribute('data-low-power', 'true');
    } else {
      root.removeAttribute('data-low-power');
    }
    return () => {
      root.removeAttribute('data-low-power');
    };
  }, [lowPower]);

  useEffect(() => {
    widgetSandbox.globalHtmlSandboxPool.setMaxActive(desktopSettings.maxActiveHtmlSandboxes ?? 4);
  }, [desktopSettings.maxActiveHtmlSandboxes]);

  const markWindowVisibleFromFrontend = useCallback(() => {
    if (typeof document !== 'undefined' && document.hidden) {
      return;
    }
    setDocumentHidden(false);
    setNativeWindowHidden(false);
    void setWindowHidden(false).catch(() => {});
  }, []);

  useEffect(() => {
    const syncFromDocument = () => {
      const hidden = document.hidden;
      setDocumentHidden(hidden);
      if (!hidden) {
        setNativeWindowHidden(false);
      }
      void setWindowHidden(hidden).catch(() => {});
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
    const sync = canvasSyncRef.current;
    const reqSeq = sync?.nextSettingsSeq() ?? 0;
    try {
      const dto = await getDesktopState();
      if (!sync || sync.isLatestSettingsSeq(reqSeq)) {
        const resolved = sync ? sync.resolveEffectiveDesktopSettings(dto.settings) : dto.settings;
        commitDesktopSettingsState(resolved, desktopSettingsRef.current.activeCanvasId ?? 'default');
      }
      setSettingsHydrated(true);
      setHotkeyRegistered(dto.hotkeyRegistered);
      setHotkeyError(dto.hotkeyError ?? null);
      setQuickCaptureHotkeyRegistered(Boolean(dto.quickCaptureHotkeyRegistered));
      setQuickCaptureHotkeyError(dto.quickCaptureHotkeyError ?? null);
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
    } finally {
      setSettingsHydrated(true);
    }
  }, [commitDesktopSettingsState]);

  const handleUpdateDesktopSettings = useCallback(
    async (
      nextOrUpdater: DesktopSettings | ((prev: DesktopSettings) => DesktopSettings),
      targetEdge: EdgeDirection | null = null,
      targetSlot?: 'quickCapture',
    ): Promise<boolean> => {
      const prevSnapshot = desktopSettingsRef.current;
      const rawNext =
        typeof nextOrUpdater === 'function' ? nextOrUpdater(prevSnapshot) : nextOrUpdater;
      const next: DesktopSettings = {
        ...rawNext,
        locale: normalizeLocalePreference(rawNext.locale),
      };

      try {
        const saved = await updateDesktopSettings(next);
        const sync = canvasSyncRef.current;
        const prevCanvasId = desktopSettingsRef.current.activeCanvasId ?? 'default';
        const resolved = sync ? sync.resolveEffectiveDesktopSettings(saved) : saved;
        sync?.nextSettingsSeq();
        commitDesktopSettingsState(resolved, prevCanvasId);
        setSettingsHydrated(true);
        setCurrentLocale(resolveLocale(normalizeLocalePreference(resolved.locale)));
        if (targetSlot === 'quickCapture') {
          setQuickCaptureHotkeyError(null);
        } else if (targetEdge) {
          setEdgeErrors((prev) => {
            const copy = { ...prev };
            delete copy[targetEdge];
            return copy;
          });
        } else {
          setHotkeyError(null);
          setQuickCaptureHotkeyError(null);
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
        await refreshDesktopState();
        if (targetSlot === 'quickCapture') {
          setQuickCaptureHotkeyError(msg);
        } else if (targetEdge) {
          setEdgeErrors((prev) => ({ ...prev, [targetEdge]: msg }));
        } else {
          setHotkeyError(msg);
        }
        showToast(getDictionary(resolvedLocaleRef.current).toasts.desktopUpdateFailed, 'error', {
          details: msg,
        });
        return false;
      }
    },
    [commitDesktopSettingsState, refreshDesktopState, showToast],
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
    quickCaptureHotkeyRegistered,
    setQuickCaptureHotkeyRegistered,
    quickCaptureHotkeyError,
    setQuickCaptureHotkeyError,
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
    settingsHydrated,
    markWindowVisibleFromFrontend,
    commitDesktopSettingsState,
    applyDesktopSettings,
    refreshDesktopState,
    handleUpdateDesktopSettings,
  };
}
