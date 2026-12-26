import { invokeTransport } from '../runtime';
import type {
  ArtifactRichHistoryMetaArgs,
  ArtifactRichStepReadArgs,
  ArtifactSeriesCountsArgs,
  ArtifactSeriesHistoryResponse,
  ArtifactSeriesMetaSummary,
  ArtifactSeriesReadArgs,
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

export function readArtifactSeriesCounts(
  args: ArtifactSeriesCountsArgs,
): Promise<ArtifactSeriesMetaSummary[]> {
  return invokeTransport(TAURI_COMMANDS.artifactSeriesCounts, { args });
}

export function readArtifactSeriesHistory(
  args: ArtifactSeriesReadArgs,
): Promise<ArtifactSeriesHistoryResponse> {
  return invokeTransport(TAURI_COMMANDS.artifactSeriesHistoryRead, { args });
}
