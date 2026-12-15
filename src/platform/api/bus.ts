import { invokeTransport } from '../runtime';
import { TAURI_COMMANDS } from './commands';

/**
 * Emits a batch of test bus events through the active transport.
 * Preview transport publishes local demo events; Tauri transport invokes `bus_send_test_push`.
 */
export async function sendTestPush(): Promise<void> {
  await invokeTransport(TAURI_COMMANDS.busSendTestPush);
}
