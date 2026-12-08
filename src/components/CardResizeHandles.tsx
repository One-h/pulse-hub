import React from 'react';
import type { ResizeCorner } from '../canvas-runtime/Viewport';

const RESIZE_CORNERS: readonly ResizeCorner[] = ['se', 'nw', 'ne', 'sw'];

export interface CardResizeHandlesProps {
  ariaLabel?: string;
  title: string;
  activeCorner: ResizeCorner | null;
  displayW: number;
  displayH: number;
  onResizeStart: (corner: ResizeCorner, e: React.PointerEvent<HTMLDivElement>) => void;
}

export const CardResizeHandles: React.FC<CardResizeHandlesProps> = React.memo(
  function CardResizeHandles({
    ariaLabel,
    title,
    activeCorner,
    displayW,
    displayH,
    onResizeStart,
  }) {
    return (
      <>
        {activeCorner !== null && (
          <div
            className={`widget-resize-pill widget-resize-pill-${activeCorner}`}
            data-resize-corner={activeCorner}
          >
            {displayW} × {displayH}
          </div>
        )}
        {RESIZE_CORNERS.map((corner) => (
          <div
            key={corner}
            role="separator"
            aria-label={ariaLabel}
            title={title}
            data-resize-corner={corner}
            className={`widget-resize-handle widget-resize-handle-${corner}${
              activeCorner === corner ? ' is-active-corner' : ''
            }`}
            onPointerDown={(e) => onResizeStart(corner, e)}
          />
        ))}
      </>
    );
  },
);
