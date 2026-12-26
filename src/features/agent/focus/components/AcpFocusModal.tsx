import React, { useCallback, useEffect } from 'react';
import type {
  AcpPermissionDecision,
  AcpPermissionMode,
  AcpPromptAttachment,
  AcpSessionCardRecord,
  WidgetBundle,
} from '@contracts';
import type { ActionAdoptSignal, ActionExecutionOutcome } from '@features/widgets';
import {
  deriveDefaultAcpCardTitle,
  getAcpEngineMeta,
  getAcpStatusMeta,
  getPendingPermissions,
  type AcpSessionRuntimeState,
} from '../../timeline/model/acpSessionTimeline';
import type {
  ArtifactInlineCommentSubmitHandler,
  ArtifactSourceUiState,
  GraphForkRequestPayload,
} from '@features/artifacts';
import { useI18n } from '@shared/i18n';
import type { RunQueuedPromptOptions } from '../../session/model/acpTypes';
import { useAcpFocusLinkedArtifacts } from '../hooks/useAcpFocusLinkedArtifacts';
import { useAcpSessionRuntime } from '../../session/model/acpRuntimeStore';
import {
  formatParentLineageBadgeCopy,
  type ParentCardResolution,
} from '../../lineage/model/acpLineage';
import type {
  ResolvedTimelineArtifact,
  ResolveTimelineArtifactFn,
} from '../../timeline/model/acpTimelineArtifactLink';
import { AcpCwdBadge } from '../../session/components/AcpCwdBadge';
import { AcpFocusArtifactPane } from './AcpFocusArtifactPane';
import { AcpFocusLinkedArtifactsBar } from './AcpFocusLinkedArtifactsBar';
import { AcpInlineTitle } from '../../session/components/AcpInlineTitle';
import { AcpSessionControls } from '../../session/components/AcpSessionControls';
import { FocusModalResizeHandles } from '@shared/ui/FocusModalResizeHandles';
import {
  useResizableFocusModal,
  type FocusModalSizeMode,
} from '@shared/hooks/useResizableFocusModal';
import { useDeveloperMode } from '@shared/lib/developerMode';
import { THEMES, type DesignTokens } from '@shared/theme/tokens';
import { AcpTimelineView } from '../../timeline/components/AcpTimelineView';
import '../../session/components/acp-session-card.css';
import '../../lineage/components/acp-lineage.css';
import './acp-focus-split.css';

const EMPTY_BUNDLES: readonly WidgetBundle[] = [];
const NOOP_SANDBOX_STATE_UPDATE = () => undefined;
const NOOP_TRIGGER_ACTION = () => ({ ok: false, error: 'unavailable' });

export interface AcpFocusModalProps {
  session: AcpSessionCardRecord | null;
  runtime?: AcpSessionRuntimeState | null;
  activeCanvasId?: string;
  activeCanvasName?: string;
  parentInfo?: ParentCardResolution | null;
  childCount?: number;
  bundles?: readonly WidgetBundle[];
  tokens?: DesignTokens;
  windowHidden?: boolean;
  lowPower?: boolean;
  lastActionOutcome?: ActionExecutionOutcome | null;
  lastAdoptedAiAction?: ActionAdoptSignal | null;
  developerMode?: boolean;
  liveBusyWidgetId?: string | null;
  artifactSourceStateByWidget?: Record<string, ArtifactSourceUiState>;
  onReloadSourceFile?: (widgetId: string) => void;
  onRevealSourceFile?: (widgetId: string) => void;
  onExportSourceFile?: (widgetId: string) => void;
  onFocusParentSession?: (parentInfo: ParentCardResolution) => void;
  onRenameTitle?: (sessionId: string, nextTitle: string) => void | Promise<void>;
  onClose: () => void;
  onSendPrompt: (
    sessionId: string,
    text: string,
    attachments?: AcpPromptAttachment[],
    wireText?: string,
  ) => void | Promise<void>;
  onCancelTurn: (sessionId: string) => void | Promise<void>;
  onRespondPermission: (
    sessionId: string,
    requestId: string,
    decision: AcpPermissionDecision,
  ) => void | Promise<void>;
  onChangeModel?: (sessionId: string, modelId: string) => void | Promise<void>;
  onChangeThoughtLevel?: (sessionId: string, thoughtLevel: string) => void | Promise<void>;
  onChangePermissionMode?: (sessionId: string, mode: AcpPermissionMode) => void | Promise<void>;
  onToggleAutoDeliverArtifacts?: (sessionId: string, enabled: boolean) => void | Promise<void>;
  canvasObserverEnabled?: boolean;
  onToggleObserverPaused?: (sessionId: string, paused: boolean) => void | Promise<void>;
  onRunQueuedPrompt?: (
    sessionId: string,
    index: number,
    options?: RunQueuedPromptOptions,
  ) => void | Promise<void>;
  onRemoveQueuedPrompt: (sessionId: string, index: number) => void;
  onLoadEarlierHistory?: (sessionId: string) => void | Promise<void>;
  resolveTimelineArtifact?: ResolveTimelineArtifactFn;
  onLocateTimelineArtifact?: (resolved: ResolvedTimelineArtifact) => void | Promise<void>;
  onLocateLinkedArtifactOnCanvas?: (bundle: WidgetBundle) => void | Promise<void>;
  onOpenArtifactFullscreen?: (widgetId: string) => void;
  onDeleteArtifact?: (widgetId: string) => void | Promise<void>;
  onRequestActivateLive?: (widgetId: string) => void;
  onPauseLive?: (widgetId: string) => void;
  onRefreshLive?: (widgetId: string) => void;
  onPromoteArtifact?: (widgetId: string) => void;
  onRequestGraphFork?: (payload: GraphForkRequestPayload) => void;
  onSubmitInlineComment?: ArtifactInlineCommentSubmitHandler;
  onOpenWidgetConfig?: (bundle: WidgetBundle) => void;
  onUpdateWidgetState?: (widgetId: string, nextState: Record<string, unknown>) => void;
  onSandboxStateUpdate?: (widgetId: string, state: Record<string, unknown>, merge: boolean) => void;
  onTriggerActionById?: (
    widgetId: string,
    actionId: string,
    payload?: Record<string, unknown>,
  ) => { ok: boolean; error?: string };
}

export const AcpFocusModal: React.FC<AcpFocusModalProps> = ({
  session,
  runtime: runtimeProp,
  activeCanvasId,
  activeCanvasName,
  parentInfo = null,
  childCount = 0,
  bundles = EMPTY_BUNDLES,
  tokens = THEMES.obsidian,
  windowHidden = false,
  lowPower = false,
  lastActionOutcome = null,
  lastAdoptedAiAction = null,
  developerMode,
  liveBusyWidgetId = null,
  artifactSourceStateByWidget,
  onReloadSourceFile,
  onRevealSourceFile,
  onExportSourceFile,
  onFocusParentSession,
  onRenameTitle,
  onClose,
  onSendPrompt,
  onCancelTurn,
  onRespondPermission,
  onChangeModel,
  onChangeThoughtLevel,
  onChangePermissionMode,
  onToggleAutoDeliverArtifacts,
  canvasObserverEnabled = false,
  onToggleObserverPaused,
  onRunQueuedPrompt,
  onRemoveQueuedPrompt,
  onLoadEarlierHistory,
  resolveTimelineArtifact,
  onLocateTimelineArtifact,
  onLocateLinkedArtifactOnCanvas,
  onOpenArtifactFullscreen,
  onDeleteArtifact,
  onRequestActivateLive,
  onPauseLive,
  onRefreshLive,
  onPromoteArtifact,
  onRequestGraphFork,
  onSubmitInlineComment,
  onOpenWidgetConfig,
  onUpdateWidgetState,
  onSandboxStateUpdate = NOOP_SANDBOX_STATE_UPDATE,
  onTriggerActionById = NOOP_TRIGGER_ACTION,
}) => {
  const { resolvedLocale, t } = useI18n();
  const isDevMode = useDeveloperMode(developerMode);
  const s = t.acpSession;
  const fa = s.focusArtifacts;
  const fm = t.focusModal;
  const subscribedRuntime = useAcpSessionRuntime(
    runtimeProp === undefined ? session?.sessionId ?? null : null,
  );
  const runtime = runtimeProp !== undefined ? runtimeProp : subscribedRuntime ?? null;

  const {
    linkedArtifacts,
    hasLinkedArtifacts,
    layoutMode,
    isSplitExpanded,
    narrowActiveTab,
    selectedWidgetId,
    selectedBundle,
    newlyDeliveredIds,
    splitRatio,
    isResizing,
    workspaceRef,
    setNarrowActiveTab,
    toggleSplitOpen,
    collapseSplit,
    openArtifactInPreview,
    tryOpenTimelineArtifactInPreview,
    handleDividerPointerDown,
    handleDividerKeyDown,
  } = useAcpFocusLinkedArtifacts({
    sessionId: session?.sessionId ?? null,
    bundles,
  });

  const isWideSplit = isSplitExpanded && layoutMode === 'split';
  const focusSizeMode: FocusModalSizeMode = isWideSplit ? 'acp-split' : 'acp-single';
  const {
    modalRef,
    isMaximized,
    isResizing: isResizingModal,
    hasCustomSize,
    activeDirection: activeResizeDirection,
    modalSizeStyle,
    modalClassName: resizeModalClassName,
    toggleMaximize,
    handleResizeStart,
    handleHeaderDoubleClick,
  } = useResizableFocusModal({
    mode: focusSizeMode,
    isOpen: Boolean(session && runtime),
  });

  useEffect(() => {
    if (!session) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (
          document.querySelector('[data-testid="confirm-modal"]') ||
          document.querySelector('[data-testid="acp-image-lightbox"]') ||
          document.querySelector('[data-testid="acp-title-input"]') ||
          document.querySelector('[data-schema-media-lightbox="open"]') ||
          document.querySelector('[data-testid="artifact-live-approval-modal"]') ||
          document.querySelector('[data-testid="graph-fork-modal"]') ||
          document.querySelector('[data-testid="acp-mention-menu"]') ||
          document.querySelector('[data-testid="zone-feed-agent-menu"]')
        ) {
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown, { capture: true });
    return () => window.removeEventListener('keydown', handleKeyDown, { capture: true });
  }, [onClose, session]);

  const handleTimelineArtifactClick = useCallback(
    (resolved: ResolvedTimelineArtifact) => {
      if (tryOpenTimelineArtifactInPreview(resolved.widgetId, resolved.ref.artifactId)) {
        return;
      }
      return onLocateTimelineArtifact?.(resolved);
    },
    [onLocateTimelineArtifact, tryOpenTimelineArtifactInPreview],
  );

  if (!session || !runtime) return null;

  const engineMeta = getAcpEngineMeta(session.engine, resolvedLocale);
  const defaultTitle = deriveDefaultAcpCardTitle(session.engine, session.cwd, resolvedLocale);
  const displayTitle = session.title?.trim() || defaultTitle;
  const hasPendingPermission = getPendingPermissions(runtime).length > 0;
  const statusMeta = getAcpStatusMeta(runtime.status, hasPendingPermission, resolvedLocale, false);
  const parentBadge = parentInfo ? formatParentLineageBadgeCopy(parentInfo, resolvedLocale) : null;
  const hasLineageRow = Boolean(parentBadge) || childCount > 0;

  const isNarrowTabs = isSplitExpanded && layoutMode === 'tabs';
  const shouldRenderArtifactPane =
    isSplitExpanded &&
    selectedBundle !== null &&
    (layoutMode === 'split' || narrowActiveTab === 'artifact');
  const isChatHiddenByTab = isNarrowTabs && narrowActiveTab === 'artifact';

  const modalClassName = [
    'modal-card',
    'acp-focus-modal',
    `acp-status-${runtime.status}`,
    isWideSplit ? 'is-split-open' : '',
    isNarrowTabs ? 'is-narrow-tabs' : '',
    isResizing ? 'is-resizing-split' : '',
    resizeModalClassName,
  ]
    .filter(Boolean)
    .join(' ');

  const splitWorkspaceStyle = isWideSplit
    ? ({ '--acp-focus-split-ratio': splitRatio.toFixed(4) } as React.CSSProperties)
    : undefined;

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        ref={modalRef}
        className={modalClassName}
        style={modalSizeStyle}
        role="dialog"
        aria-modal="true"
        aria-label={s.focusModalAria(engineMeta.label)}
        data-testid="acp-focus-modal"
        data-layout-mode={isWideSplit ? 'split' : isNarrowTabs ? 'tabs' : 'single'}
        data-split-open={isSplitExpanded ? 'true' : 'false'}
        data-linked-artifact-count={linkedArtifacts.length}
        data-maximized={isMaximized ? 'true' : 'false'}
        data-resizing-modal={isResizingModal ? 'true' : 'false'}
        data-custom-size={hasCustomSize ? 'true' : 'false'}
      >
        <div
          className={`acp-focus-header acp-status-${runtime.status}`}
          onDoubleClick={handleHeaderDoubleClick}
        >
          <div className={`acp-status-bar status-${runtime.status}`} aria-hidden="true" />
          <div className="acp-focus-header-top">
            <div className="acp-header-meta">
              <span className={`acp-status-dot status-${runtime.status}`} />
              <span className={`acp-engine-badge engine-${engineMeta.toneClass}`}>
                {engineMeta.label}
              </span>
              <AcpInlineTitle
                sessionId={session.sessionId}
                title={displayTitle}
                variant="focus"
                onRenameTitle={onRenameTitle}
              />
              {isDevMode && (
                <code className="acp-focus-coord-pill" data-testid="acp-focus-dev-coords">
                  canvasId: {session.canvasId} · sessionId: {session.sessionId}
                </code>
              )}
            </div>

            <div className="widget-bar-actions">
              {hasLinkedArtifacts && (
                <button
                  type="button"
                  className={`ghost-btn acp-focus-split-toggle-btn ${
                    isSplitExpanded ? 'is-active' : ''
                  }`}
                  data-testid="acp-focus-split-toggle-btn"
                  aria-expanded={isSplitExpanded}
                  aria-label={fa.toggleBtnAria(linkedArtifacts.length, isSplitExpanded)}
                  title={
                    isSplitExpanded
                      ? fa.toggleCollapseTitle
                      : fa.toggleExpandTitle(linkedArtifacts.length)
                  }
                  onClick={toggleSplitOpen}
                >
                  <span className="acp-focus-split-toggle-icon" aria-hidden="true">
                    ◫
                  </span>
                  <span>{fa.toggleBtnLabel(linkedArtifacts.length)}</span>
                </button>
              )}
              <span className={`acp-status-pill status-${runtime.status}`}>
                {runtime.status === 'done' ? `✓ ${statusMeta.label}` : statusMeta.label}
              </span>
              <button
                type="button"
                className={`focus-modal-maximize-btn ${isMaximized ? 'is-active' : ''}`}
                data-testid="acp-focus-maximize-btn"
                aria-pressed={isMaximized}
                aria-label={isMaximized ? fm.restoreBtnAria : fm.maximizeBtnAria}
                title={isMaximized ? fm.restoreBtnTitle : fm.maximizeBtnTitle}
                onClick={toggleMaximize}
              >
                <span className="focus-modal-maximize-icon" aria-hidden="true">
                  {isMaximized ? '⤡' : '⤢'}
                </span>
              </button>
              <button
                type="button"
                className="ghost-btn"
                data-testid="acp-focus-close-btn"
                onClick={onClose}
              >
                {s.exitFocusBtn}
              </button>
            </div>
          </div>

          <div className="acp-focus-cwd-row" data-testid="acp-focus-cwd-row">
            <AcpCwdBadge cwd={session.cwd} variant="focus" />
          </div>
        </div>

        {hasLineageRow && (
          <div className="acp-focus-lineage-row">
            {parentBadge &&
              parentInfo &&
              (parentInfo.clickable && onFocusParentSession ? (
                <button
                  type="button"
                  className="acp-lineage-parent-link acp-lineage-parent-link--clickable"
                  data-testid="acp-focus-parent-link"
                  title={parentBadge.tooltip}
                  onClick={() => onFocusParentSession(parentInfo)}
                >
                  {parentBadge.label}
                </button>
              ) : (
                <span
                  className="acp-lineage-parent-link acp-lineage-parent-link--muted"
                  data-testid="acp-focus-parent-link"
                  title={parentBadge.tooltip}
                >
                  {parentBadge.label}
                </span>
              ))}
            {childCount > 0 && (
              <span className="acp-lineage-children-badge" data-child-count={childCount}>
                {s.childSessionsCount(childCount)}
              </span>
            )}
          </div>
        )}

        {(onChangeModel ||
          onChangeThoughtLevel ||
          onChangePermissionMode ||
          onToggleAutoDeliverArtifacts) && (
          <AcpSessionControls
            session={session}
            variant="focus"
            autoDeliverTestId="focus-acp-auto-deliver-toggle"
            observerTestId="focus-acp-observer-toggle"
            canvasObserverEnabled={canvasObserverEnabled}
            observerStatus={runtime.observerStatus}
            observerEngine={runtime.observerEngine}
            observerModel={runtime.observerModel}
            observerUpdateCount={runtime.observerUpdateCount}
            observerLastObservedSeq={runtime.observerLastObservedSeq}
            developerMode={developerMode}
            onChangeModel={onChangeModel ?? (() => undefined)}
            onChangeThoughtLevel={onChangeThoughtLevel}
            onChangePermissionMode={onChangePermissionMode ?? (() => undefined)}
            onToggleAutoDeliverArtifacts={onToggleAutoDeliverArtifacts}
            onToggleObserverPaused={onToggleObserverPaused}
          />
        )}

        {hasLinkedArtifacts && (
          <AcpFocusLinkedArtifactsBar
            artifacts={linkedArtifacts}
            selectedWidgetId={selectedWidgetId}
            isPreviewActive={isSplitExpanded}
            newlyDeliveredIds={newlyDeliveredIds}
            onSelectArtifact={openArtifactInPreview}
            onDeleteArtifact={onDeleteArtifact}
          />
        )}

        {isNarrowTabs && (
          <div
            className="acp-focus-narrow-tabs"
            role="tablist"
            aria-label={fa.tabsAria}
            data-testid="acp-focus-narrow-tabs"
          >
            <button
              type="button"
              role="tab"
              className={`acp-focus-narrow-tab ${narrowActiveTab === 'chat' ? 'is-active' : ''}`}
              aria-selected={narrowActiveTab === 'chat'}
              data-testid="acp-focus-tab-chat"
              onClick={() => setNarrowActiveTab('chat')}
            >
              <span>{fa.tabChat}</span>
            </button>
            <button
              type="button"
              role="tab"
              className={`acp-focus-narrow-tab ${
                narrowActiveTab === 'artifact' ? 'is-active' : ''
              }`}
              aria-selected={narrowActiveTab === 'artifact'}
              data-testid="acp-focus-tab-artifact"
              onClick={() => setNarrowActiveTab('artifact')}
            >
              <span>{fa.tabArtifact}</span>
              <span className="acp-focus-narrow-tab-count">{linkedArtifacts.length}</span>
            </button>
          </div>
        )}

        <div
          ref={workspaceRef}
          className={`acp-focus-workspace ${isWideSplit ? 'is-wide-split' : ''}`}
          style={splitWorkspaceStyle}
          data-testid="acp-focus-workspace"
        >
          <div
            className={`acp-focus-chat-pane ${isChatHiddenByTab ? 'is-tab-hidden' : ''}`}
            data-testid="acp-focus-chat-pane"
            aria-hidden={isChatHiddenByTab || undefined}
          >
            <AcpTimelineView
              sessionId={session.sessionId}
              canvasId={session.canvasId}
              activeCanvasId={activeCanvasId ?? session.canvasId}
              activeCanvasName={activeCanvasName}
              engine={session.engine}
              cwd={session.cwd}
              promptCapabilities={session.promptCapabilities}
              parentSessionId={session.parentSessionId}
              systemPrompt={session.systemPrompt}
              autoDeliverArtifacts={Boolean(session.autoDeliverArtifacts)}
              runtime={runtime}
              mode="focus"
              autoFocusInput={!isChatHiddenByTab}
              onSendPrompt={onSendPrompt}
              onCancelTurn={onCancelTurn}
              onRespondPermission={onRespondPermission}
              onRunQueuedPrompt={onRunQueuedPrompt}
              onRemoveQueuedPrompt={onRemoveQueuedPrompt}
              onLoadEarlierHistory={onLoadEarlierHistory}
              resolveTimelineArtifact={resolveTimelineArtifact}
              onLocateTimelineArtifact={
                onLocateTimelineArtifact || hasLinkedArtifacts
                  ? handleTimelineArtifactClick
                  : undefined
              }
            />
          </div>

          {isWideSplit && (
            <div
              className="acp-focus-split-divider"
              data-testid="acp-focus-split-divider"
              role="separator"
              aria-orientation="vertical"
              aria-label={fa.dividerAria}
              aria-valuemin={20}
              aria-valuemax={80}
              aria-valuenow={Math.round(splitRatio * 100)}
              tabIndex={0}
              title={fa.dividerTitle}
              onPointerDown={handleDividerPointerDown}
              onKeyDown={handleDividerKeyDown}
            />
          )}

          {shouldRenderArtifactPane && selectedBundle && (
            <AcpFocusArtifactPane
              bundle={selectedBundle}
              sourceInfo={
                session
                  ? {
                      parentSessionId: session.sessionId,
                      status: 'same-canvas',
                      title: session.title || session.sessionId,
                      canvasId: session.canvasId ?? activeCanvasId ?? null,
                      canvasName: activeCanvasName ?? null,
                      clickable: true,
                      parentSession: session,
                    }
                  : null
              }
              tokens={tokens}
              windowHidden={windowHidden}
              lowPower={lowPower}
              lastActionOutcome={lastActionOutcome}
              lastAdoptedAiAction={lastAdoptedAiAction}
              developerMode={isDevMode}
              liveBusy={liveBusyWidgetId === selectedBundle.package.manifest.id}
              sourceFileState={
                artifactSourceStateByWidget?.[selectedBundle.package.manifest.id] ?? null
              }
              onReloadSourceFile={onReloadSourceFile}
              onRevealSourceFile={onRevealSourceFile}
              onExportSourceFile={onExportSourceFile}
              onLocateOnCanvas={onLocateLinkedArtifactOnCanvas}
              onOpenFullscreen={onOpenArtifactFullscreen}
              onDeleteArtifact={onDeleteArtifact}
              onCollapseSplit={collapseSplit}
              onRequestActivateLive={onRequestActivateLive}
              onPauseLive={onPauseLive}
              onRefreshLive={onRefreshLive}
              onPromoteArtifact={onPromoteArtifact}
              onRequestGraphFork={onRequestGraphFork}
              onSubmitInlineComment={onSubmitInlineComment}
              onOpenWidgetConfig={onOpenWidgetConfig}
              onUpdateWidgetState={onUpdateWidgetState}
              onSandboxStateUpdate={onSandboxStateUpdate}
              onTriggerActionById={onTriggerActionById}
            />
          )}
        </div>

        <FocusModalResizeHandles
          disabled={isMaximized}
          activeDirection={activeResizeDirection}
          onResizeStart={handleResizeStart}
        />
      </div>
    </div>
  );
};
