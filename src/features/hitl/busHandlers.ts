import type { BusEvent, HitlInboxSnapshot } from '@contracts';

export interface HitlBusHandlerDeps {
  applyHitlSnapshot: (next: HitlInboxSnapshot) => void;
}

export const hitlBusHandlers = {
  'hub.hitl.updated': (event: BusEvent, deps: HitlBusHandlerDeps): boolean => {
    deps.applyHitlSnapshot(event.payload as HitlInboxSnapshot);
    return true;
  },
} as const;
