import React, { useCallback, useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import type { WidgetPackage } from '../../generated/protocol';
import type { SettingsTabContext } from './types';

export const ExtensionsTab: React.FC<SettingsTabContext> = ({
  runtime,
  desktopSettings,
  onWidgetInstalled,
  onSecretsChanged,
  onNotify,
}) => {
  const [secretKeys, setSecretKeys] = useState<string[]>([]);
  const [keyName, setKeyName] = useState('');
  const [secretValue, setSecretValue] = useState('');

  const [pendingBytes, setPendingBytes] = useState<number[] | null>(null);
  const [previewPkg, setPreviewPkg] = useState<WidgetPackage | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const loadSecrets = useCallback(async () => {
    if (!runtime) return;
    try {
      const list = await invoke<string[]>('list_secret_keys');
      setSecretKeys(list);
    } catch {
      // Ignore outside Tauri
    }
  }, [runtime]);

  useEffect(() => {
    void loadSecrets();
  }, [loadSecrets]);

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
      onSecretsChanged?.();
    } catch (err) {
      onNotify(`保存密钥失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleDeleteSecret = async (k: string) => {
    if (!runtime) return;
    await invoke('delete_secret', { key: k });
    onNotify(`已删除密钥 ${k}`);
    await loadSecrets();
    onSecretsChanged?.();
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

  return (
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
                <button
                  type="button"
                  className="danger-btn"
                  onClick={() => void handleDeleteSecret(k)}
                >
                  删除
                </button>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
};
