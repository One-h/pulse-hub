import React, { useMemo } from 'react';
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
  type AcpProcessEntry,
} from '../canvas-runtime/acpSessionTimeline';
import {
  collectToolGroupArtifactRefs,
  extractTimelineArtifactRef,
  type ResolvedTimelineArtifact,
  type ResolveTimelineArtifactFn,
  type TimelineArtifactRef,
} from '../canvas-runtime/acpTimelineArtifactLink';
import type { LocaleDictionary, ResolvedLocale } from '../i18n';
import { stripInjectedAcpPromptContext } from '../theme/agentConfig';
import { AcpTimelineAttachments } from './AcpTimelineAttachments';
import { SafeMarkdownView } from './MarkdownContent';
import '../styles/acp-timeline-artifact.css';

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
        <span
          className="acp-msg-user-source"
          data-testid="acp-msg-user-source"
          title={sourceLabel}
        >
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

const LONG_TOOL_DETAIL_CHARS = 240;
const LONG_TOOL_DETAIL_LINES = 4;

function resolveFallbackArtifact(
  ref: TimelineArtifactRef,
  labels: AcpSessionLabels,
): ResolvedTimelineArtifact {
  return {
    ref,
    widgetId: ref.widgetId,
    title: ref.title?.trim() || ref.artifactId?.trim() || labels.artifactFallbackTitle,
    status: 'same-canvas',
    canvasId: ref.canvasId,
    canvasName: null,
    clickable: true,
    fallbackLayout: ref.fallbackLayout,
  };
}

function getArtifactLinkCopy(resolved: ResolvedTimelineArtifact, labels: AcpSessionLabels): {
  tooltip: string;
  actionOrTag: string;
  ariaLabel: string;
} {
  if (resolved.status === 'archived') {
    const tooltip = labels.artifactArchivedTitle(resolved.title);
    return {
      tooltip,
      actionOrTag: labels.artifactArchivedTag,
      ariaLabel: tooltip,
    };
  }
  if (resolved.status === 'removed' || !resolved.clickable) {
    const tooltip = labels.artifactRemovedTitle(resolved.title);
    return {
      tooltip,
      actionOrTag: labels.artifactRemovedTag,
      ariaLabel: tooltip,
    };
  }
  if (resolved.status === 'cross-canvas' && resolved.canvasName) {
    return {
      tooltip: labels.artifactJumpCanvasTitle(resolved.title, resolved.canvasName),
      actionOrTag: labels.artifactFocusBtn,
      ariaLabel: labels.artifactFocusAria(resolved.title),
    };
  }
  return {
    tooltip: labels.artifactFocusTitle(resolved.title),
    actionOrTag: labels.artifactFocusBtn,
    ariaLabel: labels.artifactFocusAria(resolved.title),
  };
}

function isLongToolDetail(detail: string): boolean {
  if (detail.length > LONG_TOOL_DETAIL_CHARS) return true;
  let lineBreaks = 0;
  for (let i = 0; i < detail.length; i += 1) {
    if (detail.charCodeAt(i) === 10) {
      lineBreaks += 1;
      if (lineBreaks >= LONG_TOOL_DETAIL_LINES) return true;
    }
  }
  return false;
}

function renderProcessEntry(
  step: AcpProcessEntry,
  labels: AcpSessionLabels,
  resolveRef: ((ref: TimelineArtifactRef) => ResolvedTimelineArtifact) | null,
  onLocateTimelineArtifact?: (resolved: ResolvedTimelineArtifact) => void,
): React.ReactNode {
  switch (step.kind) {
    case 'thought':
      return (
        <div
          key={step.id}
          className="acp-process-entry is-thought"
          data-process-entry-kind="thought"
        >
          <div className="acp-process-entry-head">
            <span className="acp-process-entry-tag">
              <span aria-hidden="true">💭</span>
              <span>{labels.processEntryThoughtLabel}</span>
            </span>
            {step.lineCount > 1 && (
              <span className="acp-process-entry-meta">
                {labels.thoughtLinesCount(step.lineCount)}
              </span>
            )}
          </div>
          <div className="acp-process-thought-text">{step.text}</div>
        </div>
      );

    case 'tool': {
      const runningStep = isToolRunningStatus(step.status);
      const failedStep = isToolFailedStatus(step.status);
      const icon = runningStep ? '●' : failedStep ? '!' : '✓';
      const iconClass = runningStep
        ? 'is-running'
        : failedStep
          ? 'is-failed'
          : 'is-done';
      const detailText = step.detail?.trim() || null;
      const locations = step.locations?.filter((loc) => loc.trim().length > 0) ?? [];
      const stepArtifactRef = resolveRef ? extractTimelineArtifactRef(step) : null;
      const stepResolved = stepArtifactRef && resolveRef ? resolveRef(stepArtifactRef) : null;
      const stepCopy = stepResolved ? getArtifactLinkCopy(stepResolved, labels) : null;
      return (
        <div
          key={step.id}
          className="acp-process-entry is-tool"
          data-process-entry-kind="tool"
        >
          <div className="acp-tool-step-row">
            <div className="acp-tool-step-left">
              <span className={`acp-tool-step-icon ${iconClass}`}>{icon}</span>
              <div className="acp-tool-step-title">
                <div>{step.title}</div>
                {locations.length > 0 && (
                  <div className="acp-tool-step-locations">
                    {locations.map((loc) => (
                      <code key={loc} className="acp-tool-step-location">
                        {loc}
                      </code>
                    ))}
                  </div>
                )}
                {detailText &&
                  (isLongToolDetail(detailText) ? (
                    <details className="acp-tool-step-detail-disclosure">
                      <summary>{labels.processEntryDetailToggle}</summary>
                      <div className="acp-tool-step-detail">{detailText}</div>
                    </details>
                  ) : (
                    <div className="acp-tool-step-detail">{detailText}</div>
                  ))}
              </div>
            </div>
            <div className="acp-tool-step-right">
              {stepResolved && stepCopy && (
                <button
                  type="button"
                  className={`acp-tool-step-locate-btn ${stepResolved.clickable ? '' : 'is-unavailable'}`}
                  data-testid="acp-tool-step-artifact-locate"
                  data-widget-id={stepResolved.widgetId}
                  data-artifact-status={stepResolved.status}
                  aria-disabled={stepResolved.clickable ? undefined : 'true'}
                  aria-label={stepCopy.ariaLabel}
                  title={stepCopy.tooltip}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation();
                    onLocateTimelineArtifact?.(stepResolved);
                  }}
                >
                  {stepCopy.actionOrTag}
                </button>
              )}
              <span className="acp-tool-step-status">
                {formatToolStepStatusLabel(step.status, labels)}
              </span>
            </div>
          </div>
        </div>
      );
    }

    case 'assistant':
      return (
        <div
          key={step.id}
          className="acp-process-entry is-note"
          data-process-entry-kind="assistant"
        >
          <div className="acp-process-entry-head">
            <span className="acp-process-entry-tag">{labels.processEntryNoteLabel}</span>
          </div>
          <div className="acp-process-note-text">
            <SafeMarkdownView content={step.text} variant="acp" />
          </div>
        </div>
      );

    case 'permission': {
      const decisionLabel = step.resolution
        ? labels.permissionDecisions[step.resolution]
        : labels.permissionDecisions.allow_once;
      const isRejected = step.resolution === 'reject';
      return (
        <div
          key={step.id}
          className="acp-process-entry is-permission"
          data-process-entry-kind="permission"
        >
          <div className={`acp-process-perm-row ${isRejected ? 'is-rejected' : 'is-allowed'}`}>
            <span className="acp-process-perm-badge">
              {isRejected ? `✕ ${decisionLabel}` : `✓ ${decisionLabel}`}
            </span>
            <span className="acp-process-perm-title">{step.title}</span>
          </div>
        </div>
      );
    }
  }
}

export const AcpProcessGroupBlock = React.memo<{
  block: Extract<AcpDisplayBlock, { kind: 'process_group' }>;
  expanded: boolean;
  labels: AcpSessionLabels;
  onToggleGroup: (blockId: string) => void;
  resolveTimelineArtifact?: ResolveTimelineArtifactFn;
  onLocateTimelineArtifact?: (resolved: ResolvedTimelineArtifact) => void;
}>(function AcpProcessGroupBlock({
  block,
  expanded,
  labels,
  onToggleGroup,
  resolveTimelineArtifact,
  onLocateTimelineArtifact,
}) {
  const artifactRefs = useMemo(
    () =>
      collectToolGroupArtifactRefs(
        block.entries.filter(
          (entry): entry is Extract<AcpProcessEntry, { kind: 'tool' }> => entry.kind === 'tool',
        ),
      ),
    [block.entries],
  );
  const enableArtifactLinks = Boolean(onLocateTimelineArtifact || resolveTimelineArtifact);
  const showArtifactLinks = artifactRefs.length > 0 && enableArtifactLinks;

  const resolveRef = (ref: TimelineArtifactRef): ResolvedTimelineArtifact =>
    resolveTimelineArtifact ? resolveTimelineArtifact(ref) : resolveFallbackArtifact(ref, labels);
  return (
    <div
      className={`acp-collapse-card acp-process-group ${block.isRunning ? 'is-running' : ''} ${block.hasFailure ? 'has-failure' : ''} ${expanded ? 'is-expanded' : ''}`}
      data-process-running={block.isRunning ? 'true' : 'false'}
      data-thought-count={block.thoughtCount}
      data-tool-count={block.toolCount}
      data-failed-count={block.failedToolCount}
    >
      <button
        type="button"
        className="acp-collapse-trigger acp-process-trigger"
        data-testid="acp-process-trigger"
        aria-expanded={expanded}
        title={expanded ? labels.processCollapseTitle : labels.processExpandTitle}
        onClick={() => onToggleGroup(block.id)}
      >
        <span className="acp-collapse-main">
          {block.isRunning ? (
            <span className="acp-status-dot status-running acp-process-dot" aria-hidden="true" />
          ) : block.hasFailure ? (
            <span className="acp-process-icon is-warning" aria-hidden="true">
              !
            </span>
          ) : (
            <span className="acp-process-icon is-done" aria-hidden="true">
              <svg
                width="11"
                height="11"
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M3.5 8.5 6.5 11.5 12.5 4.5" />
              </svg>
            </span>
          )}
          <span className="acp-collapse-label acp-process-summary">{block.summaryText}</span>
          {block.activePreview && (
            <span className="acp-process-preview" title={block.activePreview}>
              · {block.activePreview}
            </span>
          )}
        </span>
        <span className="acp-collapse-meta">
          {block.failedToolCount > 0 && (
            <span className="acp-process-fail-badge" data-testid="acp-process-fail-badge">
              {labels.processFailedCount(block.failedToolCount)}
            </span>
          )}
          <span className="acp-process-chevron" aria-hidden="true">
            {expanded ? '▾' : '▸'}
          </span>
        </span>
      </button>
      {showArtifactLinks && (
        <div className="acp-artifact-links" data-testid="acp-timeline-artifact-links">
          {artifactRefs.map((ref) => {
            const resolved = resolveRef(ref);
            const copy = getArtifactLinkCopy(resolved, labels);
            return (
              <button
                key={resolved.widgetId}
                type="button"
                className={`acp-artifact-link-pill ${resolved.clickable ? 'is-clickable' : 'is-unavailable'}`}
                data-testid="acp-timeline-artifact-link"
                data-widget-id={resolved.widgetId}
                data-artifact-status={resolved.status}
                data-target-canvas-id={resolved.canvasId ?? undefined}
                aria-disabled={resolved.clickable ? undefined : 'true'}
                aria-label={copy.ariaLabel}
                title={copy.tooltip}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  onLocateTimelineArtifact?.(resolved);
                }}
              >
                <span className="acp-artifact-link-main">
                  <span className="acp-artifact-link-icon" aria-hidden="true">
                    <svg
                      width="12"
                      height="12"
                      viewBox="0 0 16 16"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.5"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    >
                      <rect x="2" y="2.5" width="12" height="11" rx="2" />
                      <path d="M2 6h12" />
                    </svg>
                  </span>
                  <span className="acp-artifact-link-title">{resolved.title}</span>
                  {resolved.status === 'cross-canvas' && resolved.canvasName && (
                    <span className="acp-artifact-link-canvas">{resolved.canvasName}</span>
                  )}
                </span>
                {resolved.clickable ? (
                  <span className="acp-artifact-link-action">
                    <span>{copy.actionOrTag}</span>
                    <span aria-hidden="true">↗</span>
                  </span>
                ) : (
                  <span className="acp-artifact-link-status-tag">{copy.actionOrTag}</span>
                )}
              </button>
            );
          })}
        </div>
      )}
      {expanded && (
        <div className="acp-process-body" data-testid="acp-process-body">
          {block.entries.map((step) =>
            renderProcessEntry(
              step,
              labels,
              enableArtifactLinks ? resolveRef : null,
              onLocateTimelineArtifact,
            ),
          )}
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
  resolveTimelineArtifact?: ResolveTimelineArtifactFn;
  onLocateTimelineArtifact?: (resolved: ResolvedTimelineArtifact) => void;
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
  resolveTimelineArtifact,
  onLocateTimelineArtifact,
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
    case 'process_group':
      return (
        <AcpProcessGroupBlock
          block={block}
          expanded={expanded}
          labels={labels}
          onToggleGroup={onToggleGroup}
          resolveTimelineArtifact={resolveTimelineArtifact}
          onLocateTimelineArtifact={onLocateTimelineArtifact}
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
  resolveTimelineArtifact?: ResolveTimelineArtifactFn;
  onLocateTimelineArtifact?: (resolved: ResolvedTimelineArtifact) => void;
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
    resolveTimelineArtifact,
    onLocateTimelineArtifact,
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
            resolveTimelineArtifact={resolveTimelineArtifact}
            onLocateTimelineArtifact={onLocateTimelineArtifact}
          />
        ))}
      </div>
    );
  },
);
