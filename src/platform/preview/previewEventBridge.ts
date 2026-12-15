import {
  HUB_TOPICS,
  type AcpRoutingHistoryEntry,
  type AppUpdateState,
  type BusEvent,
  type HitlInboxSnapshot,
  type HubBusEvent,
  type NotificationTriggerEvent,
} from '@contracts';
import {
  HOST_EVENT_NAMES,
  type ActiveAcpSessionsOverridePayload,
  type BusSocketConnection,
  type BusSocketHandlers,
  type HostEventName,
  type HostEventPayloadMap,
  type UnlistenFn,
} from '@platform/api/transport';

type HostListener = (payload: unknown) => void;

const hostListeners = new Map<HostEventName, Set<HostListener>>();
const busConnections = new Set<BusSocketHandlers>();

let windowBridgeInstalled = false;
let onPreviewAcpStreamEvent: ((ev: unknown) => void) | null = null;
let onPreviewHitlOverride: ((snapshot: HitlInboxSnapshot) => void) | null = null;
let onPreviewUpdateOverride:
  | ((detail: {
      state?: Partial<AppUpdateState>;
      openModal?: boolean;
      activeAcpOverride?: ActiveAcpSessionsOverridePayload | null;
    }) => AppUpdateState)
  | null = null;

export function registerPreviewAcpEventHook(handler: (ev: unknown) => void): void {
  onPreviewAcpStreamEvent = handler;
  ensurePreviewWindowBridge();
}

export function registerPreviewBridgeHooks(hooks: {
  onHitlSnapshot: (snapshot: HitlInboxSnapshot) => void;
  onUpdateState: (detail: {
    state?: Partial<AppUpdateState>;
    openModal?: boolean;
    activeAcpOverride?: ActiveAcpSessionsOverridePayload | null;
  }) => AppUpdateState;
}): void {
  onPreviewHitlOverride = hooks.onHitlSnapshot;
  onPreviewUpdateOverride = hooks.onUpdateState;
  ensurePreviewWindowBridge();
}

export function ensurePreviewWindowBridge(): void {
  if (windowBridgeInstalled || typeof window === 'undefined' || typeof window.addEventListener !== 'function') {
    return;
  }
  windowBridgeInstalled = true;

  window.addEventListener('pulse-hub:preview-acp-event', (event: Event) => {
    const detail = (event as CustomEvent<unknown>).detail;
    if (!detail) return;
    const list = Array.isArray(detail) ? detail : [detail];
    for (const item of list) {
      if (onPreviewAcpStreamEvent) {
        onPreviewAcpStreamEvent(item);
      } else {
        emitPreviewHostEvent(HOST_EVENT_NAMES.acpEvent, item);
      }
    }
  });

  window.addEventListener('pulse-hub:preview-acp-sessions-updated', () => {
    const ev: HubBusEvent<typeof HUB_TOPICS.acpUpdated> = {
      topic: HUB_TOPICS.acpUpdated,
      payload: {},
      ts: Date.now(),
      source: 'preview:acp',
    };
    emitPreviewBusEvent(ev);
  });

  window.addEventListener('pulse-hub:preview-hitl', (event: Event) => {
    const detail = (event as CustomEvent<HitlInboxSnapshot>).detail;
    if (!detail || typeof detail !== 'object') return;
    onPreviewHitlOverride?.(detail);
    const ev: HubBusEvent<typeof HUB_TOPICS.hitlUpdated> = {
      topic: HUB_TOPICS.hitlUpdated,
      payload: detail,
      ts: Date.now(),
      source: 'preview:hitl',
    };
    emitPreviewBusEvent(ev);
  });

  window.addEventListener('pulse-hub:preview-update-state', (event: Event) => {
    const detail = (
      event as CustomEvent<{
        state?: Partial<AppUpdateState>;
        openModal?: boolean;
        activeAcpOverride?: ActiveAcpSessionsOverridePayload | null;
      }>
    ).detail;
    if (!detail) return;
    if (detail.state && onPreviewUpdateOverride) {
      const merged = onPreviewUpdateOverride(detail);
      emitPreviewHostEvent(HOST_EVENT_NAMES.appUpdateStateChanged, merged);
    }
    if (detail.activeAcpOverride !== undefined) {
      emitPreviewHostEvent(HOST_EVENT_NAMES.appUpdateActiveAcpOverride, detail.activeAcpOverride);
    }
    if (typeof detail.openModal === 'boolean') {
      emitPreviewHostEvent(HOST_EVENT_NAMES.openAppUpdateModal, detail.openModal);
    }
  });
}

export function emitPreviewHostEvent<K extends HostEventName>(
  eventName: K,
  payload: HostEventPayloadMap[K],
): void {
  const listeners = hostListeners.get(eventName);
  if (!listeners || listeners.size === 0) return;
  for (const fn of Array.from(listeners)) {
    fn(payload);
  }
}

export function listenPreviewHostEvent<K extends HostEventName, P = HostEventPayloadMap[K]>(
  eventName: K,
  handler: (payload: P) => void,
): Promise<UnlistenFn> {
  ensurePreviewWindowBridge();
  let set = hostListeners.get(eventName);
  if (!set) {
    set = new Set();
    hostListeners.set(eventName, set);
  }
  const wrapped: HostListener = (payload) => handler(payload as P);
  set.add(wrapped);
  return Promise.resolve(() => {
    set?.delete(wrapped);
  });
}

export function oncePreviewHostEvent<K extends HostEventName, P = HostEventPayloadMap[K]>(
  eventName: K,
  handler: (payload: P) => void,
): Promise<UnlistenFn> {
  ensurePreviewWindowBridge();
  let unlisten: UnlistenFn = () => {};
  const wrapped = (payload: P) => {
    unlisten();
    handler(payload);
  };
  return listenPreviewHostEvent(eventName, wrapped).then((fn) => {
    unlisten = fn;
    return fn;
  });
}

export function connectPreviewBusSocket(handlers: BusSocketHandlers): BusSocketConnection {
  ensurePreviewWindowBridge();
  busConnections.add(handlers);
  return {
    close: () => {
      busConnections.delete(handlers);
    },
  };
}

export function emitPreviewBusEvent(event: BusEvent): void {
  for (const conn of Array.from(busConnections)) {
    void Promise.resolve(conn.onBusEvent(event)).catch(() => {});
  }
}

export function emitPreviewNotificationFired(notification: NotificationTriggerEvent): void {
  emitPreviewHostEvent(HOST_EVENT_NAMES.notificationFired, notification);
  for (const conn of Array.from(busConnections)) {
    conn.onNotificationFired(notification);
  }
}

export function emitPreviewAcpRoutingUpdated(entry: AcpRoutingHistoryEntry): void {
  emitPreviewHostEvent(HOST_EVENT_NAMES.acpRoutingUpdated, entry);
  for (const conn of Array.from(busConnections)) {
    conn.onAcpRoutingUpdated(entry);
  }
}
