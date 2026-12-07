import React, { useEffect, useMemo, useRef, useState } from 'react';
import '../styles/notification-center.css';
import {
  deriveDefaultAcpCardTitle,
  extractCwdName,
} from '../canvas-runtime/acpSessionTimeline';
import { localizePreviewSeedHistoryEntry } from '../canvas-runtime/notificationRules';
import type {
  AcpRoutingHistoryEntry,
  AcpSessionCardRecord,
  NotificationHistoryEntry,
  NotificationSettings,
} from '../generated/protocol';
import { useI18n, type ResolvedLocale } from '../i18n';
import { useDeveloperMode } from '../theme/developerMode';

export type NotificationCenterView = 'history' | 'routing';
export type NotificationHistoryFilter = 'all' | 'unread';

export interface NotificationCenterDrawerProps {
  open: boolean;
  acpOpen?: boolean;
  initialTab?: NotificationCenterView;
  initialFilter?: NotificationHistoryFilter;
  settings: NotificationSettings;
  history: NotificationHistoryEntry[];
  acpRoutingHistory: AcpRoutingHistoryEntry[];
  acpSessions?: AcpSessionCardRecord[];
  developerMode?: boolean;
  onMarkHistoryRead: (id?: string) => Promise<void>;
  onClearHistory: () => Promise<void>;
  onClearRoutingHistory: () => Promise<void>;
  onFocusWidget: (widgetId: string) => void;
  onOpenRuleSettings: () => void;
  onClose: () => void;
}

function formatHistoryTime(ts: number, locale?: ResolvedLocale): string {
  if (!ts) return '--:--:--';
  try {
    return new Date(ts).toLocaleTimeString(locale ?? [], {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    return String(ts);
  }
}

export const NotificationCenterDrawer: React.FC<NotificationCenterDrawerProps> = ({
  open,
  acpOpen = false,
  initialTab = 'history',
  initialFilter = 'all',
  settings,
  history,
  acpRoutingHistory,
  acpSessions = [],
  developerMode,
  onMarkHistoryRead,
  onClearHistory,
  onClearRoutingHistory,
  onFocusWidget,
  onOpenRuleSettings,
  onClose,
}) => {
  const { resolvedLocale, t } = useI18n();
  const nt = t.notificationsTab;
  const nc = t.notificationCenter;
  const isDevMode = useDeveloperMode(developerMode);

  const [activeTab, setActiveTab] = useState<NotificationCenterView>(initialTab);
  const [historyFilter, setHistoryFilter] = useState<NotificationHistoryFilter>(initialFilter);
  const prevOpenRef = useRef(open);

  useEffect(() => {
    if (open && !prevOpenRef.current) {
      setActiveTab(initialTab);
    }
    prevOpenRef.current = open;
  }, [open, initialTab]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (typeof document !== 'undefined' && document.querySelector('.modal-backdrop')) {
        return;
      }
      e.stopPropagation();
      onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  const localizedHistory = useMemo(
    () => history.map((entry) => localizePreviewSeedHistoryEntry(entry, resolvedLocale)),
    [history, resolvedLocale],
  );

  const unreadCount = useMemo(
    () => localizedHistory.filter((entry) => !entry.read).length,
    [localizedHistory],
  );

  const filteredHistory = useMemo(
    () =>
      historyFilter === 'unread'
        ? localizedHistory.filter((entry) => !entry.read)
        : localizedHistory,
    [historyFilter, localizedHistory],
  );

  const acpSessionLabelById = useMemo(() => {
    const map = new Map<string, string>();
    for (const s of acpSessions) {
      const displayTitle =
        s.title?.trim() || deriveDefaultAcpCardTitle(s.engine, s.cwd, resolvedLocale);
      const dir = extractCwdName(s.cwd);
      const label =
        !dir || displayTitle.endsWith(dir) || displayTitle.includes(`· ${dir}`)
          ? displayTitle
          : `${displayTitle} · ${dir}`;
      map.set(s.sessionId, label);
    }
    return map;
  }, [acpSessions, resolvedLocale]);

  if (!open) return null;

  const headerSubtitle =
    unreadCount > 0
      ? nc.summaryUnread(unreadCount, localizedHistory.length)
      : localizedHistory.length > 0
        ? nc.summaryAllRead(localizedHistory.length)
        : nc.summaryEmpty;

  return (
    <aside
      className={`notif-center-drawer ${acpOpen ? 'with-acp-open' : ''}`}
      role="region"
      aria-label={nc.drawerAria}
      data-testid="notification-center-drawer"
      onPointerDown={(e) => e.stopPropagation()}
      onWheel={(e) => e.stopPropagation()}
    >
      <div className="drawer-header notif-center-header">
        <div className="notif-center-title-group">
          <span
            className={`notif-center-dot ${
              settings.notificationsMuted
                ? 'is-muted'
                : unreadCount > 0
                  ? 'is-unread'
                  : 'is-idle'
            }`}
            aria-hidden="true"
          />
          <div className="notif-center-title-copy">
            <div className="notif-center-title-line">
              <strong>{nc.title}</strong>
              {settings.notificationsMuted && (
                <span
                  className="notif-center-status-pill is-warn"
                  data-testid="notif-center-muted-pill"
                >
                  {nc.mutedPill}
                </span>
              )}
            </div>
            <div className="modal-subtitle">{headerSubtitle}</div>
          </div>
        </div>
        <div className="notif-center-header-actions">
          <button
            type="button"
            className="ghost-btn notif-center-settings-btn"
            data-testid="notif-center-rule-settings-btn"
            title={nc.ruleSettingsTitle}
            onClick={onOpenRuleSettings}
          >
            {nc.ruleSettingsBtn}
          </button>
          <button
            type="button"
            className="icon-btn"
            data-testid="notif-center-close-btn"
            aria-label={nc.closeAria}
            onClick={onClose}
          >
            ✕
          </button>
        </div>
      </div>

      <div className="notif-center-tabs" role="tablist" aria-label={nc.tabsAria}>
        <button
          type="button"
          role="tab"
          data-testid="notif-center-tab-history"
          aria-selected={activeTab === 'history'}
          className={`notif-center-tab-btn ${activeTab === 'history' ? 'active' : ''}`}
          onClick={() => setActiveTab('history')}
        >
          <span>{nc.tabHistory}</span>
          <span className={`notif-center-tab-count ${unreadCount > 0 ? 'has-unread' : ''}`}>
            {localizedHistory.length}
          </span>
        </button>
        <button
          type="button"
          role="tab"
          data-testid="notif-center-tab-routing"
          aria-selected={activeTab === 'routing'}
          className={`notif-center-tab-btn ${activeTab === 'routing' ? 'active' : ''}`}
          onClick={() => setActiveTab('routing')}
        >
          <span>{nc.tabRouting}</span>
          <span className="notif-center-tab-count">{acpRoutingHistory.length}</span>
        </button>
      </div>

      {activeTab === 'history' ? (
        <div
          className="notif-center-panel"
          role="tabpanel"
          aria-label={nc.tabHistory}
          data-testid="notif-history-box"
        >
          <div className="notif-center-toolbar">
            <div className="notif-center-filter-group" role="group" aria-label={nc.filterAria}>
              <button
                type="button"
                data-testid="notif-filter-all"
                aria-pressed={historyFilter === 'all'}
                className={`chip-btn notif-center-filter-chip ${historyFilter === 'all' ? 'active' : ''}`}
                onClick={() => setHistoryFilter('all')}
              >
                {nc.filterAll(localizedHistory.length)}
              </button>
              <button
                type="button"
                data-testid="notif-filter-unread"
                aria-pressed={historyFilter === 'unread'}
                className={`chip-btn notif-center-filter-chip ${historyFilter === 'unread' ? 'active' : ''}`}
                onClick={() => setHistoryFilter('unread')}
              >
                {nc.filterUnread(unreadCount)}
              </button>
            </div>
            <div className="btn-row notif-center-toolbar-actions">
              <button
                type="button"
                data-testid="notif-mark-all-read-btn"
                className="ghost-btn"
                disabled={unreadCount === 0}
                onClick={() => void onMarkHistoryRead(undefined)}
              >
                {nt.markAllReadBtn}
              </button>
              <button
                type="button"
                data-testid="notif-clear-history-btn"
                className="danger-btn"
                disabled={localizedHistory.length === 0}
                onClick={() => void onClearHistory()}
              >
                {nt.clearHistoryBtn}
              </button>
            </div>
          </div>

          <div className="notif-center-scroll">
            {filteredHistory.length === 0 ? (
              <div className="notif-center-empty" data-testid="notif-history-empty">
                {localizedHistory.length === 0 ? nt.emptyHistory : nc.emptyUnread}
              </div>
            ) : (
              <div className="notif-center-list">
                {filteredHistory.map((entry) => (
                  <article
                    key={entry.id}
                    data-testid={`notif-history-item-${entry.id}`}
                    data-read={entry.read ? 'true' : 'false'}
                    className={`notif-center-item ${entry.read ? 'read' : 'unread'}`}
                  >
                    <div className="notif-center-item-top">
                      <div className="notif-center-item-title-row">
                        {!entry.read && (
                          <span className="notif-center-unread-dot" aria-label={nt.unreadDotAria} />
                        )}
                        <strong className="notif-center-item-title">{entry.title}</strong>
                        {entry.isTest && <span className="theme-active-pill">{nt.testBadge}</span>}
                        {isDevMode && <code className="canvas-row-id">{entry.topic}</code>}
                      </div>
                      <span className="notif-center-time">
                        {formatHistoryTime(entry.firedAt, resolvedLocale)}
                      </span>
                    </div>

                    <div className="notif-center-item-body">{entry.body}</div>

                    <div className="notif-center-item-footer">
                      <span
                        className="notif-center-item-meta"
                        title={
                          entry.payloadPreview
                            ? `${nt.rulePrefix(entry.ruleName)} · ${entry.payloadPreview}`
                            : nt.rulePrefix(entry.ruleName)
                        }
                      >
                        {nt.rulePrefix(entry.ruleName)}
                        {entry.payloadPreview ? ` · ${entry.payloadPreview}` : ''}
                      </span>
                      <div className="btn-row notif-center-item-actions">
                        {!entry.read && (
                          <button
                            type="button"
                            data-testid="notif-mark-read-btn"
                            className="ghost-btn"
                            onClick={() => void onMarkHistoryRead(entry.id)}
                          >
                            {nt.markReadBtn}
                          </button>
                        )}
                        {entry.highlightWidgetId && (
                          <button
                            type="button"
                            data-testid="notif-focus-widget-btn"
                            className="ghost-btn"
                            onClick={() => onFocusWidget(entry.highlightWidgetId!)}
                          >
                            {nt.focusWidgetBtn}
                          </button>
                        )}
                      </div>
                    </div>
                  </article>
                ))}
              </div>
            )}
          </div>
        </div>
      ) : (
        <div
          className="notif-center-panel"
          role="tabpanel"
          aria-label={nc.tabRouting}
          data-testid="notif-routing-history-box"
        >
          <div className="notif-center-toolbar">
            <div className="notif-center-routing-meta">
              <span className="notif-center-toolbar-summary">
                {nc.routingSummary(acpRoutingHistory.length)}
              </span>
              {settings.autoRoutingPaused && (
                <span
                  className="notif-center-status-pill is-warn"
                  data-testid="notif-center-routing-paused-pill"
                >
                  {nc.routingPausedPill}
                </span>
              )}
            </div>
            <div className="btn-row notif-center-toolbar-actions">
              <button
                type="button"
                data-testid="notif-clear-routing-history-btn"
                className="danger-btn"
                disabled={acpRoutingHistory.length === 0}
                onClick={() => void onClearRoutingHistory()}
              >
                {nt.clearRoutingHistoryBtn}
              </button>
            </div>
          </div>

          <div className="notif-center-scroll">
            {acpRoutingHistory.length === 0 ? (
              <div className="notif-center-empty" data-testid="notif-routing-empty">
                {nt.emptyRoutingHistory}
              </div>
            ) : (
              <div className="notif-center-list">
                {acpRoutingHistory.map((entry) => {
                  const targetLabel =
                    entry.targetSessionLabel ||
                    acpSessionLabelById.get(entry.targetSessionId) ||
                    nt.routeTargetMissingLabel(entry.targetSessionId);
                  return (
                    <article
                      key={entry.id}
                      className={`notif-center-item notif-center-routing-item status-${entry.status}`}
                      data-routing-status={entry.status}
                    >
                      <div className="notif-center-item-top">
                        <div className="notif-center-item-title-row">
                          <span className={`notif-routing-status-pill is-${entry.status}`}>
                            {nt.routingStatusLabels[entry.status]}
                          </span>
                          <strong className="notif-center-item-title">{entry.ruleName}</strong>
                          <span className="gallery-meta-chip">{targetLabel}</span>
                          {entry.dedupKey && (
                            <span className="gallery-meta-chip">
                              {nt.dedupKeyChip(entry.dedupKey)}
                            </span>
                          )}
                          {isDevMode && <code className="canvas-row-id">{entry.topic}</code>}
                        </div>
                        <span className="notif-center-time">
                          {formatHistoryTime(entry.routedAt, resolvedLocale)}
                        </span>
                      </div>

                      {entry.renderedPromptPreview && (
                        <div className="notif-center-item-body">{entry.renderedPromptPreview}</div>
                      )}

                      {entry.errorMessage && (
                        <div className="canvas-card-error">{entry.errorMessage}</div>
                      )}
                    </article>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}
    </aside>
  );
};
