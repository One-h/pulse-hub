import type React from 'react';
import type { PointerGesture } from './types';

export function unlockInteractionUi(gesture: PointerGesture | null): void {
  document.body.classList.remove(
    'ph-canvas-interacting',
    'ph-card-resizing-nwse',
    'ph-card-resizing-nesw',
  );
  if (
    gesture?.activated &&
    gesture.captureEl &&
    typeof gesture.captureEl.releasePointerCapture === 'function'
  ) {
    try {
      if (
        typeof gesture.captureEl.hasPointerCapture !== 'function' ||
        gesture.captureEl.hasPointerCapture(gesture.pointerId)
      ) {
        gesture.captureEl.releasePointerCapture(gesture.pointerId);
      }
    } catch {
      // Ignore if pointer already released natively or element detached
    }
  }
}

export function activatePointerGesture(
  gesture: PointerGesture,
  callbacks: {
    setIsPanning: React.Dispatch<React.SetStateAction<boolean>>;
    setIsMarquee: React.Dispatch<React.SetStateAction<boolean>>;
    setSelectedIds: React.Dispatch<React.SetStateAction<Set<string>>>;
  },
): void {
  gesture.activated = true;
  document.body.classList.add('ph-canvas-interacting');
  window.getSelection()?.removeAllRanges();

  if (gesture.captureEl && typeof gesture.captureEl.setPointerCapture === 'function') {
    try {
      gesture.captureEl.setPointerCapture(gesture.pointerId);
    } catch {
      // Ignore in synthetic environments without active pointer state
    }
  }

  if (gesture.kind === 'pan') {
    callbacks.setIsPanning(true);
  } else if (gesture.kind === 'marquee') {
    callbacks.setIsMarquee(true);
  } else if (gesture.kind === 'resize') {
    const cursorClass =
      gesture.corner === 'nw' || gesture.corner === 'se'
        ? 'ph-card-resizing-nwse'
        : 'ph-card-resizing-nesw';
    document.body.classList.add(cursorClass);
  } else if (gesture.kind === 'drag') {
    if (gesture.shiftKey && !gesture.wasSelectedAtDown) {
      callbacks.setSelectedIds((prev) => new Set([...prev, gesture.anchorId]));
    } else if (!gesture.shiftKey && !gesture.wasSelectedAtDown) {
      callbacks.setSelectedIds(new Set([gesture.anchorId]));
    }
  }
}
