import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

export type FocusModalSizeMode = 'acp-single' | 'acp-split' | 'artifact';

export type FocusModalResizeDirection = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';

export interface FocusModalSize {
  width: number;
  height: number;
}

export interface FocusModalViewportSize {
  width: number;
  height: number;
}

export interface FocusModalMinSize {
  minWidth: number;
  minHeight: number;
}

export const FOCUS_MODAL_VIEWPORT_MARGIN_PX = 24;

export const FOCUS_MODAL_RESIZE_DIRECTIONS: readonly FocusModalResizeDirection[] = [
  'n',
  's',
  'e',
  'w',
  'ne',
  'nw',
  'se',
  'sw',
];

export const FOCUS_MODAL_SIZE_STORAGE_KEYS: Record<FocusModalSizeMode, string> = {
  'acp-single': 'pulse-hub:focus-modal:size:acp-single',
  'acp-split': 'pulse-hub:focus-modal:size:acp-split',
  artifact: 'pulse-hub:focus-modal:size:artifact',
};

export const FOCUS_MODAL_MIN_CONSTRAINTS: Record<FocusModalSizeMode, FocusModalMinSize> = {
  'acp-single': { minWidth: 560, minHeight: 420 },
  'acp-split': { minWidth: 880, minHeight: 420 },
  artifact: { minWidth: 560, minHeight: 420 },
};

const FALLBACK_VIEWPORT: FocusModalViewportSize = { width: 1440, height: 900 };

const HEADER_INTERACTIVE_EXCLUDE_SELECTOR = [
  'button',
  'a',
  'input',
  'textarea',
  'select',
  '[role="button"]',
  '[contenteditable="true"]',
  '.acp-title-wrap',
  '.acp-title-edit-wrap',
  '.artifact-focus-title',
  'code',
].join(', ');

export function readFocusModalViewportSize(): FocusModalViewportSize {
  if (typeof window === 'undefined') return FALLBACK_VIEWPORT;
  const width = window.innerWidth || document.documentElement?.clientWidth || FALLBACK_VIEWPORT.width;
  const height =
    window.innerHeight || document.documentElement?.clientHeight || FALLBACK_VIEWPORT.height;
  return {
    width: Number.isFinite(width) && width > 0 ? width : FALLBACK_VIEWPORT.width,
    height: Number.isFinite(height) && height > 0 ? height : FALLBACK_VIEWPORT.height,
  };
}

export function getFocusModalMaxSize(viewport: FocusModalViewportSize): {
  maxWidth: number;
  maxHeight: number;
} {
  const safeViewportW =
    Number.isFinite(viewport.width) && viewport.width > 0 ? viewport.width : FALLBACK_VIEWPORT.width;
  const safeViewportH =
    Number.isFinite(viewport.height) && viewport.height > 0
      ? viewport.height
      : FALLBACK_VIEWPORT.height;
  return {
    maxWidth: Math.max(1, Math.floor(safeViewportW - FOCUS_MODAL_VIEWPORT_MARGIN_PX)),
    maxHeight: Math.max(1, Math.floor(safeViewportH - FOCUS_MODAL_VIEWPORT_MARGIN_PX)),
  };
}

/**
 * Clamp a modal size against the mode's minimum width/height and the viewport's
 * safe maximum (`viewport - 24px`). When the viewport is narrower than the mode's
 * nominal minimum, the viewport maximum takes precedence so the modal never overflows.
 */
export function clampFocusModalSize(
  size: FocusModalSize,
  mode: FocusModalSizeMode,
  viewport: FocusModalViewportSize,
): FocusModalSize {
  const constraints = FOCUS_MODAL_MIN_CONSTRAINTS[mode];
  const { maxWidth, maxHeight } = getFocusModalMaxSize(viewport);
  const effectiveMinWidth = Math.min(constraints.minWidth, maxWidth);
  const effectiveMinHeight = Math.min(constraints.minHeight, maxHeight);
  const safeW = Number.isFinite(size.width) ? size.width : effectiveMinWidth;
  const safeH = Number.isFinite(size.height) ? size.height : effectiveMinHeight;
  return {
    width: Math.round(Math.min(maxWidth, Math.max(effectiveMinWidth, safeW))),
    height: Math.round(Math.min(maxHeight, Math.max(effectiveMinHeight, safeH))),
  };
}

/**
 * Compute the resized size for a centered focus modal using symmetric `2 * delta`
 * scaling so the dragged edge or corner tracks the pointer 1:1.
 */
export function computeResizedFocusModalSize(params: {
  direction: FocusModalResizeDirection;
  startSize: FocusModalSize;
  deltaX: number;
  deltaY: number;
  mode: FocusModalSizeMode;
  viewport: FocusModalViewportSize;
}): FocusModalSize {
  const { direction, startSize, deltaX, deltaY, mode, viewport } = params;
  const dx = Number.isFinite(deltaX) ? deltaX : 0;
  const dy = Number.isFinite(deltaY) ? deltaY : 0;

  let rawWidth = startSize.width;
  let rawHeight = startSize.height;

  if (direction.includes('e')) {
    rawWidth += dx * 2;
  } else if (direction.includes('w')) {
    rawWidth -= dx * 2;
  }

  if (direction.includes('s')) {
    rawHeight += dy * 2;
  } else if (direction.includes('n')) {
    rawHeight -= dy * 2;
  }

  return clampFocusModalSize({ width: rawWidth, height: rawHeight }, mode, viewport);
}

export function parseFocusModalSize(raw: string | null | undefined): FocusModalSize | null {
  if (!raw || typeof raw !== 'string') return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const record = parsed as Record<string, unknown>;
    const width = record.width;
    const height = record.height;
    if (
      typeof width !== 'number' ||
      !Number.isFinite(width) ||
      width <= 0 ||
      typeof height !== 'number' ||
      !Number.isFinite(height) ||
      height <= 0
    ) {
      return null;
    }
    return {
      width: Math.round(width),
      height: Math.round(height),
    };
  } catch {
    return null;
  }
}

export function loadFocusModalSizePreference(
  mode: FocusModalSizeMode,
  viewport?: FocusModalViewportSize,
): FocusModalSize | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(FOCUS_MODAL_SIZE_STORAGE_KEYS[mode]);
    const parsed = parseFocusModalSize(raw);
    if (!parsed) return null;
    if (viewport) {
      return clampFocusModalSize(parsed, mode, viewport);
    }
    const constraints = FOCUS_MODAL_MIN_CONSTRAINTS[mode];
    return {
      width: Math.max(constraints.minWidth, parsed.width),
      height: Math.max(constraints.minHeight, parsed.height),
    };
  } catch {
    return null;
  }
}

export function saveFocusModalSizePreference(mode: FocusModalSizeMode, size: FocusModalSize): void {
  if (typeof window === 'undefined') return;
  if (
    !Number.isFinite(size.width) ||
    !Number.isFinite(size.height) ||
    size.width <= 0 ||
    size.height <= 0
  ) {
    return;
  }
  try {
    const payload: FocusModalSize = {
      width: Math.round(size.width),
      height: Math.round(size.height),
    };
    window.localStorage.setItem(FOCUS_MODAL_SIZE_STORAGE_KEYS[mode], JSON.stringify(payload));
  } catch {
    // Ignore storage quota or private mode errors
  }
}

function loadAllSavedFocusModalSizes(): Record<FocusModalSizeMode, FocusModalSize | null> {
  return {
    'acp-single': loadFocusModalSizePreference('acp-single'),
    'acp-split': loadFocusModalSizePreference('acp-split'),
    artifact: loadFocusModalSizePreference('artifact'),
  };
}

/**
 * Determine whether a header double-click landed on a non-interactive blank area
 * (ignoring buttons, links, inputs, inline title editing controls, and dev badges).
 */
export function isFocusModalHeaderBlankTarget(target: EventTarget | null): boolean {
  if (!target || typeof (target as { closest?: unknown }).closest !== 'function') {
    return false;
  }
  return !(target as Element).closest(HEADER_INTERACTIVE_EXCLUDE_SELECTOR);
}

export interface UseResizableFocusModalOptions {
  mode: FocusModalSizeMode;
  isOpen: boolean;
}

export interface UseResizableFocusModalResult {
  modalRef: React.RefObject<HTMLDivElement | null>;
  isMaximized: boolean;
  isResizing: boolean;
  hasCustomSize: boolean;
  activeDirection: FocusModalResizeDirection | null;
  modalSizeStyle: React.CSSProperties | undefined;
  modalClassName: string;
  toggleMaximize: () => void;
  setMaximized: (next: boolean) => void;
  handleResizeStart: (
    direction: FocusModalResizeDirection,
    e: React.PointerEvent<HTMLDivElement>,
  ) => void;
  handleHeaderDoubleClick: (e: React.MouseEvent<HTMLElement>) => void;
}

export function useResizableFocusModal({
  mode,
  isOpen,
}: UseResizableFocusModalOptions): UseResizableFocusModalResult {
  const modalRef = useRef<HTMLDivElement | null>(null);
  const [viewport, setViewport] = useState<FocusModalViewportSize>(readFocusModalViewportSize);
  const [savedSizes, setSavedSizes] = useState<Record<FocusModalSizeMode, FocusModalSize | null>>(
    loadAllSavedFocusModalSizes,
  );
  const [isMaximized, setIsMaximized] = useState(false);
  const [dragState, setDragState] = useState<{
    direction: FocusModalResizeDirection;
    size: FocusModalSize;
  } | null>(null);

  const modeRef = useRef(mode);
  modeRef.current = mode;
  const viewportRef = useRef(viewport);
  viewportRef.current = viewport;
  const isMaximizedRef = useRef(isMaximized);
  isMaximizedRef.current = isMaximized;
  const cleanupDragRef = useRef<(() => void) | null>(null);
  const wasOpenRef = useRef(false);

  // Sync saved preferences & reset transient maximize/drag state on open/close transitions
  useEffect(() => {
    if (isOpen && !wasOpenRef.current) {
      setViewport(readFocusModalViewportSize());
      setSavedSizes(loadAllSavedFocusModalSizes());
      setIsMaximized(false);
      setDragState(null);
    } else if (!isOpen && wasOpenRef.current) {
      cleanupDragRef.current?.();
      cleanupDragRef.current = null;
      setIsMaximized(false);
      setDragState(null);
    }
    wasOpenRef.current = isOpen;
  }, [isOpen]);

  // Track viewport size while modal is open so custom sizes automatically clamp on shrink
  useEffect(() => {
    if (!isOpen || typeof window === 'undefined') return;
    const handleWindowResize = () => {
      const next = readFocusModalViewportSize();
      setViewport((prev) =>
        prev.width === next.width && prev.height === next.height ? prev : next,
      );
    };
    handleWindowResize();
    window.addEventListener('resize', handleWindowResize);
    return () => window.removeEventListener('resize', handleWindowResize);
  }, [isOpen]);

  // Cleanup active drag listeners on unmount
  useEffect(() => {
    return () => {
      cleanupDragRef.current?.();
      cleanupDragRef.current = null;
    };
  }, []);

  const toggleMaximize = useCallback(() => {
    setIsMaximized((prev) => !prev);
  }, []);

  const handleHeaderDoubleClick = useCallback((e: React.MouseEvent<HTMLElement>) => {
    if (!isFocusModalHeaderBlankTarget(e.target)) return;
    setIsMaximized((prev) => !prev);
  }, []);

  const handleResizeStart = useCallback(
    (direction: FocusModalResizeDirection, e: React.PointerEvent<HTMLDivElement>) => {
      if (e.button !== 0 || isMaximizedRef.current) return;
      const modalEl = modalRef.current;
      if (!modalEl) return;

      e.preventDefault();
      e.stopPropagation();

      cleanupDragRef.current?.();

      const rect = modalEl.getBoundingClientRect();
      const startSize: FocusModalSize = {
        width: rect.width,
        height: rect.height,
      };
      const startClientX = e.clientX;
      const startClientY = e.clientY;
      const activeMode = modeRef.current;
      const targetEl = e.currentTarget;
      const pointerId = e.pointerId;

      if (typeof targetEl.setPointerCapture === 'function') {
        try {
          targetEl.setPointerCapture(pointerId);
        } catch {
          // Synthetic pointer events in tests may not have an active pointerId
        }
      }

      let latestSize = clampFocusModalSize(startSize, activeMode, viewportRef.current);
      let hasMoved = false;
      setDragState({ direction, size: latestSize });

      const handlePointerMove = (moveEvent: PointerEvent) => {
        const deltaX = moveEvent.clientX - startClientX;
        const deltaY = moveEvent.clientY - startClientY;
        if (Math.abs(deltaX) >= 1 || Math.abs(deltaY) >= 1) {
          hasMoved = true;
        }
        const nextSize = computeResizedFocusModalSize({
          direction,
          startSize,
          deltaX,
          deltaY,
          mode: activeMode,
          viewport: viewportRef.current,
        });
        latestSize = nextSize;
        setDragState({ direction, size: nextSize });
      };

      const cleanupListeners = () => {
        window.removeEventListener('pointermove', handlePointerMove);
        window.removeEventListener('pointerup', finishDrag);
        window.removeEventListener('pointercancel', finishDrag);
        if (typeof targetEl.releasePointerCapture === 'function') {
          try {
            if (targetEl.hasPointerCapture?.(pointerId)) {
              targetEl.releasePointerCapture(pointerId);
            }
          } catch {
            // Ignore release errors
          }
        }
        cleanupDragRef.current = null;
      };

      const finishDrag = () => {
        cleanupListeners();
        setDragState(null);
        if (hasMoved) {
          saveFocusModalSizePreference(activeMode, latestSize);
          setSavedSizes((prev) => ({
            ...prev,
            [activeMode]: latestSize,
          }));
        }
      };

      cleanupDragRef.current = cleanupListeners;
      window.addEventListener('pointermove', handlePointerMove);
      window.addEventListener('pointerup', finishDrag);
      window.addEventListener('pointercancel', finishDrag);
    },
    [],
  );

  const savedSizeForMode = savedSizes[mode];
  const effectiveCustomSize = useMemo(() => {
    if (!savedSizeForMode) return null;
    return clampFocusModalSize(savedSizeForMode, mode, viewport);
  }, [mode, savedSizeForMode, viewport]);

  const isResizing = dragState !== null;
  const hasCustomSize = savedSizeForMode !== null;

  const modalSizeStyle = useMemo<React.CSSProperties | undefined>(() => {
    if (isMaximized) return undefined;
    if (dragState) {
      return {
        width: `${dragState.size.width}px`,
        height: `${dragState.size.height}px`,
      };
    }
    if (effectiveCustomSize) {
      return {
        width: `${effectiveCustomSize.width}px`,
        height: `${effectiveCustomSize.height}px`,
      };
    }
    return undefined;
  }, [dragState, effectiveCustomSize, isMaximized]);

  const modalClassName = useMemo(() => {
    return [
      'focus-modal-resizable',
      isMaximized ? 'is-maximized' : '',
      isResizing ? 'is-resizing-modal' : '',
      hasCustomSize && !isMaximized ? 'has-custom-size' : '',
    ]
      .filter(Boolean)
      .join(' ');
  }, [hasCustomSize, isMaximized, isResizing]);

  return {
    modalRef,
    isMaximized,
    isResizing,
    hasCustomSize,
    activeDirection: dragState?.direction ?? null,
    modalSizeStyle,
    modalClassName,
    toggleMaximize,
    setMaximized: setIsMaximized,
    handleResizeStart,
    handleHeaderDoubleClick,
  };
}
