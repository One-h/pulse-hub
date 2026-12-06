import React, { useEffect, useRef, useState } from 'react';
import type { CanvasInfo } from '../generated/protocol';
import { isMacPlatform } from '../theme/desktopConfig';

interface CanvasSwitcherProps {
  canvases: CanvasInfo[];
  activeCanvasId: string;
  onSelectCanvas: (canvasId: string) => void;
  onCreateCanvas: (name: string) => void;
  onRenameCanvas: (canvasId: string, name: string) => void;
  onDeleteCanvas: (canvasId: string) => void;
  onInteraction?: () => void;
}

export const CanvasSwitcher: React.FC<CanvasSwitcherProps> = ({
  canvases,
  activeCanvasId,
  onSelectCanvas,
  onCreateCanvas,
  onRenameCanvas,
  onDeleteCanvas,
  onInteraction,
}) => {
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState('');
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const tabRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const shortcutPrefix = isMacPlatform() ? '⌘' : 'Ctrl+';

  useEffect(() => {
    const activeEl = tabRefs.current[activeCanvasId];
    if (activeEl && typeof activeEl.scrollIntoView === 'function') {
      activeEl.scrollIntoView({ behavior: 'smooth', inline: 'nearest', block: 'nearest' });
    }
  }, [activeCanvasId, canvases.length]);

  const submitCreate = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newName.trim();
    if (!trimmed) return;
    onCreateCanvas(trimmed);
    setNewName('');
    setCreating(false);
  };

  const startRename = (canvas: CanvasInfo) => {
    onInteraction?.();
    setRenamingId(canvas.id);
    setRenameValue(canvas.name);
    setCreating(false);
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

  const handleTabStripWheel: React.WheelEventHandler<HTMLDivElement> = (e) => {
    e.stopPropagation();
    const el = scrollRef.current;
    if (!el || el.scrollWidth <= el.clientWidth) return;
    if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
      el.scrollLeft += e.deltaY;
    }
  };

  return (
    <div
      className="canvas-switcher-wrap"
      onPointerDown={(e) => e.stopPropagation()}
      onWheel={(e) => e.stopPropagation()}
    >
      <div className="canvas-switcher-pill">
        <div
          ref={scrollRef}
          className="canvas-tab-scroll"
          role="tablist"
          aria-label="画布切换"
          onWheel={handleTabStripWheel}
        >
          {canvases.map((canvas, idx) => {
            const isActive = canvas.id === activeCanvasId;
            const isCustom = canvas.id !== 'default';
            const isRenaming = renamingId === canvas.id;
            const shortcutHint = idx < 9 ? `${shortcutPrefix}${idx + 1}` : null;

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
                ref={(el) => {
                  tabRefs.current[canvas.id] = el;
                }}
                className={`canvas-tab-group ${isActive ? 'active' : ''}`}
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  className="canvas-tab-btn"
                  title={
                    shortcutHint
                      ? `切换到「${canvas.name}」 (${shortcutHint})`
                      : `切换到「${canvas.name}」`
                  }
                  onClick={() => {
                    onInteraction?.();
                    onSelectCanvas(canvas.id);
                  }}
                  onDoubleClick={() => {
                    if (isCustom) startRename(canvas);
                  }}
                >
                  {idx < 9 && (
                    <span className="canvas-tab-index" aria-hidden="true">
                      {idx + 1}
                    </span>
                  )}
                  <span className="canvas-tab-label">{canvas.name}</span>
                </button>
                {isCustom && isActive && (
                  <div className="canvas-tab-actions">
                    <button
                      type="button"
                      className="canvas-tab-mini"
                      title="重命名画布"
                      aria-label={`重命名画布 ${canvas.name}`}
                      onClick={() => startRename(canvas)}
                    >
                      ✎
                    </button>
                    <button
                      type="button"
                      className="canvas-tab-mini canvas-tab-mini-danger"
                      title="删除画布"
                      aria-label={`删除画布 ${canvas.name}`}
                      onClick={() => onDeleteCanvas(canvas.id)}
                    >
                      ×
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>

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
            <button
              type="button"
              className="canvas-tab-mini"
              title="取消"
              aria-label="取消新建画布"
              onClick={() => {
                setCreating(false);
                setNewName('');
              }}
            >
              ✕
            </button>
          </form>
        ) : (
          <button
            type="button"
            className="canvas-add-tab-btn"
            title="新建画布"
            aria-label="新建画布"
            onClick={() => {
              onInteraction?.();
              setCreating(true);
              setRenamingId(null);
            }}
          >
            +
          </button>
        )}
      </div>
    </div>
  );
};
