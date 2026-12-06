import React from 'react';
import { THEME_LIST, type DesignTokens, type ThemeId } from '../theme/tokens';

interface SettingsModalProps {
  open: boolean;
  activeTheme: DesignTokens;
  onSelectTheme: (id: ThemeId) => void;
  onClose: () => void;
}

export const SettingsModal: React.FC<SettingsModalProps> = ({
  open,
  activeTheme,
  onSelectTheme,
  onClose,
}) => {
  if (!open) return null;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card modal-card-wide" onClick={(e) => e.stopPropagation()}>
        <div className="drawer-header">
          <div>
            <strong>外观与 Design Tokens</strong>
            <div className="modal-subtitle">
              卡片默认优先消费当前主题的颜色、字体、圆角与边距 Token，亦可在卡片内显式覆盖。
            </div>
          </div>
          <button type="button" className="icon-btn" onClick={onClose}>
            ✕
          </button>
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
                    <span
                      className="theme-preview-bar"
                      style={{ background: theme.colors.accent }}
                    />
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

        <div className="token-inspector">
          <div className="token-inspector-title">当前生效 Token 概览（注入 CSS 变量 & Canvas Worker <code>meta.tokens</code>）</div>
          <div className="token-chip-grid">
            <span>--ph-accent: <code>{activeTheme.colors.accent}</code></span>
            <span>--ph-surface: <code>{activeTheme.colors.surface}</code></span>
            <span>--ph-space-md: <code>{activeTheme.spacing.md}px</code></span>
            <span>--ph-radius-md: <code>{activeTheme.radii.md}px</code></span>
          </div>
        </div>
      </div>
    </div>
  );
};
