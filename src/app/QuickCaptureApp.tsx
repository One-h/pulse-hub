import React, { useEffect, useState } from 'react';
import { getDesktopState } from '@platform/api/desktop';
import { QuickCapturePanel } from '@features/desktop';
import {
  I18nProvider,
  normalizeLocalePreference,
  resolveLocale,
  type LocalePreference,
} from '@shared/i18n';
import {
  THEMES,
  applyThemeTokensToDom,
  loadSavedThemeId,
  type ThemeId,
} from '@shared/theme/tokens';

/**
 * Lightweight standalone window shell for `?window=quick-capture`.
 * Intentionally mounts no canvas, no sandbox workers, and no bus WebSocket
 * so the hidden or idle bar consumes minimal memory and strictly 0 FPS.
 */
export const QuickCaptureApp: React.FC = () => {
  const [localePref, setLocalePref] = useState<LocalePreference>('system');

  useEffect(() => {
    const html = document.documentElement;
    const body = document.body;
    html.classList.add('qc-window-root');
    body.classList.add('qc-window-root');

    const applyTheme = () => {
      applyThemeTokensToDom(THEMES[loadSavedThemeId()]);
    };
    applyTheme();

    const handleStorage = (event: StorageEvent) => {
      if (event.key === 'pulse-hub:theme-id' && event.newValue && event.newValue in THEMES) {
        applyThemeTokensToDom(THEMES[event.newValue as ThemeId]);
      }
    };
    window.addEventListener('storage', handleStorage);

    let cancelled = false;
    void getDesktopState()
      .then((dto) => {
        if (!cancelled && dto.settings?.locale) {
          setLocalePref(normalizeLocalePreference(dto.settings.locale));
        }
      })
      .catch(() => {
        // Fallback to system locale
      });

    return () => {
      cancelled = true;
      window.removeEventListener('storage', handleStorage);
      html.classList.remove('qc-window-root');
      body.classList.remove('qc-window-root');
    };
  }, []);

  const resolvedLocale = resolveLocale(localePref);

  return (
    <I18nProvider localePreference={localePref} resolvedLocale={resolvedLocale}>
      <QuickCapturePanel />
    </I18nProvider>
  );
};
