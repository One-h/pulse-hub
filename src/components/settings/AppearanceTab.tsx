import React from 'react';
import { globalHtmlSandboxPool } from '../../canvas-runtime/HtmlSandboxPool';
import { useDeveloperMode } from '../../theme/developerMode';
import { THEME_LIST } from '../../theme/tokens';
import { UI_COPY } from '../../theme/uiCopy';
import { InfoTip } from '../ui/InfoTip';
import type { SettingsTabContext } from './types';

export const AppearanceTab: React.FC<SettingsTabContext> = ({
  activeTheme,
  desktopSettings,
  pulseTopologyEnabled = true,
  developerMode,
  savingDesktop,
  applyDesktopPatch,
  onSelectTheme,
  onTogglePulseTopology,
  onToggleDeveloperMode,
}) => {
  const isDevMode = useDeveloperMode(developerMode);

  return (
    <div className="settings-stack">
      <div className="settings-section-box">
        <div className="token-inspector-title">窗口外观与行为</div>

        <label className="setting-toggle-row">
          <div className="setting-toggle-copy">
            <div className="setting-toggle-title">
              窗口置顶
              {desktopSettings.alwaysOnTop && <span className="theme-active-pill">已置顶</span>}
            </div>
            <div className="setting-toggle-desc">让窗口保持悬浮在其他应用上方</div>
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
              无边框玻璃态
              <InfoTip text="隐藏系统标题栏；悬停窗口最顶部可显示控制栏，也可拖动顶部空白处移动窗口。" />
              {desktopSettings.framelessGlass && <span className="theme-active-pill">已启用</span>}
            </div>
            <div className="setting-toggle-desc">隐藏系统标题栏并启用桌面半透明质感</div>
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
            <div className="setting-toggle-title">关闭窗口时最小化到托盘</div>
            <div className="setting-toggle-desc">隐藏到系统托盘并自动暂停后台卡片以节省功耗</div>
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
              实时脉冲连线
              <InfoTip text="遵循系统减弱动画设置；画布静止时不消耗渲染性能。" />
              {pulseTopologyEnabled && <span className="theme-active-pill">已开启</span>}
            </div>
            <div className="setting-toggle-desc">卡片收到新数据时在背景展示流光连线</div>
          </div>
          <input
            type="checkbox"
            className="setting-switch"
            aria-label="实时脉冲连线"
            checked={pulseTopologyEnabled}
            onChange={(e) => onTogglePulseTopology?.(e.target.checked)}
          />
        </label>

        <label className="setting-toggle-row">
          <div className="setting-toggle-copy">
            <div className="setting-toggle-title">
              {UI_COPY.developerMode.label}
              <InfoTip text={UI_COPY.developerMode.tooltip} />
              {isDevMode && <span className="theme-active-pill">已开启</span>}
            </div>
            <div className="setting-toggle-desc">{UI_COPY.developerMode.shortDesc}</div>
          </div>
          <input
            type="checkbox"
            className="setting-switch"
            data-testid="developer-mode-toggle"
            aria-label={UI_COPY.developerMode.label}
            checked={isDevMode}
            onChange={(e) => onToggleDeveloperMode?.(e.target.checked)}
          />
        </label>

        {isDevMode && (
          <div className="setting-toggle-row" data-testid="dev-sandbox-pool-setting">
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
        )}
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
                  <span
                    className="theme-preview-line"
                    style={{ background: theme.colors.textPrimary }}
                  />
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

      {isDevMode && (
        <div className="token-inspector" data-testid="dev-token-inspector">
          <div className="token-inspector-title">
            当前生效 Design Tokens（注入 CSS 变量 & Canvas Worker <code>meta.tokens</code>）
          </div>
          <div className="token-chip-grid">
            <span>
              --ph-accent: <code>{activeTheme.colors.accent}</code>
            </span>
            <span>
              --ph-surface: <code>{activeTheme.colors.surface}</code>
            </span>
            <span>
              --ph-space-md: <code>{activeTheme.spacing.md}px</code>
            </span>
            <span>
              --ph-radius-md: <code>{activeTheme.radii.md}px</code>
            </span>
            <span>
              --ph-font-mono: <code>{activeTheme.typography.fontMono.split(',')[0]}</code>
            </span>
          </div>
        </div>
      )}
    </div>
  );
};
