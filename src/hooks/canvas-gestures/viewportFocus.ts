import type React from 'react';
import { useEffect, useRef } from 'react';
import {
  hasOpenPopupOrModal,
  isBlockedUiOverlayTarget,
  isEditableEventTarget,
  resolveCanvasShortcut,
  shouldBlurCanvasAcpControlOnEscape,
} from '../../canvas-runtime/canvasInteraction';
import {
  createWheelGestureLockState,
  type WheelGestureLockState,
} from '../../canvas-runtime/wheelGestureLock';
import type {
  FocusSelectRequest,
  PointerGesture,
  WebKitGestureState,
} from './types';

export interface UseViewportFocusAndShortcutsParams {
  activeCanvasId: string;
  visibleIdSet: Set<string>;
  windowHidden: boolean;
  focusSelectRequest?: FocusSelectRequest | null;
  selectedIds: Set<string>;
  setSelectedIds: React.Dispatch<React.SetStateAction<Set<string>>>;
  onSelectionCountChange?: (count: number) => void;
  gestureRef: React.RefObject<PointerGesture | null>;
  webkitGestureStateRef: React.RefObject<WebKitGestureState>;
  wheelGestureLockRef: React.RefObject<WheelGestureLockState>;
  selectedIdsRef: React.RefObject<Set<string>>;
  marqueeModeRef: React.RefObject<boolean>;
  spaceHeldRef: React.RefObject<boolean>;
  onChangeMarqueeModeRef: React.RefObject<(enabled: boolean) => void>;
  onSpaceHeldChangeRef: React.RefObject<(held: boolean) => void>;
  cancelActiveGesture: () => void;
}

export function useViewportFocusAndShortcuts({
  activeCanvasId,
  visibleIdSet,
  windowHidden,
  focusSelectRequest,
  selectedIds,
  setSelectedIds,
  onSelectionCountChange,
  gestureRef,
  webkitGestureStateRef,
  wheelGestureLockRef,
  selectedIdsRef,
  marqueeModeRef,
  spaceHeldRef,
  onChangeMarqueeModeRef,
  onSpaceHeldChangeRef,
  cancelActiveGesture,
}: UseViewportFocusAndShortcutsParams): void {
  // Clear active gestures and selection when switching canvases
  useEffect(() => {
    cancelActiveGesture();
    webkitGestureStateRef.current.active = false;
    webkitGestureStateRef.current.lastScale = 1;
    webkitGestureStateRef.current.lastTs = 0;
    wheelGestureLockRef.current = createWheelGestureLockState();
    setSelectedIds(new Set());
  }, [activeCanvasId, cancelActiveGesture, setSelectedIds, webkitGestureStateRef, wheelGestureLockRef]);

  const lastAppliedFocusSeqRef = useRef<number>(0);

  // Programmatic card selection (e.g. clicking a lineage parent jump link)
  useEffect(() => {
    if (!focusSelectRequest || focusSelectRequest.seq === lastAppliedFocusSeqRef.current) {
      return;
    }
    if (!visibleIdSet.has(focusSelectRequest.cardId)) {
      return;
    }
    lastAppliedFocusSeqRef.current = focusSelectRequest.seq;
    setSelectedIds(new Set([focusSelectRequest.cardId]));
  }, [focusSelectRequest, setSelectedIds, visibleIdSet]);

  // Prune selection if a card is removed or hidden from the active canvas
  useEffect(() => {
    setSelectedIds((prev) => {
      if (prev.size === 0) return prev;
      let changed = false;
      const next = new Set<string>();
      for (const id of prev) {
        if (visibleIdSet.has(id)) {
          next.add(id);
        } else {
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [setSelectedIds, visibleIdSet]);

  useEffect(() => {
    onSelectionCountChange?.(selectedIds.size);
  }, [selectedIds, onSelectionCountChange]);

  // Reset temporary Space-pan and wheel lock when window hides
  useEffect(() => {
    if (windowHidden) {
      wheelGestureLockRef.current = createWheelGestureLockState();
      if (spaceHeldRef.current) {
        spaceHeldRef.current = false;
        onSpaceHeldChangeRef.current(false);
      }
    }
  }, [onSpaceHeldChangeRef, spaceHeldRef, wheelGestureLockRef, windowHidden]);

  useEffect(() => {
    const releaseSpace = () => {
      if (spaceHeldRef.current) {
        spaceHeldRef.current = false;
        onSpaceHeldChangeRef.current(false);
      }
    };

    const onKeyDown = (e: KeyboardEvent) => {
      const activeEl = typeof document !== 'undefined' ? document.activeElement : null;
      if (shouldBlurCanvasAcpControlOnEscape(e, activeEl, hasOpenPopupOrModal())) {
        e.preventDefault();
        if (activeEl && typeof (activeEl as HTMLElement).blur === 'function') {
          (activeEl as HTMLElement).blur();
        }
        return;
      }

      if (
        isEditableEventTarget(e.target) ||
        isEditableEventTarget(activeEl) ||
        isBlockedUiOverlayTarget(e.target) ||
        isBlockedUiOverlayTarget(activeEl) ||
        Boolean(document.querySelector('.modal-backdrop'))
      ) {
        return;
      }

      const action = resolveCanvasShortcut(e, e.target);
      if (!action) return;

      if (action.type === 'space-pan') {
        e.preventDefault();
        if (!spaceHeldRef.current) {
          spaceHeldRef.current = true;
          onSpaceHeldChangeRef.current(true);
        }
        return;
      }

      if (action.type === 'exit-marquee-and-clear') {
        wheelGestureLockRef.current = createWheelGestureLockState();
        if (gestureRef.current) {
          cancelActiveGesture();
        }
        if (marqueeModeRef.current) {
          onChangeMarqueeModeRef.current(false);
        }
        if (selectedIdsRef.current.size > 0) {
          setSelectedIds(new Set());
        }
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space' || e.key === ' ') {
        if (spaceHeldRef.current) {
          e.preventDefault();
          spaceHeldRef.current = false;
          onSpaceHeldChangeRef.current(false);
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', releaseSpace);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', releaseSpace);
    };
  }, [
    cancelActiveGesture,
    gestureRef,
    marqueeModeRef,
    onChangeMarqueeModeRef,
    onSpaceHeldChangeRef,
    selectedIdsRef,
    setSelectedIds,
    spaceHeldRef,
    wheelGestureLockRef,
  ]);
}
