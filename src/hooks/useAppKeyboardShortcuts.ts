import { useEffect, useRef } from 'react';
import { isBlockedUiOverlayTarget } from '../canvas-runtime/canvasInteraction';
import {
  isEditableTarget,
  isFitToViewShortcut,
  parseCanvasShortcut,
  resolveCanvasFromShortcut,
} from '../canvas-runtime/canvasShortcuts';
import type { CanvasInfo } from '../generated/protocol';
import { isHotkeyRecordingActive } from './useHotkeyRecorder';

export interface UseAppKeyboardShortcutsParams {
  canvasesRef: React.MutableRefObject<CanvasInfo[]>;
  activeCanvasIdRef: React.MutableRefObject<string>;
  onSwitchCanvas: (canvasId: string) => Promise<void>;
  onFitToView: () => void;
  onToggleAcpDrawer: () => void;
  onToggleSettings: () => void;
}

export function useAppKeyboardShortcuts({
  canvasesRef,
  activeCanvasIdRef,
  onSwitchCanvas,
  onFitToView,
  onToggleAcpDrawer,
  onToggleSettings,
}: UseAppKeyboardShortcutsParams): void {
  const onSwitchCanvasRef = useRef(onSwitchCanvas);
  onSwitchCanvasRef.current = onSwitchCanvas;
  const onFitToViewRef = useRef(onFitToView);
  onFitToViewRef.current = onFitToView;
  const onToggleAcpDrawerRef = useRef(onToggleAcpDrawer);
  onToggleAcpDrawerRef.current = onToggleAcpDrawer;
  const onToggleSettingsRef = useRef(onToggleSettings);
  onToggleSettingsRef.current = onToggleSettings;

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (isHotkeyRecordingActive()) {
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        onToggleAcpDrawerRef.current();
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key === ',') {
        e.preventDefault();
        onToggleSettingsRef.current();
        return;
      }

      if (isFitToViewShortcut(e)) {
        const activeEl = typeof document !== 'undefined' ? document.activeElement : null;
        if (
          isEditableTarget(e.target) ||
          isEditableTarget(activeEl) ||
          isBlockedUiOverlayTarget(e.target) ||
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
        const activeEl = typeof document !== 'undefined' ? document.activeElement : null;
        if (isEditableTarget(e.target) || isEditableTarget(activeEl)) {
          return;
        }
        e.preventDefault();
        const target = resolveCanvasFromShortcut(
          canvasesRef.current,
          activeCanvasIdRef.current,
          action,
        );
        if (target && target.id !== activeCanvasIdRef.current) {
          void onSwitchCanvasRef.current(target.id);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeCanvasIdRef, canvasesRef]);
}
