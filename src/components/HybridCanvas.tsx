import React, { useEffect, useRef, useState } from 'react';
import { hasConfigSchemaFields } from '../canvas-runtime/configSchema';
import {
  computeResizedSize,
  panViewport,
  snapToGrid,
  toCssTransform,
  type ViewportState,
  zoomViewportAt,
} from '../canvas-runtime/Viewport';
import type { ActionSpec, CanvasLayoutItem, WidgetBundleDto } from '../generated/protocol';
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
  runningActionKey: string | null;
  onLayoutChange: (item: CanvasLayoutItem, options?: { persist?: boolean }) => void;
  onOpenConfig: (bundle: WidgetBundleDto) => void;
  onTriggerAction: (bundle: WidgetBundleDto, action: ActionSpec) => void;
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
  runningActionKey,
  onLayoutChange,
  onOpenConfig,
  onTriggerAction,
  onExportWidget,
  onDeleteWidget,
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
  const [resizing, setResizing] = useState<{
    id: string;
    startX: number;
    startY: number;
    origW: number;
    origH: number;
    x: number;
    y: number;
    zIndex: number;
  } | null>(null);

  const bgCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const pendingLayoutRef = useRef<CanvasLayoutItem | null>(null);
  const onLayoutChangeRef = useRef(onLayoutChange);
  onLayoutChangeRef.current = onLayoutChange;
  const scaleRef = useRef(viewport.scale);
  scaleRef.current = viewport.scale;

  // Track active drag / resize / pan on window so fast pointer movements never lose capture
  useEffect(() => {
    if (!dragging && !resizing && !panning) return;

    const handleMove = (e: PointerEvent) => {
      const scale = scaleRef.current;
      if (dragging) {
        const dx = (e.clientX - dragging.startX) / scale;
        const dy = (e.clientY - dragging.startY) / scale;
        const nextItem: CanvasLayoutItem = {
          widgetId: dragging.id,
          x: snapToGrid(dragging.origX + dx),
          y: snapToGrid(dragging.origY + dy),
          w: dragging.w,
          h: dragging.h,
          visible: true,
          zIndex: dragging.zIndex,
        };
        const prev = pendingLayoutRef.current;
        if (!prev || prev.x !== nextItem.x || prev.y !== nextItem.y) {
          pendingLayoutRef.current = nextItem;
          onLayoutChangeRef.current(nextItem, { persist: false });
        }
        return;
      }

      if (resizing) {
        const dx = (e.clientX - resizing.startX) / scale;
        const dy = (e.clientY - resizing.startY) / scale;
        const { w, h } = computeResizedSize(resizing.origW, resizing.origH, dx, dy);
        const nextItem: CanvasLayoutItem = {
          widgetId: resizing.id,
          x: resizing.x,
          y: resizing.y,
          w,
          h,
          visible: true,
          zIndex: resizing.zIndex,
        };
        const prev = pendingLayoutRef.current;
        if (!prev || prev.w !== nextItem.w || prev.h !== nextItem.h) {
          pendingLayoutRef.current = nextItem;
          onLayoutChangeRef.current(nextItem, { persist: false });
        }
        return;
      }

      if (panning) {
        setViewport((prev) => panViewport(prev, e.clientX - panning.x, e.clientY - panning.y));
        setPanning({ x: e.clientX, y: e.clientY });
      }
    };

    const handleUp = () => {
      if (pendingLayoutRef.current) {
        onLayoutChangeRef.current(pendingLayoutRef.current, { persist: true });
        pendingLayoutRef.current = null;
      }
      setPanning(null);
      setDragging(null);
      setResizing(null);
    };

    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
    window.addEventListener('pointercancel', handleUp);
    return () => {
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
      window.removeEventListener('pointercancel', handleUp);
    };
  }, [dragging, resizing, panning]);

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

  return (
    <div
      className="hybrid-canvas-root"
      onWheel={handleWheel}
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) {
          setPanning({ x: e.clientX, y: e.clientY });
        }
      }}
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
          const actions = bundle.package.manifest.actions ?? [];
          const hasConfig = hasConfigSchemaFields(bundle.package.manifest.configSchema);
          const isResizingThis = resizing?.id === id;

          return (
            <div
              key={id}
              data-widget-id={id}
              className={`widget-frame ${isResizingThis ? 'widget-frame-resizing' : ''}`}
              style={{
                left: layout.x,
                top: layout.y,
                width: layout.w,
                zIndex: layout.zIndex,
              }}
            >
              <div
                className="widget-drag-bar"
                onPointerDown={(e) => {
                  e.stopPropagation();
                  pendingLayoutRef.current = layout;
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
                <span className="widget-bar-title">{bundle.package.manifest.name}</span>
                <div className="widget-bar-actions" onPointerDown={(e) => e.stopPropagation()}>
                  <span className="widget-kind-tag">{bundle.package.manifest.renderer}</span>
                  {hasConfig && (
                    <button
                      type="button"
                      className="mini-btn mini-btn-config"
                      title="配置参数"
                      aria-label={`配置 ${bundle.package.manifest.name}`}
                      onClick={() => onOpenConfig(bundle)}
                    >
                      ⚙
                    </button>
                  )}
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

              {actions.length > 0 && (
                <div className="widget-actions-bar" onPointerDown={(e) => e.stopPropagation()}>
                  {actions.map((action) => {
                    const actionKey = `${id}:${action.id}`;
                    const isPending = runningActionKey === actionKey;
                    return (
                      <button
                        key={action.id}
                        type="button"
                        className={`widget-action-btn ${action.requiresConfirm !== false ? 'widget-action-confirm' : ''}`}
                        disabled={isPending}
                        title={`${(action.method ?? 'POST').toUpperCase()} ${action.url}${action.requiresConfirm !== false ? '（需确认）' : ''}`}
                        onClick={() => onTriggerAction(bundle, action)}
                      >
                        {isPending ? '执行中…' : action.label}
                      </button>
                    );
                  })}
                </div>
              )}

              {isResizingThis && (
                <div className="widget-resize-pill">
                  {layout.w} × {layout.h}
                </div>
              )}

              <div
                role="separator"
                aria-label={`调整 ${bundle.package.manifest.name} 尺寸`}
                title="拖拽调整卡片尺寸（20px 网格吸附）"
                className="widget-resize-handle"
                onPointerDown={(e) => {
                  e.stopPropagation();
                  e.preventDefault();
                  pendingLayoutRef.current = layout;
                  setResizing({
                    id,
                    startX: e.clientX,
                    startY: e.clientY,
                    origW: layout.w,
                    origH: layout.h,
                    x: layout.x,
                    y: layout.y,
                    zIndex: layout.zIndex,
                  });
                }}
              />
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
      </div>
    </div>
  );
};
