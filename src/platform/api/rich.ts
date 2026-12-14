import { invokeTransport } from '../runtime';
import type {
  ArtifactRichHistoryMetaArgs,
  ArtifactRichStepReadArgs,
  RichArtifactHistoryMeta,
  RichArtifactStepSnapshot,
} from '@contracts';
import { TAURI_COMMANDS } from './commands';

export function readRichArtifactHistoryMeta(
  args: ArtifactRichHistoryMetaArgs,
): Promise<RichArtifactHistoryMeta> {
  return invokeTransport(TAURI_COMMANDS.artifactRichHistoryMeta, { args });
}

export function readRichArtifactStep(
  args: ArtifactRichStepReadArgs,
): Promise<RichArtifactStepSnapshot> {
  return invokeTransport(TAURI_COMMANDS.artifactRichStepRead, { args });
}
