import React from 'react';
import { useDeveloperMode } from '../../theme/developerMode';
import { CollapsibleDetails, InfoTip } from '../ui/InfoTip';
import { copyMcpConfigToClipboard, type SettingsTabContext } from './types';

export const AgentTab: React.FC<SettingsTabContext> = ({
  runtime,
  agents,
  agentPref,
  developerMode,
  onChangeAgentPref,
  onDisconnectAgent,
  onNotify,
}) => {
  const isDevMode = useDeveloperMode(developerMode);

  const customCommandSection = (
    <div className="settings-section-box">
      <div className="token-inspector-title">
        {isDevMode ? '自定义 ACP 命令（可选）' : '自定义助手命令（可选）'}
      </div>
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
          placeholder="启动命令，如 my-agent"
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
          placeholder="附加参数（空格分隔）"
          style={{ maxWidth: 150 }}
        />
      </div>
    </div>
  );

  return (
    <div className="settings-stack">
      <p className="modal-hint" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        <span>
          选择默认 AI 助手后，按 <code>⌘K</code> 即可随时开始对话。
        </span>
        <InfoTip text="开启对话时自动连接本地已安装的 AI 工具，闲置 10 分钟后会自动释放后台资源。" />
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
                {isDevMode && (
                  <div className="agent-option-cmd">
                    {a.command} {a.args.join(' ')}
                  </div>
                )}
              </div>
              <span className="theme-active-pill">
                {selected ? '默认' : a.installed ? '可用' : '未安装'}
              </span>
            </button>
          );
        })}
      </div>

      {isDevMode ? (
        <>
          {customCommandSection}
          <div className="btn-row">
            <button
              type="button"
              className="ghost-btn"
              onClick={() => void copyMcpConfigToClipboard(runtime, onNotify)}
              disabled={!runtime}
            >
              复制本地 MCP 配置
            </button>
            <button
              type="button"
              className="danger-btn"
              onClick={onDisconnectAgent}
              disabled={!runtime}
            >
              立即回收 Agent 进程
            </button>
          </div>
        </>
      ) : (
        <>
          <div className="btn-row">
            <button
              type="button"
              className="danger-btn"
              onClick={onDisconnectAgent}
              disabled={!runtime}
            >
              停用当前助手连接
            </button>
          </div>
          <CollapsibleDetails summary="高级：自定义启动命令与外部工具接入">
            <div className="settings-stack" style={{ marginTop: 8 }}>
              {customCommandSection}
              <div className="btn-row">
                <button
                  type="button"
                  className="ghost-btn"
                  onClick={() => void copyMcpConfigToClipboard(runtime, onNotify)}
                  disabled={!runtime}
                >
                  复制本地工具接入配置
                </button>
              </div>
            </div>
          </CollapsibleDetails>
        </>
      )}
    </div>
  );
};
