import type { BusEvent } from '@contracts';
import type {
  BusSocketConnection,
  BusSocketHandlers,
  BusSocketInboundMessage,
} from '../api/transport';
import { getTransport } from '../runtime';

export type { BusSocketConnection, BusSocketHandlers, BusSocketInboundMessage };

/**
 * Connect to the local Core Bus transport (WebSocket in Tauri, in-memory bridge in preview).
 */
export function connectBusSocket(
  wsUrl: string,
  handlers: BusSocketHandlers,
): BusSocketConnection {
  return getTransport().connectBusSocket(wsUrl, handlers);
}

/**
 * Emit synthesized local bus events into the active transport (e.g. demo push simulation).
 */
export function publishLocalBusEvents(events: readonly BusEvent[]): void {
  getTransport().publishLocalBusEvents(events);
}
