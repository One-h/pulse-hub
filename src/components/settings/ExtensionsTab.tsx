import React, { useCallback, useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import type { WidgetPackage } from '../../generated/protocol';
import { useDeveloperMode } from '../../theme/developerMode';
import { formatErrorFeedback } from '../../theme/errorFeedback';
import { formatWidgetPermissionNotice } from '../../theme/uiCopy';
import { CollapsibleDetails, InfoTip } from '../ui/InfoTip';
import type { SettingsTabContext } from './types';

export const ExtensionsTab: React.FC<SettingsTabContext> = ({
  runtime,
  desktopSettings,
  developerMode,
  onWidgetInstalled,
  onSecretsChanged,
  onNotify,
}) => {
  const isDevMode = useDeveloperMode(developerMode);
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
      onNotify(`已加密保存密钥「${k}」`);
      await loadSecrets();
      onSecretsChanged?.();
    } catch (err) {
      const fb = formatErrorFeedback('保存密钥失败', err);
      onNotify(isDevMode && fb.technicalDetails ? `${fb.summary}：${fb.technicalDetails}` : `${fb.summary}，${fb.suggestion}`);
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
      onNotify('卡片包已通过安全检查并添加到画布');
    } catch (err) {
      setImportError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const previewPermission = previewPkg
    ? formatWidgetPermissionNotice(previewPkg.manifest, undefined, isDevMode)
    : null;

  return (
    <div className="settings-stack">
      <div className="settings-section-box">
        <div className="token-inspector-title">
          {isDevMode ? '导入分享的卡片插件（.pulsewidget）' : '导入本地卡片包'}
        </div>
        <input
          type="file"
          accept=".pulsewidget,.zip"
          disabled={!runtime}
          onChange={(e) => void handleFileChange(e)}
        />
        {importError && (
          <div className="canvas-card-error" title={isDevMode ? importError : undefined}>
            {isDevMode ? importError : formatErrorFeedback('卡片包导入失败', importError).summary}
          </div>
        )}
        {previewPkg && previewPermission && (
          <div className="import-preview">
            <div>
              <strong>{previewPkg.manifest.name}</strong>
              {isDevMode && <span> ({previewPkg.manifest.id})</span>}
            </div>
            <div>
              作者：{previewPkg.manifest.author}
              {isDevMode && ` · 渲染器：${previewPkg.manifest.renderer}`}
            </div>
            <div>
              权限说明：{previewPermission.icon} {previewPermission.text}
            </div>
            {isDevMode &&
              previewPkg.manifest.permissions.commands &&
              previewPkg.manifest.permissions.commands.length > 0 && (
                <div style={{ color: 'var(--ph-warning)' }}>
                  <strong>⚠️ 本地命令白名单：</strong>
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
                {busy ? '添加中…' : '授权并添加'}
              </button>
            </div>
          </div>
        )}
      </div>

      <div className="settings-section-box">
        <div className="token-inspector-title" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <span>{isDevMode ? '本地加密密钥库（AES-256-GCM · SQLite）' : '本地加密密钥库'}</span>
          <InfoTip text="保存 API 令牌后仅用于在授权网络请求时自动附带，卡片无法明文读取。" />
        </div>
        <p className="modal-hint">用于安全保管 API 令牌，保存后不会以明文回显。</p>
        {isDevMode && (
          <CollapsibleDetails summary="开发者引用格式说明">
            仅由 Rust 代理层解析 <code>{'{{secret:key}}'}</code> 注入请求头，前端不可回读明文。
          </CollapsibleDetails>
        )}
        <form className="secret-form" onSubmit={(e) => void handleSaveSecret(e)}>
          <input
            value={keyName}
            onChange={(e) => setKeyName(e.target.value)}
            placeholder="密钥名称，如 github_token"
            disabled={!runtime}
          />
          <input
            type="password"
            value={secretValue}
            onChange={(e) => setSecretValue(e.target.value)}
            placeholder="密钥内容"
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
                {isDevMode ? <code>{`{{secret:${k}}}`}</code> : <span>🔒 {k}</span>}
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
