import type {
  AppUpdateProgress,
  AppUpdateState,
  QuickCaptureClipboardSnapshot,
} from '@contracts';
import {
  HOST_EVENT_NAMES,
  type ActiveAcpSessionsOverridePayload,
  type HostDragDropPayload,
  type HostEventName,
  type HostEventPayloadMap,
  type HostWindowControls,
  type UnlistenFn,
} from '../api/transport';
import { getTransport } from '../runtime';

export { HOST_EVENT_NAMES };
export type {
  ActiveAcpSessionsOverridePayload,
  HostDragDropPayload,
  HostEventName,
  HostEventPayloadMap,
  HostWindowControls,
  UnlistenFn,
};

export function listenHostEvent<K extends HostEventName, P = HostEventPayloadMap[K]>(
  eventName: K,
  handler: (payload: P) => void,
): Promise<UnlistenFn> {
  return getTransport().listenHostEvent(eventName, handler);
}

export function onceHostEvent<K extends HostEventName, P = HostEventPayloadMap[K]>(
  eventName: K,
  handler: (payload: P) => void,
): Promise<UnlistenFn> {
  return getTransport().onceHostEvent(eventName, handler);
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

export function listenQuickCaptureOpened(
  handler: (payload: boolean) => void,
): Promise<UnlistenFn> {
  return listenHostEvent(HOST_EVENT_NAMES.quickCaptureOpened, handler);
}

export function listenQuickCaptureClipboard(
  handler: (payload: QuickCaptureClipboardSnapshot) => void,
): Promise<UnlistenFn> {
  return listenHostEvent(HOST_EVENT_NAMES.quickCaptureClipboard, handler);
}

export function listenWebviewDragDrop(
  handler: (payload: HostDragDropPayload) => void,
): Promise<UnlistenFn> {
  return getTransport().listenWebviewDragDrop(handler);
}

export function getHostWindowControls(): HostWindowControls | null {
  return getTransport().getHostWindowControls();
}
