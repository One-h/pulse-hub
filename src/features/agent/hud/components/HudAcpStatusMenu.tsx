import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AcpSessionRuntimeState } from '../../timeline/model/acpSessionTimeline';
import {
  buildHudAcpStatusSummary,
  resolveHudAcpClickOpenFocus,
  type HudAcpScope,
  type HudAcpSessionItem,
} from '../model/hudAcpStatus';
import type { AcpSessionCardRecord, CanvasInfo } from '@contracts';
import type { LocateAcpSessionOptions } from '../../focus/hooks/useAcpFocusNavigation';
import { useOutsideDismiss } from '@shared/hooks/useOutsideDismiss';
import { getCurrentLocale, getDictionary, type ResolvedLocale } from '@shared/i18n';
import {
  useAcpRuntimeStore,
  useAcpStatusVersion,
  type AcpRuntimeStore,
} from '../../session/model/acpRuntimeStore';
import './hud-acp-status.css';

const EMPTY_SESSIONS: readonly AcpSessionCardRecord[] = [];
const EMPTY_CANVASES: readonly CanvasInfo[] = [];

export interface HudAcpStatusMenuProps {
  sessions?: readonly AcpSessionCardRecord[];
  canvases?: readonly CanvasInfo[];
  activeCanvasId?: string;
  resolvedLocale?: ResolvedLocale;
  acpRuntimeStore?: AcpRuntimeStore | null;
  runtimeById?: Readonly<Record<string, AcpSessionRuntimeState | undefined>>;
  onLocateAcpSession?: (
    session: AcpSessionCardRecord,
    options?: LocateAcpSessionOptions,
  ) => Promise<void> | void;
  developerMode?: boolean;
  commandPaletteOpen?: boolean;
  settingsOpen?: boolean;
  defaultOpen?: boolean;
  defaultScope?: HudAcpScope;
  archivableCompletedCount?: number;
  onOpenBatchArchive?: () => void;
}

export const HudAcpStatusMenu: React.FC<HudAcpStatusMenuProps> = React.memo(
  function HudAcpStatusMenu(props) {
    const ctxStore = useAcpRuntimeStore();
    const acpRuntimeStore =
      props.acpRuntimeStore !== undefined ? props.acpRuntimeStore : ctxStore;

    const sessions = props.sessions ?? EMPTY_SESSIONS;
    const canvases = props.canvases ?? EMPTY_CANVASES;
    const activeCanvasId = props.activeCanvasId ?? 'default';
    const resolvedLocale = props.resolvedLocale ?? getCurrentLocale();
    const onLocateAcpSession = props.onLocateAcpSession;
    const developerMode = props.developerMode ?? false;
    const commandPaletteOpen = props.commandPaletteOpen ?? false;
    const settingsOpen = props.settingsOpen ?? false;
    const archivableCompletedCount = props.archivableCompletedCount ?? 0;
    const onOpenBatchArchive = props.onOpenBatchArchive;

    const [open, setOpen] = useState(Boolean(props.defaultOpen));
    const [scope, setScope] = useState<HudAcpScope>(props.defaultScope ?? 'all');
    const [idleExpanded, setIdleExpanded] = useState(false);
    const rootRef = useRef<HTMLDivElement | null>(null);

    // Subscribe ONLY to ACP status/unread transitions (never streaming text/thought/tool deltas).
    const acpStatusVersion = useAcpStatusVersion(props.runtimeById === undefined, acpRuntimeStore);

    const closeMenu = useCallback(() => {
      setOpen(false);
    }, []);

    useOutsideDismiss({
      open,
      panelRef: rootRef,
      onClose: closeMenu,
      closeOnEscape: true,
    });

    useEffect(() => {
      if (commandPaletteOpen || settingsOpen) {
        setOpen(false);
      }
    }, [commandPaletteOpen, settingsOpen]);

    const runtimeSnapshot = useMemo(() => {
      void acpStatusVersion;
      void open;
      return props.runtimeById ?? acpRuntimeStore?.getSnapshot() ?? {};
    }, [acpRuntimeStore, acpStatusVersion, open, props.runtimeById]);

    const summary = useMemo(
      () =>
        buildHudAcpStatusSummary({
          sessions,
          runtimeById: runtimeSnapshot,
          canvases,
          activeCanvasId,
          scope,
          locale: resolvedLocale,
        }),
      [activeCanvasId, canvases, resolvedLocale, runtimeSnapshot, scope, sessions],
    );

    const copy = getDictionary(resolvedLocale).hudAcpStatus;
    const { allCounts, currentCounts } = summary;
    const hasActiveOrPending = allCounts.hasActiveOrPending;

    const activeSummaryParts: string[] = [];
    if (allCounts.needsAttentionCount > 0) {
      activeSummaryParts.push(copy.waitingShort(allCounts.needsAttentionCount));
    }
    if (allCounts.errorCount > 0) {
      activeSummaryParts.push(copy.errorShort(allCounts.errorCount));
    }
    if (allCounts.runningCount > 0) {
      activeSummaryParts.push(copy.runningShort(allCounts.runningCount));
    }
    if (allCounts.unreadDoneCount > 0) {
      activeSummaryParts.push(copy.unreadShort(allCounts.unreadDoneCount));
    }

    const capsuleTitle = hasActiveOrPending
      ? copy.capsuleTitleActive(activeSummaryParts.join(' · '))
      : allCounts.totalCount > 0
        ? copy.capsuleTitleIdle
        : copy.capsuleTitleNoSessions;

    const handleToggleOpen = useCallback(() => {
      setOpen((prev) => !prev);
    }, []);

    const handleSelectItem = useCallback(
      (item: HudAcpSessionItem, openFocus: boolean) => {
        setOpen(false);
        void onLocateAcpSession?.(item.session, { openFocus });
      },
      [onLocateAcpSession],
    );

    const renderSessionRow = (item: HudAcpSessionItem) => {
      const statusLabel =
        item.pendingPermissionCount > 0
          ? copy.pendingApprovalBadge(item.pendingPermissionCount)
          : item.statusMeta.label;
      const canvasDisplay = item.isCurrentCanvas ? copy.currentCanvasTag : item.canvasName;

      return (
        <div
          key={item.sessionId}
          className={`hud-acp-row tier-${item.urgencyTier}`}
          role="listitem"
          data-testid={`hud-acp-row-${item.sessionId}`}
          data-session-id={item.sessionId}
          data-urgency-tier={item.urgencyTier}
          data-canvas-id={item.canvasId}
        >
          <button
            type="button"
            className="hud-acp-row-main"
            data-testid={`hud-acp-row-main-${item.sessionId}`}
            title={copy.rowLocateTitle(item.canvasName)}
            onClick={(e) => {
              handleSelectItem(item, resolveHudAcpClickOpenFocus(e));
            }}
          >
            <div className="hud-acp-row-top">
              <span className={`hud-acp-row-dot tier-${item.urgencyTier}`} aria-hidden="true" />
              <span className={`hud-acp-engine-tag engine-${item.engineMeta.toneClass}`}>
                {item.engineMeta.shortLabel}
              </span>
              <span className="hud-acp-row-title">{item.title}</span>
              <span className={`hud-acp-row-status tier-${item.urgencyTier}`}>{statusLabel}</span>
            </div>
            <div className="hud-acp-row-meta">
              <span
                className={`hud-acp-canvas-badge ${item.isCurrentCanvas ? 'is-current' : 'is-remote'}`}
                data-testid={`hud-acp-row-canvas-${item.sessionId}`}
              >
                {canvasDisplay}
              </span>
              <span className="hud-acp-row-summary" title={item.summary}>
                {item.summary}
              </span>
              {developerMode && <code className="hud-acp-row-dev-id">{item.sessionId}</code>}
            </div>
          </button>
          <button
            type="button"
            className="hud-acp-row-focus-btn"
            data-testid={`hud-acp-row-focus-${item.sessionId}`}
            title={copy.focusActionTitle}
            aria-label={`${copy.focusActionLabel}: ${item.title}`}
            onClick={() => handleSelectItem(item, true)}
          >
            <span aria-hidden="true">⤢</span>
            <span>{copy.focusActionLabel}</span>
          </button>
        </div>
      );
    };

    const showCollapsedIdleGroup =
      summary.urgentOrRunningItems.length > 0 && summary.idleItems.length > 0;

    return (
      <div className="hud-acp-status-root" ref={rootRef} data-tauri-drag-region="false">
        <button
          type="button"
          data-testid="hud-acp-status-trigger"
          data-state={hasActiveOrPending ? 'active' : 'idle'}
          data-has-active={hasActiveOrPending ? 'true' : 'false'}
          data-attention-count={allCounts.needsAttentionCount}
          data-error-count={allCounts.errorCount}
          data-running-count={allCounts.runningCount}
          data-unread-count={allCounts.unreadDoneCount}
          data-total-count={allCounts.totalCount}
          className={`hud-acp-capsule ${open ? 'active' : ''} ${
            hasActiveOrPending ? 'has-active' : 'is-idle'
          } ${allCounts.needsAttentionCount > 0 ? 'has-attention' : ''} ${
            allCounts.errorCount > 0 ? 'has-error' : ''
          }`}
          data-tauri-drag-region="false"
          onClick={handleToggleOpen}
          title={capsuleTitle}
          aria-label={copy.capsuleAria}
          aria-expanded={open}
          aria-haspopup="dialog"
        >
          {hasActiveOrPending ? (
            <>
              {allCounts.needsAttentionCount > 0 && (
                <span className="hud-acp-segment is-attention" data-testid="hud-acp-seg-attention">
                  <span className="hud-acp-dot" aria-hidden="true" />
                  <span className="hud-acp-seg-full">
                    {copy.waitingShort(allCounts.needsAttentionCount)}
                  </span>
                  <span className="hud-acp-seg-compact" aria-hidden="true">
                    {allCounts.needsAttentionCount}
                  </span>
                </span>
              )}
              {allCounts.errorCount > 0 && (
                <span className="hud-acp-segment is-error" data-testid="hud-acp-seg-error">
                  <span className="hud-acp-dot" aria-hidden="true" />
                  <span className="hud-acp-seg-full">
                    {copy.errorShort(allCounts.errorCount)}
                  </span>
                  <span className="hud-acp-seg-compact" aria-hidden="true">
                    {allCounts.errorCount}
                  </span>
                </span>
              )}
              {allCounts.runningCount > 0 && (
                <span className="hud-acp-segment is-running" data-testid="hud-acp-seg-running">
                  <span className="hud-acp-dot" aria-hidden="true" />
                  <span className="hud-acp-seg-full">
                    {copy.runningShort(allCounts.runningCount)}
                  </span>
                  <span className="hud-acp-seg-compact" aria-hidden="true">
                    {allCounts.runningCount}
                  </span>
                </span>
              )}
              {allCounts.unreadDoneCount > 0 && (
                <span className="hud-acp-segment is-unread" data-testid="hud-acp-seg-unread">
                  <span className="hud-acp-dot" aria-hidden="true" />
                  <span className="hud-acp-seg-full">
                    {copy.unreadShort(allCounts.unreadDoneCount)}
                  </span>
                  <span className="hud-acp-seg-compact" aria-hidden="true">
                    {allCounts.unreadDoneCount}
                  </span>
                </span>
              )}
            </>
          ) : (
            <>
              <svg
                className="hud-acp-idle-icon"
                width="13"
                height="13"
                viewBox="0 0 16 16"
                fill="none"
                aria-hidden="true"
              >
                <circle cx="8" cy="8" r="5.5" stroke="currentColor" strokeWidth="1.4" />
                <circle cx="8" cy="8" r="2" fill="currentColor" />
              </svg>
              {allCounts.totalCount > 0 && (
                <span className="hud-acp-idle-count" data-testid="hud-acp-idle-count">
                  {allCounts.totalCount}
                </span>
              )}
            </>
          )}
        </button>

        {open && (
          <div
            className="hud-acp-status-popover"
            data-testid="hud-acp-status-popover"
            role="dialog"
            aria-label={copy.popoverAria}
            data-tauri-drag-region="false"
          >
            <div className="hud-acp-popover-header">
              <div className="hud-acp-scope-tabs" role="tablist" aria-label={copy.popoverHeading}>
                <button
                  type="button"
                  role="tab"
                  data-testid="hud-acp-scope-all"
                  aria-selected={scope === 'all'}
                  className={`hud-acp-scope-tab ${scope === 'all' ? 'is-active' : ''}`}
                  onClick={() => setScope('all')}
                >
                  <span>{copy.scopeAllTab}</span>
                  <span className="hud-acp-scope-count" data-testid="hud-acp-scope-all-count">
                    {allCounts.totalCount}
                  </span>
                </button>
                <button
                  type="button"
                  role="tab"
                  data-testid="hud-acp-scope-current"
                  aria-selected={scope === 'current'}
                  className={`hud-acp-scope-tab ${scope === 'current' ? 'is-active' : ''}`}
                  onClick={() => setScope('current')}
                >
                  <span>{copy.scopeCurrentTab}</span>
                  <span className="hud-acp-scope-count" data-testid="hud-acp-scope-current-count">
                    {currentCounts.totalCount}
                  </span>
                </button>
              </div>
              <span className="hud-acp-popover-title">{copy.popoverHeading}</span>
            </div>

            <div className="hud-acp-popover-list" role="list" data-testid="hud-acp-popover-list">
              {summary.items.length === 0 ? (
                <div className="hud-acp-empty-state" data-testid="hud-acp-empty-state">
                  <div className="hud-acp-empty-title">
                    {scope === 'current' ? copy.emptyCurrentTitle : copy.emptyAllTitle}
                  </div>
                  <div className="hud-acp-empty-hint">
                    {scope === 'current' ? copy.emptyCurrentHint : copy.emptyAllHint}
                  </div>
                </div>
              ) : (
                <>
                  {summary.urgentOrRunningItems.map(renderSessionRow)}
                  {showCollapsedIdleGroup ? (
                    <>
                      <button
                        type="button"
                        className="hud-acp-idle-toggle"
                        data-testid="hud-acp-idle-toggle"
                        aria-expanded={idleExpanded}
                        onClick={() => setIdleExpanded((prev) => !prev)}
                      >
                        <span>{copy.idleGroupToggle(summary.idleItems.length)}</span>
                        <span aria-hidden="true">{idleExpanded ? '▾' : '▸'}</span>
                      </button>
                      {idleExpanded && summary.idleItems.map(renderSessionRow)}
                    </>
                  ) : (
                    summary.idleItems.map(renderSessionRow)
                  )}
                </>
              )}
            </div>

            {archivableCompletedCount > 0 && onOpenBatchArchive && (
              <div className="hud-acp-popover-footer">
                <button
                  type="button"
                  className="hud-acp-batch-archive-btn"
                  data-testid="hud-acp-batch-archive-btn"
                  data-archivable-count={archivableCompletedCount}
                  title={copy.batchArchiveActionTitle}
                  onClick={() => {
                    setOpen(false);
                    onOpenBatchArchive();
                  }}
                >
                  <span aria-hidden="true">✓</span>
                  <span>{copy.batchArchiveActionLabel(archivableCompletedCount)}</span>
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    );
  },
);
