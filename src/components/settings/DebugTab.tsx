import React from 'react';
import { useDeveloperMode } from '../../theme/developerMode';
import { UI_COPY } from '../../theme/uiCopy';
import { CollapsibleDetails, InfoTip } from '../ui/InfoTip';
import { copyMcpConfigToClipboard, type SettingsTabContext } from './types';

export const DebugTab: React.FC<SettingsTabContext> = ({
  runtime,
  developerMode,
  onToggleDeveloperMode,
  onSimulatePush,
  onNotify,
}) => {
  const isDevMode = useDeveloperMode(developerMode);

  const copyPushUrl = async () => {
    if (!runtime) return;
    await navigator.clipboard.writeText(`${runtime.baseUrl}/api/v1/push/system.pulse`);
    onNotify('已复制本地推送接口地址');
  };

  return (
    <div className="settings-stack">
      <div className="settings-section-box">
        <div className="setting-row-between">
          <div className="token-inspector-title">本机连接状态</div>
          <span className={`hotkey-status-pill ${runtime ? 'ok' : 'muted'}`}>
            {runtime ? '已连接桌面后台' : '浏览器预览模式'}
          </span>
        </div>

        <p className="modal-hint" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <span>
            {runtime
              ? '本地推送与外部 AI 工具接入通道正常运行中。'
              : '当前正在浏览器中预览界面，未连接本地桌面应用服务。'}
          </span>
          <InfoTip text="仅在本机内部开放访问并受本地令牌保护，外部设备无法直接连接。" />
        </p>

        <label className="setting-toggle-row">
          <div className="setting-toggle-copy">
            <div className="setting-toggle-title">
              {UI_COPY.developerMode.label}
              {isDevMode && <span className="theme-active-pill">已开启</span>}
            </div>
            <div className="setting-toggle-desc">{UI_COPY.developerMode.shortDesc}</div>
          </div>
          <input
            type="checkbox"
            className="setting-switch"
            aria-label="开发者模式快捷开关"
            checked={isDevMode}
            onChange={(e) => onToggleDeveloperMode?.(e.target.checked)}
          />
        </label>

        {runtime && (
          <CollapsibleDetails
            summary="查看本机接入端点与鉴权详情"
            defaultOpen={isDevMode}
          >
            <div className="debug-endpoints" style={{ marginTop: 6 }}>
              <div>
                <span>监听范围：</span>
                <code>127.0.0.1 + Bearer Token</code>
              </div>
              <div>
                <span>Push API：</span>
                <code>{runtime.baseUrl}/api/v1/push/:topic</code>
              </div>
              <div>
                <span>MCP Server：</span>
                <code>{runtime.mcpUrl}</code>
              </div>
            </div>
          </CollapsibleDetails>
        )}
      </div>

      <div className="btn-row">
        <button type="button" className="primary-btn" onClick={onSimulatePush}>
          发送测试 Push 数据
        </button>
        {isDevMode && (
          <>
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
          </>
        )}
      </div>
    </div>
  );
};
