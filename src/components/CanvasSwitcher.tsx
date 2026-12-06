import React, { useState } from 'react';
import { isLayoutVisibleOnCanvas } from '../canvas-runtime/canvasSync';
import type { CanvasInfo, WidgetBundleDto } from '../generated/protocol';

interface CanvasSwitcherProps {
  canvases: CanvasInfo[];
  activeCanvasId: string;
  bundles: WidgetBundleDto[];
  onSelectCanvas: (canvasId: string) => void;
  onCreateCanvas: (name: string) => void;
  onRenameCanvas: (canvasId: string, name: string) => void;
  onDeleteCanvas: (canvasId: string) => void;
  onAddWidgetToCanvas: (widgetId: string) => void;
  onRemoveWidgetFromCanvas: (widgetId: string) => void;
}

export const CanvasSwitcher: React.FC<CanvasSwitcherProps> = ({
  canvases,
  activeCanvasId,
  bundles,
  onSelectCanvas,
  onCreateCanvas,
  onRenameCanvas,
  onDeleteCanvas,
  onAddWidgetToCanvas,
  onRemoveWidgetFromCanvas,
}) => {
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState('');
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [pickerOpen, setPickerOpen] = useState(false);

  const submitCreate = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newName.trim();
    if (!trimmed) return;
    onCreateCanvas(trimmed);
    setNewName('');
    setCreating(false);
  };

  const startRename = (canvas: CanvasInfo) => {
    setRenamingId(canvas.id);
    setRenameValue(canvas.name);
    setCreating(false);
    setPickerOpen(false);
  };

  const submitRename = (e: React.FormEvent) => {
    e.preventDefault();
    if (!renamingId) return;
    const trimmed = renameValue.trim();
    if (trimmed) {
      onRenameCanvas(renamingId, trimmed);
    }
    setRenamingId(null);
    setRenameValue('');
  };

  const availableCount = bundles.filter(
    (b) => !isLayoutVisibleOnCanvas(b.layout, activeCanvasId),
  ).length;

  return (
    <div className="canvas-switcher-wrap" onPointerDown={(e) => e.stopPropagation()}>
      {pickerOpen && (
        <div className="canvas-widget-popover" role="dialog" aria-label="添加卡片到当前画布">
          <div className="canvas-popover-header">
            <span>管理当前画布卡片</span>
            <button
              type="button"
              className="icon-btn"
              onClick={() => setPickerOpen(false)}
              title="关闭"
            >
              ✕
            </button>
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
                      <span className="canvas-popover-kind">{b.package.manifest.renderer}</span>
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
        </div>
      )}

      <div className="canvas-switcher-pill" role="tablist" aria-label="画布切换">
        {canvases.map((canvas) => {
          const isActive = canvas.id === activeCanvasId;
          const isCustom = canvas.id !== 'default';
          const isRenaming = renamingId === canvas.id;

          if (isRenaming) {
            return (
              <form
                key={canvas.id}
                className="canvas-inline-form"
                onSubmit={submitRename}
              >
                <input
                  className="canvas-inline-input"
                  value={renameValue}
                  autoFocus
                  onChange={(e) => setRenameValue(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') {
                      setRenamingId(null);
                    }
                  }}
                  onBlur={() => setRenamingId(null)}
                  aria-label="重命名画布"
                />
              </form>
            );
          }

          return (
            <div
              key={canvas.id}
              className={`canvas-tab-group ${isActive ? 'active' : ''}`}
            >
              <button
                type="button"
                role="tab"
                aria-selected={isActive}
                className="canvas-tab-btn"
                onClick={() => {
                  onSelectCanvas(canvas.id);
                  setPickerOpen(false);
                }}
                onDoubleClick={() => {
                  if (isCustom) startRename(canvas);
                }}
              >
                {canvas.name}
              </button>
              {isCustom && isActive && (
                <div className="canvas-tab-actions">
                  <button
                    type="button"
                    className="canvas-tab-mini"
                    title="重命名画布"
                    onClick={() => startRename(canvas)}
                  >
                    ✎
                  </button>
                  <button
                    type="button"
                    className="canvas-tab-mini canvas-tab-mini-danger"
                    title="删除画布"
                    onClick={() => onDeleteCanvas(canvas.id)}
                  >
                    ×
                  </button>
                </div>
              )}
            </div>
          );
        })}

        {creating ? (
          <form className="canvas-inline-form" onSubmit={submitCreate}>
            <input
              className="canvas-inline-input"
              placeholder="新画布名称…"
              value={newName}
              autoFocus
              onChange={(e) => setNewName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  setCreating(false);
                  setNewName('');
                }
              }}
              aria-label="新画布名称"
            />
            <button type="submit" className="canvas-inline-submit" disabled={!newName.trim()}>
              创建
            </button>
          </form>
        ) : (
          <button
            type="button"
            className="canvas-add-tab-btn"
            title="新建画布"
            onClick={() => {
              setCreating(true);
              setPickerOpen(false);
              setRenamingId(null);
            }}
          >
            +
          </button>
        )}

        <span className="zoom-sep" />

        <button
          type="button"
          className={`canvas-add-card-btn ${pickerOpen ? 'active' : ''}`}
          onClick={() => {
            setPickerOpen((prev) => !prev);
            setCreating(false);
          }}
        >
          + 添加卡片{availableCount > 0 ? ` (${availableCount})` : ''}
        </button>
      </div>
    </div>
  );
};
