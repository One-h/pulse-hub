import React, { useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import type { WidgetPackage } from '../generated/protocol';

interface ImportModalProps {
  open: boolean;
  onClose: () => void;
  onInstalled: () => void;
}

export const ImportModal: React.FC<ImportModalProps> = ({ open, onClose, onInstalled }) => {
  const [pendingBytes, setPendingBytes] = useState<number[] | null>(null);
  const [preview, setPreview] = useState<WidgetPackage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (!open) return null;

  const handleFileChange: React.ChangeEventHandler<HTMLInputElement> = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setError(null);
    setPreview(null);
    try {
      const buf = await file.arrayBuffer();
      const bytes = Array.from(new Uint8Array(buf));
      const pkg = await invoke<WidgetPackage>('preview_widget_zip', { bytes });
      setPendingBytes(bytes);
      setPreview(pkg);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleApproveInstall = async () => {
    if (!pendingBytes) return;
    setBusy(true);
    try {
      await invoke('import_widget_zip', { bytes: pendingBytes });
      setPendingBytes(null);
      setPreview(null);
      onInstalled();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="drawer-header">
          <strong>导入卡片插件（.pulsewidget）</strong>
          <button type="button" className="icon-btn" onClick={onClose}>
            ✕
          </button>
        </div>

        <input type="file" accept=".pulsewidget,.zip" onChange={(e) => void handleFileChange(e)} />

        {error && <div className="canvas-card-error">{error}</div>}

        {preview && (
          <div className="import-preview">
            <div><strong>名称：</strong>{preview.manifest.name} ({preview.manifest.id})</div>
            <div><strong>作者：</strong>{preview.manifest.author} · <strong>渲染器：</strong>{preview.manifest.renderer}</div>
            <div><strong>订阅主题：</strong>{preview.manifest.topics.join(', ') || '无'}</div>
            <div>
              <strong>声明网络权限白名单：</strong>
              {preview.manifest.permissions.network.length > 0
                ? preview.manifest.permissions.network.join(', ')
                : '无网络权限（零权限）'}
            </div>
            <div className="btn-row" style={{ marginTop: 10 }}>
              <button type="button" className="primary-btn" onClick={() => void handleApproveInstall()} disabled={busy}>
                {busy ? '安装中…' : '批准权限并安装'}
              </button>
              <button type="button" className="ghost-btn" onClick={onClose}>
                取消
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
