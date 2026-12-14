import { registerAgentCardKinds } from '@features/agent';
import { registerArtifactsCardKinds } from '@features/artifacts';
import { registerWidgetsCardKinds } from '@features/widgets';

/**
 * Registers all built-in feature card kinds (`widget`, `artifact`, `acp`) with
 * the generic canvas card registry. Safe to call multiple times (idempotent).
 */
export function registerWorkspaceCardKinds(): void {
  registerWidgetsCardKinds();
  registerArtifactsCardKinds();
  registerAgentCardKinds();
}
