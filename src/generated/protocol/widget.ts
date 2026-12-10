// Synced with schemas/*.schema.json exported from crates/widget-pkg

import type { SchemaBlock } from '../../components/schemaBlocks';
import type { AcpSessionCardRecord } from './acp';
import type { CanvasLayoutItem } from './canvas';
import type {
  ConditionMatchMode,
  NotificationCondition,
  NotificationPreset,
} from './notifications';

export type RendererKind = 'schema' | 'svg' | 'canvas-worker' | 'html-sandbox';

export type WidgetArtifactKind = 'markdown' | 'html' | 'pr' | 'rich' | 'graph';

export type ArtifactLiveStatus = 'static' | 'pending_approval' | 'active';

export interface ArtifactAcpFeedbackProposal {
  topic?: string | null;
  targetSessionId?: string | null;
  matchMode?: ConditionMatchMode;
  conditions?: NotificationCondition[];
  promptTemplate?: string | null;
  cooldownSec?: number;
  dedupKeyTemplate?: string | null;
  dedupTtlSec?: number;
  summary?: string | null;
}

export interface ArtifactLiveProposal {
  topics?: string[];
  sources?: DataSourceSpec[];
  resolvers?: ResolverSpec[];
  permissions?: WidgetPermissions;
  actions?: ActionSpec[];
  acpFeedback?: ArtifactAcpFeedbackProposal[];
  logicJs?: string | null;
  summary?: string | null;
}

export type CascadeArtifactsPolicy = 'keep' | 'archive' | 'delete';

export interface AffectedArtifactsSummary {
  action: CascadeArtifactsPolicy;
  count: number;
  widgetIds: string[];
}

export interface WidgetArtifactMeta {
  kind: WidgetArtifactKind;
  sourceSessionId?: string | null;
  artifactId: string;
  version: number;
  sourceUrl?: string | null;
  sourcePath?: string | null;
  sourceMtimeMs?: number | null;
  sourceHash?: string | null;
  sourceManaged?: boolean | null;
  liveProposal?: ArtifactLiveProposal | null;
  liveStatus?: ArtifactLiveStatus;
  archivedAt?: number | null;
  archivedFromCanvasId?: string | null;
}

export interface WidgetSize {
  w: number;
  h: number;
}

export type IntervalSpec = number | string;

export type WindowSpec = number | string;

export type HttpContentType = 'json' | 'form' | 'raw';

export type ResolverStepKind = 'http' | 'local_command';

export type ResolverExtractSource = 'json' | 'header' | 'cookie' | 'stdout';

export interface ResolverExtractSpec {
  name: string;
  from: ResolverExtractSource;
  path?: string | null;
  cookieName?: string | null;
  sensitive?: boolean;
}

export interface ResolverStepSpec {
  id: string;
  type: ResolverStepKind;
  url?: string;
  method?: string;
  contentType?: HttpContentType | null;
  headers?: Record<string, string>;
  body?: unknown;
  command?: string | null;
  args?: string[];
  timeoutSec?: number | null;
  extract?: ResolverExtractSpec[];
  ttlFrom?: string | null;
}

export interface ResolverSpec {
  id: string;
  label?: string | null;
  steps: ResolverStepSpec[];
  cacheTtlSec?: number | null;
  ttlFrom?: string | null;
  refreshSkewSec?: number | null;
  failureThreshold?: number | null;
}

export interface JsonPathEqualsCondition {
  path: string;
  value: unknown;
}

export interface ResolverInvalidationRule {
  resolverId: string;
  statuses?: number[];
  jsonEquals?: JsonPathEqualsCondition[];
}

export interface SharedResolverSpec {
  id: string;
  name: string;
  description?: string | null;
  steps: ResolverStepSpec[];
  cacheTtlSec?: number | null;
  ttlFrom?: string | null;
  refreshSkewSec?: number | null;
  failureThreshold?: number | null;
  allowedTargetHosts: string[];
  permissions: WidgetPermissions;
  createdAt?: number;
  updatedAt?: number;
}

export interface SharedResolverRuntimeStatus {
  cached: boolean;
  consecutiveFailures: number;
  circuitOpen: boolean;
  lastError?: string | null;
  cachedExpiresInSec?: number | null;
}

export interface SharedResolverSummary {
  spec: SharedResolverSpec;
  status: SharedResolverRuntimeStatus;
  hasSensitiveVars: boolean;
  exportedVarNames: string[];
  referencedWidgetIds: string[];
  referencedWidgetCount: number;
}

export interface SharedResolverTestVarPreview {
  name: string;
  sensitive: boolean;
  preview: string;
}

export interface SharedResolverTestResult {
  ok: boolean;
  resolverId: string;
  elapsedMs: number;
  vars: SharedResolverTestVarPreview[];
  error?: string | null;
  status: SharedResolverRuntimeStatus;
}

export interface PromoteWidgetResolverResult {
  sharedResolver: SharedResolverSummary;
  updatedWidget: WidgetPackage;
}

export interface DataSourceSpec {
  id: string;
  type: string;
  url?: string;
  method?: string;
  contentType?: HttpContentType | null;
  body?: unknown;
  intervalSec?: IntervalSpec;
  intervalMs?: number | null;
  topic: string;
  headers?: Record<string, string>;
  invalidateOn?: ResolverInvalidationRule[];
  metrics?: string[];
  engines?: string[];
  staleTtlSec?: number | null;
  command?: string | null;
  args?: string[];
  timeoutSec?: number | null;
  windowHours?: WindowSpec | null;
  windowDays?: WindowSpec | null;
  canvasId?: string | null;
  priority?: string | null;
}

export interface ActionSpec {
  id: string;
  label: string;
  type?: string;
  kind?: string | null;
  url?: string;
  method?: string;
  contentType?: HttpContentType | null;
  requiresConfirm?: boolean;
  headers?: Record<string, string>;
  body?: unknown;
  invalidateOn?: ResolverInvalidationRule[];
  topic?: string | null;
  promptTemplate?: string | null;
  cwd?: string | null;
  resultTopic?: string | null;
  resultTarget?: string | null;
}

export interface WidgetPermissions {
  network: string[];
  commands?: string[];
  resolvers?: string[];
}

export interface WidgetConfigFieldI18n {
  label?: string;
  description?: string;
  placeholder?: string;
}

export interface WidgetNotificationPresetI18n {
  name?: string;
  description?: string;
  title?: string;
  body?: string;
}

export interface WidgetLocaleBundle {
  name?: string;
  description?: string;
  actions?: Record<string, string>;
  configSchema?: Record<string, WidgetConfigFieldI18n>;
  notificationPresets?: Record<string, WidgetNotificationPresetI18n>;
}

export interface WidgetManifest {
  schemaVersion: string;
  id: string;
  name: string;
  version: string;
  author: string;
  renderer: RendererKind;
  defaultSize: WidgetSize;
  topics: string[];
  sources: DataSourceSpec[];
  resolvers?: ResolverSpec[];
  permissions: WidgetPermissions;
  configSchema: Record<string, unknown>;
  actions: ActionSpec[];
  notificationPresets?: NotificationPreset[];
  i18n?: Record<string, WidgetLocaleBundle>;
  allowAiRead?: boolean;
  defaultPinned?: boolean;
  artifact?: WidgetArtifactMeta | null;
}

export interface WidgetPackage {
  manifest: WidgetManifest;
  logicJs?: string | null;
  viewJs?: string;
  viewHtml?: string | null;
}

export interface BusEvent {
  topic: string;
  payload: unknown;
  ts: number;
  source: string;
}

export interface WidgetStateRecord {
  widgetId: string;
  state: Record<string, unknown>;
  updatedAt: number;
}

export interface WidgetConfigRecord {
  widgetId: string;
  config: Record<string, unknown>;
  updatedAt: number;
}

export interface ActionExecutionResult {
  widgetId: string;
  actionId: string;
  label: string;
  status: number;
  ok: boolean;
  response: unknown;
}

export interface ActionExecutionOutcome {
  seq: number;
  widgetId: string;
  actionId: string;
  ok: boolean;
  status?: number;
  response?: unknown;
  error?: string;
}

export interface SandboxVerifyRequest {
  requestId: string;
  package: WidgetPackage;
  sampleEvent: BusEvent;
  sampleState?: Record<string, unknown>;
  sampleConfig?: Record<string, unknown>;
}

export interface SandboxContextRequest {
  requestId: string;
  widgetId: string;
  logicJs: string;
  state?: Record<string, unknown>;
  config?: Record<string, unknown>;
}

export interface SandboxContextResult {
  ok: boolean;
  hasToContext: boolean;
  context?: unknown;
  error?: string;
  durationMs: number;
}

export interface WidgetVerifyResult {
  passed: boolean;
  valid: boolean;
  id: string;
  frameDurationMs: number;
  withinFrameBudget: boolean;
  runtimeError?: string;
  warning?: string;
  staticPassed?: boolean;
  sandboxExecuted?: boolean;
  logicDurationMs?: number;
  needsNextFrame?: boolean;
}

export type ArtifactReloadStatus = 'updated' | 'unchanged' | 'missing' | 'invalid';

export interface ArtifactSourceReloadResult {
  widgetId: string;
  status: ArtifactReloadStatus;
  sourcePath?: string | null;
  version: number;
  mtimeMs?: number | null;
  hash?: string | null;
  error?: string | null;
  package?: WidgetPackage | null;
  state?: Record<string, unknown> | null;
}

export interface ArtifactFileExportResult {
  saved: boolean;
  cancelled: boolean;
  path?: string | null;
  filename: string;
  sizeBytes: number;
}

export interface WidgetBundleDto {
  package: WidgetPackage;
  state?: WidgetStateRecord | null;
  layout?: CanvasLayoutItem | null;
  config?: WidgetConfigRecord | null;
  allowAiRead?: boolean;
}

export type CardAiStreamEventKind =
  | 'started'
  | 'thoughtChunk'
  | 'textChunk'
  | 'toolCall'
  | 'permissionApproved'
  | 'completed'
  | 'cancelled'
  | 'error';

export interface WidgetAiStreamEvent {
  runId: string;
  widgetId: string;
  actionId: string;
  label: string;
  cwd: string;
  kind: CardAiStreamEventKind;
  text?: string;
  title?: string;
  status?: string;
  structured?: unknown;
  stopReason?: string;
  resultTopic?: string | null;
  resultTarget?: string | null;
  backfilledState?: Record<string, unknown> | null;
  publishedEvent?: BusEvent | null;
  message?: string;
}

export interface StartWidgetAiActionResp {
  runId: string;
  widgetId: string;
  actionId: string;
  label: string;
  cwd: string;
}

export type GraphNodeStatus =
  | 'exploring'
  | 'active'
  | 'verified'
  | 'rejected'
  | 'blocked'
  | 'decided';

export type GraphEdgeKind =
  | 'leads_to'
  | 'supports'
  | 'refutes'
  | 'evolves_to'
  | 'spawns';

export type GraphGroupTone =
  | 'default'
  | 'neutral'
  | 'accent'
  | 'info'
  | 'success'
  | 'warning'
  | 'danger'
  | 'muted';

export type GraphOp =
  | {
      op: 'upsert_group';
      id: string;
      title: string;
      tone?: string | null;
    }
  | {
      op: 'add_node';
      id: string;
      title: string;
      summary?: string | null;
      status: GraphNodeStatus;
      groupId?: string | null;
      evidence?: string | null;
      fileRef?: string | null;
      url?: string | null;
      sessionId?: string | null;
      tags?: string[];
      blocks?: SchemaBlock[];
    }
  | {
      op: 'update_node';
      id: string;
      title?: string | null;
      summary?: string | null;
      status?: GraphNodeStatus | null;
      groupId?: string | null;
      evidence?: string | null;
      fileRef?: string | null;
      url?: string | null;
      reason?: string | null;
      blocks?: SchemaBlock[] | null;
    }
  | {
      op: 'add_edge';
      id?: string | null;
      from: string;
      to: string;
      kind: GraphEdgeKind;
      label?: string | null;
    }
  | {
      op: 'mark_milestone';
      title: string;
      summary?: string | null;
    };

export interface GraphOpRecord {
  seq: number;
  branchId: string;
  parentSeq?: number | null;
  ts: number;
  sessionId?: string | null;
  actor?: string | null;
  note?: string | null;
  op: GraphOp;
}

export interface GraphBranchMeta {
  branchId: string;
  title: string;
  forkedFromBranch?: string | null;
  forkedFromSeq?: number | null;
  forkedFromNodeId?: string | null;
  sourceSessionId?: string | null;
  createdAt: number;
}

export interface GraphGroup {
  id: string;
  title: string;
  tone?: string | null;
  createdSeq: number;
  updatedSeq: number;
}

export interface GraphNodeHistoryEntry {
  seq: number;
  branchId: string;
  ts: number;
  status?: GraphNodeStatus | null;
  title?: string | null;
  summary?: string | null;
  evidence?: string | null;
  reason?: string | null;
  actor?: string | null;
  note?: string | null;
  blocks?: SchemaBlock[] | null;
}

export interface GraphNode {
  id: string;
  title: string;
  summary?: string | null;
  status: GraphNodeStatus;
  groupId?: string | null;
  evidence?: string | null;
  fileRef?: string | null;
  url?: string | null;
  sessionId?: string | null;
  tags: string[];
  blocks?: SchemaBlock[];
  createdSeq: number;
  updatedSeq: number;
  history: GraphNodeHistoryEntry[];
}

export interface GraphEdge {
  id: string;
  from: string;
  to: string;
  kind: GraphEdgeKind;
  label?: string | null;
  createdSeq: number;
}

export interface GraphMilestone {
  seq: number;
  branchId: string;
  ts: number;
  title: string;
  summary?: string | null;
  actor?: string | null;
}

export interface GraphProjection {
  artifactId: string;
  branchId: string;
  stepSeq: number;
  totalSteps: number;
  groups: GraphGroup[];
  nodes: GraphNode[];
  edges: GraphEdge[];
  milestones: GraphMilestone[];
  lastStep?: GraphOpRecord | null;
  changedNodeIds: string[];
  changedEdgeIds: string[];
  changedGroupIds: string[];
}

export interface GraphArtifactSnapshot {
  artifactId: string;
  activeBranchId: string;
  branches: GraphBranchMeta[];
  opsByBranch: Record<string, GraphOpRecord[]>;
  projection: GraphProjection;
}

export interface GraphForkResult {
  ok: boolean;
  artifactId: string;
  widgetId: string;
  branch: GraphBranchMeta;
  session: AcpSessionCardRecord;
  truncatedContext: string;
}

export interface RichStepMeta {
  seq: number;
  ts: number;
  note?: string | null;
  addedBlockIds: string[];
  addedShapeIds: string[];
}

export interface RichArtifactHistoryMeta {
  artifactId: string;
  widgetId: string;
  totalSteps: number;
  minSeq: number;
  latestSeq: number;
  steps: RichStepMeta[];
}

export interface RichArtifactStepSnapshot {
  artifactId: string;
  widgetId: string;
  seq: number;
  ts: number;
  note?: string | null;
  addedBlockIds: string[];
  addedShapeIds: string[];
  state: Record<string, unknown>;
}
