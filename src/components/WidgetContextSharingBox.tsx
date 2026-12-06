import React from 'react';
import '../styles/context-sharing.css';

interface WidgetContextSharingBoxProps {
  widgetName: string;
  allowAiRead: boolean;
  busy?: boolean;
  onToggle: (nextValue: boolean) => void;
}

export const WidgetContextSharingBox: React.FC<WidgetContextSharingBoxProps> = ({
  widgetName,
  allowAiRead,
  busy = false,
  onToggle,
}) => {
  return (
    <div className="widget-context-sharing-box">
      <label className="widget-context-sharing-row">
        <span className="widget-context-sharing-meta">
          <span className="widget-context-sharing-title-row">
            <span className="config-field-title">允许外部 AI 读取</span>
            <span
              className={`widget-ai-status-pill ${allowAiRead ? 'is-shared' : 'is-blocked'}`}
            >
              {allowAiRead ? '已共享' : '已屏蔽'}
            </span>
          </span>
          <span className="config-field-desc">
            {allowAiRead
              ? `外部 Agent 可通过 MCP canvas.context 读取「${widgetName}」上下文摘要或按需详情（secret 字段与密钥永不暴露）。`
              : `已关闭外部 AI 读取；「${widgetName}」不会出现在 MCP canvas.context 摘要或详情结果中。`}
          </span>
        </span>
        <span className="config-switch">
          <input
            type="checkbox"
            aria-label={`允许外部 AI 读取 ${widgetName}`}
            checked={allowAiRead}
            disabled={busy}
            onChange={(e) => onToggle(e.target.checked)}
          />
          <span className="config-switch-track" />
        </span>
      </label>
    </div>
  );
};
