import React, { useEffect, useRef, useState } from 'react';
import {
  panViewport,
  snapToGrid,
  toCssTransform,
  type ViewportState,
  zoomViewportAt,
} from '../canvas-runtime/Viewport';
import type { AutoLayoutStrategy } from '../canvas-runtime/AutoLayout';
import type { CanvasInfo, CanvasLayoutItem, WidgetBundleDto } from '../generated/protocol';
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
  canvases: CanvasInfo[];
  activeCanvasId: string;
  states: Record<string, Record<string, unknown>>;
  tokens: DesignTokens;
  windowHidden: boolean;
  lowPower: boolean;
  pulseSignal: PulseSignal | null;
  onLayoutChange: (item: CanvasLayoutItem) => void;
  onSwitchCanvas: (canvasId: string) => void;
  onCreateCanvas: (name: string) => void;
  onAutoLayout: (strategy: AutoLayoutStrategy) => void;
  onExportWidget: (widgetId: string) => void;
  onDeleteWidget: (widgetId: string) => void;
}

export const HybridCanvas: React.FC<HybridCanvasProps> = ({
  bundles,
  canvases,
  activeCanvasId,
  states,
  tokens,
  windowHidden,
  lowPower,
  pulseSignal,
  onLayoutChange,
  onSwitchCanvas,
  onCreateCanvas,
  onAutoLayout,
  onExportWidget,
  onDeleteWidget,
}) => {
  const [canvasMenuOpen, setCanvasMenuOpen] = useState(false);
  const [newCanvasName, setNewCanvasName] = useState('');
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

  const visibleItems = bundles.flatMap((bundle, idx) => {
    const id = bundle.package.manifest.id;
    const layout =
      bundle.layout ??
      (activeCanvasId === 'default'
        ? {
            canvasId: activeCanvasId,
            widgetId: id,
            x: 60 + idx * 380,
            y: 80,
            w: bundle.package.manifest.defaultSize.w,
            h: bundle.package.manifest.defaultSize.h,
            visible: true,
            zIndex: idx + 1,
          }
        : null);
    if (!layout || !layout.visible) return [];
    return [{ bundle, layout }];
  });

  const activeCanvasName =
    canvases.find((c) => c.id === activeCanvasId)?.name ?? '默认画布';

  const handlePointerMove: React.PointerEventHandler<HTMLDivElement> = (e) => {
    if (dragging) {
      const dx = (e.clientX - dragging.startX) / viewport.scale;
      const dy = (e.clientY - dragging.startY) / viewport.scale;
      onLayoutChange({
        canvasId: activeCanvasId,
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
        {visibleItems.map(({ bundle, layout }) => {
          const id = bundle.package.manifest.id;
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
                <span>{bundle.package.manifest.name}</span>
                <div className="widget-bar-actions" onPointerDown={(e) => e.stopPropagation()}>
                  <span className="widget-kind-tag">{bundle.package.manifest.renderer}</span>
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
        {canvasMenuOpen && (
          <div className="canvas-quick-popover" role="menu" aria-label="快速切换画布">
            <div className="canvas-quick-header">
              <span>快速切换画布</span>
              <button
                type="button"
                className="icon-btn"
                onClick={() => setCanvasMenuOpen(false)}
                title="关闭"
              >
                ✕
              </button>
            </div>
            <div className="canvas-quick-list">
              {canvases.map((c) => {
                const isSelected = c.id === activeCanvasId;
                return (
                  <button
                    key={c.id}
                    type="button"
                    role="menuitemradio"
                    aria-checked={isSelected}
                    className={`canvas-quick-item ${isSelected ? 'active' : ''}`}
                    onClick={() => {
                      onSwitchCanvas(c.id);
                      setCanvasMenuOpen(false);
                    }}
                  >
                    <span>{c.name}</span>
                    {isSelected && <span className="theme-active-pill">当前</span>}
                  </button>
                );
              })}
            </div>
            <form
              className="canvas-quick-create"
              onSubmit={(e) => {
                e.preventDefault();
                const name = newCanvasName.trim();
                if (!name) return;
                onCreateCanvas(name);
                setNewCanvasName('');
                setCanvasMenuOpen(false);
              }}
            >
              <input
                value={newCanvasName}
                onChange={(e) => setNewCanvasName(e.target.value)}
                placeholder="新画布名称…"
                aria-label="新画布名称"
              />
              <button type="submit" className="primary-btn" disabled={!newCanvasName.trim()}>
                新建
              </button>
            </form>
          </div>
        )}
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
        <button
          type="button"
          className={`zoom-btn canvas-pill-btn ${canvasMenuOpen ? 'active' : ''}`}
          title="快速切换画布（托盘右键菜单亦可切换）"
          onClick={() => setCanvasMenuOpen((prev) => !prev)}
        >
          <span>{activeCanvasName}</span>
          <span className="canvas-pill-caret">▾</span>
        </button>
        <span className="zoom-sep" />
        <span className="zoom-count">{visibleItems.length} 张卡片</span>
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
