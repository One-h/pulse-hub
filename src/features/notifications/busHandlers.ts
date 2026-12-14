import type { BusEvent } from '@contracts';

export interface NotificationsBusHandlerDeps {
  refreshNotificationData: () => Promise<void>;
}

export const notificationsBusHandlers = {
  'hub.notification.rules.updated': async (
    _event: BusEvent,
    deps: NotificationsBusHandlerDeps,
  ): Promise<boolean> => {
    await deps.refreshNotificationData();
    return true;
  },
} as const;
