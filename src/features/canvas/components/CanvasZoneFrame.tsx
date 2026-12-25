import React, { useCallback, useEffect, useRef, useState } from 'react';
import { exceedsDragThreshold } from '../engine/canvasInteraction';
import {
  CANVAS_ZONE_COLORS,
  computeZoneDiveInBox,
  ZONE_COLLAPSED_HEIGHT,
  ZONE_MIN_HEIGHT,
  ZONE_MIN_WIDTH,
  type ZoneCardGeometry,
} from '../engine/canvasZones';
import type { SemanticZoomLod } from '../engine/semanticZoom';
import {
  GRID_SIZE,
  snapToGrid,
  type ResizeCorner,
  type ViewportState,
} from '../engine/Viewport';
import {
  TASK_ZONE_ID_PREFIX,
  type CanvasZone,
  type CanvasZoneColor,
  type RenderedBox,
} from '@contracts';
import { useI18n } from '@shared/i18n';
import './canvas-zones.css';

export type ZoneResizeDirection = ResizeCorner | 'n' | 's' | 'e' | 'w';

const ZONE_RESIZE_DIRECTIONS: readonly ZoneResizeDirection[] = [
  'n',
  's',
  'e',
  'w',
  'nw',
  'ne',
  'sw',
  'se',
];

function isInteractiveZoneTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  return Boolean(
    target.closest('button, a, input, textarea, select, [role="button"], [role="menu"]'),
  );
}

function computeZoneResizedRect(
  orig: { x: number; y: number; w: number; h: number },
  dir: ZoneResizeDirection,
  dx: number,
  dy: number,
  snap: boolean,
): { x: number; y: number; w: number; h: number } {
  const right = orig.x + orig.w;
  const bottom = orig.y + orig.h;

  let nextX = orig.x;
  let nextY = orig.y;
  let nextW = orig.w;
  let nextH = orig.h;

  if (dir === 'e' || dir === 'ne' || dir === 'se') {
    const rawW = orig.w + dx;
    nextW = Math.max(ZONE_MIN_WIDTH, snap ? snapToGrid(rawW, GRID_SIZE) : Math.round(rawW));
  }
  if (dir === 'w' || dir === 'nw' || dir === 'sw') {
    const rawW = orig.w - dx;
    nextW = Math.max(ZONE_MIN_WIDTH, snap ? snapToGrid(rawW, GRID_SIZE) : Math.round(rawW));
    nextX = right - nextW;
  }
  if (dir === 's' || dir === 'se' || dir === 'sw') {
    const rawH = orig.h + dy;
    nextH = Math.max(ZONE_MIN_HEIGHT, snap ? snapToGrid(rawH, GRID_SIZE) : Math.round(rawH));
  }
  if (dir === 'n' || dir === 'ne' || dir === 'nw') {
    const rawH = orig.h - dy;
    nextH = Math.max(ZONE_MIN_HEIGHT, snap ? snapToGrid(rawH, GRID_SIZE) : Math.round(rawH));
    nextY = bottom - nextH;
  }

  return { x: nextX, y: nextY, w: nextW, h: nextH };
}

function restoreTransitionAfterCommit(elements: readonly (HTMLElement | null | undefined)[]): void {
  if (typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') {
    for (const el of elements) {
      if (el) el.style.transition = '';
    }
    return;
  }
  window.requestAnimationFrame(() => {
    window.requestAnimationFrame(() => {
      for (const el of elements) {
        if (el) el.style.transition = '';
      }
    });
  });
}

export interface CanvasZoneFrameProps {
  zone: CanvasZone;
  memberCards: readonly ZoneCardGeometry[];
  zoomLod: SemanticZoomLod;
  spaceHeld: boolean;
  isEdgeAdapted: boolean;
  liveViewportRef: React.RefObject<ViewportState>;
  cardFrameRefs: React.RefObject<Map<string, HTMLDivElement>>;
  onDragCommit: (
    zoneId: string,
    memberCards: readonly ZoneCardGeometry[],
    dx: number,
    dy: number,
  ) => void | Promise<void>;
  onResizeCommit: (
    zone: CanvasZone,
    rect: { x: number; y: number; w: number; h: number },
  ) => void | Promise<void>;
  onRenameZone: (zoneId: string, nextTitle: string) => void | Promise<void>;
  onSetZoneColor: (zoneId: string, color: CanvasZoneColor) => void | Promise<void>;
  onArrangeZone: (zoneId: string) => void | Promise<void>;
  onFeedZoneToAgent?: (
    zoneId: string,
    anchorRect: { left: number; top: number; right: number; bottom: number },
  ) => void | Promise<void>;
  onFeedZoneDragStart?: (zoneId: string, e: React.DragEvent<HTMLButtonElement>) => void;
  onToggleCollapse: (zoneId: string) => void | Promise<void>;
  onDeleteZone: (zoneId: string) => void | Promise<void>;
  onDiveInZone: (box: RenderedBox) => void;
}

export const CanvasZoneFrame: React.FC<CanvasZoneFrameProps> = React.memo(function CanvasZoneFrame({
  zone,
  memberCards,
  zoomLod,
  spaceHeld,
  isEdgeAdapted,
  liveViewportRef,
  cardFrameRefs,
  onDragCommit,
  onResizeCommit,
  onRenameZone,
  onSetZoneColor,
  onArrangeZone,
  onFeedZoneToAgent,
  onFeedZoneDragStart,
  onToggleCollapse,
  onDeleteZone,
  onDiveInZone,
}) {
  const { t } = useI18n();
  const zCopy = t.zones;
  const frameRef = useRef<HTMLDivElement | null>(null);
  const titleInputRef = useRef<HTMLInputElement | null>(null);
  const colorWrapRef = useRef<HTMLDivElement | null>(null);
  const detachWindowListenersRef = useRef<(() => void) | null>(null);

  const [isEditingTitle, setIsEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState(zone.title);
  const [colorPickerOpen, setColorPickerOpen] = useState(false);

  const zoneRef = useRef(zone);
  zoneRef.current = zone;
  const memberCardsRef = useRef(memberCards);
  memberCardsRef.current = memberCards;

  useEffect(() => {
    if (!isEditingTitle) {
      setTitleDraft(zone.title);
    }
  }, [isEditingTitle, zone.title]);

  useEffect(() => {
    if (isEditingTitle) {
      const input = titleInputRef.current;
      if (input) {
        input.focus();
        input.select();
      }
    }
  }, [isEditingTitle]);

  useEffect(() => {
    if (!colorPickerOpen) return;
    const handlePointerDown = (e: PointerEvent) => {
      if (colorWrapRef.current && e.target instanceof Node && !colorWrapRef.current.contains(e.target)) {
        setColorPickerOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setColorPickerOpen(false);
      }
    };
    window.addEventListener('pointerdown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('pointerdown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [colorPickerOpen]);

  useEffect(() => {
    return () => {
      detachWindowListenersRef.current?.();
      detachWindowListenersRef.current = null;
    };
  }, []);

  const commitTitleEdit = useCallback(() => {
    const trimmed = titleDraft.trim();
    setIsEditingTitle(false);
    if (trimmed && trimmed !== zoneRef.current.title) {
      void onRenameZone(zoneRef.current.id, trimmed);
    } else {
      setTitleDraft(zoneRef.current.title);
    }
  }, [onRenameZone, titleDraft]);

  const handleHeaderPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.button !== 0 || spaceHeld || isEdgeAdapted || isEditingTitle) {
        return;
      }
      if (isInteractiveZoneTarget(e.target)) {
        return;
      }
      e.stopPropagation();

      const frameEl = frameRef.current;
      if (!frameEl) return;

      detachWindowListenersRef.current?.();
      detachWindowListenersRef.current = null;

      const startX = e.clientX;
      const startY = e.clientY;
      const pointerId = e.pointerId;
      const captureEl = e.currentTarget;
      const snapshotZone = zoneRef.current;
      const snapshotMembers = memberCardsRef.current;
      const cardEls = snapshotMembers
        .map((c) => cardFrameRefs.current.get(c.id) ?? null)
        .filter((el): el is HTMLDivElement => el !== null);

      let activated = false;
      let rafId = 0;
      let latestDx = 0;
      let latestDy = 0;

      const flushTransform = () => {
        rafId = 0;
        if (!activated) return;
        const tx = `translate3d(${latestDx}px, ${latestDy}px, 0)`;
        frameEl.style.transform = tx;
        for (const cardEl of cardEls) {
          cardEl.style.transform = tx;
        }
      };

      const onMove = (ev: PointerEvent) => {
        if (ev.pointerId !== pointerId) return;
        const scale = liveViewportRef.current.scale > 0 ? liveViewportRef.current.scale : 1;
        const rawScreenDx = ev.clientX - startX;
        const rawScreenDy = ev.clientY - startY;

        if (!activated) {
          if (!exceedsDragThreshold(rawScreenDx, rawScreenDy)) {
            return;
          }
          activated = true;
          frameEl.classList.add('is-dragging');
          document.body.classList.add('ph-canvas-interacting');
          for (const cardEl of cardEls) {
            cardEl.classList.add('dragging');
          }
          if (typeof captureEl.setPointerCapture === 'function') {
            try {
              captureEl.setPointerCapture(pointerId);
            } catch {
              // Ignore in synthetic environments
            }
          }
        }

        latestDx = rawScreenDx / scale;
        latestDy = rawScreenDy / scale;
        if (rafId === 0) {
          rafId = window.requestAnimationFrame(flushTransform);
        }
      };

      const cleanup = (ev: PointerEvent, cancelled: boolean) => {
        if (ev.pointerId !== pointerId) return;
        detachWindowListenersRef.current?.();
        detachWindowListenersRef.current = null;
        if (rafId !== 0) {
          window.cancelAnimationFrame(rafId);
          rafId = 0;
        }
        document.body.classList.remove('ph-canvas-interacting');
        if (typeof captureEl.releasePointerCapture === 'function') {
          try {
            if (
              typeof captureEl.hasPointerCapture !== 'function' ||
              captureEl.hasPointerCapture(pointerId)
            ) {
              captureEl.releasePointerCapture(pointerId);
            }
          } catch {
            // Ignore
          }
        }

        if (!activated) return;

        const affectedEls: HTMLElement[] = [frameEl, ...cardEls];
        for (const el of affectedEls) {
          el.style.transition = 'none';
          el.style.transform = '';
          el.classList.remove('is-dragging', 'dragging');
        }
        restoreTransitionAfterCommit(affectedEls);

        if (!cancelled) {
          const scale = liveViewportRef.current.scale > 0 ? liveViewportRef.current.scale : 1;
          const finalDx = (ev.clientX - startX) / scale;
          const finalDy = (ev.clientY - startY) / scale;
          void onDragCommit(snapshotZone.id, snapshotMembers, finalDx, finalDy);
        }
      };

      const onUp = (ev: PointerEvent) => cleanup(ev, false);
      const onCancel = (ev: PointerEvent) => cleanup(ev, true);

      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onCancel);
      detachWindowListenersRef.current = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onCancel);
      };
    },
    [cardFrameRefs, isEdgeAdapted, isEditingTitle, liveViewportRef, onDragCommit, spaceHeld],
  );

  const handleResizePointerDown = useCallback(
    (dir: ZoneResizeDirection, e: React.PointerEvent<HTMLDivElement>) => {
      if (e.button !== 0 || spaceHeld || isEdgeAdapted || zoneRef.current.collapsed) {
        return;
      }
      e.stopPropagation();
      e.preventDefault();

      const frameEl = frameRef.current;
      if (!frameEl) return;

      detachWindowListenersRef.current?.();
      detachWindowListenersRef.current = null;

      const startX = e.clientX;
      const startY = e.clientY;
      const pointerId = e.pointerId;
      const captureEl = e.currentTarget;
      const snapshotZone = zoneRef.current;
      const origRect = {
        x: snapshotZone.x,
        y: snapshotZone.y,
        w: snapshotZone.w,
        h: snapshotZone.h,
      };

      let activated = false;
      let rafId = 0;
      let latestRect = origRect;

      const flushResize = () => {
        rafId = 0;
        if (!activated) return;
        frameEl.style.left = `${latestRect.x}px`;
        frameEl.style.top = `${latestRect.y}px`;
        frameEl.style.width = `${latestRect.w}px`;
        frameEl.style.height = `${latestRect.h}px`;
      };

      const onMove = (ev: PointerEvent) => {
        if (ev.pointerId !== pointerId) return;
        const scale = liveViewportRef.current.scale > 0 ? liveViewportRef.current.scale : 1;
        const rawScreenDx = ev.clientX - startX;
        const rawScreenDy = ev.clientY - startY;

        if (!activated) {
          if (!exceedsDragThreshold(rawScreenDx, rawScreenDy)) {
            return;
          }
          activated = true;
          frameEl.classList.add('is-resizing');
          frameEl.style.transition = 'none';
          document.body.classList.add('ph-canvas-interacting');
          if (typeof captureEl.setPointerCapture === 'function') {
            try {
              captureEl.setPointerCapture(pointerId);
            } catch {
              // Ignore
            }
          }
        }

        latestRect = computeZoneResizedRect(
          origRect,
          dir,
          rawScreenDx / scale,
          rawScreenDy / scale,
          false,
        );
        if (rafId === 0) {
          rafId = window.requestAnimationFrame(flushResize);
        }
      };

      const cleanup = (ev: PointerEvent, cancelled: boolean) => {
        if (ev.pointerId !== pointerId) return;
        detachWindowListenersRef.current?.();
        detachWindowListenersRef.current = null;
        if (rafId !== 0) {
          window.cancelAnimationFrame(rafId);
          rafId = 0;
        }
        document.body.classList.remove('ph-canvas-interacting');
        if (typeof captureEl.releasePointerCapture === 'function') {
          try {
            if (
              typeof captureEl.hasPointerCapture !== 'function' ||
              captureEl.hasPointerCapture(pointerId)
            ) {
              captureEl.releasePointerCapture(pointerId);
            }
          } catch {
            // Ignore
          }
        }

        if (!activated) return;
        frameEl.classList.remove('is-resizing');

        if (cancelled) {
          frameEl.style.left = `${origRect.x}px`;
          frameEl.style.top = `${origRect.y}px`;
          frameEl.style.width = `${origRect.w}px`;
          frameEl.style.height = `${origRect.h}px`;
          restoreTransitionAfterCommit([frameEl]);
          return;
        }

        const scale = liveViewportRef.current.scale > 0 ? liveViewportRef.current.scale : 1;
        const finalRect = computeZoneResizedRect(
          origRect,
          dir,
          (ev.clientX - startX) / scale,
          (ev.clientY - startY) / scale,
          true,
        );
        frameEl.style.left = `${finalRect.x}px`;
        frameEl.style.top = `${finalRect.y}px`;
        frameEl.style.width = `${finalRect.w}px`;
        frameEl.style.height = `${finalRect.h}px`;
        restoreTransitionAfterCommit([frameEl]);

        if (
          finalRect.x !== origRect.x ||
          finalRect.y !== origRect.y ||
          finalRect.w !== origRect.w ||
          finalRect.h !== origRect.h
        ) {
          void onResizeCommit(snapshotZone, finalRect);
        }
      };

      const onUp = (ev: PointerEvent) => cleanup(ev, false);
      const onCancel = (ev: PointerEvent) => cleanup(ev, true);

      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onCancel);
      detachWindowListenersRef.current = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onCancel);
      };
    },
    [isEdgeAdapted, liveViewportRef, onResizeCommit, spaceHeld],
  );

  const handleHeaderDoubleClick = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      if (isEditingTitle || isInteractiveZoneTarget(e.target)) {
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      onDiveInZone(computeZoneDiveInBox(zoneRef.current));
    },
    [isEditingTitle, onDiveInZone],
  );

  const displayWidth = zone.collapsed ? Math.min(zone.w, 360) : zone.w;
  const displayHeight = zone.collapsed ? ZONE_COLLAPSED_HEIGHT : zone.h;
  const isTaskZone = zone.id.startsWith(TASK_ZONE_ID_PREFIX);

  return (
    <div
      ref={frameRef}
      className={[
        'canvas-zone-frame',
        zone.collapsed ? 'is-collapsed' : '',
        isTaskZone ? 'is-task-zone' : '',
      ]
        .filter(Boolean)
        .join(' ')}
      data-testid="canvas-zone-frame"
      data-zone-id={zone.id}
      data-task-zone={isTaskZone ? 'true' : undefined}
      data-zone-color={zone.color}
      data-collapsed={zone.collapsed ? 'true' : 'false'}
      data-zoom-lod={zoomLod}
      data-member-count={memberCards.length}
      style={{
        left: zone.x,
        top: zone.y,
        width: displayWidth,
        height: displayHeight,
        zIndex: zone.zIndex,
      }}
    >
      <div className="canvas-zone-body" aria-hidden="true" />

      <div
        className="canvas-zone-header"
        data-testid="canvas-zone-header"
        title={zoomLod === 'detail' ? zCopy.headerDoubleClickTitle : zCopy.overviewDoubleClickTitle}
        onPointerDown={handleHeaderPointerDown}
        onDoubleClick={handleHeaderDoubleClick}
      >
        <div className="canvas-zone-header-left">
          <div
            ref={colorWrapRef}
            className="canvas-zone-color-wrap"
            onPointerDown={(e) => e.stopPropagation()}
            onDoubleClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              className="canvas-zone-color-dot-btn"
              data-testid="zone-color-btn"
              title={zCopy.colorBtnTitle}
              aria-label={zCopy.colorBtnAria(zCopy.colors[zone.color ?? 'blue'])}
              aria-expanded={colorPickerOpen}
              onClick={() => setColorPickerOpen((prev) => !prev)}
            >
              <span className="canvas-zone-color-dot" aria-hidden="true" />
            </button>

            {colorPickerOpen && (
              <div
                className="canvas-zone-color-picker"
                data-testid="zone-color-picker"
                role="menu"
                aria-label={zCopy.colorPickerAria}
              >
                {CANVAS_ZONE_COLORS.map((c) => (
                  <button
                    key={c}
                    type="button"
                    role="menuitemradio"
                    aria-checked={zone.color === c}
                    aria-label={zCopy.colors[c]}
                    title={zCopy.colors[c]}
                    data-testid={`zone-color-option-${c}`}
                    data-zone-color={c}
                    className={`canvas-zone-color-swatch ${zone.color === c ? 'is-active' : ''}`}
                    onClick={() => {
                      setColorPickerOpen(false);
                      void onSetZoneColor(zone.id, c);
                    }}
                  />
                ))}
              </div>
            )}
          </div>

          {isEditingTitle ? (
            <input
              ref={titleInputRef}
              type="text"
              className="canvas-zone-title-input"
              data-testid="zone-title-input"
              aria-label={zCopy.renameAria}
              value={titleDraft}
              onChange={(e) => setTitleDraft(e.target.value)}
              onPointerDown={(e) => e.stopPropagation()}
              onDoubleClick={(e) => e.stopPropagation()}
              onBlur={commitTitleEdit}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  commitTitleEdit();
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  setTitleDraft(zone.title);
                  setIsEditingTitle(false);
                }
              }}
            />
          ) : (
            <span
              className="canvas-zone-title"
              data-testid="zone-title"
              title={zoomLod === 'detail' ? zCopy.renameTitle : zone.title}
              onDoubleClick={(e) => {
                if (zoomLod !== 'detail') return;
                e.preventDefault();
                e.stopPropagation();
                setIsEditingTitle(true);
              }}
            >
              {zone.title}
            </span>
          )}

          <span className="canvas-zone-count-badge" data-testid="zone-card-count-badge">
            {zCopy.cardCountBadge(memberCards.length)}
          </span>
        </div>

        <div
          className="canvas-zone-header-actions"
          onPointerDown={(e) => e.stopPropagation()}
          onDoubleClick={(e) => e.stopPropagation()}
        >
          {onFeedZoneToAgent && (
            <button
              type="button"
              className="canvas-zone-action-btn canvas-zone-action-btn--agent"
              data-testid="zone-feed-agent-btn"
              data-zone-detail-only="true"
              disabled={memberCards.length === 0}
              draggable={Boolean(onFeedZoneDragStart) && memberCards.length > 0}
              title={
                memberCards.length === 0 ? zCopy.feedAgentEmptyTitle : zCopy.feedAgentBtnTitle
              }
              aria-label={zCopy.feedAgentBtnAria(zone.title)}
              onDragStart={
                onFeedZoneDragStart
                  ? (e) => {
                      e.stopPropagation();
                      onFeedZoneDragStart(zone.id, e);
                    }
                  : undefined
              }
              onClick={(e) => {
                const rect = e.currentTarget.getBoundingClientRect();
                void onFeedZoneToAgent(zone.id, {
                  left: rect.left,
                  top: rect.top,
                  right: rect.right,
                  bottom: rect.bottom,
                });
              }}
            >
              {zCopy.feedAgentBtnLabel}
            </button>
          )}
          <button
            type="button"
            className="canvas-zone-action-btn"
            data-testid="zone-arrange-btn"
            data-zone-detail-only="true"
            disabled={zone.collapsed || memberCards.length === 0}
            title={memberCards.length === 0 ? zCopy.arrangeEmptyTitle : zCopy.arrangeBtnTitle}
            onClick={() => void onArrangeZone(zone.id)}
          >
            {zCopy.arrangeBtnLabel}
          </button>
          <button
            type="button"
            className="canvas-zone-action-btn"
            data-testid="zone-collapse-btn"
            aria-expanded={!zone.collapsed}
            title={zone.collapsed ? zCopy.expandBtnTitle : zCopy.collapseBtnTitle}
            aria-label={zone.collapsed ? zCopy.expandBtnTitle : zCopy.collapseBtnTitle}
            onClick={() => void onToggleCollapse(zone.id)}
          >
            {zone.collapsed ? '▸' : '▾'}
          </button>
          <button
            type="button"
            className="canvas-zone-action-btn canvas-zone-action-btn--danger"
            data-testid="zone-delete-btn"
            data-zone-detail-only="true"
            title={zCopy.deleteBtnTitle}
            aria-label={zCopy.deleteBtnAria(zone.title)}
            onClick={() => void onDeleteZone(zone.id)}
          >
            ×
          </button>
        </div>
      </div>

      {!zone.collapsed &&
        zoomLod === 'detail' &&
        ZONE_RESIZE_DIRECTIONS.map((dir) => (
          <div
            key={dir}
            className={`canvas-zone-resize-handle canvas-zone-resize-${dir}`}
            data-testid={`zone-resize-${dir}`}
            aria-label={zCopy.resizeHandleAria(dir)}
            onPointerDown={(e) => handleResizePointerDown(dir, e)}
          />
        ))}
    </div>
  );
});
