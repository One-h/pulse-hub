import { listen, once, type UnlistenFn } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import type {
  AcpRoutingHistoryEntry,
  AppUpdateProgress,
  AppUpdateState,
  DesktopSettings,
  EdgeDirection,
  NotificationSettings,
  NotificationTriggerEvent,
} from '@contracts';
import type { DesktopStateDto } from '../api/types';

export type { UnlistenFn };

export const HOST_EVENT_NAMES = {
  acpEvent: 'acp-event',
  widgetAiEvent: 'widget-ai-event',
  appUpdateStateChanged: 'app-update-state-changed',
  appUpdateProgress: 'app-update-progress',
  openAppUpdateModal: 'open-app-update-modal',
  windowFocusChanged: 'window-focus-changed',
  windowVisibilityChanged: 'window-visibility-changed',
  desktopStateChanged: 'desktop-state-changed',
  desktopSettingsChanged: 'desktop-settings-changed',
  edgeModeChanged: 'edge-mode-changed',
  canvasSwitched: 'canvas-switched',
  canvasListChanged: 'canvas-list-changed',
  openSettings: 'open-settings',
  notificationFired: 'notification-fired',
  notificationSettingsChanged: 'notification-settings-changed',
  acpRoutingUpdated: 'acp-routing-updated',
} as const;

export interface HostEventPayloadMap {
  'acp-event': unknown;
  'widget-ai-event': unknown;
  'app-update-state-changed': AppUpdateState;
  'app-update-progress': AppUpdateProgress;
  'open-app-update-modal': boolean;
  'window-focus-changed': boolean;
  'window-visibility-changed': boolean;
  'desktop-state-changed': DesktopStateDto;
  'desktop-settings-changed': DesktopSettings;
  'edge-mode-changed': { edge: EdgeDirection | null; autoAdaptLayout: boolean };
  'canvas-switched': string;
  'canvas-list-changed': unknown;
  'open-settings': boolean;
  'notification-fired': NotificationTriggerEvent;
  'notification-settings-changed': NotificationSettings;
  'acp-routing-updated': AcpRoutingHistoryEntry;
}

export type HostEventName = keyof HostEventPayloadMap;

export function listenHostEvent<K extends HostEventName, P = HostEventPayloadMap[K]>(
  eventName: K,
  handler: (payload: P) => void,
): Promise<UnlistenFn> {
  return listen<P>(eventName, (ev) => handler(ev.payload));
}

export function onceHostEvent<K extends HostEventName, P = HostEventPayloadMap[K]>(
  eventName: K,
  handler: (payload: P) => void,
): Promise<UnlistenFn> {
  return once<P>(eventName, (ev) => handler(ev.payload));
}

export function listenAcpEvent<T>(handler: (payload: T) => void): Promise<UnlistenFn> {
  return listenHostEvent<'acp-event', T>(HOST_EVENT_NAMES.acpEvent, handler);
}

export function listenWidgetAiEvent<T>(handler: (payload: T) => void): Promise<UnlistenFn> {
  return listenHostEvent<'widget-ai-event', T>(HOST_EVENT_NAMES.widgetAiEvent, handler);
}

export function listenAppUpdateStateChanged(
  handler: (payload: AppUpdateState) => void,
): Promise<UnlistenFn> {
  return listenHostEvent(HOST_EVENT_NAMES.appUpdateStateChanged, handler);
}

export function listenAppUpdateProgress(
  handler: (payload: AppUpdateProgress) => void,
): Promise<UnlistenFn> {
  return listenHostEvent(HOST_EVENT_NAMES.appUpdateProgress, handler);
}

export function listenOpenAppUpdateModal(
  handler: (payload: boolean) => void,
): Promise<UnlistenFn> {
  return listenHostEvent(HOST_EVENT_NAMES.openAppUpdateModal, handler);
}

export type HostDragDropPayload =
  | { type: 'enter'; paths: string[]; position: { x: number; y: number } }
  | { type: 'over'; position: { x: number; y: number } }
  | { type: 'drop'; paths: string[]; position: { x: number; y: number } }
  | { type: 'leave' };

export async function listenWebviewDragDrop(
  handler: (payload: HostDragDropPayload) => void,
): Promise<UnlistenFn> {
  const { getCurrentWebview } = await import('@tauri-apps/api/webview');
  return getCurrentWebview().onDragDropEvent((event) => {
    handler(event.payload as HostDragDropPayload);
  });
}

export interface HostWindowControls {
  minimize: () => Promise<void>;
  toggleMaximize: () => Promise<void>;
  isMaximized: () => Promise<boolean>;
  close: () => Promise<void>;
  hide: () => Promise<void>;
  onResized: (handler: () => void) => Promise<UnlistenFn>;
}

export function getHostWindowControls(): HostWindowControls {
  const win = getCurrentWindow();
  return {
    minimize: () => win.minimize(),
    toggleMaximize: () => win.toggleMaximize(),
    isMaximized: () => win.isMaximized(),
    close: () => win.close(),
    hide: () => win.hide(),
    onResized: (handler) => win.onResized(() => handler()),
  };
}
