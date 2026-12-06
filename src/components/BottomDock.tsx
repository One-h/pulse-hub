import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { AutoLayoutStrategy } from '../canvas-runtime/AutoLayout';
import { isLayoutVisibleOnCanvas } from '../canvas-runtime/canvasSync';
import { zoomViewportAt, type ViewportState } from '../canvas-runtime/Viewport';
import type {
  CanvasInfo,
  EdgeDirection,
  WidgetBundleDto,
  WidgetPackage,
} from '../generated/protocol';
import { BUILTIN_WIDGET_CATALOG } from '../widgets/builtinCatalog';
import { CanvasSwitcher } from './CanvasSwitcher';

type BottomPopover = 'layout' | 'add-card' | null;

const LAYOUT_OPTIONS: ReadonlyArray<{
  id: AutoLayoutStrategy;
  label: string;
  hint: string;
}> = [
  { id: 'grid', label: '网格', hint: '整齐行列对齐' },
  { id: 'masonry', label: '瀑布', hint: '多列自适应' },
  { id: 'focus', label: '聚焦', hint: '主卡突出展示' },
];

interface BottomDockProps {
  viewport: ViewportState;
  canvases: CanvasInfo[];
  activeCanvasId: string;
  activeEdge?: EdgeDirection | null;
  edgeAutoAdapt?: boolean;
  bundles: WidgetBundleDto[];
  galleryBusyId: string | null;
  onViewportChange: React.Dispatch<React.SetStateAction<ViewportState>>;
  onResetViewport: () => void;
  onAutoLayout: (strategy: AutoLayoutStrategy) => void;
  onSelectCanvas: (canvasId: string) => void;
  onCreateCanvas: (name: string) => void;
  onRenameCanvas: (canvasId: string, name: string) => void;
  onDeleteCanvas: (canvasId: string) => void;
  onAddWidgetToCanvas: (widgetId: string) => void;
  onRemoveWidgetFromCanvas: (widgetId: string) => void;
  onInstallBuiltinWidget: (pkg: WidgetPackage) => Promise<void>;
  onInstallAllBuiltinWidgets: (pkgs: WidgetPackage[]) => Promise<void>;
}

export const BottomDock: React.FC<BottomDockProps> = ({
  viewport,
  canvases,
  activeCanvasId,
  activeEdge = null,
  edgeAutoAdapt = false,
  bundles,
  galleryBusyId,
  onViewportChange,
  onResetViewport,
  onAutoLayout,
  onSelectCanvas,
  onCreateCanvas,
  onRenameCanvas,
  onDeleteCanvas,
  onAddWidgetToCanvas,
  onRemoveWidgetFromCanvas,
  onInstallBuiltinWidget,
  onInstallAllBuiltinWidgets,
}) => {
  const [openPopover, setOpenPopover] = useState<BottomPopover>(null);
  const [layoutStrategy, setLayoutStrategy] = useState<AutoLayoutStrategy>('grid');
  const dockRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!openPopover) return;

    const handlePointerDown = (e: PointerEvent) => {
      if (dockRef.current && e.target instanceof Node && !dockRef.current.contains(e.target)) {
        setOpenPopover(null);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpenPopover(null);
      }
    };

    window.addEventListener('pointerdown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('pointerdown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [openPopover]);

  const bundleById = useMemo(
    () => new Map(bundles.map((b) => [b.package.manifest.id, b])),
    [bundles],
  );

  const missingExamples = useMemo(
    () =>
      BUILTIN_WIDGET_CATALOG.filter((entry) => !bundleById.has(entry.id)).map(
        (entry) => entry.package,
      ),
    [bundleById],
  );

  const availableInstalledCount = useMemo(
    () => bundles.filter((b) => !isLayoutVisibleOnCanvas(b.layout, activeCanvasId)).length,
    [bundles, activeCanvasId],
  );

  const activeCanvasName =
    canvases.find((c) => c.id === activeCanvasId)?.name ?? '默认画布';

  const togglePopover = (target: Exclude<BottomPopover, null>) => {
    setOpenPopover((cur) => (cur === target ? null : target));
  };

  return (
    <div ref={dockRef} className="bottom-dock">
      {/* Left Capsule: Viewport & Auto-Layout */}
      <div
        className="bottom-dock-left"
        onPointerDown={(e) => e.stopPropagation()}
        onWheel={(e) => e.stopPropagation()}
      >
        {openPopover === 'layout' && (
          <div className="layout-menu-popover" role="menu" aria-label="一键整理画布布局">
            <div className="layout-menu-header">一键整理布局</div>
            {LAYOUT_OPTIONS.map((opt) => {
              const isSelected = layoutStrategy === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  role="menuitemradio"
                  aria-checked={isSelected}
                  className={`layout-menu-item ${isSelected ? 'active' : ''}`}
                  onClick={() => {
                    setLayoutStrategy(opt.id);
                    onAutoLayout(opt.id);
                    onResetViewport();
                    setOpenPopover(null);
                  }}
                >
                  <span className="layout-menu-label">{opt.label}</span>
                  <span className="layout-menu-hint">{opt.hint}</span>
                </button>
              );
            })}
          </div>
        )}

        <button
          type="button"
          className="zoom-btn"
          title="缩小"
          aria-label="缩小画布"
          onClick={() =>
            onViewportChange((v) =>
              zoomViewportAt(v, 0.88, window.innerWidth / 2, window.innerHeight / 2),
            )
          }
        >
          −
        </button>
        <button
          type="button"
          className="zoom-btn zoom-readout-btn"
          title="点击重置画布视口 (100%)"
          aria-label="重置画布视口"
          onClick={onResetViewport}
        >
          {Math.round(viewport.scale * 100)}%
        </button>
        <button
          type="button"
          className="zoom-btn"
          title="放大"
          aria-label="放大画布"
          onClick={() =>
            onViewportChange((v) =>
              zoomViewportAt(v, 1.12, window.innerWidth / 2, window.innerHeight / 2),
            )
          }
        >
          +
        </button>
        <span className="zoom-sep" />
        <button
          type="button"
          className={`zoom-btn layout-menu-trigger ${openPopover === 'layout' ? 'active' : ''}`}
          title="选择画布自动整理布局"
          aria-haspopup="menu"
          aria-expanded={openPopover === 'layout'}
          onClick={() => togglePopover('layout')}
        >
          <span>整理</span>
          <span className="layout-menu-caret" aria-hidden="true">
            ▾
          </span>
        </button>
        {activeEdge && edgeAutoAdapt && (
          <>
            <span className="zoom-sep" />
            <span className="zoom-edge-badge">
              {activeEdge === 'left' || activeEdge === 'right' ? '单列适配' : '横排适配'}
            </span>
          </>
        )}
      </div>

      {/* Center Capsule: Multi-Canvas Switcher */}
      <CanvasSwitcher
        canvases={canvases}
        activeCanvasId={activeCanvasId}
        onSelectCanvas={onSelectCanvas}
        onCreateCanvas={onCreateCanvas}
        onRenameCanvas={onRenameCanvas}
        onDeleteCanvas={onDeleteCanvas}
        onInteraction={() => setOpenPopover(null)}
      />

      {/* Right Capsule: Unified Add-Card Entry */}
      <div
        className="bottom-dock-right"
        onPointerDown={(e) => e.stopPropagation()}
        onWheel={(e) => e.stopPropagation()}
      >
        {openPopover === 'add-card' && (
          <div className="add-card-popover" role="dialog" aria-label="添加卡片到当前画布">
            <div className="canvas-popover-header">
              <span>添加卡片 · {activeCanvasName}</span>
              <button
                type="button"
                className="icon-btn"
                onClick={() => setOpenPopover(null)}
                title="关闭"
                aria-label="关闭添加卡片弹窗"
              >
                ✕
              </button>
            </div>

            <div className="add-card-columns">
              <section className="add-card-column" aria-label="已安装卡片">
                <div className="add-card-col-header">
                  <span>已安装卡片</span>
                  <span className="add-card-col-count">{bundles.length}</span>
                </div>
                {bundles.length === 0 ? (
                  <div className="canvas-popover-empty">暂无已安装卡片</div>
                ) : (
                  <div className="canvas-popover-list">
                    {bundles.map((b) => {
                      const id = b.package.manifest.id;
                      const onCanvas = isLayoutVisibleOnCanvas(b.layout, activeCanvasId);
                      return (
                        <div key={id} className="canvas-popover-row">
                          <div className="canvas-popover-meta">
                            <span className="canvas-popover-name">{b.package.manifest.name}</span>
                            <span className="canvas-popover-kind">
                              {b.package.manifest.renderer}
                            </span>
                          </div>
                          {onCanvas ? (
                            <button
                              type="button"
                              className="canvas-popover-action canvas-popover-action-remove"
                              onClick={() => onRemoveWidgetFromCanvas(id)}
                            >
                              移出画布
                            </button>
                          ) : (
                            <button
                              type="button"
                              className="canvas-popover-action canvas-popover-action-add"
                              onClick={() => onAddWidgetToCanvas(id)}
                            >
                              + 添加
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>

              <section className="add-card-column" aria-label="内置示例卡片">
                <div className="add-card-col-header">
                  <span>内置示例卡片</span>
                  {missingExamples.length > 0 ? (
                    <button
                      type="button"
                      className="add-card-install-all-btn"
                      disabled={galleryBusyId !== null}
                      onClick={() => void onInstallAllBuiltinWidgets(missingExamples)}
                    >
                      {galleryBusyId === '__all__'
                        ? '安装中…'
                        : `一键全装 (${missingExamples.length})`}
                    </button>
                  ) : (
                    <span className="add-card-col-count">{BUILTIN_WIDGET_CATALOG.length}</span>
                  )}
                </div>
                <div className="canvas-popover-list">
                  {BUILTIN_WIDGET_CATALOG.map((entry) => {
                    const installed = bundleById.get(entry.id);
                    const onCanvas = isLayoutVisibleOnCanvas(installed?.layout, activeCanvasId);
                    const { manifest } = entry.package;
                    const requiresApproval =
                      manifest.permissions.network.length > 0 ||
                      (manifest.permissions.commands?.length ?? 0) > 0;
                    const isBusy = galleryBusyId === entry.id || galleryBusyId === '__all__';

                    return (
                      <div key={entry.id} className="canvas-popover-row">
                        <div className="canvas-popover-meta">
                          <span className="canvas-popover-name">{entry.title}</span>
                          <span className="canvas-popover-kind" title={entry.sourceSummary}>
                            {manifest.renderer} · {entry.sourceSummary}
                          </span>
                        </div>
                        {!installed ? (
                          <button
                            type="button"
                            className="canvas-popover-action canvas-popover-action-add"
                            disabled={galleryBusyId !== null}
                            onClick={() => void onInstallBuiltinWidget(entry.package)}
                          >
                            {isBusy ? '安装中…' : requiresApproval ? '批准安装' : '+ 安装'}
                          </button>
                        ) : !onCanvas ? (
                          <button
                            type="button"
                            className="canvas-popover-action canvas-popover-action-add"
                            onClick={() => onAddWidgetToCanvas(entry.id)}
                          >
                            + 添加
                          </button>
                        ) : (
                          <span className="add-card-installed-tag">✓ 已上墙</span>
                        )}
                      </div>
                    );
                  })}
                </div>
              </section>
            </div>
          </div>
        )}

        <button
          type="button"
          className={`canvas-add-card-btn ${openPopover === 'add-card' ? 'active' : ''}`}
          aria-haspopup="dialog"
          aria-expanded={openPopover === 'add-card'}
          onClick={() => togglePopover('add-card')}
        >
          <span>+ 添加卡片</span>
          {availableInstalledCount > 0 && (
            <span className="add-card-count-badge">{availableInstalledCount}</span>
          )}
        </button>
      </div>
    </div>
  );
};
