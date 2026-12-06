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
import { useDeveloperMode } from '../../theme/developerMode';
import { formatErrorFeedback } from '../../theme/errorFeedback';
import { InfoTip } from '../ui/InfoTip';
import type { SettingsTabContext } from './types';

export const DesktopTab: React.FC<SettingsTabContext> = ({
  runtime,
  desktopSettings,
  hotkeyRegistered,
  hotkeyError,
  edgeHotkeys = null,
  edgeErrors = {},
  activeEdge = null,
  developerMode,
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
  const isDevMode = useDeveloperMode(developerMode);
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

        <p className="modal-hint">随时随地用快捷键呼出或收起悬浮面板。</p>

        <label className="setting-toggle-row">
          <div className="setting-toggle-copy">
            <div className="setting-toggle-title">启用全局快捷键</div>
            <div className="setting-toggle-desc">
              当前快捷键：{formatHotkeyDisplay(desktopSettings.globalHotkey)}
              {isDevMode && (
                <>
                  {' '}
                  (<code>{desktopSettings.globalHotkey}</code>)
                </>
              )}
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
            placeholder="如 ⌘⇧P 或 Alt+Space"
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

        {hotkeyError && (
          <div className="canvas-card-error" title={isDevMode ? hotkeyError : undefined}>
            {isDevMode ? hotkeyError : formatErrorFeedback('快捷键设置失败', hotkeyError).summary}
          </div>
        )}
      </div>

      <div className="settings-section-box" data-testid="edge-summon-section">
        <div className="setting-row-between">
          <div className="token-inspector-title" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <span>四向贴边呼出</span>
            <InfoTip text="单窗口复用运行无额外开销，默认关闭以避免与常用编辑器快捷键冲突。" />
          </div>
          {activeEdge && onSummonEdge && (
            <button
              type="button"
              className="ghost-btn"
              onClick={() => onSummonEdge(null)}
            >
              恢复居中窗口
            </button>
          )}
        </div>

        <p className="modal-hint">从屏幕四边快捷键滑出指定画布。</p>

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
                    placeholder={isDevMode ? `如 ${meta.defaultHotkey}` : `如 ${formatHotkeyDisplay(meta.defaultHotkey)}`}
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

                {slotError && (
                  <div className="canvas-card-error edge-slot-error" title={isDevMode ? slotError : undefined}>
                    {isDevMode ? slotError : formatErrorFeedback('贴边快捷键设置失败', slotError).summary}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      <div className="settings-section-box">
        <div className="setting-row-between">
          <div className="token-inspector-title" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <span>系统托盘与画布切换</span>
            <InfoTip text="点击托盘图标可快速显隐主窗口，右键菜单支持切换画布、置顶与退出。" />
          </div>
          <button
            type="button"
            className="ghost-btn"
            onClick={onToggleWindowVisibility}
            disabled={!runtime}
            title="仅在桌面应用中有效：最小化到系统托盘"
          >
            隐藏到托盘测试
          </button>
        </div>
        <p className="modal-hint">管理多个工作区画布或快速切换显示。</p>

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
                  {isDevMode && <code className="canvas-row-id">{c.id}</code>}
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
