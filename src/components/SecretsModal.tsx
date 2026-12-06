import React, { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';

interface SecretsModalProps {
  open: boolean;
  onClose: () => void;
}

export const SecretsModal: React.FC<SecretsModalProps> = ({ open, onClose }) => {
  const [keys, setKeys] = useState<string[]>([]);
  const [keyName, setKeyName] = useState('');
  const [secretValue, setSecretValue] = useState('');
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const loadKeys = async () => {
    try {
      const list = await invoke<string[]>('list_secret_keys');
      setKeys(list);
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : String(err));
    }
  };

  useEffect(() => {
    if (open) {
      void loadKeys();
      setStatusMsg(null);
    }
  }, [open]);

  if (!open) return null;

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    const k = keyName.trim();
    const v = secretValue.trim();
    if (!k || !v) return;
    try {
      await invoke('set_secret', { key: k, value: v });
      setKeyName('');
      setSecretValue('');
      setStatusMsg(`已使用 AES-256-GCM 加密写入 {{secret:${k}}}`);
      await loadKeys();
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const handleDelete = async (k: string) => {
    try {
      await invoke('delete_secret', { key: k });
      setStatusMsg(`已删除密钥 ${k}`);
      await loadKeys();
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="drawer-header">
          <strong>本地加密密钥库（AES-256-GCM）</strong>
          <button type="button" className="icon-btn" onClick={onClose}>
            ✕
          </button>
        </div>
        <p className="modal-hint">
          密钥加密存储于本地 SQLite，仅由 Rust 代理层解析 <code>{'{{secret:key}}'}</code> 注入请求头，前端与插件永远无法读取明文。
        </p>

        <form className="secret-form" onSubmit={(e) => void handleAdd(e)}>
          <input
            value={keyName}
            onChange={(e) => setKeyName(e.target.value)}
            placeholder="密钥名，如 github_token"
          />
          <input
            type="password"
            value={secretValue}
            onChange={(e) => setSecretValue(e.target.value)}
            placeholder="密钥值（写入后不可回读）"
          />
          <button type="submit" className="primary-btn" disabled={!keyName.trim() || !secretValue.trim()}>
            保存
          </button>
        </form>

        {statusMsg && <div className="modal-status">{statusMsg}</div>}

        <div className="secret-list">
          {keys.length === 0 ? (
            <div className="schema-empty">暂无已保存密钥</div>
          ) : (
            keys.map((k) => (
              <div key={k} className="secret-row">
                <code>{`{{secret:${k}}}`}</code>
                <button type="button" className="danger-btn" onClick={() => void handleDelete(k)}>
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
