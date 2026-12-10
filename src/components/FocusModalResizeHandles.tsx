import React from 'react';
import {
  FOCUS_MODAL_RESIZE_DIRECTIONS,
  type FocusModalResizeDirection,
} from '../hooks/useResizableFocusModal';
import { useI18n } from '../i18n';
import '../styles/focus-modal-resize.css';

export interface FocusModalResizeHandlesProps {
  disabled?: boolean;
  activeDirection: FocusModalResizeDirection | null;
  ariaLabel?: string;
  title?: string;
  onResizeStart: (
    direction: FocusModalResizeDirection,
    e: React.PointerEvent<HTMLDivElement>,
  ) => void;
}

/**
 * Invisible, edge-hugging 8-direction resize handles for centered Focus Modals
 * (`AcpFocusModal` and `ArtifactFocusModal`). Hidden while maximized.
 */
export const FocusModalResizeHandles: React.FC<FocusModalResizeHandlesProps> = React.memo(
  function FocusModalResizeHandles({
    disabled = false,
    activeDirection,
    ariaLabel,
    title,
    onResizeStart,
  }) {
    const { t } = useI18n();
    if (disabled) return null;

    const resolvedAria = ariaLabel ?? t.focusModal.resizeHandleAria;
    const resolvedTitle = title ?? t.focusModal.resizeHandleTitle;

    return (
      <>
        {FOCUS_MODAL_RESIZE_DIRECTIONS.map((direction) => (
          <div
            key={direction}
            role="separator"
            aria-label={resolvedAria}
            title={resolvedTitle}
            data-testid={`focus-modal-resize-handle-${direction}`}
            data-resize-direction={direction}
            className={`focus-modal-resize-handle focus-modal-resize-handle-${direction}${
              activeDirection === direction ? ' is-active' : ''
            }`}
            onPointerDown={(e) => onResizeStart(direction, e)}
          />
        ))}
      </>
    );
  },
);
