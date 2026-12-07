import React from 'react';
import type {
  AcpDispatchSource,
  AcpPermissionDecision,
  AcpPromptAttachment,
} from '../generated/protocol';
import {
  formatDispatchSourceLabel,
  isToolFailedStatus,
  isToolRunningStatus,
  type AcpDisplayBlock,
} from '../canvas-runtime/acpSessionTimeline';
import type { LocaleDictionary, ResolvedLocale } from '../i18n';
import { stripInjectedAcpPromptContext } from '../theme/agentConfig';
import { AcpTimelineAttachments } from './AcpTimelineAttachments';
import { SafeMarkdownView } from './MarkdownContent';

type AcpSessionLabels = LocaleDictionary['acpSession'];

function formatToolStepStatusLabel(status: string, labels: AcpSessionLabels): string {
  const norm = status.trim().toLowerCase();
  if (isToolRunningStatus(norm)) return labels.toolStepStatuses.running;
  if (norm === 'completed' || norm === 'done' || norm === 'succeeded' || norm === 'ok') {
    return labels.toolStepStatuses.completed;
  }
  if (norm === 'cancelled' || norm === 'canceled') return labels.toolStepStatuses.cancelled;
  if (norm === 'rejected') return labels.toolStepStatuses.rejected;
  if (isToolFailedStatus(norm)) return labels.toolStepStatuses.failed;
  return status || labels.toolStepStatuses.completed;
}

export const AcpUserMessageBlock = React.memo<{
  text: string;
  source?: AcpDispatchSource | null;
  dispatchLabel?: string | null;
  sourceLabel?: string | null;
  attachments?: readonly AcpPromptAttachment[];
  labels: AcpSessionLabels;
  onOpenImageLightbox?: (attachment: AcpPromptAttachment, url: string) => void;
}>(function AcpUserMessageBlock({
  text,
  source,
  dispatchLabel,
  sourceLabel,
  attachments,
  labels,
  onOpenImageLightbox,
}) {
  const cleanText = stripInjectedAcpPromptContext(text);
  const bubble = (
    <div className="acp-msg-user">
      {sourceLabel && (
        <span className="acp-msg-user-source" title={sourceLabel}>
          ⚡ {sourceLabel}
        </span>
      )}
      {attachments && attachments.length > 0 && (
        <AcpTimelineAttachments
          attachments={attachments}
          labels={labels}
          onOpenLightbox={onOpenImageLightbox}
        />
      )}
      {cleanText && <span>{cleanText}</span>}
    </div>
  );
  if (dispatchLabel) {
    return (
      <div className="acp-msg-user-wrap">
        <span
          className="acp-msg-dispatch-source"
          data-dispatch-source-kind={source?.kind ?? undefined}
          data-dispatch-source-session={source?.sessionId ?? undefined}
          title={source?.sessionId ?? source?.label ?? undefined}
        >
          ↳ {dispatchLabel}
        </span>
        {bubble}
      </div>
    );
  }
  return bubble;
});

export const AcpAssistantMessageBlock = React.memo<{ text: string }>(
  function AcpAssistantMessageBlock({ text }) {
    return (
      <div className="acp-msg-assistant">
        <SafeMarkdownView content={text} variant="acp" />
      </div>
    );
  },
);

export const AcpThoughtGroupBlock = React.memo<{
  block: Extract<AcpDisplayBlock, { kind: 'thought_group' }>;
  expanded: boolean;
  labels: AcpSessionLabels;
  onToggleGroup: (blockId: string) => void;
}>(function AcpThoughtGroupBlock({ block, expanded, labels, onToggleGroup }) {
  return (
    <div className="acp-collapse-card acp-thought-group">
      <button
        type="button"
        className="acp-collapse-trigger"
        aria-expanded={expanded}
        onClick={() => onToggleGroup(block.id)}
      >
        <span className="acp-collapse-main">
          <span>💭</span>
          <span className="acp-collapse-label">
            {labels.thoughtGroupPrefix(block.preview)}
          </span>
        </span>
        <span className="acp-collapse-meta">
          <span>{labels.thoughtLinesCount(block.lineCount)}</span>
          <span>{expanded ? '▾' : '▸'}</span>
        </span>
      </button>
      {expanded && <div className="acp-thought-body">{block.text}</div>}
    </div>
  );
});

export const AcpToolGroupBlock = React.memo<{
  block: Extract<AcpDisplayBlock, { kind: 'tool_group' }>;
  expanded: boolean;
  labels: AcpSessionLabels;
  onToggleGroup: (blockId: string) => void;
}>(function AcpToolGroupBlock({ block, expanded, labels, onToggleGroup }) {
  return (
    <div className="acp-collapse-card acp-tool-group">
      <button
        type="button"
        className="acp-collapse-trigger"
        aria-expanded={expanded}
        onClick={() => onToggleGroup(block.id)}
      >
        <span className="acp-collapse-main">
          <span>{block.hasFailure ? '⚠' : block.isRunning ? '⏳' : '🔧'}</span>
          <span className="acp-collapse-label">{block.summaryText}</span>
        </span>
        <span className="acp-collapse-meta">
          <span>{labels.toolStepsCount(block.steps.length)}</span>
          <span>{expanded ? '▾' : '▸'}</span>
        </span>
      </button>
      {expanded && (
        <div className="acp-tool-step-list">
          {block.steps.map((step) => {
            const runningStep = isToolRunningStatus(step.status);
            const failedStep = isToolFailedStatus(step.status);
            const icon = runningStep ? '●' : failedStep ? '!' : '✓';
            const iconClass = runningStep
              ? 'is-running'
              : failedStep
                ? 'is-failed'
                : 'is-done';
            return (
              <div key={step.id} className="acp-tool-step-row">
                <div className="acp-tool-step-left">
                  <span className={`acp-tool-step-icon ${iconClass}`}>{icon}</span>
                  <div className="acp-tool-step-title">
                    <div>{step.title}</div>
                    {step.detail && (
                      <div className="acp-tool-step-detail">{step.detail}</div>
                    )}
                  </div>
                </div>
                <span className="acp-tool-step-status">
                  {formatToolStepStatusLabel(step.status, labels)}
                </span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
});

export const AcpPermissionBlock = React.memo<{
  block: Extract<AcpDisplayBlock, { kind: 'permission' }>;
  sessionId: string;
  mode: 'card' | 'focus' | 'drawer';
  labels: AcpSessionLabels;
  onRespondPermission: (
    sessionId: string,
    requestId: string,
    decision: AcpPermissionDecision,
  ) => void;
}>(function AcpPermissionBlock({ block, sessionId, mode, labels, onRespondPermission }) {
  const resolvedLabel = block.resolution
    ? labels.permissionDecisions[block.resolution]
    : null;
  return (
    <div className={`acp-permission-box ${resolvedLabel ? 'is-resolved' : ''}`}>
      <div className="acp-permission-head">
        <span>{resolvedLabel ? `✓ ${resolvedLabel}` : labels.permissionRequired}</span>
      </div>
      <div className="acp-permission-title">{block.title}</div>
      {!resolvedLabel && block.rawInputSummary && mode !== 'card' && (
        <div className="acp-permission-raw">{block.rawInputSummary}</div>
      )}
      {!resolvedLabel && (
        <div className="acp-permission-actions">
          <button
            type="button"
            className="acp-perm-btn is-once"
            onClick={() => onRespondPermission(sessionId, block.requestId, 'allow_once')}
          >
            {labels.allowOnce}
          </button>
          <button
            type="button"
            className="acp-perm-btn is-session"
            onClick={() => onRespondPermission(sessionId, block.requestId, 'allow_session')}
          >
            {labels.allowSession}
          </button>
          <button
            type="button"
            className="acp-perm-btn is-reject"
            onClick={() => onRespondPermission(sessionId, block.requestId, 'reject')}
          >
            {labels.reject}
          </button>
        </div>
      )}
    </div>
  );
});

export const AcpErrorBlock = React.memo<{
  block: Extract<AcpDisplayBlock, { kind: 'error' }>;
  technicalDetailsLabel: string;
}>(function AcpErrorBlock({ block, technicalDetailsLabel }) {
  return (
    <div className="acp-error-card">
      <div className="acp-error-summary">{block.summary}</div>
      <div className="acp-error-hint">{block.hint}</div>
      <details className="acp-error-details">
        <summary>{technicalDetailsLabel}</summary>
        <pre>{block.detail}</pre>
      </details>
    </div>
  );
});

export interface AcpTimelineBlockProps {
  block: AcpDisplayBlock;
  sessionId: string;
  mode: 'card' | 'focus' | 'drawer';
  expanded: boolean;
  isActiveStreaming?: boolean;
  blockIndex?: number;
  labels: AcpSessionLabels;
  locale: ResolvedLocale;
  onToggleGroup: (blockId: string) => void;
  onRespondPermission: (
    sessionId: string,
    requestId: string,
    decision: AcpPermissionDecision,
  ) => void;
  onOpenImageLightbox?: (attachment: AcpPromptAttachment, url: string) => void;
}

function renderInnerBlock({
  block,
  sessionId,
  mode,
  expanded,
  labels,
  locale,
  onToggleGroup,
  onRespondPermission,
  onOpenImageLightbox,
}: AcpTimelineBlockProps): React.ReactNode {
  switch (block.kind) {
    case 'user':
      return (
        <AcpUserMessageBlock
          text={block.text}
          source={block.source}
          dispatchLabel={formatDispatchSourceLabel(block.source, locale)}
          sourceLabel={block.sourceLabel}
          attachments={block.attachments}
          labels={labels}
          onOpenImageLightbox={onOpenImageLightbox}
        />
      );
    case 'assistant':
      return <AcpAssistantMessageBlock text={block.text} />;
    case 'thought_group':
      return (
        <AcpThoughtGroupBlock
          block={block}
          expanded={expanded}
          labels={labels}
          onToggleGroup={onToggleGroup}
        />
      );
    case 'tool_group':
      return (
        <AcpToolGroupBlock
          block={block}
          expanded={expanded}
          labels={labels}
          onToggleGroup={onToggleGroup}
        />
      );
    case 'permission':
      return (
        <AcpPermissionBlock
          block={block}
          sessionId={sessionId}
          mode={mode}
          labels={labels}
          onRespondPermission={onRespondPermission}
        />
      );
    case 'error':
      return <AcpErrorBlock block={block} technicalDetailsLabel={labels.technicalDetails} />;
  }
}

export const AcpTimelineBlock = React.memo<AcpTimelineBlockProps>(function AcpTimelineBlock(
  props,
) {
  return (
    <div
      className="acp-timeline-item"
      data-block-id={props.block.id}
      data-block-kind={props.block.kind}
      data-block-index={props.blockIndex}
      data-acp-streaming={props.isActiveStreaming ? 'true' : undefined}
    >
      {renderInnerBlock(props)}
    </div>
  );
});

export interface AcpTimelineHistoryListProps {
  blocks: readonly AcpDisplayBlock[];
  sessionId: string;
  mode: 'card' | 'focus' | 'drawer';
  expandedIds: ReadonlySet<string>;
  labels: AcpSessionLabels;
  locale: ResolvedLocale;
  onToggleGroup: (blockId: string) => void;
  onRespondPermission: (
    sessionId: string,
    requestId: string,
    decision: AcpPermissionDecision,
  ) => void;
  onOpenImageLightbox?: (attachment: AcpPromptAttachment, url: string) => void;
}

export const AcpTimelineHistoryList = React.memo<AcpTimelineHistoryListProps>(
  function AcpTimelineHistoryList({
    blocks,
    sessionId,
    mode,
    expandedIds,
    labels,
    locale,
    onToggleGroup,
    onRespondPermission,
    onOpenImageLightbox,
  }) {
    if (blocks.length === 0) return null;
    return (
      <div className="acp-timeline-history-list">
        {blocks.map((block) => (
          <AcpTimelineBlock
            key={block.id}
            block={block}
            sessionId={sessionId}
            mode={mode}
            expanded={expandedIds.has(block.id)}
            labels={labels}
            locale={locale}
            onToggleGroup={onToggleGroup}
            onRespondPermission={onRespondPermission}
            onOpenImageLightbox={onOpenImageLightbox}
          />
        ))}
      </div>
    );
  },
);
