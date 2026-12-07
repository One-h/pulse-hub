import { invoke } from '@tauri-apps/api/core';
import type {
  NotificationSettings,
  OsNotificationPermissionInfo,
  OsNotificationPermissionState,
  OsNotificationTestResult,
} from '../generated/protocol';
import { isTauriRuntime } from '../hooks/useDesktopSettings';
import { DEFAULT_NOTIFICATION_SETTINGS } from './notificationRules';

export interface BrowserNotificationApi {
  permission: 'granted' | 'denied' | 'default';
  requestPermission?: () => Promise<'granted' | 'denied' | 'default'>;
  create?: (title: string, options?: { body?: string }) => void;
}

export interface OsNotificationAdapterDeps {
  isTauri?: () => boolean;
  invokeFn?: <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
  getBrowserNotification?: () => BrowserNotificationApi | null;
}

export const DEFAULT_OS_NOTIFICATION_PERMISSION: OsNotificationPermissionInfo = {
  state: 'unknown',
  pluginAvailable: false,
  platform: 'browser',
  detail: null,
};

export function normalizeNotificationSettings(
  raw?: Partial<NotificationSettings> | null,
): NotificationSettings {
  return {
    notificationsMuted: Boolean(raw?.notificationsMuted),
    quietHours: raw?.quietHours ?? { ...DEFAULT_NOTIFICATION_SETTINGS.quietHours! },
    autoRoutingPaused: Boolean(raw?.autoRoutingPaused),
    osNotifyOnHitlAsk: raw?.osNotifyOnHitlAsk ?? true,
    osNotifyOnAcpPermission: raw?.osNotifyOnAcpPermission ?? true,
    osNotifyOnAcpComplete: raw?.osNotifyOnAcpComplete ?? true,
    osNotifyOnlyWhenUnfocused: raw?.osNotifyOnlyWhenUnfocused ?? true,
  };
}

function defaultGetBrowserNotification(): BrowserNotificationApi | null {
  if (typeof window === 'undefined' || typeof window.Notification === 'undefined') {
    return null;
  }
  const ctor = window.Notification;
  return {
    permission: ctor.permission,
    requestPermission:
      typeof ctor.requestPermission === 'function' ? () => ctor.requestPermission() : undefined,
    create: (title: string, options?: { body?: string }) => {
      new ctor(title, options);
    },
  };
}

function mapBrowserPermission(
  perm: 'granted' | 'denied' | 'default' | string | undefined,
): OsNotificationPermissionState {
  if (perm === 'granted') return 'granted';
  if (perm === 'denied') return 'denied';
  if (perm === 'default') return 'prompt';
  return 'unknown';
}

export async function checkOsNotificationPermission(
  deps: OsNotificationAdapterDeps = {},
): Promise<OsNotificationPermissionInfo> {
  const isTauri = deps.isTauri ?? isTauriRuntime;
  const invokeFn = deps.invokeFn ?? invoke;

  if (isTauri()) {
    try {
      return await invokeFn<OsNotificationPermissionInfo>('get_os_notification_permission');
    } catch {
      return {
        state: 'unknown',
        pluginAvailable: false,
        platform: 'desktop',
        detail: 'ipc_error',
      };
    }
  }

  const browserNotif = (deps.getBrowserNotification ?? defaultGetBrowserNotification)();
  if (!browserNotif) {
    return {
      state: 'unknown',
      pluginAvailable: false,
      platform: 'browser',
      detail: 'browser_preview_unsupported',
    };
  }
  return {
    state: mapBrowserPermission(browserNotif.permission),
    pluginAvailable: false,
    platform: 'browser',
    detail: 'browser_preview',
  };
}

export async function requestOsNotificationPermission(
  deps: OsNotificationAdapterDeps = {},
): Promise<OsNotificationPermissionInfo> {
  const isTauri = deps.isTauri ?? isTauriRuntime;
  const invokeFn = deps.invokeFn ?? invoke;

  if (isTauri()) {
    try {
      return await invokeFn<OsNotificationPermissionInfo>('request_os_notification_permission');
    } catch {
      return {
        state: 'unknown',
        pluginAvailable: false,
        platform: 'desktop',
        detail: 'ipc_error',
      };
    }
  }

  const browserNotif = (deps.getBrowserNotification ?? defaultGetBrowserNotification)();
  if (!browserNotif?.requestPermission) {
    return {
      state: 'unknown',
      pluginAvailable: false,
      platform: 'browser',
      detail: 'browser_preview_unsupported',
    };
  }
  try {
    const result = await browserNotif.requestPermission();
    return {
      state: mapBrowserPermission(result),
      pluginAvailable: false,
      platform: 'browser',
      detail: 'browser_preview',
    };
  } catch {
    return {
      state: mapBrowserPermission(browserNotif.permission),
      pluginAvailable: false,
      platform: 'browser',
      detail: 'browser_preview_request_failed',
    };
  }
}

export async function sendTestOsNotification(
  params: { title?: string; body?: string } = {},
  deps: OsNotificationAdapterDeps = {},
): Promise<OsNotificationTestResult> {
  const isTauri = deps.isTauri ?? isTauriRuntime;
  const invokeFn = deps.invokeFn ?? invoke;

  if (isTauri()) {
    return invokeFn<OsNotificationTestResult>('send_test_os_notification', {
      title: params.title ?? null,
      body: params.body ?? null,
    });
  }

  const browserNotif = (deps.getBrowserNotification ?? defaultGetBrowserNotification)();
  const permissionState = mapBrowserPermission(browserNotif?.permission);
  if (browserNotif && permissionState === 'granted' && browserNotif.create) {
    try {
      browserNotif.create(params.title ?? 'Pulse Hub', {
        body: params.body ?? '',
      });
      return {
        sent: true,
        permissionState: 'granted',
        error: null,
      };
    } catch {
      // Fall through to graceful browser preview result
    }
  }

  return {
    sent: false,
    permissionState,
    error: 'browser_preview_fallback',
  };
}
