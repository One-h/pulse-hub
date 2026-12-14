import { invokeTransport } from '../runtime';
import type {
  ArtifactGraphForkArgs,
  ArtifactGraphReadArgs,
  GraphArtifactSnapshot,
  GraphForkResult,
} from '@contracts';
import { TAURI_COMMANDS } from './commands';

export function readArtifactGraph(args: ArtifactGraphReadArgs): Promise<GraphArtifactSnapshot> {
  return invokeTransport(TAURI_COMMANDS.artifactGraphRead, { args });
}

export function forkArtifactGraph(args: ArtifactGraphForkArgs): Promise<GraphForkResult> {
  return invokeTransport(TAURI_COMMANDS.artifactGraphFork, { args });
}
