import React from 'react';
import type {
  NotificationSettings,
  OsNotificationPermissionInfo,
} from '../../../generated/protocol';
import { useI18n } from '../../../i18n';
import { InfoTip } from '../../ui/InfoTip';
import { OsNotificationsSection } from '../OsNotificationsSection';

export interface NotificationOverviewCardProps {
  settings: NotificationSettings;
  enabledCount: number;
  totalRuleCount: number;
  isDevMode: boolean;
  osNotificationPermission: OsNotificationPermissionInfo | null;
  onUpdateSettings: (next: NotificationSettings) => Promise<void>;
  onRequestOsPermission?: () => Promise<void>;
  onSendTestOsNotification?: () => Promise<void>;
}

export const NotificationOverviewCard: React.FC<NotificationOverviewCardProps> = ({
  settings,
  enabledCount,
  totalRuleCount,
  isDevMode,
  osNotificationPermission,
  onUpdateSettings,
  onRequestOsPermission,
  onSendTestOsNotification,
}) => {
  const { t } = useI18n();
  const nt = t.notificationsTab;
  const quietHours = settings.quietHours ?? {
    enabled: false,
    startHhmm: '23:00',
    endHhmm: '08:00',
  };

  return (
    <>
      <OsNotificationsSection
        settings={settings}
        permissionInfo={osNotificationPermission}
        onUpdateSettings={onUpdateSettings}
        onRequestPermission={onRequestOsPermission}
        onSendTestNotification={onSendTestOsNotification}
        developerMode={isDevMode}
      />

      <div className="settings-section-box" data-testid="notif-global-controls-section">
        <div className="setting-row-between">
          <div
            className="token-inspector-title"
            style={{ display: 'flex', alignItems: 'center', gap: 6 }}
          >
            <span>{isDevMode ? nt.sectionTitleDev : nt.sectionTitle}</span>
            <InfoTip text={nt.sectionInfoTip} />
          </div>
          <div className="btn-row">
            {settings.autoRoutingPaused && (
              <span className="hotkey-status-pill warn">{nt.routingPausedStatus}</span>
            )}
            <span className={`hotkey-status-pill ${settings.notificationsMuted ? 'warn' : 'ok'}`}>
              {settings.notificationsMuted
                ? nt.mutedStatus
                : nt.activeStatus(enabledCount, totalRuleCount)}
            </span>
          </div>
        </div>

        <p className="modal-hint">
          {isDevMode ? (
            <>
              {nt.engineDescPrefix}
              <code>core-bus</code>
              {nt.engineDescBody}
            </>
          ) : (
            nt.engineDesc
          )}
        </p>

        <label className="setting-toggle-row">
          <div className="setting-toggle-copy">
            <div className="setting-toggle-title">
              {isDevMode ? nt.globalMuteTitleDev : nt.globalMuteTitle}
              {settings.notificationsMuted && (
                <span className="theme-active-pill">{nt.mutedPill}</span>
              )}
            </div>
            <div className="setting-toggle-desc">{nt.globalMuteDesc}</div>
          </div>
          <input
            type="checkbox"
            data-testid="notif-global-mute-switch"
            className="setting-switch"
            aria-label={nt.globalMuteAria}
            checked={settings.notificationsMuted}
            onChange={(e) =>
              void onUpdateSettings({
                ...settings,
                notificationsMuted: e.target.checked,
              })
            }
          />
        </label>

        <label className="setting-toggle-row">
          <div className="setting-toggle-copy">
            <div className="setting-toggle-title">
              {isDevMode ? nt.routingPauseTitleDev : nt.routingPauseTitle}
              {settings.autoRoutingPaused && (
                <span className="theme-active-pill">{nt.routingPausePill}</span>
              )}
            </div>
            <div className="setting-toggle-desc">{nt.routingPauseDesc}</div>
          </div>
          <input
            type="checkbox"
            data-testid="notif-auto-routing-pause-switch"
            className="setting-switch"
            aria-label={nt.routingPauseAria}
            checked={Boolean(settings.autoRoutingPaused)}
            onChange={(e) =>
              void onUpdateSettings({
                ...settings,
                autoRoutingPaused: e.target.checked,
              })
            }
          />
        </label>

        <div className="notif-quiet-row">
          <label className="edge-mini-check">
            <input
              type="checkbox"
              aria-label={nt.quietHoursEnableAria}
              checked={quietHours.enabled}
              onChange={(e) =>
                void onUpdateSettings({
                  ...settings,
                  quietHours: {
                    ...quietHours,
                    enabled: e.target.checked,
                  },
                })
              }
            />
            <span>{nt.quietHoursLabel}</span>
          </label>
          <div className="notif-quiet-inputs">
            <input
              type="time"
              aria-label={nt.quietHoursStartAria}
              value={quietHours.startHhmm}
              disabled={!quietHours.enabled}
              onChange={(e) =>
                void onUpdateSettings({
                  ...settings,
                  quietHours: { ...quietHours, startHhmm: e.target.value },
                })
              }
            />
            <span>{nt.quietHoursTo}</span>
            <input
              type="time"
              aria-label={nt.quietHoursEndAria}
              value={quietHours.endHhmm}
              disabled={!quietHours.enabled}
              onChange={(e) =>
                void onUpdateSettings({
                  ...settings,
                  quietHours: { ...quietHours, endHhmm: e.target.value },
                })
              }
            />
          </div>
        </div>
      </div>
    </>
  );
};
