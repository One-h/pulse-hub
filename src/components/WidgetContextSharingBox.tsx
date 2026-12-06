import React from 'react';
import '../styles/context-sharing.css';
import { InfoTip } from './ui/InfoTip';

interface WidgetContextSharingBoxProps {
  widgetName: string;
  allowAiRead: boolean;
  isDevMode?: boolean;
  busy?: boolean;
  onToggle: (nextValue: boolean) => void;
}

export const WidgetContextSharingBox: React.FC<WidgetContextSharingBoxProps> = ({
  widgetName,
  allowAiRead,
  isDevMode = false,
  busy = false,
  onToggle,
}) => {
  return (
    <div className="widget-context-sharing-box">
      <div className="widget-context-sharing-row">
        <span className="widget-context-sharing-meta">
          <span className="widget-context-sharing-title-row">
            <span className="config-field-title">允许外部 AI 读取</span>
            <span
              className={`widget-ai-status-pill ${allowAiRead ? 'is-shared' : 'is-blocked'}`}
            >
              {allowAiRead ? '已共享' : '已屏蔽'}
            </span>
            <InfoTip text="关闭后，此卡片不会出现在外部 AI 的上下文摘要或详情读取中。" />
          </span>
          <span className="config-field-desc">
            {allowAiRead
              ? '允许外部 AI 助手读取此卡片状态'
              : '已屏蔽外部 AI 读取，内容不会对外暴露'}
          </span>
          {isDevMode && (
            <span className="config-field-desc">
              通过 MCP <code>canvas.context</code> 读取时生效；<code>format: &quot;secret&quot;</code> 与密钥始终脱敏。
            </span>
          )}
        </span>
        <label className="config-switch">
          <input
            type="checkbox"
            aria-label={`允许外部 AI 读取 ${widgetName}`}
            checked={allowAiRead}
            disabled={busy}
            onChange={(e) => onToggle(e.target.checked)}
          />
          <span className="config-switch-track" />
        </label>
      </div>
    </div>
  );
};
