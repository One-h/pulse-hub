import { registerArtifactSessionPort } from '@features/artifacts';
import { widgetPorts } from '@features/widgets';
import { resolveParentCardInfo } from './lineage/model/acpLineage';
import { resolveActiveAgentSpec } from './model/agentConfig';

let registered = false;

export function registerAgentExtensions(): void {
  if (registered) return;
  registered = true;
  widgetPorts.registerWidgetAgentPort({ resolveActiveAgentSpec });
  registerArtifactSessionPort({ resolveParentCardInfo });
}
