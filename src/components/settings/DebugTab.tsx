import React from 'react';
import { copyMcpConfigToClipboard, type SettingsTabContext } from './types';

export const DebugTab: React.FC<SettingsTabContext> = ({
  runtime,
  onSimulatePush,
  onNotify,
}) => {
  const copyPushUrl = async () => {
    if (!runtime) return;
    await navigator.clipboard.writeText(`${runtime.baseUrl}/api/v1/push/system.pulse`);
    onNotify('已复制本地 Push 接口地址');
  };

  return (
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
        <button
          type="button"
          className="ghost-btn"
          onClick={() => void copyPushUrl()}
          disabled={!runtime}
        >
          复制 Push 地址
        </button>
        <button
          type="button"
          className="ghost-btn"
          onClick={() => void copyMcpConfigToClipboard(runtime, onNotify)}
          disabled={!runtime}
        >
          复制 MCP 配置
        </button>
      </div>
    </div>
  );
};
