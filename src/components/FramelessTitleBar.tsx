import React, { useCallback, useEffect, useRef, useState } from 'react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { getDictionary, useI18n, type ResolvedLocale } from '../i18n';
import { isMacPlatform } from '../theme/desktopConfig';

export type WindowControlAction = 'minimize' | 'toggle-maximize' | 'close';

export interface FramelessBarLayout {
  isMac: boolean;
  controlsSide: 'left' | 'right';
}

export interface WindowControlApi {
  minimize: () => Promise<void>;
  toggleMaximize: () => Promise<void>;
  isMaximized: () => Promise<boolean>;
  close: () => Promise<void>;
  hide: () => Promise<void>;
}

export interface FramelessTitleBarProps {
  closeToTray: boolean;
  edgeLocked?: boolean;
  platformHint?: string;
  onExitFrameless: () => void;
  onFeedback?: (message: string) => void;
}

const HIDE_DELAY_MS = 140;

function hasTauriWindowRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

export function getFramelessBarLayout(platformHint?: string): FramelessBarLayout {
  const isMac = isMacPlatform(platformHint);
  return {
    isMac,
    controlsSide: isMac ? 'left' : 'right',
  };
}

export function getCloseActionLabel(
  closeToTray: boolean,
  locale?: ResolvedLocale,
): string {
  const tb = getDictionary(locale).titleBar;
  return closeToTray ? tb.hideToTray : tb.closeWindow;
}

export async function performWindowControl(
  action: WindowControlAction,
  api: WindowControlApi | null,
): Promise<{ maximized?: boolean; previewOnly?: boolean }> {
  if (!api) {
    return { previewOnly: true };
  }

  if (action === 'minimize') {
    await api.minimize();
    return {};
  }

  if (action === 'toggle-maximize') {
    await api.toggleMaximize();
    const maximized = await api.isMaximized();
    return { maximized };
  }

  try {
    await api.close();
  } catch {
    await api.hide();
  }
  return {};
}

function renderTrafficIcons(
  isMaximized: boolean,
  closeLabel: string,
  edgeLocked: boolean,
  tb: ReturnType<typeof getDictionary>['titleBar'],
  onAction: (a: WindowControlAction) => void,
) {
  const maxLabel = edgeLocked
    ? tb.edgeMaximizeDisabled
    : isMaximized
      ? tb.restoreWindow
      : tb.maximize;
  return (
    <div className="frameless-window-controls is-mac" data-tauri-drag-region="false">
      <button
        type="button"
        className="frameless-mac-btn is-close"
        onClick={() => onAction('close')}
        title={closeLabel}
        aria-label={closeLabel}
      >
        <svg viewBox="0 0 8 8" aria-hidden="true">
          <path d="M1.8 1.8 L6.2 6.2 M6.2 1.8 L1.8 6.2" />
        </svg>
      </button>
      <button
        type="button"
        className="frameless-mac-btn is-minimize"
        onClick={() => onAction('minimize')}
        title={tb.minimize}
        aria-label={tb.minimize}
      >
        <svg viewBox="0 0 8 8" aria-hidden="true">
          <path d="M1.5 4 H6.5" />
        </svg>
      </button>
      <button
        type="button"
        className="frameless-mac-btn is-maximize"
        disabled={edgeLocked}
        onClick={() => onAction('toggle-maximize')}
        title={maxLabel}
        aria-label={maxLabel}
      >
        {isMaximized ? (
          <svg viewBox="0 0 8 8" aria-hidden="true">
            <path d="M2.2 3.2 H4.8 V5.8 H2.2 Z M3.2 2.2 H5.8 V4.8" />
          </svg>
        ) : (
          <svg viewBox="0 0 8 8" aria-hidden="true">
            <path d="M4 1.6 V6.4 M1.6 4 H6.4" />
          </svg>
        )}
      </button>
    </div>
  );
}

function renderWinControls(
  isMaximized: boolean,
  closeLabel: string,
  edgeLocked: boolean,
  tb: ReturnType<typeof getDictionary>['titleBar'],
  onAction: (a: WindowControlAction) => void,
) {
  const maxLabel = edgeLocked
    ? tb.edgeMaximizeDisabled
    : isMaximized
      ? tb.restoreWindow
      : tb.maximize;
  return (
    <div className="frameless-window-controls is-win" data-tauri-drag-region="false">
      <button
        type="button"
        className="frameless-win-btn"
        onClick={() => onAction('minimize')}
        title={tb.minimize}
        aria-label={tb.minimize}
      >
        <svg viewBox="0 0 12 12" aria-hidden="true">
          <path d="M2.5 6 H9.5" />
        </svg>
      </button>
      <button
        type="button"
        className="frameless-win-btn"
        disabled={edgeLocked}
        onClick={() => onAction('toggle-maximize')}
        title={maxLabel}
        aria-label={maxLabel}
      >
        {isMaximized ? (
          <svg viewBox="0 0 12 12" aria-hidden="true">
            <path d="M3 4.2 H7.8 V9 H3 Z M4.5 4.2 V2.7 H9.3 V7.5 H7.8" />
          </svg>
        ) : (
          <svg viewBox="0 0 12 12" aria-hidden="true">
            <rect x="2.7" y="2.7" width="6.6" height="6.6" rx="0.8" />
          </svg>
        )}
      </button>
      <button
        type="button"
        className="frameless-win-btn is-close"
        onClick={() => onAction('close')}
        title={closeLabel}
        aria-label={closeLabel}
      >
        <svg viewBox="0 0 12 12" aria-hidden="true">
          <path d="M3 3 L9 9 M9 3 L3 9" />
        </svg>
      </button>
    </div>
  );
}

/**
 * Hover-revealed top window bar for frameless glass mode, providing Tauri drag
 * regions, cross-platform window controls, and a quick exit toggle.
 */
export const FramelessTitleBar: React.FC<FramelessTitleBarProps> = ({
  closeToTray,
  edgeLocked = false,
  platformHint,
  onExitFrameless,
  onFeedback,
}) => {
  const [revealed, setRevealed] = useState(false);
  const [isMaximized, setIsMaximized] = useState(false);
  const hoveringRef = useRef(false);
  const focusedRef = useRef(false);
  const hideTimerRef = useRef<number | null>(null);

  const { resolvedLocale, t } = useI18n();
  const tb = t.titleBar;
  const layout = getFramelessBarLayout(platformHint);
  const closeLabel = getCloseActionLabel(closeToTray, resolvedLocale);
  const dragRegion = edgeLocked ? 'false' : 'deep';

  const clearHideTimer = useCallback(() => {
    if (hideTimerRef.current !== null) {
      window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
  }, []);

  const scheduleHideIfIdle = useCallback(() => {
    clearHideTimer();
    if (hoveringRef.current || focusedRef.current) return;
    hideTimerRef.current = window.setTimeout(() => {
      hideTimerRef.current = null;
      if (!hoveringRef.current && !focusedRef.current) {
        setRevealed(false);
      }
    }, HIDE_DELAY_MS);
  }, [clearHideTimer]);

  const handlePointerEnter = useCallback(() => {
    hoveringRef.current = true;
    clearHideTimer();
    setRevealed(true);
  }, [clearHideTimer]);

  const handlePointerLeave = useCallback(() => {
    hoveringRef.current = false;
    scheduleHideIfIdle();
  }, [scheduleHideIfIdle]);

  const handleFocusCapture = useCallback(() => {
    focusedRef.current = true;
    clearHideTimer();
    setRevealed(true);
  }, [clearHideTimer]);

  const handleBlurCapture = useCallback(
    (e: React.FocusEvent<HTMLDivElement>) => {
      const nextTarget = e.relatedTarget as Node | null;
      if (nextTarget && e.currentTarget.contains(nextTarget)) {
        return;
      }
      focusedRef.current = false;
      scheduleHideIfIdle();
    },
    [scheduleHideIfIdle],
  );

  useEffect(() => {
    return () => {
      clearHideTimer();
    };
  }, [clearHideTimer]);

  useEffect(() => {
    if (!hasTauriWindowRuntime()) return;
    let disposed = false;
    let unlistenResize: (() => void) | undefined;
    const win = getCurrentWindow();

    const syncMaximized = async () => {
      try {
        const maximized = await win.isMaximized();
        if (!disposed) {
          setIsMaximized(maximized);
        }
      } catch {
        // Ignore non-desktop capability errors
      }
    };

    void syncMaximized();
    void win
      .onResized(() => {
        void syncMaximized();
      })
      .then((fn) => {
        if (disposed) {
          fn();
        } else {
          unlistenResize = fn;
        }
      })
      .catch(() => {});

    return () => {
      disposed = true;
      unlistenResize?.();
    };
  }, []);

  const handleControlAction = (action: WindowControlAction) => {
    if (action === 'toggle-maximize' && edgeLocked) {
      return;
    }
    const api: WindowControlApi | null = hasTauriWindowRuntime()
      ? (() => {
          const win = getCurrentWindow();
          return {
            minimize: () => win.minimize(),
            toggleMaximize: () => win.toggleMaximize(),
            isMaximized: () => win.isMaximized(),
            close: () => win.close(),
            hide: () => win.hide(),
          };
        })()
      : null;

    void performWindowControl(action, api)
      .then((res) => {
        if (res.previewOnly) {
          if (action === 'toggle-maximize') {
            setIsMaximized((prev) => !prev);
          } else {
            onFeedback?.(tb.desktopOnlyMinimizeToast);
          }
          return;
        }
        if (typeof res.maximized === 'boolean') {
          setIsMaximized(res.maximized);
        }
      })
      .catch((err: unknown) => {
        onFeedback?.(tb.windowActionFailed(err instanceof Error ? err.message : String(err)));
      });
  };

  const exitButton = (
    <div className="frameless-bar-actions" data-tauri-drag-region="false">
      <button
        type="button"
        className="frameless-exit-btn"
        onClick={onExitFrameless}
        title={tb.exitFramelessTitle}
      >
        {tb.exitFramelessLabel}
      </button>
    </div>
  );

  return (
    <div className={`frameless-top-zone ${revealed ? 'revealed' : ''}`}>
      <div
        className="frameless-top-sensor"
        data-tauri-drag-region={dragRegion}
        onMouseEnter={handlePointerEnter}
        onMouseLeave={handlePointerLeave}
        aria-hidden="true"
      />
      <div
        className={`frameless-top-bar ${layout.isMac ? 'is-mac' : 'is-win'} ${revealed ? 'is-revealed' : ''}`}
        role="toolbar"
        aria-label={tb.framelessToolbarAria}
        onMouseEnter={handlePointerEnter}
        onMouseLeave={handlePointerLeave}
        onFocusCapture={handleFocusCapture}
        onBlurCapture={handleBlurCapture}
      >
        {layout.controlsSide === 'left'
          ? renderTrafficIcons(isMaximized, closeLabel, edgeLocked, tb, handleControlAction)
          : exitButton}

        <div
          className={edgeLocked ? 'frameless-bar-drag is-edge-locked' : 'frameless-bar-drag'}
          data-tauri-drag-region={dragRegion}
          title={edgeLocked ? tb.edgeLockedHint : tb.dragHint}
        >
          <span className="frameless-drag-pill" />
          <span className="frameless-bar-title">Pulse Hub</span>
        </div>

        {layout.controlsSide === 'left'
          ? exitButton
          : renderWinControls(isMaximized, closeLabel, edgeLocked, tb, handleControlAction)}
      </div>
    </div>
  );
};
