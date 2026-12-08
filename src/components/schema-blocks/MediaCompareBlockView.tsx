import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { WidgetPermissions } from '../../generated/protocol';
import { useI18n } from '../../i18n';
import {
  normalizeMediaCompareBlock,
  type MediaCompareBlock,
  type NormalizedMediaCompareEndpoint,
  type NormalizedMediaCompareGalleryItem,
} from '../schemaBlocks';
import '../../styles/schema-rich-blocks-viz.css';

interface ValidGalleryEntry {
  src: string;
  caption?: string;
  tag?: string;
}

const MediaLightbox: React.FC<{
  items: ValidGalleryEntry[];
  activeIndex: number | null;
  blockLabel?: string;
  onSelectIndex: (index: number) => void;
  onClose: () => void;
}> = ({ items, activeIndex, blockLabel, onSelectIndex, onClose }) => {
  const { t } = useI18n();
  const isOpen = activeIndex !== null && activeIndex >= 0 && activeIndex < items.length;
  const activeItem = isOpen ? items[activeIndex] : null;
  const canNavigate = items.length > 1;

  const handlePrev = useCallback(() => {
    if (!canNavigate || activeIndex === null) return;
    onSelectIndex((activeIndex - 1 + items.length) % items.length);
  }, [activeIndex, canNavigate, items.length, onSelectIndex]);

  const handleNext = useCallback(() => {
    if (!canNavigate || activeIndex === null) return;
    onSelectIndex((activeIndex + 1) % items.length);
  }, [activeIndex, canNavigate, items.length, onSelectIndex]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation?.();
        onClose();
        return;
      }
      if (canNavigate && e.key === 'ArrowLeft') {
        e.preventDefault();
        e.stopPropagation();
        handlePrev();
        return;
      }
      if (canNavigate && e.key === 'ArrowRight') {
        e.preventDefault();
        e.stopPropagation();
        handleNext();
      }
    };
    window.addEventListener('keydown', handleKeyDown, { capture: true });
    return () => window.removeEventListener('keydown', handleKeyDown, { capture: true });
  }, [canNavigate, handleNext, handlePrev, isOpen, onClose]);

  if (!activeItem || activeIndex === null || typeof document === 'undefined') {
    return null;
  }

  const dialogLabel = activeItem.caption ?? blockLabel ?? t.cards.previewLabel;

  return createPortal(
    <div
      className="schema-media-lightbox-backdrop"
      data-testid="schema-media-lightbox"
      data-schema-media-lightbox="open"
      role="dialog"
      aria-modal="true"
      aria-label={dialogLabel}
      onPointerDown={(e) => e.stopPropagation()}
      onMouseDown={(e) => {
        e.stopPropagation();
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <div className="schema-media-lightbox-card">
        <div className="schema-media-lightbox-header">
          <div className="schema-media-lightbox-title-group">
            {activeItem.tag && <span className="schema-media-lightbox-tag">{activeItem.tag}</span>}
            <span className="schema-media-lightbox-caption" title={dialogLabel}>
              {dialogLabel}
            </span>
            <span className="schema-media-lightbox-counter" data-testid="schema-media-lightbox-counter">
              {activeIndex + 1} / {items.length}
            </span>
          </div>
          <button
            type="button"
            className="schema-media-lightbox-btn"
            data-testid="schema-media-lightbox-close"
            aria-label={t.cards.mediaCompareLightboxCloseAria}
            onClick={onClose}
          >
            {t.cards.mediaCompareLightboxClose}
          </button>
        </div>

        <div className="schema-media-lightbox-stage">
          {canNavigate && (
            <button
              type="button"
              className="schema-media-lightbox-nav is-prev"
              data-testid="schema-media-lightbox-prev"
              aria-label={t.cards.mediaCompareLightboxPrev}
              onClick={handlePrev}
            >
              ‹
            </button>
          )}
          <img
            className="schema-media-lightbox-img"
            src={activeItem.src}
            alt={dialogLabel}
            draggable={false}
          />
          {canNavigate && (
            <button
              type="button"
              className="schema-media-lightbox-nav is-next"
              data-testid="schema-media-lightbox-next"
              aria-label={t.cards.mediaCompareLightboxNext}
              onClick={handleNext}
            >
              ›
            </button>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
};

const MediaCompareSlider: React.FC<{
  label?: string;
  before: NormalizedMediaCompareEndpoint;
  after: NormalizedMediaCompareEndpoint;
  initialPosition: number;
}> = ({ label, before, after, initialPosition }) => {
  const { t } = useI18n();
  const [position, setPosition] = useState<number>(initialPosition);
  const [dragging, setDragging] = useState(false);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const draggingRef = useRef(false);

  useEffect(() => {
    setPosition(initialPosition);
  }, [initialPosition]);

  const updatePositionFromClientX = useCallback((clientX: number) => {
    const el = stageRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return;
    const next = ((clientX - rect.left) / rect.width) * 100;
    const clamped = Math.min(100, Math.max(0, next));
    setPosition(clamped);
  }, []);

  useEffect(() => {
    if (!dragging) return;

    const handlePointerMove = (e: PointerEvent) => {
      if (!draggingRef.current) return;
      updatePositionFromClientX(e.clientX);
    };
    const handleMouseMove = (e: MouseEvent) => {
      if (!draggingRef.current) return;
      updatePositionFromClientX(e.clientX);
    };
    const handleTouchMove = (e: TouchEvent) => {
      if (!draggingRef.current) return;
      const touch = e.touches[0];
      if (touch) {
        updatePositionFromClientX(touch.clientX);
      }
    };
    const stopDrag = () => {
      draggingRef.current = false;
      setDragging(false);
    };

    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', stopDrag);
    window.addEventListener('pointercancel', stopDrag);
    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', stopDrag);
    window.addEventListener('touchmove', handleTouchMove, { passive: true });
    window.addEventListener('touchend', stopDrag);
    window.addEventListener('touchcancel', stopDrag);

    return () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', stopDrag);
      window.removeEventListener('pointercancel', stopDrag);
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', stopDrag);
      window.removeEventListener('touchmove', handleTouchMove);
      window.removeEventListener('touchend', stopDrag);
      window.removeEventListener('touchcancel', stopDrag);
    };
  }, [dragging, updatePositionFromClientX]);

  if (!before.validation.ok || !after.validation.ok) {
    const reasons = [
      !before.validation.ok ? before.validation.reason : null,
      !after.validation.ok ? after.validation.reason : null,
    ].filter(Boolean);

    return (
      <div className="schema-image-blocked" role="status" data-testid="schema-media-blocked">
        <span className="schema-image-blocked-badge">{t.cards.blockedImageBadge}</span>
        <span className="schema-image-blocked-reason">{reasons.join('; ')}</span>
      </div>
    );
  }

  const beforeLabel = before.label ?? t.cards.mediaCompareBefore;
  const afterLabel = after.label ?? t.cards.mediaCompareAfter;
  const roundedPosition = Math.round(position);

  const beginDrag = (clientX: number) => {
    draggingRef.current = true;
    setDragging(true);
    updatePositionFromClientX(clientX);
  };

  const handlePointerDown: React.PointerEventHandler<HTMLDivElement> = (e) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    e.stopPropagation();
    e.preventDefault();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore synthetic pointer capture failures
    }
    beginDrag(e.clientX);
  };

  const handleMouseDown: React.MouseEventHandler<HTMLDivElement> = (e) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    if (!draggingRef.current) {
      beginDrag(e.clientX);
    }
  };

  const handleTouchStart: React.TouchEventHandler<HTMLDivElement> = (e) => {
    e.stopPropagation();
    const touch = e.touches[0];
    if (touch) {
      beginDrag(touch.clientX);
    }
  };

  const handleKeyDown: React.KeyboardEventHandler<HTMLDivElement> = (e) => {
    const step = e.shiftKey ? 10 : 2;
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      e.stopPropagation();
      setPosition((prev) => Math.max(0, prev - step));
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      e.stopPropagation();
      setPosition((prev) => Math.min(100, prev + step));
    } else if (e.key === 'Home') {
      e.preventDefault();
      e.stopPropagation();
      setPosition(0);
    } else if (e.key === 'End') {
      e.preventDefault();
      e.stopPropagation();
      setPosition(100);
    }
  };

  return (
    <div
      ref={stageRef}
      className={`schema-media-slider ${dragging ? 'is-dragging' : ''}`}
      data-testid="schema-media-slider"
      data-position={roundedPosition}
      onPointerDown={handlePointerDown}
      onMouseDown={handleMouseDown}
      onTouchStart={handleTouchStart}
    >
      <img
        className="schema-media-slider-img is-after"
        src={after.validation.src}
        alt={afterLabel}
        draggable={false}
      />
      <div
        className="schema-media-slider-before-clip"
        style={{ clipPath: `inset(0 ${100 - position}% 0 0)` }}
      >
        <img
          className="schema-media-slider-img is-before"
          src={before.validation.src}
          alt={beforeLabel}
          draggable={false}
        />
      </div>

      <span className="schema-media-pill is-before" data-testid="schema-media-before-label">
        {beforeLabel}
      </span>
      <span className="schema-media-pill is-after" data-testid="schema-media-after-label">
        {afterLabel}
      </span>

      <div
        className="schema-media-divider"
        style={{ left: `${position}%` }}
        role="slider"
        tabIndex={0}
        aria-label={label ?? t.cards.mediaCompareSliderAria}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={roundedPosition}
        aria-valuetext={`${beforeLabel} ${roundedPosition}%`}
        data-testid="schema-media-slider-handle"
        onKeyDown={handleKeyDown}
      >
        <span className="schema-media-divider-line" aria-hidden="true" />
        <span className="schema-media-divider-knob" aria-hidden="true">
          <svg viewBox="0 0 16 16" className="schema-media-divider-icon">
            <polyline points="6,4 2.5,8 6,12" />
            <polyline points="10,4 13.5,8 10,12" />
          </svg>
        </span>
      </div>
    </div>
  );
};

const MediaCompareGallery: React.FC<{
  label?: string;
  items: NormalizedMediaCompareGalleryItem[];
  columns: 2 | 3;
}> = ({ label, items, columns }) => {
  const { t } = useI18n();
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);

  const { validItems, indexMap } = useMemo(() => {
    const valid: ValidGalleryEntry[] = [];
    const map = new Map<number, number>();
    items.forEach((item, idx) => {
      if (item.validation.ok) {
        map.set(idx, valid.length);
        valid.push({
          src: item.validation.src,
          caption: item.caption,
          tag: item.tag,
        });
      }
    });
    return { validItems: valid, indexMap: map };
  }, [items]);

  if (items.length === 0) {
    return <div className="schema-empty">{t.cards.mediaCompareEmpty}</div>;
  }

  return (
    <>
      <div
        className="schema-media-gallery-grid"
        data-testid="schema-media-gallery"
        data-columns={columns}
        style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}
      >
        {items.map((item, idx) => {
          if (!item.validation.ok) {
            return (
              <div
                key={`blocked-${idx}`}
                className="schema-media-gallery-blocked"
                role="status"
                data-testid="schema-media-gallery-blocked"
              >
                <span className="schema-image-blocked-badge">{t.cards.blockedImageBadge}</span>
                <span className="schema-image-blocked-reason">{item.validation.reason}</span>
              </div>
            );
          }

          const validIdx = indexMap.get(idx) ?? 0;
          const itemLabel = item.caption ?? item.tag ?? `${t.cards.previewLabel} ${idx + 1}`;

          return (
            <button
              key={`${item.src}-${idx}`}
              type="button"
              className="schema-media-gallery-item"
              data-testid="schema-media-gallery-item"
              aria-label={t.cards.mediaCompareZoomAria(itemLabel)}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={() => setLightboxIndex(validIdx)}
            >
              <div className="schema-media-gallery-thumb-wrap">
                <img
                  className="schema-media-gallery-thumb"
                  src={item.validation.src}
                  alt={itemLabel}
                  loading="lazy"
                  draggable={false}
                />
                {item.tag && <span className="schema-media-gallery-tag">{item.tag}</span>}
              </div>
              {item.caption && (
                <span className="schema-media-gallery-caption" title={item.caption}>
                  {item.caption}
                </span>
              )}
            </button>
          );
        })}
      </div>

      <MediaLightbox
        items={validItems}
        activeIndex={lightboxIndex}
        blockLabel={label}
        onSelectIndex={setLightboxIndex}
        onClose={() => setLightboxIndex(null)}
      />
    </>
  );
};

export const MediaCompareBlockView: React.FC<{
  block: MediaCompareBlock;
  permissions: WidgetPermissions;
}> = ({ block, permissions }) => {
  const { t } = useI18n();
  const normalized = useMemo(
    () => normalizeMediaCompareBlock(block, permissions),
    [block, permissions],
  );

  return (
    <div
      className="schema-media-compare-block"
      data-testid="schema-media-compare"
      data-mode={normalized.mode}
    >
      {normalized.label && <div className="schema-block-caption">{normalized.label}</div>}
      {normalized.mode === 'slider' ? (
        normalized.before && normalized.after ? (
          <MediaCompareSlider
            label={normalized.label}
            before={normalized.before}
            after={normalized.after}
            initialPosition={normalized.initialPosition}
          />
        ) : (
          <div className="schema-empty">{t.cards.mediaCompareEmpty}</div>
        )
      ) : (
        <MediaCompareGallery
          label={normalized.label}
          items={normalized.items}
          columns={normalized.columns}
        />
      )}
    </div>
  );
};
