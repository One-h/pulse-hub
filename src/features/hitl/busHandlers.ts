import { HUB_TOPICS, type HitlInboxSnapshot, type HubBusEvent } from '@contracts';

export interface HitlBusHandlerDeps {
  applyHitlSnapshot: (next: HitlInboxSnapshot) => void;
}

export const hitlBusHandlers = {
  [HUB_TOPICS.hitlUpdated]: (
    event: HubBusEvent<typeof HUB_TOPICS.hitlUpdated>,
    deps: HitlBusHandlerDeps,
  ): boolean => {
    deps.applyHitlSnapshot(event.payload);
    return true;
  },
} as const;
