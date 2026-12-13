import type {
  AcpSessionCardRecord,
  ActionSpec,
  ArtifactLiveProposal,
  ArtifactLiveStatus,
  BusEvent,
  CanvasInfo,
  CanvasLayoutItem,
  DataSourceSpec,
  ResolverSpec,
  SharedResolverSummary,
  WidgetArtifactKind,
  WidgetArtifactMeta,
  WidgetManifest,
  WidgetPackage,
} from '@contracts';
import type { WidgetBundleDto } from '../../../canvas-runtime/canvasSync'; // TODO(#378)
import { actionRequiresConfirm, resolveActionKind } from '../../../canvas-runtime/aiActionRuntime'; // TODO(#378)
import { getCurrentLocale, getDictionary, type ResolvedLocale } from '@shared/i18n';
import { resolveParentCardInfo, type ParentCardResolution } from '../../../canvas-runtime/acpLineage'; // TODO(#378)
import { extractGraphSnapshotFromState, formatGraphCopyMarkdown } from '../graph/model/artifactGraph';
import { resolvePackageHtml } from '../../../canvas-runtime/HtmlSandboxProtocol'; // TODO(#378)

export const ARTIFACT_SOURCE_BAR_HEIGHT = 26;

/**
 * Strictly allow only `http://` and `https://` external URLs (blocking `javascript:`,
 * `data:`, `file:`, control characters, and cloud metadata IP `169.254.169.254`).
 */
export function isSafeArtifactUrl(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || /[\r\n\0]/.test(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    const host = parsed.hostname.replace(/^\[|\]$/g, '');
    if (!host || host === '169.254.169.254') {
      return null;
    }
    return trimmed;
  } catch {
    return null;
  }
}

export function openSafeArtifactUrl(raw: string | null | undefined): boolean {
  const safe = isSafeArtifactUrl(raw);
  if (!safe || typeof window === 'undefined') return false;
  window.open(safe, '_blank', 'noopener,noreferrer');
  return true;
}

export function getArtifactKindBadgeLabel(
  kind: WidgetArtifactKind,
  locale: ResolvedLocale = getCurrentLocale(),
): string {
  return getDictionary(locale).artifactCard.kindLabels[kind];
}

export function resolveArtifactSourceInfo(
  artifact: WidgetArtifactMeta | null | undefined,
  allSessions: readonly AcpSessionCardRecord[],
  canvases: readonly CanvasInfo[],
  activeCanvasId: string,
  locale: ResolvedLocale = getCurrentLocale(),
): ParentCardResolution | null {
  const sid = artifact?.sourceSessionId?.trim();
  if (!sid) return null;
  return resolveParentCardInfo(
    { parentSessionId: sid },
    allSessions,
    canvases,
    activeCanvasId,
    locale,
  );
}

export function formatArtifactSourceCopy(
  info: ParentCardResolution,
  locale: ResolvedLocale = getCurrentLocale(),
): { label: string; tooltip: string } {
  const copy = getDictionary(locale).artifactCard;
  switch (info.status) {
    case 'same-canvas':
      return {
        label: copy.sourceFrom(info.title),
        tooltip: copy.sourceFocusTitle(info.title),
      };
    case 'cross-canvas': {
      const canvasName = info.canvasName ?? info.canvasId ?? '';
      return {
        label: copy.sourceFromCrossCanvas(info.title, canvasName),
        tooltip: copy.sourceJumpCanvasTitle(info.title, canvasName),
      };
    }
    case 'archived':
      return {
        label: copy.sourceFromArchived,
        tooltip: copy.sourceArchivedTitle,
      };
    case 'missing':
      return {
        label: copy.sourceFromRemoved,
        tooltip: copy.sourceRemovedTitle,
      };
  }
}

export function isArchivedArtifact(
  bundle: Pick<WidgetBundleDto, 'package'> | null | undefined,
): boolean {
  const archivedAt = bundle?.package.manifest.artifact?.archivedAt;
  return typeof archivedAt === 'number' && Number.isFinite(archivedAt) && archivedAt > 0;
}

export function getLinkedArtifactsForSession(
  bundles: readonly WidgetBundleDto[],
  sessionId: string,
  options?: { includeArchived?: boolean },
): WidgetBundleDto[] {
  const cleanSessionId = sessionId.trim();
  if (!cleanSessionId) return [];
  const includeArchived = Boolean(options?.includeArchived);
  return bundles.filter((b) => {
    const artifact = b.package.manifest.artifact;
    if (!artifact) return false;
    if (artifact.sourceSessionId?.trim() !== cleanSessionId) return false;
    if (!includeArchived && isArchivedArtifact(b)) return false;
    return true;
  });
}

export interface SessionArtifactsCollapseState {
  /** Total non-archived artifacts linked to this session that have a layout on the target canvas. */
  totalCount: number;
  /** Count currently visible (`layout.visible === true`) on the target canvas. */
  visibleCount: number;
  /** Count currently collapsed (`layout.visible === false`) on the target canvas. */
  collapsedCount: number;
  /** True when at least one linked artifact exists on this canvas and all of them are collapsed. */
  allCollapsed: boolean;
  /** True when some linked artifacts are visible and some are collapsed (e.g. new card delivered while collapsed). */
  partiallyVisible: boolean;
  /** Target visibility applied by the primary one-click toggle (`false` to collapse, `true` to expand, `null` when none). */
  nextVisible: boolean | null;
}

export interface SessionArtifactsVisibilityPatch {
  /** Target visibility (`false` = collapse, `true` = expand). */
  targetVisible: boolean;
  /** Layout items whose `visible` state changed, preserving original `(x, y, w, h, zIndex, pinned)`. */
  items: CanvasLayoutItem[];
  /** Widget IDs included in `items`. */
  affectedWidgetIds: string[];
}

function getCanvasPlacedLinkedArtifacts(
  bundles: readonly WidgetBundleDto[],
  sessionId: string,
  canvasId: string,
): Array<WidgetBundleDto & { layout: CanvasLayoutItem }> {
  const cleanCanvasId = canvasId.trim() || 'default';
  const linked = getLinkedArtifactsForSession(bundles, sessionId, { includeArchived: false });
  const placed: Array<WidgetBundleDto & { layout: CanvasLayoutItem }> = [];
  for (const bundle of linked) {
    if (!bundle.layout) continue;
    const itemCanvasId = bundle.layout.canvasId?.trim() || cleanCanvasId;
    if (itemCanvasId !== cleanCanvasId) continue;
    placed.push(bundle as WidgetBundleDto & { layout: CanvasLayoutItem });
  }
  return placed;
}

/**
 * Purely derive the collapse/expand state of all non-archived artifacts linked to `sessionId`
 * on `canvasId`. Strictly ignores archived artifacts (`archivedAt != null`) and cards without
 * a layout on `canvasId`.
 */
export function deriveSessionArtifactsCollapseState(
  bundles: readonly WidgetBundleDto[],
  sessionId: string,
  canvasId: string,
): SessionArtifactsCollapseState {
  const placed = getCanvasPlacedLinkedArtifacts(bundles, sessionId, canvasId);
  const totalCount = placed.length;
  let visibleCount = 0;
  for (const bundle of placed) {
    if (bundle.layout.visible) {
      visibleCount += 1;
    }
  }
  const collapsedCount = totalCount - visibleCount;
  const allCollapsed = totalCount > 0 && visibleCount === 0;
  const partiallyVisible = visibleCount > 0 && collapsedCount > 0;
  const nextVisible = totalCount === 0 ? null : visibleCount > 0 ? false : true;
  return {
    totalCount,
    visibleCount,
    collapsedCount,
    allCollapsed,
    partiallyVisible,
    nextVisible,
  };
}

/**
 * Derive a map of `sessionId -> SessionArtifactsCollapseState` for a set of visible sessions
 * on `canvasId` in a single pass over `bundles`.
 */
export function deriveSessionArtifactsCollapseMap(
  bundles: readonly WidgetBundleDto[],
  sessions: readonly Pick<AcpSessionCardRecord, 'sessionId'>[],
  canvasId: string,
): Map<string, SessionArtifactsCollapseState> {
  const cleanCanvasId = canvasId.trim() || 'default';
  const sessionIdSet = new Set<string>();
  for (const session of sessions) {
    const cleanSid = session.sessionId.trim();
    if (cleanSid) sessionIdSet.add(cleanSid);
  }

  const countsBySession = new Map<string, { total: number; visible: number }>();
  if (sessionIdSet.size > 0) {
    for (const bundle of bundles) {
      const artifact = bundle.package.manifest.artifact;
      if (!artifact || isArchivedArtifact(bundle) || !bundle.layout) continue;
      const sourceSid = artifact.sourceSessionId?.trim();
      if (!sourceSid || !sessionIdSet.has(sourceSid)) continue;
      const itemCanvasId = bundle.layout.canvasId?.trim() || cleanCanvasId;
      if (itemCanvasId !== cleanCanvasId) continue;
      const entry = countsBySession.get(sourceSid) ?? { total: 0, visible: 0 };
      entry.total += 1;
      if (bundle.layout.visible) {
        entry.visible += 1;
      }
      countsBySession.set(sourceSid, entry);
    }
  }

  const result = new Map<string, SessionArtifactsCollapseState>();
  for (const [sid, { total, visible }] of countsBySession.entries()) {
    const collapsed = total - visible;
    result.set(sid, {
      totalCount: total,
      visibleCount: visible,
      collapsedCount: collapsed,
      allCollapsed: total > 0 && visible === 0,
      partiallyVisible: visible > 0 && collapsed > 0,
      nextVisible: total === 0 ? null : visible > 0 ? false : true,
    });
  }
  return result;
}

/**
 * Build a batch `CanvasLayoutItem[]` visibility patch to collapse (`visible: false`) or expand
 * (`visible: true`) all non-archived linked artifacts of `sessionId` on `canvasId`.
 *
 * Strictly preserves each card's original `(x, y, w, h, zIndex, pinned)` and never touches
 * `archivedAt` or archived cards. When `targetVisible` is omitted, automatically toggles:
 * collapses if any linked artifact is visible (`visibleCount > 0`), otherwise expands all.
 */
export function buildSessionArtifactsVisibilityPatch(
  bundles: readonly WidgetBundleDto[],
  sessionId: string,
  canvasId: string,
  targetVisible?: boolean,
): SessionArtifactsVisibilityPatch {
  const cleanCanvasId = canvasId.trim() || 'default';
  const placed = getCanvasPlacedLinkedArtifacts(bundles, sessionId, cleanCanvasId);
  if (placed.length === 0) {
    return {
      targetVisible: targetVisible ?? true,
      items: [],
      affectedWidgetIds: [],
    };
  }

  const resolvedTargetVisible =
    typeof targetVisible === 'boolean'
      ? targetVisible
      : !placed.some((bundle) => bundle.layout.visible);

  const items: CanvasLayoutItem[] = [];
  const affectedWidgetIds: string[] = [];
  for (const bundle of placed) {
    if (Boolean(bundle.layout.visible) === resolvedTargetVisible) {
      continue;
    }
    const nextItem: CanvasLayoutItem = {
      ...bundle.layout,
      canvasId: bundle.layout.canvasId?.trim() || cleanCanvasId,
      visible: resolvedTargetVisible,
    };
    items.push(nextItem);
    affectedWidgetIds.push(bundle.package.manifest.id);
  }

  return {
    targetVisible: resolvedTargetVisible,
    items,
    affectedWidgetIds,
  };
}

export function formatArchivedRelativeTime(
  archivedAt: number | null | undefined,
  now = Date.now(),
  locale: ResolvedLocale = getCurrentLocale(),
): string {
  const drawerCopy = getDictionary(locale).artifactCard.archivedDrawer;
  if (typeof archivedAt !== 'number' || !Number.isFinite(archivedAt) || archivedAt <= 0) {
    return drawerCopy.archivedAtJustNow;
  }
  const diffMs = Math.max(0, now - archivedAt);
  const diffMins = Math.floor(diffMs / 60_000);
  if (diffMins < 1) return drawerCopy.archivedAtJustNow;
  if (diffMins < 60) return drawerCopy.archivedAtMinutesAgo(diffMins);
  const diffHours = Math.floor(diffMins / 60);
  if (diffHours < 24) return drawerCopy.archivedAtHoursAgo(diffHours);
  const diffDays = Math.floor(diffHours / 24);
  return drawerCopy.archivedAtDaysAgo(diffDays);
}

/**
 * Extract clean copyable text from a delivered artifact card across `markdown`, `html`, `pr`, and `rich`.
 */
export function extractArtifactCopyText(
  bundle: Pick<WidgetBundleDto, 'package'>,
  widgetState: Record<string, unknown>,
): string {
  const manifest = bundle.package.manifest;
  const artifact = manifest.artifact;
  const kind = artifact?.kind;

  if (kind === 'html' || manifest.renderer === 'html-sandbox') {
    return resolvePackageHtml(bundle.package);
  }

  if (kind === 'markdown') {
    const blocks = Array.isArray(widgetState.blocks) ? widgetState.blocks : [];
    const mdParts: string[] = [];
    for (const blk of blocks) {
      if (
        blk &&
        typeof blk === 'object' &&
        (blk as Record<string, unknown>).type === 'markdown' &&
        typeof (blk as Record<string, unknown>).content === 'string'
      ) {
        mdParts.push((blk as Record<string, unknown>).content as string);
      }
    }
    if (mdParts.length > 0) {
      return mdParts.join('\n\n');
    }
  }

  if (kind === 'graph') {
    const snapshot = extractGraphSnapshotFromState(widgetState, artifact?.artifactId ?? manifest.id);
    if (snapshot) {
      return formatGraphCopyMarkdown(snapshot, manifest.name);
    }
  }

  if (kind === 'pr') {
    const pr =
      widgetState.pr && typeof widgetState.pr === 'object' && !Array.isArray(widgetState.pr)
        ? (widgetState.pr as Record<string, unknown>)
        : null;
    const lines: string[] = [];
    const title =
      (pr && typeof pr.title === 'string' && pr.title.trim()) ||
      (typeof widgetState.title === 'string' && widgetState.title.trim()) ||
      manifest.name;
    const num =
      pr && (typeof pr.number === 'number' || typeof pr.number === 'string')
        ? `#${String(pr.number).replace(/^#/, '')} `
        : '';
    lines.push(`${num}${title}`);
    const safeUrl = isSafeArtifactUrl(
      (pr && typeof pr.url === 'string' ? pr.url : null) ?? artifact?.sourceUrl,
    );
    if (safeUrl) {
      lines.push(safeUrl);
    }
    if (typeof widgetState.subtitle === 'string' && widgetState.subtitle.trim()) {
      lines.push(widgetState.subtitle.trim());
    }
    if (pr && typeof pr.summary === 'string' && pr.summary.trim()) {
      lines.push('', pr.summary.trim());
    }
    return lines.join('\n');
  }

  // Rich SchemaCard fallback: prefer markdown blocks if present, else readable JSON snapshot
  const blocks = Array.isArray(widgetState.blocks) ? widgetState.blocks : [];
  const mdChunks = blocks
    .filter(
      (b): b is Record<string, unknown> =>
        Boolean(b) &&
        typeof b === 'object' &&
        (b as Record<string, unknown>).type === 'markdown' &&
        typeof (b as Record<string, unknown>).content === 'string',
    )
    .map((b) => String(b.content));
  if (mdChunks.length > 0 && mdChunks.length === blocks.length) {
    return mdChunks.join('\n\n');
  }

  try {
    return JSON.stringify(widgetState, null, 2);
  } catch {
    return manifest.name;
  }
}

export function getArtifactLiveStatus(
  artifact: WidgetArtifactMeta | null | undefined,
): ArtifactLiveStatus {
  if (!artifact) return 'static';
  if (artifact.liveStatus === 'active' || artifact.liveStatus === 'pending_approval') {
    return artifact.liveStatus;
  }
  return 'static';
}

export function hasArtifactLiveProposal(
  artifact: WidgetArtifactMeta | null | undefined,
): boolean {
  return Boolean(artifact?.liveProposal);
}

function parseNumericIntervalSec(spec: DataSourceSpec['intervalSec']): number | null {
  if (typeof spec === 'number' && Number.isFinite(spec) && spec > 0) {
    return Math.max(1, Math.round(spec));
  }
  if (typeof spec === 'string') {
    const parsed = Number(spec.trim());
    if (Number.isFinite(parsed) && parsed > 0) {
      return Math.max(1, Math.round(parsed));
    }
  }
  return null;
}

export function extractArtifactLiveIntervalSec(manifest: WidgetManifest): number | null {
  const activeSources = manifest.sources ?? [];
  const candidateSources =
    activeSources.length > 0
      ? activeSources
      : (manifest.artifact?.liveProposal?.sources ?? []).filter((s) => s.type !== 'push');
  let minSec: number | null = null;
  for (const src of candidateSources) {
    if (src.type === 'push') continue;
    const secs = parseNumericIntervalSec(src.intervalSec);
    if (secs !== null && (minSec === null || secs < minSec)) {
      minSec = secs;
    }
  }
  return minSec;
}

export function formatArtifactLiveStatusLabel(
  manifest: WidgetManifest,
  locale: ResolvedLocale = getCurrentLocale(),
): string {
  const live = getDictionary(locale).artifactCard.live;
  const intervalSec = extractArtifactLiveIntervalSec(manifest);
  if (intervalSec !== null) {
    return live.statusWithInterval(intervalSec);
  }
  if ((manifest.topics?.length ?? 0) > 0) {
    return live.statusPush;
  }
  return live.statusActive;
}

export interface ArtifactLiveApprovalSourceItem {
  id: string;
  kind: 'command' | 'http' | 'push';
  text: string;
  devMeta: string;
  httpMethod?: string;
  httpHost?: string;
  isNonGet?: boolean;
}

export interface ArtifactLiveApprovalResolverStepItem {
  id: string;
  kind: 'http' | 'command';
  method?: string;
  target: string;
  text: string;
  devMeta: string;
}

export interface ArtifactLiveApprovalResolverItem {
  id: string;
  title: string;
  hasSensitiveExtract: boolean;
  steps: ArtifactLiveApprovalResolverStepItem[];
}

export interface ArtifactLiveApprovalSharedResolverItem {
  id: string;
  name: string;
  allowedTargetHosts: string[];
  hasSensitiveVars: boolean;
  missing: boolean;
  text: string;
  devMeta: string;
}

export interface ArtifactLiveApprovalActionItem {
  id: string;
  label: string;
  requiresConfirm: boolean;
  devMeta: string;
}

export interface ArtifactLiveApprovalSummary {
  resolvers: ArtifactLiveApprovalResolverItem[];
  sharedResolvers: ArtifactLiveApprovalSharedResolverItem[];
  sources: ArtifactLiveApprovalSourceItem[];
  actions: ArtifactLiveApprovalActionItem[];
  permissions: {
    isZeroPermission: boolean;
    lines: string[];
    commands: string[];
    network: string[];
    resolvers: string[];
  };
}

function extractDisplayHost(rawUrl: string | undefined): string {
  const trimmed = (rawUrl ?? '').trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed.replace(/\{\{[^}]+\}\}/g, 'placeholder'));
    return parsed.host || trimmed;
  } catch {
    const match = trimmed.match(/^https?:\/\/([^/?#]+)/i);
    return match ? match[1] : trimmed;
  }
}

export function describeWidgetResolvers(
  resolvers: readonly ResolverSpec[] | undefined,
  locale: ResolvedLocale = getCurrentLocale(),
): ArtifactLiveApprovalResolverItem[] {
  if (!resolvers || resolvers.length === 0) return [];
  const live = getDictionary(locale).artifactCard.live;

  return resolvers.map((resolver, idx) => {
    const title = resolver.label?.trim() || live.approvalResolverDefaultTitle(idx + 1);
    const steps: ArtifactLiveApprovalResolverStepItem[] = (resolver.steps ?? []).map((step) => {
      const extracts = step.extract ?? [];
      const extractMeta =
        extracts.length > 0
          ? ` · extract=[${extracts
              .map((ex) => `${ex.name}:${ex.from}${ex.sensitive === false ? '' : '(sensitive)'}`)
              .join(', ')}]`
          : '';
      if (step.type === 'local_command') {
        const cmd = (step.command ?? '').trim();
        const cmdLine = [cmd, ...(step.args ?? [])].filter(Boolean).join(' ').trim();
        return {
          id: step.id,
          kind: 'command',
          target: cmd,
          text: live.approvalResolverCommandStep(cmd || step.id),
          devMeta: `resolver:${resolver.id}.${step.id} · local_command ${cmdLine}${extractMeta}`,
        };
      }
      const method = (step.method ?? 'GET').trim().toUpperCase() || 'GET';
      const host = extractDisplayHost(step.url);
      const ctSuffix = step.contentType ? ` · contentType=${step.contentType}` : '';
      return {
        id: step.id,
        kind: 'http',
        method,
        target: host,
        text: live.approvalResolverHttpStep(method, host || step.url || step.id),
        devMeta: `resolver:${resolver.id}.${step.id} · http ${method} ${step.url ?? ''}${ctSuffix}${extractMeta}`,
      };
    });

    const hasSensitiveExtract = (resolver.steps ?? []).some((step) =>
      (step.extract ?? []).some((ex) => ex.sensitive !== false),
    );

    return {
      id: resolver.id,
      title,
      hasSensitiveExtract,
      steps,
    };
  });
}

export function resolveArtifactProposalTopics(proposal: ArtifactLiveProposal): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const topic of proposal.topics ?? []) {
    const trimmed = topic.trim();
    if (trimmed && !seen.has(trimmed)) {
      seen.add(trimmed);
      out.push(trimmed);
    }
  }
  for (const src of proposal.sources ?? []) {
    const trimmed = src.topic?.trim();
    if (trimmed && !seen.has(trimmed)) {
      seen.add(trimmed);
      out.push(trimmed);
    }
  }
  return out;
}

export function resolveArtifactProposalNonPushSources(
  proposal: ArtifactLiveProposal,
): DataSourceSpec[] {
  return (proposal.sources ?? []).filter((src) => src.type !== 'push');
}

export function describeArtifactLiveProposal(
  proposal: ArtifactLiveProposal,
  locale: ResolvedLocale = getCurrentLocale(),
  workspaceSharedResolvers: readonly SharedResolverSummary[] = [],
): ArtifactLiveApprovalSummary {
  const live = getDictionary(locale).artifactCard.live;
  const resolvers = describeWidgetResolvers(proposal.resolvers, locale);
  const sharedById = new Map(workspaceSharedResolvers.map((item) => [item.spec.id, item]));
  const sharedResolverIds = Array.from(
    new Set((proposal.permissions?.resolvers ?? []).map((id) => id.trim()).filter(Boolean)),
  );
  const sharedResolvers: ArtifactLiveApprovalSharedResolverItem[] = sharedResolverIds.map((id) => {
    const found = sharedById.get(id);
    const name = found?.spec.name?.trim() || id;
    const allowedTargetHosts = found?.spec.allowedTargetHosts ?? [];
    const hostsText = allowedTargetHosts.length > 0 ? allowedTargetHosts.join(', ') : null;
    const hasSensitiveVars = found?.hasSensitiveVars ?? false;
    return {
      id,
      name,
      allowedTargetHosts,
      hasSensitiveVars,
      missing: !found,
      text: live.approvalSharedResolverLine(name, hostsText),
      devMeta: `permissions.resolvers: ${id}${
        hostsText ? ` · allowedTargetHosts=[${hostsText}]` : ''
      }${found ? '' : ' · missing'}`,
    };
  });
  const sources: ArtifactLiveApprovalSourceItem[] = [];
  const coveredTopics = new Set<string>();

  for (const src of proposal.sources ?? []) {
    if (src.topic) {
      coveredTopics.add(src.topic.trim());
    }
    if (src.type === 'local_command') {
      const interval = parseNumericIntervalSec(src.intervalSec) ?? 30;
      const cmdParts = [src.command ?? '', ...(src.args ?? [])].filter(Boolean);
      const cmdLine = cmdParts.join(' ').trim();
      sources.push({
        id: src.id,
        kind: 'command',
        text: live.approvalCommandSource(interval, cmdLine),
        devMeta: `local_command · topic=${src.topic} · interval=${interval}s`,
      });
    } else if (src.type === 'http_poll') {
      const interval = parseNumericIntervalSec(src.intervalSec) ?? 30;
      const method = (src.method ?? 'GET').trim().toUpperCase() || 'GET';
      const host = extractDisplayHost(src.url);
      const isNonGet = method !== 'GET';
      const ctSuffix = src.contentType ? ` · contentType=${src.contentType}` : '';
      const invIds = (src.invalidateOn ?? []).map((r) => r.resolverId).filter(Boolean);
      const invSuffix = invIds.length > 0 ? ` · invalidateOn=[${invIds.join(',')}]` : '';
      sources.push({
        id: src.id,
        kind: 'http',
        text: isNonGet
          ? live.approvalHttpMethodSource(interval, method, host || src.url || '')
          : live.approvalHttpSource(interval, src.url ?? ''),
        devMeta: `http_poll · ${method}${ctSuffix} · url=${src.url ?? ''} · topic=${src.topic} · interval=${interval}s${invSuffix}`,
        httpMethod: method,
        httpHost: host,
        isNonGet,
      });
    } else if (src.type === 'push') {
      sources.push({
        id: src.id,
        kind: 'push',
        text: live.approvalPushSource(src.topic),
        devMeta: `push · topic=${src.topic}`,
      });
    }
  }

  for (const topic of proposal.topics ?? []) {
    const trimmed = topic.trim();
    if (!trimmed || coveredTopics.has(trimmed)) continue;
    coveredTopics.add(trimmed);
    sources.push({
      id: `push:${trimmed}`,
      kind: 'push',
      text: live.approvalPushSource(trimmed),
      devMeta: `push · topic=${trimmed}`,
    });
  }

  const actions: ArtifactLiveApprovalActionItem[] = (proposal.actions ?? []).map(
    (action: ActionSpec) => {
      const kind = resolveActionKind(action);
      const devMeta =
        kind === 'bus_publish'
          ? `bus_publish · topic=${action.topic ?? ''}`
          : kind === 'ai_prompt'
            ? `ai_prompt · cwd=${action.cwd ?? 'default'}`
            : `http_webhook · ${(action.method ?? 'POST').toUpperCase()} ${action.url ?? ''}`;
      return {
        id: action.id,
        label: action.label,
        requiresConfirm: actionRequiresConfirm(action),
        devMeta,
      };
    },
  );

  const commands = (proposal.permissions?.commands ?? []).filter((c) => c.trim().length > 0);
  const network = (proposal.permissions?.network ?? []).filter((h) => h.trim().length > 0);
  const isZeroPermission =
    commands.length === 0 && network.length === 0 && sharedResolvers.length === 0;
  const lines: string[] = [];
  if (isZeroPermission) {
    lines.push(live.approvalPermZero);
  } else {
    if (sharedResolvers.length > 0) {
      lines.push(
        live.approvalPermSharedResolvers(sharedResolvers.map((item) => item.name).join(', ')),
      );
    }
    if (commands.length > 0) {
      lines.push(live.approvalPermCommands(commands.join(', ')));
    }
    if (network.length > 0) {
      lines.push(live.approvalPermNetwork(network.join(', ')));
    }
  }

  return {
    resolvers,
    sharedResolvers,
    sources,
    actions,
    permissions: {
      isZeroPermission,
      lines,
      commands,
      network,
      resolvers: sharedResolverIds,
    },
  };
}

function buildPreviewLiveLogicJs(artifact: WidgetArtifactMeta, proposal: ArtifactLiveProposal): string {
  const custom = proposal.logicJs?.trim();
  if (custom) {
    return custom;
  }
  return `export function onEvent(event, state) {
  const safeState = state && typeof state === 'object' ? { ...state } : {};
  const payload = event && event.payload !== undefined ? event.payload : null;
  const ts = event && typeof event.ts === 'number' ? event.ts : Date.now();
  safeState.lastUpdatedAt = ts;
  safeState.livePulseTs = ts;
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { ...safeState, liveData: payload };
  }
  if (typeof payload.title === 'string' && payload.title.trim()) safeState.title = payload.title.trim();
  if (typeof payload.subtitle === 'string' && payload.subtitle.trim()) safeState.subtitle = payload.subtitle.trim();
  if (typeof payload.badge === 'string' && payload.badge.trim()) safeState.badge = payload.badge.trim();
  if (typeof payload.badgeTone === 'string' && payload.badgeTone.trim()) safeState.badgeTone = payload.badgeTone.trim();
  if (typeof payload.footer === 'string' && payload.footer.trim()) safeState.footer = payload.footer.trim();
  if (Array.isArray(payload.blocks) && payload.blocks.length > 0) safeState.blocks = payload.blocks;
  if (${JSON.stringify(artifact.kind)} === 'pr' && payload.pr && typeof payload.pr === 'object') {
    safeState.pr = { ...(safeState.pr && typeof safeState.pr === 'object' ? safeState.pr : {}), ...payload.pr };
  }
  return { ...safeState, liveData: payload };
}
export function toContext(state) { return state; }`;
}

export function applyPreviewArtifactLiveActivation(pkg: WidgetPackage): WidgetPackage {
  const artifact = pkg.manifest.artifact;
  const proposal = artifact?.liveProposal;
  if (!artifact || !proposal) {
    throw new Error('Artifact does not declare a live proposal');
  }
  const nextArtifact: WidgetArtifactMeta = {
    ...artifact,
    liveStatus: 'active',
  };
  return {
    ...pkg,
    manifest: {
      ...pkg.manifest,
      permissions: {
        network: [...(proposal.permissions?.network ?? [])],
        commands: [...(proposal.permissions?.commands ?? [])],
        resolvers: [...(proposal.permissions?.resolvers ?? [])],
      },
      sources: resolveArtifactProposalNonPushSources(proposal),
      resolvers: [...(proposal.resolvers ?? [])],
      topics: resolveArtifactProposalTopics(proposal),
      actions: [...(proposal.actions ?? [])],
      artifact: nextArtifact,
    },
    logicJs: buildPreviewLiveLogicJs(nextArtifact, proposal),
  };
}

export function applyPreviewArtifactLivePause(pkg: WidgetPackage): WidgetPackage {
  const artifact = pkg.manifest.artifact;
  if (!artifact) {
    throw new Error('Widget is not a deliverable artifact');
  }
  return {
    ...pkg,
    manifest: {
      ...pkg.manifest,
      permissions: { network: [], commands: [], resolvers: [] },
      sources: [],
      resolvers: [],
      topics: [],
      actions: [],
      artifact: {
        ...artifact,
        liveStatus: 'static',
      },
    },
    logicJs: 'export function onEvent(_event, state) { return state; }\nexport function toContext(state) { return state; }',
  };
}

export function applyPreviewArtifactArchive(
  pkg: WidgetPackage,
  canvasId: string,
  now = Date.now(),
): WidgetPackage {
  const artifact = pkg.manifest.artifact;
  if (!artifact) {
    throw new Error('Widget is not a deliverable artifact');
  }
  const paused =
    artifact.liveStatus === 'active'
      ? applyPreviewArtifactLivePause(pkg)
      : pkg;
  const pausedArtifact = paused.manifest.artifact ?? artifact;
  return {
    ...paused,
    manifest: {
      ...paused.manifest,
      artifact: {
        ...pausedArtifact,
        archivedAt: now,
        archivedFromCanvasId:
          pausedArtifact.archivedFromCanvasId?.trim() || canvasId.trim() || 'default',
      },
    },
  };
}

export function applyPreviewArtifactRestore(pkg: WidgetPackage): WidgetPackage {
  const artifact = pkg.manifest.artifact;
  if (!artifact) {
    throw new Error('Widget is not a deliverable artifact');
  }
  return {
    ...pkg,
    manifest: {
      ...pkg.manifest,
      artifact: {
        ...artifact,
        archivedAt: null,
      },
    },
  };
}

export function applyPreviewArtifactPromote(pkg: WidgetPackage): WidgetPackage {
  const artifact = pkg.manifest.artifact;
  if (!artifact) {
    throw new Error('Widget is not a deliverable artifact');
  }
  const wasActive = artifact.liveStatus === 'active';
  return {
    ...pkg,
    manifest: {
      ...pkg.manifest,
      permissions: wasActive
        ? pkg.manifest.permissions
        : { network: [], commands: [], resolvers: [] },
      sources: wasActive ? pkg.manifest.sources : [],
      resolvers: wasActive ? (pkg.manifest.resolvers ?? []) : [],
      topics: wasActive ? pkg.manifest.topics : [],
      actions: wasActive ? pkg.manifest.actions : [],
      artifact: null,
    },
  };
}

export function buildPreviewArtifactLiveEvent(
  bundle: WidgetBundleDto,
  currentState: Record<string, unknown>,
  seq: number,
  now = Date.now(),
): BusEvent {
  const manifest = bundle.package.manifest;
  const topic = (manifest.topics ?? [])[0] ?? 'artifact.live';
  const kind = manifest.artifact?.kind ?? 'rich';
  const timeLabel = new Date(now).toISOString().slice(11, 19);

  if (kind === 'pr') {
    const existingBlocks = Array.isArray(currentState.blocks) ? currentState.blocks : [];
    const nextBlocks = existingBlocks.map((blk) => {
      if (
        blk &&
        typeof blk === 'object' &&
        (blk as Record<string, unknown>).type === 'row' &&
        Array.isArray((blk as Record<string, unknown>).children)
      ) {
        return {
          ...(blk as Record<string, unknown>),
          children: ((blk as Record<string, unknown>).children as Array<Record<string, unknown>>).map(
            (child) =>
              child.label === 'CI'
                ? { ...child, value: `passed #${seq}`, tone: 'success' }
                : child,
          ),
        };
      }
      return blk;
    });
    return {
      topic,
      ts: now,
      source: `preview:live:${manifest.id}`,
      payload: {
        badge: 'APPROVED',
        badgeTone: 'success',
        footer: `Synced · #${seq} (${timeLabel})`,
        blocks: nextBlocks.length > 0 ? nextBlocks : undefined,
        pr: { status: 'approved', ci: `passed #${seq}`, reviewDecision: 'APPROVED' },
      },
    };
  }

  return {
    topic,
    ts: now,
    source: `preview:live:${manifest.id}`,
    payload: {
      badge: `LIVE #${seq}`,
      badgeTone: 'success',
      footer: `Synced · #${seq} (${timeLabel})`,
    },
  };
}
