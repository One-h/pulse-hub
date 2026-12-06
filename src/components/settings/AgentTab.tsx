import React from 'react';
import { copyMcpConfigToClipboard, type SettingsTabContext } from './types';

export const AgentTab: React.FC<SettingsTabContext> = ({
  runtime,
  agents,
  agentPref,
  onChangeAgentPref,
  onDisconnectAgent,
  onNotify,
}) => (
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
  </div>
);
