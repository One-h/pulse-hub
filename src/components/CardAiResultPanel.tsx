import React from 'react';
import type { CardAiRunState } from '../hooks/useCardAiActions';
import '../styles/card-ai-action.css';
import { useDeveloperMode } from '../theme/developerMode';
import { MarkdownBlockView } from './SchemaCard';

interface CardAiResultPanelProps {
  run: CardAiRunState;
  windowHidden: boolean;
  developerMode?: boolean;
  onCancel: (widgetId: string) => void;
  onCopy: (widgetId: string) => void;
  onAdopt: (widgetId: string) => void;
  onDismiss: (widgetId: string) => void;
}

function formatShortCwd(cwd: string): string {
  const clean = cwd.trim().replace(/[\\/]+$/, '');
  if (!clean) return '.';
  const parts = clean.split(/[\\/]/).filter(Boolean);
  if (parts.length <= 2) return clean;
  return `…/${parts.slice(-2).join('/')}`;
}

export const CardAiResultPanel: React.FC<CardAiResultPanelProps> = ({
  run,
  windowHidden,
  developerMode,
  onCancel,
  onCopy,
  onAdopt,
  onDismiss,
}) => {
  const isDevMode = useDeveloperMode(developerMode);
  const isRunning = run.status === 'running';
  const statusLabel =
    run.status === 'running'
      ? '生成中…'
      : run.status === 'completed'
        ? run.adopted
          ? '已采纳'
          : '已回填'
        : run.status === 'cancelled'
          ? '已取消'
          : '执行失败';

  return (
    <section
      className="card-ai-panel"
      data-testid={`card-ai-panel-${run.widgetId}`}
      data-ai-status={run.status}
      aria-label={`AI 动作结果：${run.label}`}
      onPointerDown={(e) => e.stopPropagation()}
      onWheel={(e) => e.stopPropagation()}
    >
      <div className="card-ai-panel-header">
        <div className="card-ai-panel-title-wrap">
          {isRunning && !windowHidden ? (
            <span className="widget-action-spinner" aria-hidden="true" />
          ) : (
            <span className="widget-action-ai-glyph" aria-hidden="true">
              ✦
            </span>
          )}
          <span className="card-ai-panel-title" title={run.label}>
            {run.label}
          </span>
          <span className="card-ai-cwd-pill" title={`工作目录: ${run.cwd}`}>
            {formatShortCwd(run.cwd)}
          </span>
        </div>

        <div className="card-ai-panel-header-actions">
          <span className={`card-ai-status-pill is-${run.status}`}>{statusLabel}</span>
          {isRunning ? (
            <button
              type="button"
              className="card-ai-btn card-ai-btn-danger"
              data-testid={`card-ai-panel-cancel-${run.widgetId}`}
              onClick={() => onCancel(run.widgetId)}
            >
              取消
            </button>
          ) : (
            <button
              type="button"
              className="icon-btn"
              aria-label="关闭 AI 结果"
              data-testid={`card-ai-dismiss-${run.widgetId}`}
              onClick={() => onDismiss(run.widgetId)}
            >
              ✕
            </button>
          )}
        </div>
      </div>

      {run.toolCalls.length > 0 && (
        <div className="card-ai-tool-row">
          {run.toolCalls.slice(-3).map((tc, idx) => (
            <span key={`${tc.title}-${idx}`} className="card-ai-tool-chip" title={tc.title}>
              🔧 {tc.title} ({tc.status})
            </span>
          ))}
        </div>
      )}

      <div className="card-ai-panel-body">
        {run.status === 'error' ? (
          <div className="card-ai-error-box">{run.error || 'AI 动作执行失败'}</div>
        ) : run.text.trim().length > 0 ? (
          <MarkdownBlockView block={{ type: 'markdown', content: run.text }} />
        ) : (
          <div className="card-ai-phase-hint">
            {run.phaseText || (isDevMode ? '正在调用 ACP 引擎…' : '正在调用 AI 助手…')}
          </div>
        )}
      </div>

      {!isRunning && (
        <div className="card-ai-panel-footer">
          <span className="card-ai-footer-meta">
            {isDevMode
              ? run.resultTopic
                ? `Topic: ${run.resultTopic}`
                : `cwd: ${formatShortCwd(run.cwd)}`
              : `目录: ${formatShortCwd(run.cwd)}`}
          </span>
          <div className="card-ai-footer-btns">
            {run.text.trim().length > 0 && (
              <>
                <button
                  type="button"
                  className="card-ai-btn"
                  data-testid={`card-ai-copy-${run.widgetId}`}
                  onClick={() => onCopy(run.widgetId)}
                >
                  复制
                </button>
                <button
                  type="button"
                  className="card-ai-btn card-ai-btn-primary"
                  data-testid={`card-ai-adopt-${run.widgetId}`}
                  onClick={() => onAdopt(run.widgetId)}
                >
                  {run.adopted ? '再次采纳' : '采纳'}
                </button>
              </>
            )}
            <button
              type="button"
              className="card-ai-btn"
              onClick={() => onDismiss(run.widgetId)}
            >
              收起
            </button>
          </div>
        </div>
      )}
    </section>
  );
};
