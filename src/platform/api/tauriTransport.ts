import { invoke as tauriInvoke } from '@tauri-apps/api/core';
import { listen, once } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import type { BusEvent } from '@contracts';
import {
  PreviewUnsupportedError,
  type BusSocketConnection,
  BusSocketHandlers,
  BusSocketInboundMessage,
  CommandArgs,
  CommandName,
  CommandResult,
  HostDragDropPayload,
  HostEventName,
  HostEventPayloadMap,
  HostWindowControls,
  Transport,
  UnlistenFn,
} from './transport';

export const tauriTransport: Transport = {
  mode: 'tauri',

  invoke<C extends CommandName>(
    cmd: C,
    ...args: undefined extends CommandArgs<C>
      ? [args?: CommandArgs<C>]
      : [args: CommandArgs<C>]
  ): Promise<CommandResult<C>> {
    const payload = args[0] as Record<string, unknown> | undefined;
    return payload === undefined
      ? tauriInvoke<CommandResult<C>>(cmd)
      : tauriInvoke<CommandResult<C>>(cmd, payload);
  },

  listenHostEvent<K extends HostEventName, P = HostEventPayloadMap[K]>(
    eventName: K,
    handler: (payload: P) => void,
  ): Promise<UnlistenFn> {
    return listen<P>(eventName, (ev) => handler(ev.payload));
  },

  onceHostEvent<K extends HostEventName, P = HostEventPayloadMap[K]>(
    eventName: K,
    handler: (payload: P) => void,
  ): Promise<UnlistenFn> {
    return once<P>(eventName, (ev) => handler(ev.payload));
  },

  connectBusSocket(wsUrl: string, handlers: BusSocketHandlers): BusSocketConnection {
    if (!wsUrl) {
      return { close: () => {} };
    }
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
  },

  async listenWebviewDragDrop(
    handler: (payload: HostDragDropPayload) => void,
  ): Promise<UnlistenFn> {
    const { getCurrentWebview } = await import('@tauri-apps/api/webview');
    return getCurrentWebview().onDragDropEvent((event) => {
      handler(event.payload as HostDragDropPayload);
    });
  },

  getHostWindowControls(): HostWindowControls {
    const win = getCurrentWindow();
    return {
      minimize: () => win.minimize(),
      toggleMaximize: () => win.toggleMaximize(),
      isMaximized: () => win.isMaximized(),
      close: () => win.close(),
      hide: () => win.hide(),
      onResized: (handler) => win.onResized(() => handler()),
    };
  },

  publishLocalBusEvents(): void {
    // Tauri mode delivers bus events via Rust Core Bus HTTP/WS server.
  },

  async previewEmitDemoPulse(): Promise<void> {
    throw new PreviewUnsupportedError('preview_emit_demo_pulse');
  },
};
