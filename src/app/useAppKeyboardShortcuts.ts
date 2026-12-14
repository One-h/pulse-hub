import { useEffect, useRef } from 'react';
import { canvasShortcuts } from '@features/canvas';
import { agentHelpers } from '@features/agent';
import { isEditableTarget } from '@shared/lib/domFocus';
import { shouldTriggerCommandPaletteShortcut } from '@features/search';
import { isMacPlatform } from '@shared/lib/platformInfo';
import type { CanvasInfo } from '@contracts';
import { isHotkeyRecordingActive } from '@features/settings';

export interface UseAppKeyboardShortcutsParams {
  canvasesRef: React.MutableRefObject<CanvasInfo[]>;
  activeCanvasIdRef: React.MutableRefObject<string>;
  commandPaletteOpenRef: React.MutableRefObject<boolean>;
  addCardOpenRef?: React.MutableRefObject<boolean>;
  onSwitchCanvas: (canvasId: string) => Promise<void>;
  onFitToView: () => void;
  onZoomIn?: () => void;
  onZoomOut?: () => void;
  onResetZoom?: () => void;
  onToggleCommandPalette: () => void;
  onToggleAddCardForAcp?: () => void;
  onToggleSettings: () => void;
}

function isInsideAddCardPopover(target: unknown): boolean {
  if (!target || typeof target !== 'object') {
    return false;
  }
  const el = target as { closest?: (selector: string) => unknown };
  return typeof el.closest === 'function' && Boolean(el.closest('.add-card-popover'));
}

export function useAppKeyboardShortcuts({
  canvasesRef,
  activeCanvasIdRef,
  commandPaletteOpenRef,
  addCardOpenRef,
  onSwitchCanvas,
  onFitToView,
  onZoomIn,
  onZoomOut,
  onResetZoom,
  onToggleCommandPalette,
  onToggleAddCardForAcp,
  onToggleSettings,
}: UseAppKeyboardShortcutsParams): void {
  const onSwitchCanvasRef = useRef(onSwitchCanvas);
  onSwitchCanvasRef.current = onSwitchCanvas;
  const onFitToViewRef = useRef(onFitToView);
  onFitToViewRef.current = onFitToView;
  const onZoomInRef = useRef(onZoomIn);
  onZoomInRef.current = onZoomIn;
  const onZoomOutRef = useRef(onZoomOut);
  onZoomOutRef.current = onZoomOut;
  const onResetZoomRef = useRef(onResetZoom);
  onResetZoomRef.current = onResetZoom;
  const onToggleCommandPaletteRef = useRef(onToggleCommandPalette);
  onToggleCommandPaletteRef.current = onToggleCommandPalette;
  const onToggleAddCardForAcpRef = useRef(onToggleAddCardForAcp);
  onToggleAddCardForAcpRef.current = onToggleAddCardForAcp;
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

      if (agentHelpers.isNewAcpSessionShortcut(e)) {
        if (hasBlockingConfirmModal) {
          return;
        }
        const hasAnyModalBackdrop =
          typeof document !== 'undefined' && document.querySelector('.modal-backdrop') !== null;
        if (hasAnyModalBackdrop) {
          return;
        }
        const isAddCardOpen = Boolean(addCardOpenRef?.current);
        if (!isAddCardOpen) {
          if (isEditableTarget(e.target) || isEditableTarget(activeEl)) {
            return;
          }
        } else {
          const editableOutsidePopover =
            (isEditableTarget(e.target) && !isInsideAddCardPopover(e.target)) ||
            (isEditableTarget(activeEl) && !isInsideAddCardPopover(activeEl));
          if (editableOutsidePopover) {
            return;
          }
        }
        e.preventDefault();
        onToggleAddCardForAcpRef.current?.();
        return;
      }

      if ((e.metaKey || e.ctrlKey) && e.key === ',') {
        e.preventDefault();
        onToggleSettingsRef.current();
        return;
      }

      if (canvasShortcuts.isFitToViewShortcut(e)) {
        if (
          isEditableTarget(e.target) ||
          isEditableTarget(activeEl) ||
          canvasShortcuts.isBlockedUiOverlayTarget(e.target) ||
          canvasShortcuts.isBlockedUiOverlayTarget(activeEl) ||
          (typeof document !== 'undefined' && document.querySelector('.modal-backdrop') !== null)
        ) {
          return;
        }
        e.preventDefault();
        onFitToViewRef.current();
        return;
      }

      const zoomAction = canvasShortcuts.parseViewportZoomShortcut(e);
      if (zoomAction) {
        if (
          isEditableTarget(e.target) ||
          isEditableTarget(activeEl) ||
          canvasShortcuts.isBlockedUiOverlayTarget(e.target) ||
          canvasShortcuts.isBlockedUiOverlayTarget(activeEl) ||
          (typeof document !== 'undefined' && document.querySelector('.modal-backdrop') !== null)
        ) {
          return;
        }
        e.preventDefault();
        if (zoomAction === 'out') {
          onZoomOutRef.current?.();
        } else if (zoomAction === 'in') {
          onZoomInRef.current?.();
        } else {
          onResetZoomRef.current?.();
        }
        return;
      }

      const action = canvasShortcuts.parseCanvasShortcut(e);
      if (action) {
        const hasModalOpen =
          typeof document !== 'undefined' &&
          document.querySelector('.modal-backdrop') !== null;
        if (
          !canvasShortcuts.shouldTriggerCanvasSwitchShortcut(e, {
            target: e.target,
            activeElement: activeEl,
            hasBlockingConfirmModal,
            hasModalOpen,
          })
        ) {
          return;
        }
        e.preventDefault();
        const target = canvasShortcuts.resolveCanvasFromShortcut(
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
  }, [activeCanvasIdRef, addCardOpenRef, canvasesRef, commandPaletteOpenRef]);
}
