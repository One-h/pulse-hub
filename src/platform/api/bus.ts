import { getTransport } from '../runtime';

/**
 * Emits a batch of synthesized demo bus events on preview transport.
 * Rejects with `PreviewUnsupportedError` when running on desktop Tauri transport.
 */
export function previewEmitDemoPulse(): Promise<void> {
  return getTransport().previewEmitDemoPulse();
}
