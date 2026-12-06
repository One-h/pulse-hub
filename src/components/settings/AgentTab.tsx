import React from 'react';
import { copyMcpConfigToClipboard, type SettingsTabContext } from './types';

export const AgentTab: React.FC<SettingsTabContext> = ({
  runtime,
  desktopSettings,
  agents,
  agentPref,
  onUpdateDesktopSettings,
  onChangeAgentPref,
  onDisconnectAgent,
  onNotify,
}) => (
  <div className="settings-stack">
    <p className="modal-hint">
      选择默认 ACP Agent 后，呼出对话（<code>⌘K</code>）或触发卡片内一键 AI 动作时会自动无感建连并注入本地 MCP Server；空闲 10 分钟或卡片动作完成后自动回收进程（0 MB）。
    </p>

    <div className="settings-section-box">
      <div className="token-inspector-title">全局默认工作目录（Default CWD）</div>
      <div className="input-row">
        <input
          aria-label="全局默认工作目录"
          value={desktopSettings.defaultCwd ?? ''}
          onChange={(e) =>
            void onUpdateDesktopSettings((prev) => ({
              ...prev,
              defaultCwd: e.target.value,
            }))
          }
          placeholder="例如 /Users/you/workspace/project（留空则继承应用启动目录）"
        />
        {Boolean(desktopSettings.defaultCwd?.trim()) && (
          <button
            type="button"
            className="ghost-btn"
            onClick={() =>
              void onUpdateDesktopSettings((prev) => ({
                ...prev,
                defaultCwd: null,
              }))
            }
          >
            清空
          </button>
        )}
      </div>
      <div className="modal-hint">
        卡片动作未单独声明 <code>cwd</code> 且卡片配置中无工作目录字段时，将默认继承此目录（不做额外目录隔离）。
      </div>
    </div>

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
