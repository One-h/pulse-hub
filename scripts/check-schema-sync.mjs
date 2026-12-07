import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const schemasDir = path.join(root, 'schemas');
const requiredSchemas = [
  'widget-manifest.schema.json',
  'widget-package.schema.json',
  'bus-event.schema.json',
  'canvas-info.schema.json',
  'canvas-layout-item.schema.json',
  'canvas-viewport.schema.json',
  'card-chrome-metrics.schema.json',
  'rendered-box.schema.json',
  'canvas-geometry.schema.json',
  'rendered-layout-entry.schema.json',
  'widget-state-record.schema.json',
  'desktop-settings.schema.json',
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
  'acp-session-status.schema.json',
  'acp-permission-mode.schema.json',
  'acp-permission-decision.schema.json',
  'acp-permission-option.schema.json',
  'acp-model-option.schema.json',
  'acp-timeline-item.schema.json',
  'acp-session-card.schema.json',
  'acp-dispatch-source.schema.json',
  'route-to-acp-session-action.schema.json',
  'acp-route-status.schema.json',
  'acp-routing-history-entry.schema.json',
  'acp-route-dispatch-event.schema.json',
  'acp-timeline-message-kind.schema.json',
  'acp-timeline-entry.schema.json',
  'acp-mcp-session-summary.schema.json',
  'acp-list-result.schema.json',
  'acp-pending-permission-info.schema.json',
  'acp-read-timeline-message.schema.json',
  'acp-read-result.schema.json',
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

const tsContent = fs.readFileSync(tsTypesPath, 'utf8');
for (const iface of [
  'WidgetManifest',
  'WidgetPackage',
  'BusEvent',
  'CanvasInfo',
  'CanvasLayoutItem',
  'CanvasViewport',
  'CardChromeMetrics',
  'RenderedBox',
  'CanvasGeometry',
  'RenderedLayoutEntry',
  'WidgetStateRecord',
  'EdgeSummonSlot',
  'EdgeSummonConfig',
  'DesktopSettings',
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
  'AcpPermissionOption',
  'AcpModelOption',
  'AcpSessionCardRecord',
  'AcpDispatchSource',
  'RouteToAcpSessionAction',
  'AcpRoutingHistoryEntry',
  'AcpRouteDispatchEvent',
  'AcpTimelineEntry',
  'AcpMcpSessionSummary',
  'AcpListResult',
  'AcpPendingPermissionInfo',
  'AcpReadTimelineMessage',
  'AcpReadResult',
]) {
  if (!tsContent.includes(`export interface ${iface}`)) {
    console.error(`src/generated/protocol.ts is missing interface ${iface}`);
    process.exit(1);
  }
}

console.log(`Schema sync check passed (${requiredSchemas.length} schemas + TypeScript protocol types verified).`);
