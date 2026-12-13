import type {
  AcpRoutingHistoryEntry,
  BusEvent,
  NotificationTriggerEvent,
  SandboxContextRequest,
  SandboxContextResult,
  SandboxVerifyRequest,
  WidgetVerifyResult,
} from '@contracts';

export type BusSocketInboundMessage =
  | BusEvent
  | ({ type: 'widget.verify.request' } & SandboxVerifyRequest)
  | ({ type: 'widget.context.request' } & SandboxContextRequest)
  | { type: 'notification.fired'; notification: NotificationTriggerEvent }
  | { type: 'acp.routing.updated'; entry: AcpRoutingHistoryEntry };

export interface BusSocketHandlers {
  onWidgetVerifyRequest: (request: SandboxVerifyRequest) => Promise<WidgetVerifyResult>;
  onWidgetContextRequest: (request: SandboxContextRequest) => Promise<SandboxContextResult>;
  onNotificationFired: (notification: NotificationTriggerEvent) => void;
  onAcpRoutingUpdated: (entry: AcpRoutingHistoryEntry) => void;
  onBusEvent: (event: BusEvent) => Promise<void> | void;
}

export interface BusSocketConnection {
  close: () => void;
}

/**
 * Connect to the local Core Bus WebSocket and preserve exact message routing & reply semantics.
 * Intentionally does not add reconnect or retry behavior.
 */
export function connectBusSocket(
  wsUrl: string,
  handlers: BusSocketHandlers,
): BusSocketConnection {
  const ws = new WebSocket(wsUrl);
  ws.onmessage = async (msg) => {
    const parsed = JSON.parse(String(msg.data)) as BusSocketInboundMessage;
    if ('type' in parsed && parsed.type === 'widget.verify.request') {
      const verifyResult = await handlers.onWidgetVerifyRequest(parsed);
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(
          JSON.stringify({
            type: 'widget.verify.result',
            requestId: parsed.requestId,
            result: verifyResult,
          }),
        );
      }
      return;
    }
    if ('type' in parsed && parsed.type === 'widget.context.request') {
      const targetWs = ws;
      void handlers.onWidgetContextRequest(parsed).then((contextResult) => {
        if (targetWs && targetWs.readyState === WebSocket.OPEN) {
          targetWs.send(
            JSON.stringify({
              type: 'widget.context.result',
              requestId: parsed.requestId,
              result: contextResult,
            }),
          );
        }
      });
      return;
    }
    if ('type' in parsed && parsed.type === 'notification.fired') {
      handlers.onNotificationFired(parsed.notification);
      return;
    }
    if ('type' in parsed && parsed.type === 'acp.routing.updated') {
      handlers.onAcpRoutingUpdated(parsed.entry);
      return;
    }

    await handlers.onBusEvent(parsed as BusEvent);
  };

  return {
    close: () => {
      ws.close();
    },
  };
}
