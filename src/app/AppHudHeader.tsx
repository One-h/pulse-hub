import React, { useMemo } from 'react';
import { getCommandPaletteShortcutHint, isMacPlatform } from '../canvas-runtime/commandPalette';
import type { EdgeDirection } from '@contracts';
import type { useAgentSession } from '@features/agent';
import type { useAppUpdater } from '../hooks/useAppUpdater';
import type { useDesktopSettings } from '../hooks/useDesktopSettings';
import type { useEdgeSummon } from '../hooks/useEdgeSummon';
import type { useHitlInbox } from '../hooks/useHitlInbox';
import type { useNotifications } from '../hooks/useNotifications';
import type { ShowToastFn, ToastState } from '@shared/hooks/useToast';
import { getDictionary } from '@shared/i18n';
import { useOptionalAppWorkspace } from './AppWorkspaceContext';
import { getEdgeDirectionMeta } from '@features/settings';
import { FramelessTitleBar } from '../components/FramelessTitleBar';
import { HudAcpStatusMenu } from '@features/agent';
import { HudToast } from '@shared/ui/HudToast';
import type { SettingsTab } from '../components/SettingsModal';
import '../styles/app-update.css';
import '../styles/command-palette.css';
import '../styles/canvas-offscreen-perf.css';

export function getHudDragRegion(activeEdge: EdgeDirection | null): 'deep' | 'false' {
  return activeEdge ? 'false' : 'deep';
}

export interface AppHudHeaderProps {
  desktop?: ReturnType<typeof useDesktopSettings>;
  edgeSummon?: ReturnType<typeof useEdgeSummon>;
  hitl?: ReturnType<typeof useHitlInbox>;
  agent?: ReturnType<typeof useAgentSession>;
  notifications?: ReturnType<typeof useNotifications>;
  updater?: ReturnType<typeof useAppUpdater>;
  toast?: ToastState | null;
  detailsExpanded?: boolean;
  onToggleDetails?: () => void;
  onDismissToast?: () => void;
  onOpenSettings?: (tab: SettingsTab) => void;
  onShowToast?: ShowToastFn;
  commandPaletteOpen?: boolean;
  onToggleCommandPalette?: () => void;
}

export const AppHudHeader: React.FC<AppHudHeaderProps> = (props) => {
  const workspace = useOptionalAppWorkspace();
  const desktop = props.desktop ?? workspace?.desktop;
  const edgeSummon = props.edgeSummon ?? workspace?.edgeSummon;
  const hitl = props.hitl ?? workspace?.hitl;
  const agent = props.agent ?? workspace?.agent;
  const notifications = props.notifications ?? workspace?.notifications;
  const updater = props.updater ?? workspace?.updater;
  const toast = props.toast !== undefined ? props.toast : workspace?.overlays.toast ?? null;
  const detailsExpanded =
    props.detailsExpanded !== undefined
      ? props.detailsExpanded
      : workspace?.overlays.detailsExpanded ?? false;
  const onToggleDetails =
    props.onToggleDetails ?? workspace?.overlays.toggleToastDetails ?? (() => {});
  const onDismissToast = props.onDismissToast ?? workspace?.overlays.dismissToast ?? (() => {});
  const onOpenSettings = props.onOpenSettings ?? workspace?.overlays.openSettingsAt ?? (() => {});
  const onShowToast = props.onShowToast ?? workspace?.overlays.showToast ?? (() => {});
  const commandPaletteOpen = props.commandPaletteOpen ?? workspace?.commandPalette.open ?? false;
  const onToggleCommandPalette =
    props.onToggleCommandPalette ?? workspace?.commandPalette.toggleCommandPalette ?? (() => {});
  const commandPaletteShortcutHint = useMemo(
    () => getCommandPaletteShortcutHint(isMacPlatform()),
    [],
  );

  if (!desktop || !edgeSummon || !hitl || !agent || !notifications) {
    throw new Error('AppHudHeader requires either AppWorkspaceProvider or explicit controller props');
  }
  const hudDragRegion = getHudDragRegion(desktop.activeEdge);
  const dict = getDictionary(desktop.resolvedLocale);
  const activeEdgeMeta = desktop.activeEdge
    ? getEdgeDirectionMeta(desktop.activeEdge, desktop.resolvedLocale)
    : null;
  const updatePill = (() => {
    if (!updater || !updater.showHudPill) return null;
    const st = updater.updateState;
    const version = st.availableRelease?.version ?? '';
    if (st.status === 'ready_to_restart') {
      return {
        label: dict.updater.hudReadyPill,
        title: dict.updater.hudReadyTitle(version || st.currentVersion),
        ready: true,
      };
    }
    if (st.status === 'downloading') {
      const pct =
        st.progress?.percent !== undefined && st.progress?.percent !== null
          ? st.progress.percent
          : null;
      return {
        label: dict.updater.hudDownloadingPill(pct),
        title: dict.updater.hudDownloadingTitle,
        ready: false,
      };
    }
    if (st.status === 'available' && version) {
      return {
        label: dict.updater.hudNewVersionPill(version),
        title: dict.updater.hudNewVersionTitle(version),
        ready: false,
      };
    }
    return null;
  })();

  return (
    <>
      {desktop.desktopSettings.framelessGlass && (
        <FramelessTitleBar
          closeToTray={desktop.desktopSettings.closeToTray ?? true}
          edgeLocked={desktop.activeEdge !== null}
          onExitFrameless={() =>
            void desktop.handleUpdateDesktopSettings((prev) => ({
              ...prev,
              framelessGlass: false,
            }))
          }
          onFeedback={(message) => onShowToast(message)}
        />
      )}

      <header className="hud-dock hud-dock-minimal" data-tauri-drag-region={hudDragRegion}>
        <div className="hud-left" data-tauri-drag-region={hudDragRegion}>
          <span className="hud-brand-mark" />
          <span className="hud-brand">Pulse Hub</span>
          {desktop.activeEdge && activeEdgeMeta && (
            <button
              type="button"
              className="hud-status-pill"
              data-tauri-drag-region="false"
              onClick={() => void edgeSummon.handleSummonEdge(null)}
              title={dict.hud.restoreFromEdgeTitle}
            >
              <span>{activeEdgeMeta.glyph}</span>
              <span>
                {desktop.resolvedLocale === 'zh-CN'
                  ? `${activeEdgeMeta.shortLabel}${dict.hud.edgeSuffix}`
                  : `${activeEdgeMeta.shortLabel} ${dict.hud.edgeSuffix}`}
              </span>
              <span>{dict.hud.restoreHint}</span>
            </button>
          )}
        </div>

        <nav className="hud-actions">
          <HudAcpStatusMenu
            sessions={workspace?.acpSessions.sessions}
            canvases={workspace?.canvas.canvases}
            activeCanvasId={desktop.activeCanvasId}
            resolvedLocale={desktop.resolvedLocale}
            onLocateAcpSession={workspace?.acpFocus.handleLocateAcpSession}
            developerMode={workspace?.overlays.developerMode}
            commandPaletteOpen={commandPaletteOpen}
            settingsOpen={workspace?.overlays.settingsOpen}
          />
          <button
            type="button"
            data-testid="hud-command-palette-trigger"
            className={`hud-search-trigger ${commandPaletteOpen ? 'active' : ''}`}
            data-tauri-drag-region="false"
            onClick={onToggleCommandPalette}
            title={dict.commandPalette.triggerTitle(commandPaletteShortcutHint)}
            aria-label={dict.commandPalette.triggerAria(commandPaletteShortcutHint)}
          >
            <svg
              className="hud-search-trigger-icon"
              width="12"
              height="12"
              viewBox="0 0 16 16"
              fill="none"
              aria-hidden="true"
            >
              <circle cx="7.2" cy="7.2" r="4.8" stroke="currentColor" strokeWidth="1.6" />
              <path
                d="M11 11L13.8 13.8"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
              />
            </svg>
            <span>{dict.commandPalette.triggerLabel}</span>
            <kbd className="hud-search-trigger-kbd">{commandPaletteShortcutHint}</kbd>
          </button>
          {updatePill && updater && (
            <button
              type="button"
              data-testid="hud-update-pill"
              data-update-status={updater.updateState.status}
              className={`hud-update-pill ${updatePill.ready ? 'is-ready' : ''}`}
              data-tauri-drag-region="false"
              onClick={updater.openModal}
              title={updatePill.title}
            >
              <span className="hud-update-pill-dot" aria-hidden="true" />
              <span>{updatePill.label}</span>
            </button>
          )}
          <button
            type="button"
            data-testid="hud-hitl-trigger"
            className={`dock-btn hitl-hud-btn ${hitl.hitlTrayOpen ? 'active' : ''} ${
              hitl.hitlSnapshot.hasAttention
                ? 'is-attention'
                : hitl.hitlSnapshot.pendingAskCount > 0
                  ? 'has-pending'
                  : ''
            }`}
            data-tauri-drag-region="false"
            onClick={hitl.toggleHitlTray}
            title={dict.hud.openHitlTitle}
          >
            {hitl.hitlSnapshot.hasAttention && (
              <span className="hitl-hud-pulse-dot" aria-hidden="true" />
            )}
            <span>{dict.hud.hitlLabel}</span>
            {hitl.hitlSnapshot.pendingAskCount > 0 && (
              <span className="hitl-hud-count" data-testid="hud-hitl-count">
                {hitl.hitlSnapshot.pendingAskCount}
              </span>
            )}
          </button>
          <button
            type="button"
            data-testid="hud-notifications-trigger"
            className={`dock-btn notif-hud-btn ${notifications.notificationCenterOpen ? 'active' : ''} ${
              notifications.unreadNotificationCount > 0 ? 'has-unread' : ''
            } ${notifications.notificationSettings.notificationsMuted ? 'is-muted' : ''}`}
            data-tauri-drag-region="false"
            onClick={notifications.toggleNotificationCenter}
            title={
              notifications.notificationSettings.notificationsMuted
                ? dict.hud.notificationsMutedTitle
                : notifications.unreadNotificationCount > 0
                  ? dict.hud.unreadRemindersTitle(notifications.unreadNotificationCount)
                  : dict.hud.openNotificationsTitle
            }
          >
            <span>{dict.hud.notificationsLabel}</span>
            {notifications.unreadNotificationCount > 0 && (
              <span
                className="dock-alert-badge"
                data-testid="hud-notifications-count"
                title={dict.hud.unreadRemindersTitle(notifications.unreadNotificationCount)}
              >
                {notifications.unreadNotificationCount}
              </span>
            )}
          </button>
          <button
            type="button"
            data-testid="hud-agent-trigger"
            className={`dock-btn dock-btn-primary ${agent.acpOpen ? 'active' : ''}`}
            data-tauri-drag-region="false"
            onClick={agent.toggleAcpDrawer}
            title={dict.hud.summonAgentTitle}
          >
            Agent
          </button>
          <button
            type="button"
            data-testid="hud-settings-trigger"
            className="dock-btn"
            data-tauri-drag-region="false"
            onClick={() => onOpenSettings('appearance')}
            title={dict.hud.openSettingsTitle}
          >
            {dict.hud.settingsLabel}
          </button>
        </nav>
      </header>

      <div className="hud-top-status-strip">
        <button
          type="button"
          data-testid="hud-pause-routing-btn"
          className={`hud-status-pill hud-routing-pill ${
            notifications.notificationSettings.autoRoutingPaused ? 'is-paused' : ''
          }`}
          aria-pressed={Boolean(notifications.notificationSettings.autoRoutingPaused)}
          onClick={() => void notifications.handleToggleAutoRoutingPaused()}
          title={
            notifications.notificationSettings.autoRoutingPaused
              ? dict.hud.routingPausedTitle
              : dict.hud.routingPauseTitle
          }
        >
          <span>{notifications.notificationSettings.autoRoutingPaused ? '⏸' : '⚡'}</span>
          <span className="hud-routing-pill-label">
            {notifications.notificationSettings.autoRoutingPaused
              ? dict.hud.routingPausedLabel
              : dict.hud.routingPauseLabel}
          </span>
        </button>
      </div>

      <HudToast
        toast={toast}
        detailsExpanded={detailsExpanded}
        onToggleDetails={onToggleDetails}
        onDismiss={onDismissToast}
      />
    </>
  );
};
