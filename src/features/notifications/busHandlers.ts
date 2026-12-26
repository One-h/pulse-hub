import { HUB_TOPICS, type HubBusEvent } from '@contracts';

export interface NotificationsBusHandlerDeps {
  refreshNotificationData: () => Promise<void>;
}

export const notificationsBusHandlers = {
  [HUB_TOPICS.notificationRulesUpdated]: async (
    _event: HubBusEvent<typeof HUB_TOPICS.notificationRulesUpdated>,
    deps: NotificationsBusHandlerDeps,
  ): Promise<boolean> => {
    await deps.refreshNotificationData();
    return true;
  },
  [HUB_TOPICS.scheduledTriggersUpdated]: async (
    _event: HubBusEvent<typeof HUB_TOPICS.scheduledTriggersUpdated>,
    deps: NotificationsBusHandlerDeps,
  ): Promise<boolean> => {
    await deps.refreshNotificationData();
    return true;
  },
  [HUB_TOPICS.webhookTargetsUpdated]: async (
    _event: HubBusEvent<typeof HUB_TOPICS.webhookTargetsUpdated>,
    deps: NotificationsBusHandlerDeps,
  ): Promise<boolean> => {
    await deps.refreshNotificationData();
    return true;
  },
} as const;
