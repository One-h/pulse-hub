import React, { useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { globalHtmlSandboxPool } from '../canvas-runtime/HtmlSandboxPool';
import type {
  CanvasInfo,
  DesktopSettings,
  RuntimeInfo,
  WidgetPackage,
} from '../generated/protocol';
import type { AgentPreference, DetectedAcpAgent } from '../theme/agentConfig';
import {
  formatHotkeyDisplay,
  HOTKEY_PRESETS,
  keyboardEventToHotkey,
} from '../theme/desktopConfig';
import { THEME_LIST, type DesignTokens, type ThemeId } from '../theme/tokens';

import { WidgetGallery } from './WidgetGallery';

export type SettingsTab = 'appearance' | 'desktop' | 'examples' | 'agent' | 'extensions' | 'debug';

interface SettingsModalProps {
  open: boolean;
  tab: SettingsTab;
  runtime: RuntimeInfo | null;
  activeTheme: DesignTokens;
  desktopSettings: DesktopSettings;
  hotkeyRegistered: boolean;
  hotkeyError: string | null;
  canvases: CanvasInfo[];
  agents: DetectedAcpAgent[];
  agentPref: AgentPreference;
  installedWidgetIds: Set<string>;
  galleryBusyId: string | null;
  onSelectTab: (tab: SettingsTab) => void;
  onSelectTheme: (id: ThemeId) => void;
  onUpdateDesktopSettings: (next: DesktopSettings) => Promise<boolean>;
  onSwitchCanvas: (canvasId: string) => void;
  onCreateCanvas: (name: string) => void;
  onDeleteCanvas: (canvasId: string) => void;
  onToggleWindowVisibility: () => void;
  onChangeAgentPref: (pref: AgentPreference) => void;
  onDisconnectAgent: () => void;
  onInstallBuiltinWidget: (pkg: WidgetPackage) => Promise<void>;
  onInstallAllBuiltinWidgets: (pkgs: WidgetPackage[]) => Promise<void>;
  onRemoveBuiltinWidget: (widgetId: string) => Promise<void>;
  onWidgetInstalled: () => void;
  onSimulatePush: () => void;
  onNotify: (msg: string) => void;
  onClose: () => void;
}

export const SettingsModal: React.FC<SettingsModalProps> = ({
  open,
  tab,
  runtime,
  activeTheme,
  desktopSettings,
  hotkeyRegistered,
  hotkeyError,
  canvases,
  agents,
  agentPref,
  installedWidgetIds,
  galleryBusyId,
  onSelectTab,
  onSelectTheme,
  onUpdateDesktopSettings,
  onSwitchCanvas,
  onCreateCanvas,
  onDeleteCanvas,
  onToggleWindowVisibility,
  onChangeAgentPref,
  onDisconnectAgent,
  onInstallBuiltinWidget,
  onInstallAllBuiltinWidgets,
  onRemoveBuiltinWidget,
  onWidgetInstalled,
  onSimulatePush,
  onNotify,
  onClose,
}) => {
  const [hotkeyDraft, setHotkeyDraft] = useState(desktopSettings.globalHotkey);
  const [recordingHotkey, setRecordingHotkey] = useState(false);
  const [savingDesktop, setSavingDesktop] = useState(false);
  const [newCanvasName, setNewCanvasName] = useState('');
  const bodyRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setHotkeyDraft(desktopSettings.globalHotkey);
  }, [desktopSettings.globalHotkey]);

  useEffect(() => {
    if (open && bodyRef.current) {
      bodyRef.current.scrollTop = 0;
    }
  }, [open, tab]);

  // Secrets state
  const [secretKeys, setSecretKeys] = useState<string[]>([]);
  const [keyName, setKeyName] = useState('');
  const [secretValue, setSecretValue] = useState('');

  // Import state
  const [pendingBytes, setPendingBytes] = useState<number[] | null>(null);
  const [previewPkg, setPreviewPkg] = useState<WidgetPackage | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const loadSecrets = async () => {
    if (!runtime) return;
    try {
      const list = await invoke<string[]>('list_secret_keys');
      setSecretKeys(list);
    } catch {
      // Ignore outside Tauri
    }
  };

  useEffect(() => {
    if (open && tab === 'extensions') {
      void loadSecrets();
    }
  }, [open, tab, runtime]);

  if (!open) return null;

  const handleSaveSecret = async (e: React.FormEvent) => {
    e.preventDefault();
    const k = keyName.trim();
    const v = secretValue.trim();
    if (!k || !v || !runtime) return;
    try {
      await invoke('set_secret', { key: k, value: v });
      setKeyName('');
      setSecretValue('');
      onNotify(`已加密写入 {{secret:${k}}}`);
      await loadSecrets();
    } catch (err) {
      onNotify(`保存密钥失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleDeleteSecret = async (k: string) => {
    if (!runtime) return;
    await invoke('delete_secret', { key: k });
    onNotify(`已删除密钥 ${k}`);
    await loadSecrets();
  };

  const handleFileChange: React.ChangeEventHandler<HTMLInputElement> = async (e) => {
    const file = e.target.files?.[0];
    if (!file || !runtime) return;
    setImportError(null);
    setPreviewPkg(null);
    try {
      const buf = await file.arrayBuffer();
      const bytes = Array.from(new Uint8Array(buf));
      const pkg = await invoke<WidgetPackage>('preview_widget_zip', { bytes });
      setPendingBytes(bytes);
      setPreviewPkg(pkg);
    } catch (err) {
      setImportError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleApproveInstall = async () => {
    if (!pendingBytes || !runtime) return;
    setBusy(true);
    try {
      await invoke('import_widget_zip', {
        bytes: pendingBytes,
        canvasId: desktopSettings.activeCanvasId,
      });
      setPendingBytes(null);
      setPreviewPkg(null);
      onWidgetInstalled();
      onNotify('插件包已通过安全校验并安装上墙');
    } catch (err) {
      setImportError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const copyMcpConfig = async () => {
    if (!runtime) return;
    const cfg = JSON.stringify(
      {
        mcpServers: {
          'pulse-hub': {
            type: 'http',
            url: runtime.mcpUrl,
            headers: { Authorization: `Bearer ${runtime.token}` },
          },
        },
      },
      null,
      2,
    );
    await navigator.clipboard.writeText(cfg);
    onNotify('已复制本地 MCP Server 配置');
  };

  const copyPushUrl = async () => {
    if (!runtime) return;
    await navigator.clipboard.writeText(`${runtime.baseUrl}/api/v1/push/system.pulse`);
    onNotify('已复制本地 Push 接口地址');
  };

  const applyDesktopPatch = async (patch: Partial<DesktopSettings>) => {
    setSavingDesktop(true);
    try {
      await onUpdateDesktopSettings({ ...desktopSettings, ...patch });
    } finally {
      setSavingDesktop(false);
    }
  };

  const handleHotkeyKeyDown: React.KeyboardEventHandler<HTMLInputElement> = (e) => {
    if (!recordingHotkey) return;
    e.preventDefault();
    e.stopPropagation();
    const combo = keyboardEventToHotkey(e);
    if (!combo) return;
    setHotkeyDraft(combo);
    setRecordingHotkey(false);
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-card modal-card-settings"
        role="dialog"
        aria-modal="true"
        aria-label="设置"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="drawer-header">
          <div>
            <strong>设置</strong>
            <div className="modal-subtitle">主题与窗口 · 托盘与快捷键 · 示例卡片库 · Agent · 插件与密钥</div>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="关闭设置">
            ✕
          </button>
        </div>

        <div className="settings-tabs" role="tablist" aria-label="设置分类">
          {(
            [
              ['appearance', '外观与窗口'],
              ['desktop', '托盘与快捷键'],
              ['examples', '示例卡片'],
              ['agent', 'Agent (ACP)'],
              ['extensions', '插件与密钥'],
              ['debug', '本地服务'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={tab === id}
              className={`settings-tab-btn ${tab === id ? 'active' : ''}`}
              onClick={() => onSelectTab(id)}
            >
              {label}
            </button>
          ))}
        </div>

        <div ref={bodyRef} className="settings-body" role="tabpanel" aria-label={tab}>
          {tab === 'appearance' && (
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
                          <span className="theme-preview-line short" style={{ background: theme.colors.textMuted }} />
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
          )}

          {tab === 'desktop' && (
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
                      当前配置：<code>{desktopSettings.globalHotkey}</code>（{formatHotkeyDisplay(desktopSettings.globalHotkey)}）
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
                      className={`chip-btn ${
                        hotkeyDraft === preset.value ? 'chip-btn-active' : ''
                      }`}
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
          )}

          {tab === 'examples' && (
            <WidgetGallery
              installedIds={installedWidgetIds}
              busyId={galleryBusyId}
              onInstallWidget={onInstallBuiltinWidget}
              onInstallAll={onInstallAllBuiltinWidgets}
              onRemoveWidget={onRemoveBuiltinWidget}
            />
          )}

          {tab === 'agent' && (
            <div className="settings-stack">
              <p className="modal-hint">
                选择默认 ACP Agent 后，呼出对话（<code>⌘K</code>）或直接发消息时会自动无感建连并注入本地 MCP Server；空闲 10 分钟后自动回收进程（0 MB）。
              </p>

              <div className="agent-option-list">
                {agents.map((a) => {
                  const selected = agentPref.selectedId === a.id;
                  return (
                    <button
                      key={a.id}
                      type="button"
                      className={`agent-option-row ${selected ? 'selected' : ''}`}
                      disabled={!a.installed}
                      onClick={() => onChangeAgentPref({ ...agentPref, selectedId: a.id })}
                    >
                      <div>
                        <div className="agent-option-name">
                          <span className={`status-dot ${a.installed ? 'online' : 'offline'}`} />
                          <span>{a.label}</span>
                        </div>
                        <div className="agent-option-cmd">
                          {a.command} {a.args.join(' ')}
                        </div>
                      </div>
                      <span className="theme-active-pill">
                        {selected ? '默认' : a.installed ? '可用' : '未安装'}
                      </span>
                    </button>
                  );
                })}
              </div>

              <div className="settings-section-box">
                <div className="token-inspector-title">自定义 ACP 命令（可选）</div>
                <div className="input-row">
                  <input
                    value={agentPref.customCommand}
                    onChange={(e) =>
                      onChangeAgentPref({
                        ...agentPref,
                        selectedId: 'custom',
                        customCommand: e.target.value,
                      })
                    }
                    placeholder="命令，如 my-agent-acp"
                  />
                  <input
                    value={agentPref.customArgs}
                    onChange={(e) =>
                      onChangeAgentPref({
                        ...agentPref,
                        selectedId: 'custom',
                        customArgs: e.target.value,
                      })
                    }
                    placeholder="参数（空格分隔）"
                    style={{ maxWidth: 150 }}
                  />
                </div>
              </div>

              <div className="btn-row">
                <button type="button" className="ghost-btn" onClick={() => void copyMcpConfig()} disabled={!runtime}>
                  复制本地 MCP 配置
                </button>
                <button type="button" className="danger-btn" onClick={onDisconnectAgent} disabled={!runtime}>
                  立即回收 Agent 进程
                </button>
              </div>
            </div>
          )}

          {tab === 'extensions' && (
            <div className="settings-stack">
              <div className="settings-section-box">
                <div className="token-inspector-title">导入分享的卡片插件（.pulsewidget）</div>
                <input
                  type="file"
                  accept=".pulsewidget,.zip"
                  disabled={!runtime}
                  onChange={(e) => void handleFileChange(e)}
                />
                {importError && <div className="canvas-card-error">{importError}</div>}
                {previewPkg && (
                  <div className="import-preview">
                    <div>
                      <strong>{previewPkg.manifest.name}</strong> ({previewPkg.manifest.id})
                    </div>
                    <div>
                      作者：{previewPkg.manifest.author} · 渲染器：{previewPkg.manifest.renderer}
                    </div>
                    <div>
                      网络白名单：
                      {previewPkg.manifest.permissions.network.length > 0
                        ? previewPkg.manifest.permissions.network.join(', ')
                        : '无网络权限'}
                    </div>
                    {previewPkg.manifest.permissions.commands &&
                      previewPkg.manifest.permissions.commands.length > 0 && (
                        <div style={{ color: 'var(--ph-warning)' }}>
                          <strong>⚠️ 本地命令权限：</strong>
                          {previewPkg.manifest.sources
                            .filter((s) => s.type === 'local_command' && s.command)
                            .map((s) => `${s.command} ${(s.args ?? []).join(' ')}`.trim())
                            .join(' | ') || previewPkg.manifest.permissions.commands.join(', ')}
                        </div>
                      )}
                    <div className="btn-row">
                      <button
                        type="button"
                        className="primary-btn"
                        disabled={busy}
                        onClick={() => void handleApproveInstall()}
                      >
                        {busy ? '安装中…' : '批准权限并安装'}
                      </button>
                    </div>
                  </div>
                )}
              </div>

              <div className="settings-section-box">
                <div className="token-inspector-title">本地加密密钥库（AES-256-GCM · SQLite）</div>
                <p className="modal-hint">
                  仅由 Rust 代理层解析 <code>{'{{secret:key}}'}</code> 注入请求头，前端不可回读明文。
                </p>
                <form className="secret-form" onSubmit={(e) => void handleSaveSecret(e)}>
                  <input
                    value={keyName}
                    onChange={(e) => setKeyName(e.target.value)}
                    placeholder="密钥名，如 github_token"
                    disabled={!runtime}
                  />
                  <input
                    type="password"
                    value={secretValue}
                    onChange={(e) => setSecretValue(e.target.value)}
                    placeholder="密钥值"
                    disabled={!runtime}
                  />
                  <button
                    type="submit"
                    className="primary-btn"
                    disabled={!runtime || !keyName.trim() || !secretValue.trim()}
                  >
                    保存
                  </button>
                </form>
                <div className="secret-list">
                  {secretKeys.length === 0 ? (
                    <div className="schema-empty">暂无已保存密钥</div>
                  ) : (
                    secretKeys.map((k) => (
                      <div key={k} className="secret-row">
                        <code>{`{{secret:${k}}}`}</code>
                        <button type="button" className="danger-btn" onClick={() => void handleDeleteSecret(k)}>
                          删除
                        </button>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </div>
          )}

          {tab === 'debug' && (
            <div className="settings-stack">
              <div className="settings-section-box">
                <div className="token-inspector-title">本地服务端点（仅监听 127.0.0.1 + Bearer Token）</div>
                {runtime ? (
                  <div className="debug-endpoints">
                    <div>
                      <span>Push API：</span>
                      <code>{runtime.baseUrl}/api/v1/push/:topic</code>
                    </div>
                    <div>
                      <span>MCP Server：</span>
                      <code>{runtime.mcpUrl}</code>
                    </div>
                  </div>
                ) : (
                  <div className="schema-empty">当前为独立浏览器预览模式，未连接本地 Rust 底座。</div>
                )}
              </div>
              <div className="btn-row">
                <button type="button" className="primary-btn" onClick={onSimulatePush}>
                  发送测试 Push 数据
                </button>
                <button type="button" className="ghost-btn" onClick={() => void copyPushUrl()} disabled={!runtime}>
                  复制 Push 地址
                </button>
                <button type="button" className="ghost-btn" onClick={() => void copyMcpConfig()} disabled={!runtime}>
                  复制 MCP 配置
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
