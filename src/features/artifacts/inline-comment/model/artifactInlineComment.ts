import type { GraphEdge, GraphNode, WidgetArtifactKind } from '@contracts';
import type { SchemaCard } from '@features/widgets';
import { getCurrentLocale, getDictionary, type ResolvedLocale } from '@shared/i18n';
import type { ParentCardResolution } from '../../model/sessionPort';

type SchemaBlockCommentTarget = Parameters<
  NonNullable<React.ComponentProps<typeof SchemaCard>['onRequestBlockComment']>
>[0];

export type ArtifactInlineAnchorType = 'selection' | 'block' | 'node';
export type ArtifactInlineCommentSubmitMode = 'send' | 'attach';

export const MAX_INLINE_EXCERPT_CHARS = 600;
export const MAX_INLINE_CONTEXT_CHARS = 1200;
export const MAX_INLINE_COMMENT_CHARS = 1000;
export const MAX_INLINE_NEIGHBORS_PER_SIDE = 6;
export const INLINE_COMMENT_KEY_SEP = '#';

export interface ArtifactInlineNeighborSummary {
  nodeId: string;
  title: string;
  status: string;
  edgeKind: string;
  edgeLabel?: string;
}

export interface ArtifactInlineAnchor {
  type: ArtifactInlineAnchorType;
  anchorId: string;
  label: string;
  excerpt: string;
  context?: string;
  blockKind?: string;
  nodeStatus?: string;
  branchId?: string;
  stepSeq?: number;
  upstreamNeighbors?: ArtifactInlineNeighborSummary[];
  downstreamNeighbors?: ArtifactInlineNeighborSummary[];
}

export interface ArtifactInlineCommentRequest {
  widgetId: string;
  artifactId: string;
  artifactTitle: string;
  artifactKind: WidgetArtifactKind;
  version: number;
  sourceSessionId: string | null;
  allowAiRead: boolean;
  anchor: ArtifactInlineAnchor;
  comment: string;
}

export type ArtifactInlineCommentSubmitFailureReason =
  | 'ai_read_disabled'
  | 'empty_comment'
  | 'empty_anchor'
  | 'session_unavailable'
  | 'failed';

export type ArtifactInlineCommentSubmitResult =
  | {
      ok: true;
      mode: ArtifactInlineCommentSubmitMode;
      sessionId: string;
      createdNewSession: boolean;
    }
  | {
      ok: false;
      reason: ArtifactInlineCommentSubmitFailureReason;
      message?: string;
    };

export type ArtifactInlineCommentSubmitHandler = (
  request: ArtifactInlineCommentRequest,
  mode: ArtifactInlineCommentSubmitMode,
) => Promise<ArtifactInlineCommentSubmitResult> | ArtifactInlineCommentSubmitResult;

export type InlineCommentSourceState = 'active' | 'archived' | 'missing';

/**
 * Redact common credential/token patterns inside user-selected plain text excerpts
 * before packaging them into an inline comment prompt or context chip.
 */
export function redactSensitiveInlineText(input: string): string {
  if (!input) return '';
  return input
    .replace(/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, '$1[REDACTED]')
    .replace(/\bsk-[A-Za-z0-9_-]{12,}/g, '[REDACTED]')
    .replace(/\bgh[pousr]_[A-Za-z0-9_]{12,}/g, '[REDACTED]')
    .replace(/\bgithub_pat_[A-Za-z0-9_]{16,}/g, '[REDACTED]')
    .replace(/\bAKIA[0-9A-Z]{16}\b/g, '[REDACTED]')
    .replace(/\bxox[baprs]-[A-Za-z0-9-]{10,}/g, '[REDACTED]')
    .replace(
      /\b(api[_-]?key|access[_-]?token|auth[_-]?token|secret|password|passwd|client[_-]?secret)\s*([:=])\s*["']?[^\s"'&,;}{)]{4,}["']?/gi,
      '$1$2[REDACTED]',
    );
}

export function truncateInlineText(
  input: string,
  maxChars: number,
): { text: string; truncated: boolean } {
  const safeMax = Math.max(16, Math.floor(maxChars));
  if (input.length <= safeMax) {
    return { text: input, truncated: false };
  }
  const suffix = '…[truncated]';
  const keep = Math.max(0, safeMax - suffix.length);
  return { text: `${input.slice(0, keep)}${suffix}`, truncated: true };
}

function sanitizeAndBound(raw: string | null | undefined, maxChars: number): string {
  if (typeof raw !== 'string') return '';
  const collapsed = raw.replace(/\r\n/g, '\n').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
  if (!collapsed) return '';
  return truncateInlineText(redactSensitiveInlineText(collapsed), maxChars).text;
}

/** Deterministic FNV-1a 32-bit hash for stable anchor IDs without crypto deps. */
export function computeAnchorHash(raw: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < raw.length; i += 1) {
    hash ^= raw.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
}

export function buildInlineCommentChipKey(widgetId: string, anchor: Pick<ArtifactInlineAnchor, 'type' | 'anchorId'>): string {
  return `artifact:${widgetId.trim()}${INLINE_COMMENT_KEY_SEP}${anchor.type}:${anchor.anchorId.trim()}`;
}

export function buildInlineExcerptSnippet(excerpt: string, maxChars = 20): string {
  const clean = excerpt.replace(/\s+/g, ' ').trim();
  if (clean.length <= maxChars) return clean;
  return `${clean.slice(0, Math.max(4, maxChars - 1))}…`;
}

export function buildSelectionInlineAnchor(params: {
  selectedText: string;
  surroundingText?: string;
  locale?: ResolvedLocale;
}): ArtifactInlineAnchor | null {
  const cleanSelection = sanitizeAndBound(params.selectedText, MAX_INLINE_EXCERPT_CHARS);
  if (!cleanSelection) return null;
  const ic = getDictionary(params.locale ?? getCurrentLocale()).artifactCard.inlineComment;
  const snippet = buildInlineExcerptSnippet(cleanSelection, 16);
  const context = params.surroundingText
    ? sanitizeAndBound(params.surroundingText, MAX_INLINE_CONTEXT_CHARS)
    : '';
  return {
    type: 'selection',
    anchorId: `sel-${computeAnchorHash(cleanSelection)}`,
    label: `${ic.anchorLabels.selection}「${snippet}」`,
    excerpt: cleanSelection,
    ...(context && context !== cleanSelection ? { context } : {}),
  };
}

export function buildBlockInlineAnchor(params: {
  target: SchemaBlockCommentTarget;
  locale?: ResolvedLocale;
}): ArtifactInlineAnchor | null {
  const { target } = params;
  const ic = getDictionary(params.locale ?? getCurrentLocale()).artifactCard.inlineComment;
  const excerpt = sanitizeAndBound(target.excerpt, MAX_INLINE_EXCERPT_CHARS);
  if (!excerpt) return null;
  const context = target.context
    ? sanitizeAndBound(target.context, MAX_INLINE_CONTEXT_CHARS)
    : '';

  let label: string;
  if (target.kind === 'table_row' && typeof target.rowIndex === 'number') {
    const rowLabel = ic.rowLabel(target.rowIndex + 1);
    label = target.label ? `${target.label} · ${rowLabel}` : rowLabel;
  } else if (target.kind === 'checklist_item' && typeof target.itemIndex === 'number') {
    const itemLabel = ic.checklistItemLabel(target.itemIndex + 1);
    label = target.label ? `${target.label} · ${itemLabel}` : itemLabel;
  } else if (target.kind === 'callout') {
    label = target.label ? `${ic.calloutLabel}「${buildInlineExcerptSnippet(target.label, 14)}」` : ic.calloutLabel;
  } else if (target.kind === 'kpi') {
    label = target.label ? `${ic.kpiLabel}「${buildInlineExcerptSnippet(target.label, 14)}」` : ic.kpiLabel;
  } else {
    const base = ic.genericBlockLabel(target.blockType);
    label = target.label ? `${base}「${buildInlineExcerptSnippet(target.label, 14)}」` : base;
  }

  return {
    type: 'block',
    anchorId: target.anchorId,
    label,
    excerpt,
    ...(context ? { context } : {}),
    blockKind: target.kind,
  };
}

export function buildGraphNodeInlineAnchor(params: {
  node: GraphNode;
  nodes: readonly GraphNode[];
  edges: readonly GraphEdge[];
  branchId?: string;
  stepSeq?: number;
  locale?: ResolvedLocale;
}): ArtifactInlineAnchor {
  const { node, nodes, edges, branchId, stepSeq } = params;
  const resolvedLocale = params.locale ?? getCurrentLocale();
  const dict = getDictionary(resolvedLocale);
  const ic = dict.artifactCard.inlineComment;
  const g = dict.artifactGraph;

  const nodeById = new Map(nodes.map((n) => [n.id, n]));
  const upstreamNeighbors: ArtifactInlineNeighborSummary[] = [];
  const downstreamNeighbors: ArtifactInlineNeighborSummary[] = [];

  for (const edge of edges) {
    if (edge.to === node.id && upstreamNeighbors.length < MAX_INLINE_NEIGHBORS_PER_SIDE) {
      const upNode = nodeById.get(edge.from);
      if (upNode) {
        upstreamNeighbors.push({
          nodeId: upNode.id,
          title: upNode.title,
          status: upNode.status,
          edgeKind: edge.kind,
          ...(edge.label ? { edgeLabel: edge.label } : {}),
        });
      }
    } else if (edge.from === node.id && downstreamNeighbors.length < MAX_INLINE_NEIGHBORS_PER_SIDE) {
      const downNode = nodeById.get(edge.to);
      if (downNode) {
        downstreamNeighbors.push({
          nodeId: downNode.id,
          title: downNode.title,
          status: downNode.status,
          edgeKind: edge.kind,
          ...(edge.label ? { edgeLabel: edge.label } : {}),
        });
      }
    }
  }

  const excerptParts: string[] = [
    `${node.title} [${g.statusLabels[node.status] ?? node.status}]`,
  ];
  if (node.summary?.trim()) {
    excerptParts.push(node.summary.trim());
  }
  if (node.evidence?.trim()) {
    excerptParts.push(`Evidence: ${node.evidence.trim()}`);
  }
  if (node.fileRef?.trim()) {
    excerptParts.push(`File: ${node.fileRef.trim()}`);
  }

  const contextLines: string[] = [];
  if (branchId) {
    contextLines.push(`branch: ${branchId}${typeof stepSeq === 'number' ? ` · step: ${stepSeq}` : ''}`);
  }
  if (upstreamNeighbors.length > 0) {
    contextLines.push(
      `${g.neighborUpstreamLabel}: ${upstreamNeighbors
        .map((n) => `[${n.title}](${n.status}) --${n.edgeLabel || n.edgeKind}--> [${node.title}]`)
        .join('; ')}`,
    );
  }
  if (downstreamNeighbors.length > 0) {
    contextLines.push(
      `${g.neighborDownstreamLabel}: ${downstreamNeighbors
        .map((n) => `[${node.title}] --${n.edgeLabel || n.edgeKind}--> [${n.title}](${n.status})`)
        .join('; ')}`,
    );
  }

  return {
    type: 'node',
    anchorId: node.id,
    label: `${ic.anchorLabels.node}「${buildInlineExcerptSnippet(node.title, 16)}」`,
    excerpt: sanitizeAndBound(excerptParts.join('\n'), MAX_INLINE_EXCERPT_CHARS),
    ...(contextLines.length > 0
      ? { context: sanitizeAndBound(contextLines.join('\n'), MAX_INLINE_CONTEXT_CHARS) }
      : {}),
    nodeStatus: node.status,
    ...(branchId ? { branchId } : {}),
    ...(typeof stepSeq === 'number' ? { stepSeq } : {}),
    upstreamNeighbors,
    downstreamNeighbors,
  };
}

export function validateInlineCommentSubmission(
  request: Pick<ArtifactInlineCommentRequest, 'allowAiRead' | 'anchor' | 'comment'>,
): { ok: true; comment: string } | { ok: false; reason: 'ai_read_disabled' | 'empty_anchor' | 'empty_comment' } {
  if (!request.allowAiRead) {
    return { ok: false, reason: 'ai_read_disabled' };
  }
  if (!request.anchor || !request.anchor.anchorId.trim() || !request.anchor.excerpt.trim()) {
    return { ok: false, reason: 'empty_anchor' };
  }
  const safeComment = sanitizeAndBound(request.comment, MAX_INLINE_COMMENT_CHARS);
  if (!safeComment) {
    return { ok: false, reason: 'empty_comment' };
  }
  return { ok: true, comment: safeComment };
}

export function resolveInlineCommentSourceState(
  sourceInfo: ParentCardResolution | null | undefined,
): InlineCommentSourceState {
  if (!sourceInfo) return 'missing';
  if (sourceInfo.status === 'same-canvas' || sourceInfo.status === 'cross-canvas') {
    return 'active';
  }
  if (sourceInfo.status === 'archived') {
    return 'archived';
  }
  return 'missing';
}

export function buildInlineCommentDisplayPrefix(params: {
  title: string;
  version?: number;
  anchor: Pick<ArtifactInlineAnchor, 'label'>;
}): string {
  const versionPart = typeof params.version === 'number' && params.version > 0 ? ` v${params.version}` : '';
  return `[@${params.title.trim()}${versionPart} · ${params.anchor.label}]`;
}

export function formatInlineCommentDisplayText(params: {
  title: string;
  version?: number;
  anchor: Pick<ArtifactInlineAnchor, 'label'>;
  comment: string;
}): string {
  const prefix = buildInlineCommentDisplayPrefix(params);
  const cleanComment = params.comment.trim();
  return cleanComment ? `${prefix} ${cleanComment}` : prefix;
}

export function buildInlineCommentWireBlock(params: {
  widgetId: string;
  artifactId: string;
  artifactKind: WidgetArtifactKind;
  title: string;
  version: number;
  anchor: ArtifactInlineAnchor;
  comment?: string;
}): string {
  const { widgetId, artifactId, artifactKind, title, version, anchor, comment } = params;
  const redactedExcerpt = sanitizeAndBound(anchor.excerpt, MAX_INLINE_EXCERPT_CHARS);
  const redactedContext = anchor.context
    ? sanitizeAndBound(anchor.context, MAX_INLINE_CONTEXT_CHARS)
    : '';
  const updateGuidance =
    artifactKind === 'graph'
      ? `Update the existing Living Graph IN PLACE via MCP \`canvas_graph_patch\` using \`artifactId: "${artifactId}"\` (do NOT create a duplicate card). Focus strictly on node "${anchor.anchorId}" and preserve unrelated nodes.`
      : artifactKind === 'rich'
        ? `Update the existing artifact IN PLACE using \`artifactId: "${artifactId}"\` via MCP \`canvas_deliver\` (increments v${version} -> v${version + 1}) or \`canvas_rich_patch\` for targeted incremental edits (do NOT create a duplicate card). Preserve unrelated sections intact.`
        : `Update the existing artifact IN PLACE via MCP \`canvas_deliver\` using the exact same \`artifactId: "${artifactId}"\` so version increments from v${version} to v${version + 1} (do NOT create a duplicate card). Preserve unrelated sections intact.`;

  const lines = [
    '[Pulse Hub Inline Artifact Comment]',
    `artifactId: ${artifactId} | widgetId: ${widgetId} | kind: ${artifactKind} | version: v${version} | title: ${title}`,
    `anchorType: ${anchor.type} | anchorId: ${anchor.anchorId} | anchorLabel: ${anchor.label}`,
  ];
  if (anchor.branchId) {
    lines.push(
      `graphBranch: ${anchor.branchId}${typeof anchor.stepSeq === 'number' ? ` | stepSeq: ${anchor.stepSeq}` : ''}`,
    );
  }
  lines.push(`excerpt:\n${redactedExcerpt}`);
  if (redactedContext) {
    lines.push(`context:\n${redactedContext}`);
  }
  if (comment?.trim()) {
    lines.push(`comment: ${sanitizeAndBound(comment, MAX_INLINE_COMMENT_CHARS)}`);
  }
  lines.push(`revisionGuidance: ${updateGuidance}`);
  return lines.join('\n');
}
