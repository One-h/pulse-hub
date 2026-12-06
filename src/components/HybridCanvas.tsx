import React, { useEffect, useMemo, useRef, useState } from 'react';
import { isLayoutVisibleOnCanvas } from '../canvas-runtime/canvasSync';
import { hasConfigSchemaFields } from '../canvas-runtime/configSchema';
import {
  computeResizedSize,
  panViewport,
  snapToGrid,
  toCssTransform,
  type ViewportState,
  zoomViewportAt,
} from '../canvas-runtime/Viewport';
import {
  computeEdgeAdaptedLayout,
  type AutoLayoutStrategy,
} from '../canvas-runtime/AutoLayout';
import type {
  ActionSpec,
  CanvasInfo,
  CanvasLayoutItem,
  EdgeDirection,
  WidgetBundleDto,
} from '../generated/protocol';
import type { TargetWidgetContext } from '../theme/agentConfig';
import type { DesignTokens } from '../theme/tokens';
import { CanvasCard } from './CanvasCard';
import { SchemaCard } from './SchemaCard';
import { SvgCard } from './SvgCard';

const EMPTY_STATE: Record<string, unknown> = {};

export interface PulseSignal {
  id: number;
  widgetId: string;
  color: string;
}

interface HybridCanvasProps {
  activeCanvasId: string;
  activeEdge?: EdgeDirection | null;
  edgeAutoAdapt?: boolean;
  bundles: WidgetBundleDto[];
  canvases: CanvasInfo[];
  states: Record<string, Record<string, unknown>>;
  tokens: DesignTokens;
  windowHidden: boolean;
  lowPower: boolean;
  pulseSignal: PulseSignal | null;
  runningActionKey: string | null;
  onLayoutChange: (item: CanvasLayoutItem, options?: { persist?: boolean }) => void;
  onSwitchCanvas: (canvasId: string) => void;
  onCreateCanvas: (name: string) => void;
  onOpenConfig: (bundle: WidgetBundleDto) => void;
  onTriggerAction: (bundle: WidgetBundleDto, action: ActionSpec) => void;
  onAutoLayout: (strategy: AutoLayoutStrategy) => void;
  onRemixWidget: (target: TargetWidgetContext) => void;
  onRemoveFromCanvas: (widgetId: string) => void;
  onExportWidget: (widgetId: string) => void;
  onDeleteWidget: (widgetId: string) => void;
  onOpenGallery: () => void;
}

export const HybridCanvas: React.FC<HybridCanvasProps> = ({
  activeCanvasId,
  activeEdge = null,
  edgeAutoAdapt = false,
  bundles,
  canvases,
  states,
  tokens,
  windowHidden,
  lowPower,
  pulseSignal,
  runningActionKey,
  onLayoutChange,
  onSwitchCanvas,
  onCreateCanvas,
  onOpenConfig,
  onTriggerAction,
  onAutoLayout,
  onRemixWidget,
  onRemoveFromCanvas,
  onExportWidget,
  onDeleteWidget,
  onOpenGallery,
}) => {
  const [canvasMenuOpen, setCanvasMenuOpen] = useState(false);
  const [newCanvasName, setNewCanvasName] = useState('');
  const [layoutStrategy, setLayoutStrategy] = useState<AutoLayoutStrategy>('grid');
  const [viewport, setViewport] = useState<ViewportState>({
    offsetX: 0,
    offsetY: 0,
    scale: 1,
  });
  const [viewportSize, setViewportSize] = useState<{ width: number; height: number }>(() =>
    typeof window !== 'undefined'
      ? { width: window.innerWidth, height: window.innerHeight }
      : { width: 1280, height: 800 },
  );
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
  const activeCanvasIdRef = useRef(activeCanvasId);
  activeCanvasIdRef.current = activeCanvasId;

  useEffect(() => {
    const onResize = () => {
      setViewportSize({ width: window.innerWidth, height: window.innerHeight });
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  useEffect(() => {
    setViewport({ offsetX: 0, offsetY: 0, scale: 1 });
  }, [activeEdge, edgeAutoAdapt]);

  useEffect(() => {
    pendingLayoutRef.current = null;
    setDragging(null);
    setResizing(null);
    setPanning(null);
    setCanvasMenuOpen(false);
  }, [activeCanvasId]);

  // Track active drag / resize / pan on window so fast pointer movements never lose capture
  useEffect(() => {
    if (!dragging && !resizing && !panning) return;

    const handleMove = (e: PointerEvent) => {
      const scale = scaleRef.current;
      if (dragging) {
        const dx = (e.clientX - dragging.startX) / scale;
        const dy = (e.clientY - dragging.startY) / scale;
        const nextItem: CanvasLayoutItem = {
          canvasId: activeCanvasIdRef.current,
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
          canvasId: activeCanvasIdRef.current,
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

  const rawVisibleBundles = useMemo(
    () =>
      bundles.filter(
        (b): b is WidgetBundleDto & { layout: CanvasLayoutItem } =>
          isLayoutVisibleOnCanvas(b.layout, activeCanvasId),
      ),
    [bundles, activeCanvasId],
  );

  const isEdgeAdapted = Boolean(activeEdge && edgeAutoAdapt);
  const visibleBundles = useMemo(() => {
    if (!activeEdge || !edgeAutoAdapt) {
      return rawVisibleBundles;
    }
    const adapted = computeEdgeAdaptedLayout(
      rawVisibleBundles,
      activeEdge,
      viewportSize.width,
      viewportSize.height,
      activeCanvasId,
    );
    const byId = new Map(adapted.map((item) => [item.widgetId, item]));
    return rawVisibleBundles.map((b) => ({
      ...b,
      layout: byId.get(b.package.manifest.id) ?? b.layout,
    }));
  }, [
    rawVisibleBundles,
    activeEdge,
    edgeAutoAdapt,
    viewportSize.width,
    viewportSize.height,
    activeCanvasId,
  ]);

  // Layer 1: Global ambient & data-pulse beam Canvas (strictly On-Demand RAF -> 0 FPS when idle)
  useEffect(() => {
    if (!pulseSignal || windowHidden) return;
    const canvas = bgCanvasRef.current;
    if (!canvas) return;

    const targetBundle = visibleBundles.find(
      (b) => b.package.manifest.id === pulseSignal.widgetId,
    );
    if (!targetBundle) return;
    const layout = targetBundle.layout;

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
    if (isEdgeAdapted && !e.ctrlKey && !e.metaKey) {
      if (activeEdge === 'left' || activeEdge === 'right') {
        const totalBottom = visibleBundles.reduce(
          (max, b) => Math.max(max, b.layout.y + b.layout.h + 80),
          viewportSize.height,
        );
        const minOffsetY = Math.min(0, viewportSize.height - totalBottom);
        setViewport((prev) => ({
          ...prev,
          offsetX: 0,
          offsetY: Math.max(minOffsetY, Math.min(0, prev.offsetY - e.deltaY)),
        }));
      } else {
        const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
        const totalRight = visibleBundles.reduce(
          (max, b) => Math.max(max, b.layout.x + b.layout.w + 32),
          viewportSize.width,
        );
        const minOffsetX = Math.min(0, viewportSize.width - totalRight);
        setViewport((prev) => ({
          ...prev,
          offsetY: 0,
          offsetX: Math.max(minOffsetX, Math.min(0, prev.offsetX - delta)),
        }));
      }
      return;
    }
    const factor = e.deltaY < 0 ? 1.08 : 0.92;
    setViewport((prev) => zoomViewportAt(prev, factor, e.clientX, e.clientY));
  };

  const activeCanvasName =
    canvases.find((c) => c.id === activeCanvasId)?.name ?? '默认画布';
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
        {visibleBundles.map((bundle) => {
          const id = bundle.package.manifest.id;
          const layout = bundle.layout;
          const widgetState = states[id] ?? bundle.state?.state ?? EMPTY_STATE;
          const actions = bundle.package.manifest.actions ?? [];
          const hasConfig = hasConfigSchemaFields(bundle.package.manifest.configSchema);
          const isResizingThis = resizing?.id === id;

          return (
            <div
              key={`${activeCanvasId}:${id}`}
              data-widget-id={id}
              className={`widget-frame ${dragging?.id === id ? 'dragging' : ''} ${isResizingThis ? 'widget-frame-resizing' : ''}`}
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
                <span className="widget-bar-title" title={bundle.package.manifest.name}>
                  {bundle.package.manifest.name}
                </span>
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
                    title="从当前画布移出"
                    onClick={() => onRemoveFromCanvas(id)}
                  >
                    −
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
                    title="彻底删除卡片"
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
                  <SvgCard title={bundle.package.manifest.name} state={widgetState} />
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

      {visibleBundles.length === 0 && (
        <div className="canvas-empty-hint">
          当前画布暂无卡片，点击下方 <strong>+ 添加卡片</strong> 放置已有卡片
        </div>
      )}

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
        <span className="zoom-count">{visibleBundles.length} 张卡片</span>
        {isEdgeAdapted && (
          <span className="zoom-edge-badge">
            {activeEdge === 'left' || activeEdge === 'right' ? '单列适配' : '横排适配'}
          </span>
        )}
        <span className="zoom-sep" />
        <button
          type="button"
          className="zoom-btn zoom-btn-accent"
          title="浏览并一键安装内置示例卡片"
          onClick={onOpenGallery}
        >
          + 示例卡片
        </button>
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
