import { widgetPorts } from '@features/widgets';
import { createArtifactFrameExtension } from './frame/artifactFrameExtension';
import { describeArtifactLiveProposal } from './model/artifactDeliverables';
import { exportStandaloneSketchVideo } from './video-export/model/sketchStandaloneVideoExport';

let registered = false;

export function registerArtifactsExtensions(): void {
  if (registered) return;
  registered = true;
  widgetPorts.registerWidgetFrameExtension(createArtifactFrameExtension());
  widgetPorts.registerStandaloneSketchVideoExporter(exportStandaloneSketchVideo);
  widgetPorts.registerPackageApprovalDescriber((pkg, locale, sharedResolvers) =>
    describeArtifactLiveProposal(
      {
        sources: pkg.manifest.sources,
        resolvers: pkg.manifest.resolvers,
        permissions: pkg.manifest.permissions,
        actions: pkg.manifest.actions,
      },
      locale,
      sharedResolvers,
    ),
  );
}
