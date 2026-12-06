import React, { useState } from 'react';
import {
  panViewport,
  snapToGrid,
  toCssTransform,
  type ViewportState,
  zoomViewportAt,
} from '../canvas-runtime/Viewport';
import type { CanvasLayoutItem, WidgetBundleDto } from '../generated/protocol';
import { CanvasCard } from './CanvasCard';
import { SchemaCard } from './SchemaCard';

interface HybridCanvasProps {
  bundles: WidgetBundleDto[];
  states: Record<string, Record<string, unknown>>;
  windowHidden: boolean;
  onLayoutChange: (item: CanvasLayoutItem) => void;
}

export const HybridCanvas: React.FC<HybridCanvasProps> = ({
  bundles,
  states,
  windowHidden,
  onLayoutChange,
}) => {
  const [viewport, setViewport] = useState<ViewportState>({
    offsetX: 0,
    offsetY: 0,
    scale: 1,
  });
  const [panning, setPanning] = useState<{ x: number; y: number } | null>(null);
  const [dragging, setDragging] = useState<{
    id: string;
    startX: number;
    startY: number;
    origX: number;
    origY: number;
    w: number;
    h: number;
    zIndex: number;
  } | null>(null);

  const handleWheel: React.WheelEventHandler<HTMLDivElement> = (e) => {
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.08 : 0.92;
    setViewport((prev) => zoomViewportAt(prev, factor, e.clientX, e.clientY));
  };

  const handlePointerMove: React.PointerEventHandler<HTMLDivElement> = (e) => {
    if (dragging) {
      const dx = (e.clientX - dragging.startX) / viewport.scale;
      const dy = (e.clientY - dragging.startY) / viewport.scale;
      onLayoutChange({
        widgetId: dragging.id,
        x: snapToGrid(dragging.origX + dx),
        y: snapToGrid(dragging.origY + dy),
        w: dragging.w,
        h: dragging.h,
        visible: true,
        zIndex: dragging.zIndex,
      });
      return;
    }
    if (panning) {
      setViewport((prev) => panViewport(prev, e.clientX - panning.x, e.clientY - panning.y));
      setPanning({ x: e.clientX, y: e.clientY });
    }
  };

  const handlePointerUp = () => {
    setPanning(null);
    setDragging(null);
  };

  return (
    <div
      className="hybrid-canvas-root"
      onWheel={handleWheel}
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) {
          setPanning({ x: e.clientX, y: e.clientY });
        }
      }}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
    >
      <div
        className="hybrid-canvas-stage"
        style={{ transform: toCssTransform(viewport) }}
      >
        {bundles.map((bundle, idx) => {
          const id = bundle.package.manifest.id;
          const layout = bundle.layout ?? {
            widgetId: id,
            x: 60 + idx * 380,
            y: 80,
            w: bundle.package.manifest.defaultSize.w,
            h: bundle.package.manifest.defaultSize.h,
            visible: true,
            zIndex: idx + 1,
          };
          if (!layout.visible) return null;
          const widgetState = states[id] ?? bundle.state?.state ?? {};

          return (
            <div
              key={id}
              className="widget-frame"
              style={{
                left: layout.x,
                top: layout.y,
                width: layout.w,
                height: layout.h + 28,
                zIndex: layout.zIndex,
              }}
            >
              <div
                className="widget-drag-bar"
                onPointerDown={(e) => {
                  e.stopPropagation();
                  setDragging({
                    id,
                    startX: e.clientX,
                    startY: e.clientY,
                    origX: layout.x,
                    origY: layout.y,
                    w: layout.w,
                    h: layout.h,
                    zIndex: layout.zIndex,
                  });
                }}
              >
                <span>{bundle.package.manifest.name}</span>
                <span className="widget-kind-tag">{bundle.package.manifest.renderer}</span>
              </div>
              <div className="widget-content" style={{ width: layout.w, height: layout.h }}>
                {bundle.package.manifest.renderer === 'canvas-worker' ? (
                  <CanvasCard
                    widgetId={id}
                    code={bundle.package.viewJs}
                    width={layout.w}
                    height={layout.h}
                    state={widgetState}
                    windowHidden={windowHidden}
                  />
                ) : (
                  <SchemaCard title={bundle.package.manifest.name} state={widgetState} />
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};
