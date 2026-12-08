import { useEffect, useRef } from 'react';
import { isBlockedUiOverlayTarget } from '../canvas-runtime/canvasInteraction';
import {
  isEditableTarget,
  isFitToViewShortcut,
  parseCanvasShortcut,
  resolveCanvasFromShortcut,
  shouldTriggerCanvasSwitchShortcut,
} from '../canvas-runtime/canvasShortcuts';
import {
  isMacPlatform,
  shouldTriggerCommandPaletteShortcut,
} from '../canvas-runtime/commandPalette';
import type { CanvasInfo } from '../generated/protocol';
import { isHotkeyRecordingActive } from './useHotkeyRecorder';

export interface UseAppKeyboardShortcutsParams {
  canvasesRef: React.MutableRefObject<CanvasInfo[]>;
  activeCanvasIdRef: React.MutableRefObject<string>;
  commandPaletteOpenRef: React.MutableRefObject<boolean>;
  onSwitchCanvas: (canvasId: string) => Promise<void>;
  onFitToView: () => void;
  onToggleCommandPalette: () => void;
  onToggleSettings: () => void;
}

export function useAppKeyboardShortcuts({
  canvasesRef,
  activeCanvasIdRef,
  commandPaletteOpenRef,
  onSwitchCanvas,
  onFitToView,
  onToggleCommandPalette,
  onToggleSettings,
}: UseAppKeyboardShortcutsParams): void {
  const onSwitchCanvasRef = useRef(onSwitchCanvas);
  onSwitchCanvasRef.current = onSwitchCanvas;
  const onFitToViewRef = useRef(onFitToView);
  onFitToViewRef.current = onFitToView;
  const onToggleCommandPaletteRef = useRef(onToggleCommandPalette);
  onToggleCommandPaletteRef.current = onToggleCommandPalette;
  const onToggleSettingsRef = useRef(onToggleSettings);
  onToggleSettingsRef.current = onToggleSettings;

  useEffect(() => {
    const isMac = isMacPlatform();
    const onKeyDown = (e: KeyboardEvent) => {
      if (isHotkeyRecordingActive()) {
        return;
      }
      const activeEl = typeof document !== 'undefined' ? document.activeElement : null;
      const isPaletteOpen = commandPaletteOpenRef.current;
      const hasBlockingConfirmModal =
        typeof document !== 'undefined' &&
        document.querySelector('.confirm-modal-backdrop') !== null;
      const hasOtherModalOpen =
        !isPaletteOpen &&
        typeof document !== 'undefined' &&
        document.querySelector('.modal-backdrop:not(.command-palette-backdrop)') !== null;

      if (
        shouldTriggerCommandPaletteShortcut(e, {
          target: e.target,
          activeElement: activeEl,
          isPaletteOpen,
          isMac,
          hasBlockingConfirmModal,
          hasOtherModalOpen,
        })
      ) {
        e.preventDefault();
        onToggleCommandPaletteRef.current();
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key === ',') {
        e.preventDefault();
        onToggleSettingsRef.current();
        return;
      }

      if (isFitToViewShortcut(e)) {
        if (
          isEditableTarget(e.target) ||
          isEditableTarget(activeEl) ||
          isBlockedUiOverlayTarget(e.target) ||
          isBlockedUiOverlayTarget(activeEl) ||
          (typeof document !== 'undefined' && document.querySelector('.modal-backdrop') !== null)
        ) {
          return;
        }
        e.preventDefault();
        onFitToViewRef.current();
        return;
      }

      const action = parseCanvasShortcut(e);
      if (action) {
        const hasModalOpen =
          typeof document !== 'undefined' &&
          document.querySelector('.modal-backdrop') !== null;
        if (
          !shouldTriggerCanvasSwitchShortcut(e, {
            target: e.target,
            activeElement: activeEl,
            hasBlockingConfirmModal,
            hasModalOpen,
          })
        ) {
          return;
        }
        e.preventDefault();
        const target = resolveCanvasFromShortcut(
          canvasesRef.current,
          activeCanvasIdRef.current,
          action,
        );
        if (target && target.id !== activeCanvasIdRef.current) {
          if (
            activeEl &&
            isEditableTarget(activeEl) &&
            typeof (activeEl as HTMLElement).blur === 'function'
          ) {
            (activeEl as HTMLElement).blur();
          }
          void onSwitchCanvasRef.current(target.id);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeCanvasIdRef, canvasesRef, commandPaletteOpenRef]);
}
