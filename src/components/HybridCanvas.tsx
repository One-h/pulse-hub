import React, { useEffect, useRef, useState } from 'react';
import {
  panViewport,
  snapToGrid,
  toCssTransform,
  type ViewportState,
  zoomViewportAt,
} from '../canvas-runtime/Viewport';
import type { AutoLayoutStrategy } from '../canvas-runtime/AutoLayout';
import type { CanvasLayoutItem, WidgetBundleDto } from '../generated/protocol';
import type { TargetWidgetContext } from '../theme/agentConfig';
import type { DesignTokens } from '../theme/tokens';
import { CanvasCard } from './CanvasCard';
import { SchemaCard } from './SchemaCard';

export interface PulseSignal {
  id: number;
  widgetId: string;
  color: string;
}

interface HybridCanvasProps {
  bundles: WidgetBundleDto[];
  states: Record<string, Record<string, unknown>>;
  tokens: DesignTokens;
  windowHidden: boolean;
  lowPower: boolean;
  pulseSignal: PulseSignal | null;
  onLayoutChange: (item: CanvasLayoutItem) => void;
  onAutoLayout: (strategy: AutoLayoutStrategy) => void;
  onRemixWidget: (target: TargetWidgetContext) => void;
  onExportWidget: (widgetId: string) => void;
  onDeleteWidget: (widgetId: string) => void;
}

export const HybridCanvas: React.FC<HybridCanvasProps> = ({
  bundles,
  states,
  tokens,
  windowHidden,
  lowPower,
  pulseSignal,
  onLayoutChange,
  onAutoLayout,
  onRemixWidget,
  onExportWidget,
  onDeleteWidget,
}) => {
  const [layoutStrategy, setLayoutStrategy] = useState<AutoLayoutStrategy>('grid');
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

  const bgCanvasRef = useRef<HTMLCanvasElement | null>(null);

  // Layer 1: Global ambient & data-pulse beam Canvas (strictly On-Demand RAF -> 0 FPS when idle)
  useEffect(() => {
    if (!pulseSignal || windowHidden) return;
    const canvas = bgCanvasRef.current;
    if (!canvas) return;

    const targetIdx = bundles.findIndex((b) => b.package.manifest.id === pulseSignal.widgetId);
    if (targetIdx === -1) return;
    const targetBundle = bundles[targetIdx];
    const layout = targetBundle.layout ?? {
      widgetId: pulseSignal.widgetId,
      x: 60 + targetIdx * 380,
      y: 80,
      w: targetBundle.package.manifest.defaultSize.w,
      h: targetBundle.package.manifest.defaultSize.h,
      visible: true,
      zIndex: targetIdx + 1,
    };

    const dpr = window.devicePixelRatio || 1;
    const w = window.innerWidth;
    const h = window.innerHeight;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const startX = w / 2;
    const startY = 34;
    const endX = viewport.offsetX + (layout.x + layout.w / 2) * viewport.scale;
    const endY = viewport.offsetY + (layout.y + 14) * viewport.scale;

    let rafId = 0;
    const durationMs = 520;
    const t0 = performance.now();

    const frame = (now: number) => {
      const progress = Math.min(1, (now - t0) / durationMs);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);

      ctx.strokeStyle = pulseSignal.color;
      ctx.lineWidth = 2;
      ctx.globalAlpha = (1 - progress) * 0.75;
      ctx.beginPath();
      ctx.moveTo(startX, startY);
      const midY = (startY + endY) / 2;
      ctx.bezierCurveTo(startX, midY, endX, midY, endX, endY);
      ctx.stroke();

      // Traveling pulse dot along curve
      const curX = startX + (endX - startX) * progress;
      const curY = startY + (endY - startY) * progress;
      ctx.fillStyle = pulseSignal.color;
      ctx.globalAlpha = 1 - progress * 0.6;
      ctx.beginPath();
      ctx.arc(curX, curY, 4.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = 1;

      if (progress < 1) {
        rafId = window.requestAnimationFrame(frame);
      } else {
        ctx.clearRect(0, 0, w, h);
      }
    };

    rafId = window.requestAnimationFrame(frame);
    return () => {
      window.cancelAnimationFrame(rafId);
      ctx.clearRect(0, 0, w, h);
    };
  }, [pulseSignal, windowHidden, bundles, viewport]);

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
      <canvas ref={bgCanvasRef} className="global-pulse-canvas" />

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
              className={`widget-frame ${dragging?.id === id ? 'dragging' : ''}`}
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
                <span className="widget-bar-title" title={bundle.package.manifest.name}>
                  {bundle.package.manifest.name}
                </span>
                <div className="widget-bar-actions" onPointerDown={(e) => e.stopPropagation()}>
                  <span className="widget-kind-tag">{bundle.package.manifest.renderer}</span>
                  <button
                    type="button"
                    className="mini-btn mini-btn-agent"
                    title={`用 Agent 修改 ${bundle.package.manifest.name}`}
                    aria-label={`用 Agent 修改 ${bundle.package.manifest.name}`}
                    onClick={() =>
                      onRemixWidget({
                        widgetId: id,
                        name: bundle.package.manifest.name,
                        renderer: bundle.package.manifest.renderer,
                        topics: bundle.package.manifest.topics,
                      })
                    }
                  >
                    ✦ AI
                  </button>
                  <button
                    type="button"
                    className="mini-btn"
                    title="导出 .pulsewidget 插件包"
                    onClick={() => onExportWidget(id)}
                  >
                    ↗
                  </button>
                  <button
                    type="button"
                    className="mini-btn mini-btn-danger"
                    title="删除卡片"
                    onClick={() => onDeleteWidget(id)}
                  >
                    ×
                  </button>
                </div>
              </div>
              <div className="widget-content" style={{ width: layout.w, height: layout.h }}>
                {bundle.package.manifest.renderer === 'canvas-worker' ? (
                  <CanvasCard
                    widgetId={id}
                    code={bundle.package.viewJs}
                    width={layout.w}
                    height={layout.h}
                    state={widgetState}
                    tokens={tokens}
                    windowHidden={windowHidden}
                    lowPower={lowPower}
                  />
                ) : bundle.package.manifest.renderer === 'svg' ? (
                  <div
                    className="svg-card-wrap"
                    dangerouslySetInnerHTML={{
                      __html:
                        typeof widgetState.svg === 'string'
                          ? widgetState.svg
                          : '<svg viewBox="0 0 200 100" width="100%" height="100%"><text x="16" y="54" fill="#94a3b8" font-size="13">SVG Widget Ready</text></svg>',
                    }}
                  />
                ) : (
                  <SchemaCard title={bundle.package.manifest.name} state={widgetState} />
                )}
              </div>
            </div>
          );
        })}
      </div>

      <div className="canvas-zoom-dock" onPointerDown={(e) => e.stopPropagation()}>
        <button
          type="button"
          className="zoom-btn"
          title="缩小"
          onClick={() => setViewport((v) => zoomViewportAt(v, 0.88, window.innerWidth / 2, window.innerHeight / 2))}
        >
          −
        </button>
        <span className="zoom-readout">{Math.round(viewport.scale * 100)}%</span>
        <button
          type="button"
          className="zoom-btn"
          title="放大"
          onClick={() => setViewport((v) => zoomViewportAt(v, 1.12, window.innerWidth / 2, window.innerHeight / 2))}
        >
          +
        </button>
        <button
          type="button"
          className="zoom-btn zoom-reset"
          title="重置画布视口"
          onClick={() => setViewport({ offsetX: 0, offsetY: 0, scale: 1 })}
        >
          重置
        </button>
        <span className="zoom-sep" />
        <span className="zoom-count">{bundles.length} 张卡片</span>
        <span className="zoom-sep" />
        <div className="layout-pill-group">
          {(
            [
              ['grid', '网格'],
              ['masonry', '瀑布'],
              ['focus', '聚焦'],
            ] as const
          ).map(([strat, label]) => (
            <button
              key={strat}
              type="button"
              className={`zoom-btn zoom-reset ${layoutStrategy === strat ? 'active' : ''}`}
              title={`一键${label}布局`}
              onClick={() => {
                setLayoutStrategy(strat);
                onAutoLayout(strat);
                setViewport({ offsetX: 0, offsetY: 0, scale: 1 });
              }}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
};
