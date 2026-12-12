import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const schemasDir = path.join(root, 'schemas');
const requiredSchemas = [
  'widget-manifest.schema.json',
  'http-content-type.schema.json',
  'resolver-step-kind.schema.json',
  'resolver-extract-source.schema.json',
  'resolver-extract-spec.schema.json',
  'resolver-step-spec.schema.json',
  'resolver-spec.schema.json',
  'json-path-equals-condition.schema.json',
  'resolver-invalidation-rule.schema.json',
  'shared-resolver-spec.schema.json',
  'shared-resolver-runtime-status.schema.json',
  'shared-resolver-summary.schema.json',
  'shared-resolver-test-var-preview.schema.json',
  'shared-resolver-test-result.schema.json',
  'promote-widget-resolver-result.schema.json',
  'widget-artifact-kind.schema.json',
  'widget-artifact-meta.schema.json',
  'artifact-reload-status.schema.json',
  'artifact-source-reload-result.schema.json',
  'artifact-file-export-result.schema.json',
  'artifact-live-status.schema.json',
  'artifact-acp-feedback-proposal.schema.json',
  'artifact-live-proposal.schema.json',
  'cascade-artifacts-policy.schema.json',
  'affected-artifacts-summary.schema.json',
  'widget-package.schema.json',
  'bus-event.schema.json',
  'canvas-info.schema.json',
  'canvas-layout-item.schema.json',
  'canvas-viewport.schema.json',
  'canvas-zone-color.schema.json',
  'canvas-zone.schema.json',
  'card-chrome-metrics.schema.json',
  'rendered-box.schema.json',
  'canvas-geometry.schema.json',
  'rendered-layout-entry.schema.json',
  'widget-state-record.schema.json',
  'desktop-settings.schema.json',
  'app-update-status.schema.json',
  'app-update-release-info.schema.json',
  'app-update-progress.schema.json',
  'app-update-state.schema.json',
  'widget-config-record.schema.json',
  'sandbox-verify-request.schema.json',
  'sandbox-context-request.schema.json',
  'sandbox-context-result.schema.json',
  'widget-verify-result.schema.json',
  'notification-rule.schema.json',
  'notification-settings.schema.json',
  'os-notification-permission-info.schema.json',
  'os-notification-test-result.schema.json',
  'notification-history-entry.schema.json',
  'notification-trigger-event.schema.json',
  'topic-summary.schema.json',
  'hitl-ask-request.schema.json',
  'hitl-ask-result.schema.json',
  'hitl-ask-card.schema.json',
  'hitl-present-request.schema.json',
  'hitl-present-card.schema.json',
  'hitl-ask-submission.schema.json',
  'hitl-inbox-snapshot.schema.json',
  'hitl-clear-result.schema.json',
  'acp-session-status.schema.json',
  'acp-permission-mode.schema.json',
  'acp-permission-decision.schema.json',
  'acp-permission-option.schema.json',
  'acp-model-option.schema.json',
  'acp-thought-level-option.schema.json',
  'acp-thought-level-set-result.schema.json',
  'acp-prompt-capabilities.schema.json',
  'acp-attachment-kind.schema.json',
  'acp-prompt-attachment.schema.json',
  'acp-timeline-item.schema.json',
  'acp-session-card.schema.json',
  'acp-dispatch-source.schema.json',
  'route-to-acp-session-action.schema.json',
  'acp-route-status.schema.json',
  'acp-routing-history-entry.schema.json',
  'acp-route-dispatch-event.schema.json',
  'acp-timeline-message-kind.schema.json',
  'acp-timeline-entry.schema.json',
  'acp-timeline-page.schema.json',
  'acp-mcp-session-summary.schema.json',
  'acp-list-result.schema.json',
  'acp-pending-permission-info.schema.json',
  'acp-read-timeline-message.schema.json',
  'acp-read-result.schema.json',
  'graph-node-status.schema.json',
  'graph-edge-kind.schema.json',
  'graph-group-tone.schema.json',
  'graph-op.schema.json',
  'graph-op-record.schema.json',
  'graph-branch-meta.schema.json',
  'graph-group.schema.json',
  'graph-node-history-entry.schema.json',
  'graph-node.schema.json',
  'graph-edge.schema.json',
  'graph-milestone.schema.json',
  'graph-projection.schema.json',
  'graph-artifact-snapshot.schema.json',
  'graph-fork-result.schema.json',
  'rich-step-meta.schema.json',
  'rich-artifact-history-meta.schema.json',
  'rich-artifact-step-snapshot.schema.json',
  'workspace-search-hit-kind.schema.json',
  'workspace-search-match-range.schema.json',
  'workspace-search-query.schema.json',
  'workspace-search-hit.schema.json',
];

for (const file of requiredSchemas) {
  const full = path.join(schemasDir, file);
  if (!fs.existsSync(full)) {
    console.error(`Missing generated schema: ${file}. Run: cargo run -p widget-pkg --bin export_schemas -- schemas`);
    process.exit(1);
  }
  const parsed = JSON.parse(fs.readFileSync(full, 'utf8'));
  if (!parsed || typeof parsed !== 'object' || !parsed.title) {
    console.error(`Invalid JSON schema in ${file}`);
    process.exit(1);
  }
}

const tsTypesPath = path.join(root, 'src', 'generated', 'protocol.ts');
if (!fs.existsSync(tsTypesPath)) {
  console.error('Missing src/generated/protocol.ts');
  process.exit(1);
}

const protocolDir = path.join(root, 'src', 'generated', 'protocol');
const barrelContent = fs.readFileSync(tsTypesPath, 'utf8');
const tsProtocolFiles = [tsTypesPath];

if (fs.existsSync(protocolDir)) {
  const domainFiles = fs
    .readdirSync(protocolDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.ts'))
    .map((entry) => entry.name)
    .sort();

  for (const file of domainFiles) {
    const stem = file.replace(/\.ts$/, '');
    const reExportPattern = new RegExp(`export\\s+\\*\\s+from\\s+['"]\\.\\/protocol\\/${stem}['"]`);
    if (!reExportPattern.test(barrelContent)) {
      console.error(`src/generated/protocol.ts does not re-export ./protocol/${stem}`);
      process.exit(1);
    }
    tsProtocolFiles.push(path.join(protocolDir, file));
  }
}

const tsContent = tsProtocolFiles.map((file) => fs.readFileSync(file, 'utf8')).join('\n');

const requiredInterfaces = [
  'WidgetManifest',
  'ResolverExtractSpec',
  'ResolverStepSpec',
  'ResolverSpec',
  'JsonPathEqualsCondition',
  'ResolverInvalidationRule',
  'SharedResolverSpec',
  'SharedResolverRuntimeStatus',
  'SharedResolverSummary',
  'SharedResolverTestVarPreview',
  'SharedResolverTestResult',
  'PromoteWidgetResolverResult',
  'WidgetArtifactMeta',
  'ArtifactSourceReloadResult',
  'ArtifactFileExportResult',
  'ArtifactAcpFeedbackProposal',
  'ArtifactLiveProposal',
  'AffectedArtifactsSummary',
  'WidgetPackage',
  'BusEvent',
  'CanvasInfo',
  'CanvasLayoutItem',
  'CanvasViewport',
  'CanvasZone',
  'CardChromeMetrics',
  'RenderedBox',
  'CanvasGeometry',
  'RenderedLayoutEntry',
  'WidgetStateRecord',
  'EdgeSummonSlot',
  'EdgeSummonConfig',
  'CanvasObserverSettings',
  'DesktopSettings',
  'AppUpdateReleaseInfo',
  'AppUpdateProgress',
  'AppUpdateState',
  'WidgetConfigRecord',
  'ActionExecutionResult',
  'SandboxVerifyRequest',
  'SandboxContextRequest',
  'SandboxContextResult',
  'WidgetVerifyResult',
  'NotificationCondition',
  'OsNotificationAction',
  'NotificationActions',
  'NotificationPreset',
  'NotificationRule',
  'QuietHoursConfig',
  'NotificationSettings',
  'OsNotificationPermissionInfo',
  'OsNotificationTestResult',
  'NotificationHistoryEntry',
  'NotificationTriggerEvent',
  'TopicSummary',
  'HitlOption',
  'HitlFormField',
  'HitlResponseSpec',
  'HitlAskRequest',
  'HitlAskResult',
  'HitlAskCard',
  'HitlPresentRequest',
  'HitlPresentCard',
  'HitlAskSubmission',
  'HitlInboxSnapshot',
  'HitlClearResult',
  'AcpPermissionOption',
  'AcpModelOption',
  'AcpThoughtLevelOption',
  'AcpThoughtLevelSetResult',
  'AcpPromptCapabilities',
  'AcpPromptAttachment',
  'AcpSessionCardRecord',
  'AcpDispatchSource',
  'RouteToAcpSessionAction',
  'AcpRoutingHistoryEntry',
  'AcpRouteDispatchEvent',
  'AcpTimelineEntry',
  'AcpTimelinePage',
  'AcpMcpSessionSummary',
  'AcpListResult',
  'AcpPendingPermissionInfo',
  'AcpReadTimelineMessage',
  'AcpReadResult',
  'GraphOpRecord',
  'GraphBranchMeta',
  'GraphGroup',
  'GraphNodeHistoryEntry',
  'GraphNode',
  'GraphEdge',
  'GraphMilestone',
  'GraphProjection',
  'GraphArtifactSnapshot',
  'GraphForkResult',
  'RichStepMeta',
  'RichArtifactHistoryMeta',
  'RichArtifactStepSnapshot',
  'WorkspaceSearchMatchRange',
  'WorkspaceSearchQuery',
  'WorkspaceSearchHit',
];

for (const iface of requiredInterfaces) {
  if (!tsContent.includes(`export interface ${iface}`)) {
    console.error(`src/generated/protocol(.ts|/*.ts) is missing interface ${iface}`);
    process.exit(1);
  }
}

const requiredTypes = [
  'RendererKind',
  'CanvasZoneColor',
  'WindowSpec',
  'HttpContentType',
  'ResolverStepKind',
  'ResolverExtractSource',
  'WidgetArtifactKind',
  'ArtifactReloadStatus',
  'ArtifactLiveStatus',
  'CascadeArtifactsPolicy',
  'LocalePreference',
  'ResolvedLocale',
  'EdgeDirection',
  'AppUpdateStatus',
  'OsNotificationPermissionState',
  'AcpSessionStatus',
  'AcpPermissionMode',
  'AcpPermissionDecision',
  'AcpAttachmentKind',
  'AcpTimelineItem',
  'AcpRouteStatus',
  'AcpTimelineMessageKind',
  'GraphNodeStatus',
  'GraphEdgeKind',
  'GraphGroupTone',
  'GraphOp',
  'WorkspaceSearchHitKind',
];

for (const typeName of requiredTypes) {
  if (!tsContent.includes(`export type ${typeName}`)) {
    console.error(`src/generated/protocol(.ts|/*.ts) is missing type ${typeName}`);
    process.exit(1);
  }
}

console.log(
  `Schema sync check passed (${requiredSchemas.length} schemas + ${tsProtocolFiles.length} TypeScript protocol files verified).`,
);
