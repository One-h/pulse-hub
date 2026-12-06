import React, { useEffect, useRef, useState } from 'react';
import type { EdgeDirection } from '../../generated/protocol';
import {
  EDGE_DIRECTION_META,
  EDGE_DIRECTIONS,
  EDGE_SIZE_MAX_PERCENT,
  EDGE_SIZE_MIN_PERCENT,
  formatHotkeyDisplay,
  HOTKEY_PRESETS,
  keyboardEventToHotkey,
} from '../../theme/desktopConfig';
import type { SettingsTabContext } from './types';

export const DesktopTab: React.FC<SettingsTabContext> = ({
  runtime,
  desktopSettings,
  hotkeyRegistered,
  hotkeyError,
  edgeHotkeys = null,
  edgeErrors = {},
  activeEdge = null,
  canvases,
  savingDesktop,
  applyDesktopPatch,
  applyEdgeSlotPatch,
  onSummonEdge,
  onSwitchCanvas,
  onCreateCanvas,
  onDeleteCanvas,
  onToggleWindowVisibility,
}) => {
  const [hotkeyDraft, setHotkeyDraft] = useState(desktopSettings.globalHotkey);
  const [recordingHotkey, setRecordingHotkey] = useState(false);
  const [edgeHotkeyDrafts, setEdgeHotkeyDrafts] = useState<Record<EdgeDirection, string>>(() => ({
    left: desktopSettings.edgeSummon.left.hotkey,
    right: desktopSettings.edgeSummon.right.hotkey,
    top: desktopSettings.edgeSummon.top.hotkey,
    bottom: desktopSettings.edgeSummon.bottom.hotkey,
  }));
  const [recordingEdge, setRecordingEdge] = useState<EdgeDirection | null>(null);
  const edgeInputRefs = useRef<Partial<Record<EdgeDirection, HTMLInputElement | null>>>({});
  const [newCanvasName, setNewCanvasName] = useState('');

  useEffect(() => {
    setHotkeyDraft(desktopSettings.globalHotkey);
  }, [desktopSettings.globalHotkey]);

  useEffect(() => {
    setEdgeHotkeyDrafts({
      left: desktopSettings.edgeSummon.left.hotkey,
      right: desktopSettings.edgeSummon.right.hotkey,
      top: desktopSettings.edgeSummon.top.hotkey,
      bottom: desktopSettings.edgeSummon.bottom.hotkey,
    });
  }, [desktopSettings.edgeSummon]);

  const handleHotkeyKeyDown: React.KeyboardEventHandler<HTMLInputElement> = (e) => {
    if (!recordingHotkey) return;
    e.preventDefault();
    e.stopPropagation();
    const combo = keyboardEventToHotkey(e);
    if (!combo) return;
    setHotkeyDraft(combo);
    setRecordingHotkey(false);
  };

  const handleEdgeHotkeyKeyDown = (
    dir: EdgeDirection,
    e: React.KeyboardEvent<HTMLInputElement>,
  ) => {
    if (recordingEdge !== dir) return;
    e.preventDefault();
    e.stopPropagation();
    const combo = keyboardEventToHotkey(e);
    if (!combo) return;
    setEdgeHotkeyDrafts((prev) => ({ ...prev, [dir]: combo }));
    setRecordingEdge(null);
  };

  return (
    <div className="settings-stack">
      <div className="settings-section-box">
        <div className="setting-row-between">
          <div className="token-inspector-title">全局快捷键呼出 / 隐藏</div>
          <span
            className={`hotkey-status-pill ${
              !desktopSettings.globalHotkeyEnabled
                ? 'muted'
                : runtime && !hotkeyRegistered
                  ? 'warn'
                  : 'ok'
            }`}
          >
            {!desktopSettings.globalHotkeyEnabled
              ? '已停用'
              : runtime
                ? hotkeyRegistered
                  ? `已注册 · ${formatHotkeyDisplay(desktopSettings.globalHotkey)}`
                  : '未注册 / 冲突'
                : `预览 · ${formatHotkeyDisplay(desktopSettings.globalHotkey)}`}
          </span>
        </div>

        <p className="modal-hint">
          在任意应用前后台或隐藏到系统托盘时，按下全局快捷键即可呼出或收起 Pulse Hub。
        </p>

        <label className="setting-toggle-row">
          <div className="setting-toggle-copy">
            <div className="setting-toggle-title">启用全局快捷键</div>
            <div className="setting-toggle-desc">
              当前配置：<code>{desktopSettings.globalHotkey}</code>（
              {formatHotkeyDisplay(desktopSettings.globalHotkey)}）
            </div>
          </div>
          <input
            type="checkbox"
            className="setting-switch"
            checked={desktopSettings.globalHotkeyEnabled}
            disabled={savingDesktop}
            onChange={(e) =>
              void applyDesktopPatch({ globalHotkeyEnabled: e.target.checked })
            }
          />
        </label>

        <div className="preset-row">
          {HOTKEY_PRESETS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              className={`chip-btn ${hotkeyDraft === preset.value ? 'chip-btn-active' : ''}`}
              title={preset.description}
              onClick={() => {
                setHotkeyDraft(preset.value);
                setRecordingHotkey(false);
                void applyDesktopPatch({
                  globalHotkeyEnabled: true,
                  globalHotkey: preset.value,
                });
              }}
            >
              {preset.label}
            </button>
          ))}
        </div>

        <div className="input-row">
          <input
            value={recordingHotkey ? '请按下组合键（如 Alt+Space）…' : hotkeyDraft}
            onFocus={() => setRecordingHotkey(true)}
            onBlur={() => setRecordingHotkey(false)}
            onKeyDown={handleHotkeyKeyDown}
            onChange={(e) => {
              if (!recordingHotkey) setHotkeyDraft(e.target.value);
            }}
            placeholder="如 CommandOrControl+Shift+P 或 Alt+Space"
            aria-label="全局快捷键输入"
          />
          <button
            type="button"
            className="ghost-btn"
            onClick={() => setRecordingHotkey((prev) => !prev)}
          >
            {recordingHotkey ? '取消录制' : '按键录制'}
          </button>
          <button
            type="button"
            className="primary-btn"
            disabled={savingDesktop || !hotkeyDraft.trim()}
            onClick={() =>
              void applyDesktopPatch({
                globalHotkeyEnabled: true,
                globalHotkey: hotkeyDraft.trim(),
              })
            }
          >
            应用
          </button>
        </div>

        {hotkeyError && <div className="canvas-card-error">{hotkeyError}</div>}
      </div>

      <div className="settings-section-box" data-testid="edge-summon-section">
        <div className="setting-row-between">
          <div className="token-inspector-title">四向贴边全局呼出（Directional Edge Summon）</div>
          {activeEdge && onSummonEdge && (
            <button
              type="button"
              className="ghost-btn"
              onClick={() => onSummonEdge(null)}
            >
              恢复常规居中窗口
            </button>
          )}
        </div>

        <p className="modal-hint">
          为当前鼠标所在显示器的左 / 右 / 上 / 下边缘独立配置快捷键、绑定画布与尺寸比例；单窗口复用无额外内存开销，默认关闭以避免与 IDE 快捷键冲突。
        </p>

        <div className="edge-summon-grid">
          {EDGE_DIRECTIONS.map((dir) => {
            const meta = EDGE_DIRECTION_META[dir];
            const slot = desktopSettings.edgeSummon[dir];
            const draft = edgeHotkeyDrafts[dir] ?? slot.hotkey;
            const regStatus = edgeHotkeys?.[dir];
            const slotError = edgeErrors[dir] ?? regStatus?.error ?? null;
            const isRecording = recordingEdge === dir;
            const isCurrentEdge = activeEdge === dir;

            const statusTone = !slot.enabled
              ? 'muted'
              : runtime && regStatus && !regStatus.registered
                ? 'warn'
                : 'ok';
            const statusLabel = !slot.enabled
              ? '已停用'
              : runtime
                ? regStatus?.registered
                  ? `已注册 · ${formatHotkeyDisplay(slot.hotkey)}`
                  : '未注册 / 冲突'
                : `预览 · ${formatHotkeyDisplay(slot.hotkey || meta.defaultHotkey)}`;

            return (
              <div
                key={dir}
                className={`edge-slot-card ${slot.enabled ? 'enabled' : ''} ${
                  isCurrentEdge ? 'active-edge' : ''
                }`}
                data-edge-slot={dir}
              >
                <div className="edge-slot-header">
                  <div className="edge-slot-title-group">
                    <span className="edge-slot-glyph" aria-hidden="true">
                      {meta.glyph}
                    </span>
                    <div>
                      <div className="setting-toggle-title">
                        <span>{meta.label}</span>
                        {isCurrentEdge && <span className="theme-active-pill">当前贴边</span>}
                      </div>
                      <div className="edge-slot-desc">{meta.description}</div>
                    </div>
                  </div>

                  <div className="edge-slot-header-actions">
                    <span className={`hotkey-status-pill ${statusTone}`}>{statusLabel}</span>
                    {onSummonEdge && (
                      <button
                        type="button"
                        className="ghost-btn edge-test-btn"
                        onClick={() => onSummonEdge(dir)}
                        title={`立即测试${meta.label}呼出`}
                      >
                        试呼出
                      </button>
                    )}
                    <input
                      type="checkbox"
                      className="setting-switch"
                      aria-label={`启用${meta.label}`}
                      checked={slot.enabled}
                      onChange={(e) =>
                        void applyEdgeSlotPatch(dir, {
                          enabled: e.target.checked,
                          hotkey: draft.trim() || meta.defaultHotkey,
                        })
                      }
                    />
                  </div>
                </div>

                <div className="input-row">
                  <input
                    ref={(el) => {
                      edgeInputRefs.current[dir] = el;
                    }}
                    value={isRecording ? '请按下组合键（如 ⌘⌥←）…' : draft}
                    onFocus={() => setRecordingEdge(dir)}
                    onBlur={() => setRecordingEdge((cur) => (cur === dir ? null : cur))}
                    onKeyDown={(e) => handleEdgeHotkeyKeyDown(dir, e)}
                    onChange={(e) => {
                      if (!isRecording) {
                        const val = e.target.value;
                        setEdgeHotkeyDrafts((prev) => ({ ...prev, [dir]: val }));
                      }
                    }}
                    placeholder={`如 ${meta.defaultHotkey}`}
                    aria-label={`${meta.label}快捷键输入`}
                  />
                  <button
                    type="button"
                    className="ghost-btn"
                    onClick={() => {
                      if (isRecording) {
                        setRecordingEdge(null);
                      } else {
                        setRecordingEdge(dir);
                        edgeInputRefs.current[dir]?.focus();
                      }
                    }}
                  >
                    {isRecording ? '取消' : '录制'}
                  </button>
                  <button
                    type="button"
                    className="primary-btn"
                    disabled={savingDesktop || !draft.trim()}
                    onClick={() =>
                      void applyEdgeSlotPatch(dir, {
                        enabled: true,
                        hotkey: draft.trim(),
                      })
                    }
                  >
                    应用
                  </button>
                </div>

                <div className="edge-slot-controls">
                  <label className="edge-control-field">
                    <span className="edge-control-label">绑定画布</span>
                    <select
                      className="edge-select"
                      aria-label={`${meta.label}绑定画布`}
                      value={
                        canvases.some((c) => c.id === slot.canvasId) ? slot.canvasId : 'default'
                      }
                      onChange={(e) =>
                        void applyEdgeSlotPatch(dir, { canvasId: e.target.value })
                      }
                    >
                      {canvases.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                  </label>

                  <label className="edge-control-field">
                    <span className="edge-control-label">
                      {meta.axisLabel}：<code>{slot.sizePercent}%</code>
                    </span>
                    <input
                      type="range"
                      className="edge-range"
                      min={EDGE_SIZE_MIN_PERCENT}
                      max={EDGE_SIZE_MAX_PERCENT}
                      step={1}
                      aria-label={`${meta.label}${meta.axisLabel}`}
                      value={slot.sizePercent}
                      onChange={(e) =>
                        void applyEdgeSlotPatch(dir, {
                          sizePercent: Number(e.target.value),
                        })
                      }
                    />
                  </label>
                </div>

                <div className="edge-toggle-pair">
                  <label className="edge-mini-check">
                    <input
                      type="checkbox"
                      checked={slot.autoHideOnBlur}
                      onChange={(e) =>
                        void applyEdgeSlotPatch(dir, {
                          autoHideOnBlur: e.target.checked,
                        })
                      }
                    />
                    <span>失焦自动收起（置顶时不收起）</span>
                  </label>

                  <label className="edge-mini-check">
                    <input
                      type="checkbox"
                      checked={slot.autoAdaptLayout}
                      onChange={(e) =>
                        void applyEdgeSlotPatch(dir, {
                          autoAdaptLayout: e.target.checked,
                        })
                      }
                    />
                    <span>贴边自动适配视口 / 单列排布</span>
                  </label>
                </div>

                {slotError && <div className="canvas-card-error edge-slot-error">{slotError}</div>}
              </div>
            );
          })}
        </div>
      </div>

      <div className="settings-section-box">
        <div className="setting-row-between">
          <div className="token-inspector-title">系统托盘与画布快速切换</div>
          <button
            type="button"
            className="ghost-btn"
            onClick={onToggleWindowVisibility}
            disabled={!runtime}
            title="仅在桌面端有效：隐藏到系统托盘并冻结 Canvas Worker"
          >
            隐藏到托盘测试
          </button>
        </div>
        <p className="modal-hint">
          托盘左键点击快速切换主窗口显隐；右键菜单支持「显示/隐藏主窗口」、「快速切换画布」、「窗口置顶」、「无边框玻璃态」与「退出」。
        </p>

        <div className="canvas-manage-list">
          {canvases.map((c) => {
            const isActive = c.id === desktopSettings.activeCanvasId;
            return (
              <div key={c.id} className={`secret-row ${isActive ? 'canvas-row-active' : ''}`}>
                <button
                  type="button"
                  className="canvas-row-select"
                  onClick={() => onSwitchCanvas(c.id)}
                >
                  <span>{c.name}</span>
                  <code className="canvas-row-id">{c.id}</code>
                  {isActive && <span className="theme-active-pill">当前</span>}
                </button>
                {c.id !== 'default' && (
                  <button
                    type="button"
                    className="danger-btn"
                    onClick={() => onDeleteCanvas(c.id)}
                  >
                    删除
                  </button>
                )}
              </div>
            );
          })}
        </div>

        <form
          className="secret-form"
          onSubmit={(e) => {
            e.preventDefault();
            const trimmed = newCanvasName.trim();
            if (!trimmed) return;
            onCreateCanvas(trimmed);
            setNewCanvasName('');
          }}
        >
          <input
            value={newCanvasName}
            onChange={(e) => setNewCanvasName(e.target.value)}
            placeholder="新建画布名称，如：值班监控"
            aria-label="新建画布名称"
          />
          <button type="submit" className="primary-btn" disabled={!newCanvasName.trim()}>
            新建画布
          </button>
        </form>
      </div>
    </div>
  );
};
