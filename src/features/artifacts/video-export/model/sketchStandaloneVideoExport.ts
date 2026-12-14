import type { widgetPorts } from '@features/widgets';

type StandaloneSketchVideoExportInput = Parameters<
  Parameters<typeof widgetPorts.registerStandaloneSketchVideoExporter>[0]
>[0];
import { resolveGraphVideoPalette, triggerBrowserBlobDownload } from './graphVideoExport';
import {
  exportRichReplayVideo,
  planRichVideoKeyframes,
  synthesizeSketchVideoSnapshots,
} from './richVideoExport';

export async function exportStandaloneSketchVideo(
  input: StandaloneSketchVideoExportInput,
): Promise<void> {
  const { block, title, style, locale, rootElement } = input;
  const snapshots = synthesizeSketchVideoSnapshots(block, {
    artifactId: block.id ?? 'sketch-board',
    title,
    styleOverride: style,
  });
  const plan = planRichVideoKeyframes(snapshots, {
    artifactId: block.id ?? 'sketch-board',
    title,
    locale,
    sketchStyleOverride: style,
  });
  const palette = resolveGraphVideoPalette(rootElement);
  const res = await exportRichReplayVideo({
    plan,
    palette,
    locale,
    sketchStyleOverride: style,
  });
  triggerBrowserBlobDownload(res.blob, res.filename);
}
