import React from 'react';
import { resolveActionKind } from '../canvas-runtime/aiActionRuntime';
import type { ActionSpec, WidgetBundleDto } from '../generated/protocol';
import { useDeveloperMode } from '../theme/developerMode';
import { CollapsibleDetails } from './ui/InfoTip';

export interface PendingActionConfirm {
  bundle: WidgetBundleDto;
  action: ActionSpec;
  payload?: Record<string, unknown>;
}

interface ActionConfirmModalProps {
  pending: PendingActionConfirm | null;
  busy: boolean;
  onConfirm: (pending: PendingActionConfirm) => Promise<void> | void;
  onCancel: () => void;
}

export const ActionConfirmModal: React.FC<ActionConfirmModalProps> = ({
  pending,
  busy,
  onConfirm,
  onCancel,
}) => {
  const isDevMode = useDeveloperMode();
  if (!pending) return null;
  const { bundle, action } = pending;
  const kind = resolveActionKind(action);
  const isBusPublish = kind === 'bus_publish';
  const isAiPrompt = kind === 'ai_prompt';

  return (
    <div className="modal-backdrop" onClick={busy ? undefined : onCancel}>
      <div
        className="modal-card action-confirm-modal"
        role="alertdialog"
        aria-modal="true"
        aria-label={`确认执行 ${action.label}`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="drawer-header">
          <div>
            <strong>确认执行操作</strong>
            <div className="modal-subtitle">
              卡片「{bundle.package.manifest.name}」需要你确认此次操作
            </div>
          </div>
          <button
            type="button"
            className="icon-btn"
            aria-label="取消操作"
            disabled={busy}
            onClick={onCancel}
          >
            ✕
          </button>
        </div>

        <div className="action-confirm-detail">
          <div className="action-confirm-row">
            <span className="action-confirm-label">操作名称</span>
            <strong>{action.label}</strong>
          </div>
          <div className="action-confirm-row">
            <span className="action-confirm-label">操作方式</span>
            <code className="action-method-badge">
              {isDevMode
                ? isBusPublish
                  ? 'EVENT BUS'
                  : isAiPrompt
                    ? 'AI PROMPT (ACP)'
                    : (action.method ?? 'POST').toUpperCase()
                : isBusPublish
                  ? '卡片联动'
                  : isAiPrompt
                    ? 'AI 助手'
                    : '授权网络请求'}
            </code>
          </div>
          {isDevMode && (
            <div className="action-confirm-url">
              <code>
                {isBusPublish
                  ? `topic: ${action.topic ?? ''}`
                  : isAiPrompt
                    ? `cwd: ${action.cwd ?? '继承卡片/全局工作目录'}`
                    : action.url ?? ''}
              </code>
            </div>
          )}
        </div>

        <div className="modal-hint">
          {isBusPublish
            ? '确认后将触发相关卡片同步更新状态。'
            : isAiPrompt
              ? '确认后将基于当前工作目录调用 AI 助手并将结果回填至卡片。'
              : '将通过卡片授权通道发送请求，若需要凭证会在本地安全附带。'}
        </div>

        <CollapsibleDetails summary="查看技术详情" defaultOpen={isDevMode}>
          {isBusPublish ? (
            <>
              向本地 Event Bus 主题 <code>{action.topic ?? ''}</code> 发布结构化事件。
            </>
          ) : isAiPrompt ? (
            <>
              确认后将使用工作目录 <code>{action.cwd ?? '默认工作目录'}</code> 调用已配置的默认 ACP 引擎，并将结果回填至当前卡片。
            </>
          ) : (
            <>
              方法 <code>{(action.method ?? 'POST').toUpperCase()}</code>，目标{' '}
              <code>{action.url ?? ''}</code>（经由 Rust 底座白名单代理并自动注入加密密钥）。
            </>
          )}
        </CollapsibleDetails>

        <div className="modal-footer-actions">
          <span />
          <div className="btn-row">
            <button type="button" className="ghost-btn" onClick={onCancel} disabled={busy}>
              取消
            </button>
            <button
              type="button"
              className="primary-btn"
              disabled={busy}
              onClick={() => void onConfirm(pending)}
            >
              {busy ? '执行中…' : '确认执行'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
