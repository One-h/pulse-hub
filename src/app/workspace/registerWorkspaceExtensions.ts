import { registerAgentExtensions } from '@features/agent';
import { registerArtifactsExtensions } from '@features/artifacts';
import { registerNotificationsExtensions } from '@features/notifications';

/**
 * Registers all cross-feature frame extensions and port implementations
 * (`artifacts`, `notifications`, `agent`) in the composition root.
 * Safe to call multiple times (idempotent).
 */
export function registerWorkspaceExtensions(): void {
  registerArtifactsExtensions();
  registerNotificationsExtensions();
  registerAgentExtensions();
}
