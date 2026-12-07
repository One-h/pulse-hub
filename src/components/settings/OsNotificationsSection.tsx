import React, { useState } from 'react';
import {
  DEFAULT_OS_NOTIFICATION_PERMISSION,
  normalizeNotificationSettings,
} from '../../canvas-runtime/osNotifications';
import type {
  NotificationSettings,
  OsNotificationPermissionInfo,
} from '../../generated/protocol';
import { useI18n } from '../../i18n';
import { useDeveloperMode } from '../../theme/developerMode';
import { InfoTip } from '../ui/InfoTip';

export interface OsNotificationsSectionProps {
  settings: NotificationSettings;
  permissionInfo?: OsNotificationPermissionInfo | null;
  onUpdateSettings: (next: NotificationSettings) => Promise<void>;
  onRequestPermission?: () => Promise<void>;
  onSendTestNotification?: () => Promise<void>;
  developerMode?: boolean;
}

export const OsNotificationsSection: React.FC<OsNotificationsSectionProps> = ({
  settings,
  permissionInfo,
  onUpdateSettings,
  onRequestPermission,
  onSendTestNotification,
  developerMode,
}) => {
  const { t } = useI18n();
  const nt = t.notificationsTab;
  const isDevMode = useDeveloperMode(developerMode);
  const [requesting, setRequesting] = useState(false);
  const [testing, setTesting] = useState(false);

  const normalized = normalizeNotificationSettings(settings);
  const perm = permissionInfo ?? DEFAULT_OS_NOTIFICATION_PERMISSION;
  const isBrowserPreview = perm.platform === 'browser';

  const statusTone =
    perm.state === 'granted' ? 'ok' : perm.state === 'denied' ? 'err' : 'warn';

  const statusLabel = nt.osPermissionLabels[perm.state];
  const permissionHint = isBrowserPreview
    ? nt.osPermissionHints.browserPreview
    : nt.osPermissionHints[perm.state];

  const handleRequestPermission = async () => {
    if (!onRequestPermission || requesting) return;
    setRequesting(true);
    try {
      await onRequestPermission();
    } finally {
      setRequesting(false);
    }
  };

  const handleSendTest = async () => {
    if (!onSendTestNotification || testing) return;
    setTesting(true);
    try {
      await onSendTestNotification();
    } finally {
      setTesting(false);
    }
  };

  const completeEnabled = Boolean(normalized.osNotifyOnAcpComplete);

  return (
    <div className="settings-section-box" data-testid="notif-os-panel">
      <div className="setting-row-between">
        <div
          className="token-inspector-title"
          style={{ display: 'flex', alignItems: 'center', gap: 6 }}
        >
          <span>{isDevMode ? nt.osSectionTitleDev : nt.osSectionTitle}</span>
          <InfoTip text={nt.osSectionInfoTip} />
        </div>
        <div className="btn-row">
          {normalized.notificationsMuted && (
            <span className="hotkey-status-pill warn">{nt.mutedStatus}</span>
          )}
          <span
            className={`hotkey-status-pill ${statusTone}`}
            data-testid="notif-os-permission-pill"
            data-permission-state={perm.state}
          >
            {statusLabel}
          </span>
        </div>
      </div>

      <div className="notif-os-permission-bar" data-testid="notif-os-permission-bar">
        <div className="notif-os-permission-copy">
          <div className="notif-os-permission-hint" data-testid="notif-os-permission-hint">
            {permissionHint}
          </div>
          <div className="notif-os-macos-hint">{nt.osMacosHint}</div>
        </div>
        <div className="btn-row">
          <button
            type="button"
            className="ghost-btn"
            data-testid="notif-os-request-perm-btn"
            disabled={requesting || !onRequestPermission}
            onClick={() => void handleRequestPermission()}
          >
            {requesting ? nt.osRequestingBtn : nt.osRequestPermissionBtn}
          </button>
          <button
            type="button"
            className="primary-btn"
            data-testid="notif-os-test-btn"
            disabled={testing || !onSendTestNotification}
            onClick={() => void handleSendTest()}
          >
            {testing ? nt.osTestingBtn : nt.osSendTestBtn}
          </button>
        </div>
      </div>

      <div className="notif-os-toggles" data-testid="notif-os-toggles">
        <label className="setting-toggle-row">
          <div className="setting-toggle-copy">
            <div className="setting-toggle-title">
              {isDevMode ? nt.osHitlAskTitleDev : nt.osHitlAskTitle}
            </div>
            <div className="setting-toggle-desc">{nt.osHitlAskDesc}</div>
          </div>
          <input
            type="checkbox"
            data-testid="notif-os-hitl-ask-switch"
            className="setting-switch"
            aria-label={nt.osHitlAskAria}
            checked={Boolean(normalized.osNotifyOnHitlAsk)}
            onChange={(e) =>
              void onUpdateSettings({
                ...normalized,
                osNotifyOnHitlAsk: e.target.checked,
              })
            }
          />
        </label>

        <label className="setting-toggle-row">
          <div className="setting-toggle-copy">
            <div className="setting-toggle-title">
              {isDevMode ? nt.osAcpPermTitleDev : nt.osAcpPermTitle}
            </div>
            <div className="setting-toggle-desc">{nt.osAcpPermDesc}</div>
          </div>
          <input
            type="checkbox"
            data-testid="notif-os-acp-perm-switch"
            className="setting-switch"
            aria-label={nt.osAcpPermAria}
            checked={Boolean(normalized.osNotifyOnAcpPermission)}
            onChange={(e) =>
              void onUpdateSettings({
                ...normalized,
                osNotifyOnAcpPermission: e.target.checked,
              })
            }
          />
        </label>

        <label className="setting-toggle-row">
          <div className="setting-toggle-copy">
            <div className="setting-toggle-title">
              {isDevMode ? nt.osAcpCompleteTitleDev : nt.osAcpCompleteTitle}
            </div>
            <div className="setting-toggle-desc">{nt.osAcpCompleteDesc}</div>
          </div>
          <input
            type="checkbox"
            data-testid="notif-os-acp-complete-switch"
            className="setting-switch"
            aria-label={nt.osAcpCompleteAria}
            checked={completeEnabled}
            onChange={(e) =>
              void onUpdateSettings({
                ...normalized,
                osNotifyOnAcpComplete: e.target.checked,
              })
            }
          />
        </label>

        <label
          className={`setting-toggle-row notif-os-subtoggle ${completeEnabled ? '' : 'is-disabled'}`}
        >
          <div className="setting-toggle-copy">
            <div className="setting-toggle-title">
              {isDevMode ? nt.osUnfocusedOnlyTitleDev : nt.osUnfocusedOnlyTitle}
            </div>
            <div className="setting-toggle-desc">{nt.osUnfocusedOnlyDesc}</div>
          </div>
          <input
            type="checkbox"
            data-testid="notif-os-unfocused-only-switch"
            className="setting-switch"
            aria-label={nt.osUnfocusedOnlyAria}
            disabled={!completeEnabled}
            checked={Boolean(normalized.osNotifyOnlyWhenUnfocused)}
            onChange={(e) =>
              void onUpdateSettings({
                ...normalized,
                osNotifyOnlyWhenUnfocused: e.target.checked,
              })
            }
          />
        </label>
      </div>
    </div>
  );
};
