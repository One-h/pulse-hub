import React from 'react';
import { globalHtmlSandboxPool } from '../../canvas-runtime/HtmlSandboxPool';
import { THEME_LIST } from '../../theme/tokens';
import type { SettingsTabContext } from './types';

export const AppearanceTab: React.FC<SettingsTabContext> = ({
  activeTheme,
  desktopSettings,
  pulseTopologyEnabled = true,
  savingDesktop,
  applyDesktopPatch,
  onSelectTheme,
  onTogglePulseTopology,
}) => (
  <div className="settings-stack">
    <div className="settings-section-box">
      <div className="token-inspector-title">悬浮窗形态与行为</div>

      <label className="setting-toggle-row">
        <div className="setting-toggle-copy">
          <div className="setting-toggle-title">
            窗口置顶（Always-on-Top）
            {desktopSettings.alwaysOnTop && <span className="theme-active-pill">已置顶</span>}
          </div>
          <div className="setting-toggle-desc">
            保持 Pulse Hub 悬浮在其他应用窗口之上，重启自动恢复置顶状态。
          </div>
        </div>
        <input
          type="checkbox"
          className="setting-switch"
          checked={desktopSettings.alwaysOnTop}
          disabled={savingDesktop}
          onChange={(e) => void applyDesktopPatch({ alwaysOnTop: e.target.checked })}
        />
      </label>

      <label className="setting-toggle-row">
        <div className="setting-toggle-copy">
          <div className="setting-toggle-title">
            无边框半透明玻璃态（Frameless Glass）
            {desktopSettings.framelessGlass && <span className="theme-active-pill">已启用</span>}
          </div>
          <div className="setting-toggle-desc">
            隐藏系统标题栏并启用桌面磨砂半透明背景；悬停窗口最顶部可唤醒拖拽与窗口控制栏，亦可按住顶部 Dock 空白区拖动。
          </div>
        </div>
        <input
          type="checkbox"
          className="setting-switch"
          checked={desktopSettings.framelessGlass}
          disabled={savingDesktop}
          onChange={(e) => void applyDesktopPatch({ framelessGlass: e.target.checked })}
        />
      </label>

      <label className="setting-toggle-row">
        <div className="setting-toggle-copy">
          <div className="setting-toggle-title">关闭主窗口最小化至系统托盘</div>
          <div className="setting-toggle-desc">
            隐藏至托盘时不退出本地服务，自动冻结 Canvas Worker（0 FPS）并降频非高优数据源。
          </div>
        </div>
        <input
          type="checkbox"
          className="setting-switch"
          checked={desktopSettings.closeToTray}
          disabled={savingDesktop}
          onChange={(e) => void applyDesktopPatch({ closeToTray: e.target.checked })}
        />
      </label>

      <label className="setting-toggle-row">
        <div className="setting-toggle-copy">
          <div className="setting-toggle-title">
            Event Bus 脉冲连线（拓扑流光）
            {pulseTopologyEnabled && <span className="theme-active-pill">已开启</span>}
          </div>
          <div className="setting-toggle-desc">
            当事件总线产生实时推送或卡片联动时，在背景画布自动绘制克制的流光脉冲连线；静止时保持 0 FPS，并遵循系统减弱动画偏好。
          </div>
        </div>
        <input
          type="checkbox"
          className="setting-switch"
          aria-label="Event Bus 脉冲连线"
          checked={pulseTopologyEnabled}
          onChange={(e) => onTogglePulseTopology?.(e.target.checked)}
        />
      </label>

      <div className="setting-toggle-row">
        <div className="setting-toggle-copy">
          <div className="setting-toggle-title">
            HTML 沙箱活跃并发上限（全局池）
            <span className="theme-active-pill">
              活跃 {globalHtmlSandboxPool.activeCount()} / {desktopSettings.maxActiveHtmlSandboxes}
            </span>
          </div>
          <div className="setting-toggle-desc">
            限制同时存活的隔离 <code>html-sandbox</code> 微应用数量，超出后按 LRU 自动休眠释放内存。
          </div>
        </div>
        <div className="preset-row preset-row-nowrap">
          {[2, 4, 6, 8].map((limit) => (
            <button
              key={limit}
              type="button"
              className={`chip-btn ${
                desktopSettings.maxActiveHtmlSandboxes === limit ? 'chip-btn-active' : ''
              }`}
              disabled={savingDesktop}
              onClick={() => void applyDesktopPatch({ maxActiveHtmlSandboxes: limit })}
            >
              {limit}
            </button>
          ))}
        </div>
      </div>
    </div>

    <div className="theme-grid">
      {THEME_LIST.map((theme) => {
        const isSelected = theme.id === activeTheme.id;
        return (
          <button
            key={theme.id}
            type="button"
            className={`theme-option ${isSelected ? 'selected' : ''}`}
            onClick={() => onSelectTheme(theme.id)}
          >
            <div
              className="theme-preview-box"
              style={{
                background: theme.colors.canvasBg,
                borderColor: theme.colors.borderStrong,
              }}
            >
              <div
                className="theme-preview-card"
                style={{
                  background: theme.colors.surface,
                  borderColor: theme.colors.border,
                }}
              >
                <span className="theme-preview-bar" style={{ background: theme.colors.accent }} />
                <span className="theme-preview-line" style={{ background: theme.colors.textPrimary }} />
                <span
                  className="theme-preview-line short"
                  style={{ background: theme.colors.textMuted }}
                />
              </div>
            </div>
            <div className="theme-option-meta">
              <div className="theme-option-title">
                <span>{theme.name}</span>
                {isSelected && <span className="theme-active-pill">当前</span>}
              </div>
              <div className="theme-option-desc">{theme.description}</div>
              <div className="swatch-row">
                {[
                  theme.colors.surface,
                  theme.colors.accent,
                  theme.colors.success,
                  theme.colors.warning,
                  theme.colors.danger,
                ].map((c, idx) => (
                  <span key={idx} className="swatch-dot" style={{ background: c }} />
                ))}
              </div>
            </div>
          </button>
        );
      })}
    </div>

    <div className="token-inspector">
      <div className="token-inspector-title">
        当前生效 Design Tokens（注入 CSS 变量 & Canvas Worker <code>meta.tokens</code>）
      </div>
      <div className="token-chip-grid">
        <span>--ph-accent: <code>{activeTheme.colors.accent}</code></span>
        <span>--ph-surface: <code>{activeTheme.colors.surface}</code></span>
        <span>--ph-space-md: <code>{activeTheme.spacing.md}px</code></span>
        <span>--ph-radius-md: <code>{activeTheme.radii.md}px</code></span>
      </div>
    </div>
  </div>
);
