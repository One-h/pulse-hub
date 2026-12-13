import { searchWorkspaceContent as searchWorkspaceContentApi } from '@platform/api/search';
import { isTauriRuntime } from '@platform/runtime';
import type {
  AcpSessionCardRecord,
  AcpTimelineItem,
  CanvasInfo,
  CanvasLayoutItem,
  GraphProjection,
  WidgetArtifactKind,
  WorkspaceSearchHit,
  WorkspaceSearchMatchRange,
} from '@contracts';
import type { WidgetBundleDto } from '../../../canvas-runtime/canvasSync'; // TODO(#378)
import { getCurrentLocale, getDictionary, resolveCanvasDisplayName, type ResolvedLocale } from '@shared/i18n';
import { isAcpObserverSessionId, type AcpSessionRuntimeState } from '../../../canvas-runtime/acpSessionTimeline'; // TODO(#378)
import { getArtifactKindBadgeLabel, isArchivedArtifact } from '../../../canvas-runtime/artifactDeliverables'; // TODO(#378)
import { extractGraphSnapshotFromState } from '../../../canvas-runtime/artifactGraph'; // TODO(#378)
import type {
  CommandPaletteItem,
  CommandPaletteSearchResult,
  CommandPaletteSection,
} from './commandPalette';
import { resolveArtifactDisplayTitle } from '../../../canvas-runtime/offscreenArtifactLocate'; // TODO(#378)

export const WORKSPACE_CONTENT_SEARCH_DEBOUNCE_MS = 180;
export const WORKSPACE_CONTENT_SEARCH_MIN_QUERY_CHARS = 2;
export const WORKSPACE_CONTENT_SEARCH_DEFAULT_LIMIT = 20;
export const WORKSPACE_CONTENT_SEARCH_MAX_LIMIT = 50;

const MAX_HITS_PER_SESSION = 2;
const SNIPPET_BEFORE_CHARS = 35;
const SNIPPET_AFTER_CHARS = 45;
const SNIPPET_MAX_CHARS = 128;

export interface WorkspaceContentSearchControllerOptions<T = WorkspaceSearchHit> {
  debounceMs?: number;
  minQueryChars?: number;
  searcher: (query: string) => Promise<T[]>;
  onResult: (hits: T[], query: string) => void;
  onPendingChange?: (pending: boolean) => void;
}

export interface WorkspaceContentSearchController {
  schedule: (rawQuery: string) => void;
  reset: () => void;
  dispose: () => void;
}

/**
 * Debounced async search controller with monotonically increasing sequence guard
 * so out-of-order responses from earlier queries never overwrite newer input.
 */
export function createWorkspaceContentSearchController<T = WorkspaceSearchHit>({
  debounceMs = WORKSPACE_CONTENT_SEARCH_DEBOUNCE_MS,
  minQueryChars = WORKSPACE_CONTENT_SEARCH_MIN_QUERY_CHARS,
  searcher,
  onResult,
  onPendingChange,
}: WorkspaceContentSearchControllerOptions<T>): WorkspaceContentSearchController {
  let seq = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;

  const clearTimer = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  const reset = () => {
    clearTimer();
    seq += 1;
    onPendingChange?.(false);
    onResult([], '');
  };

  const schedule = (rawQuery: string) => {
    clearTimer();
    seq += 1;
    const trimmed = rawQuery.trim();
    if (Array.from(trimmed).length < minQueryChars) {
      onPendingChange?.(false);
      onResult([], trimmed);
      return;
    }

    const activeSeq = seq;
    onPendingChange?.(true);
    timer = setTimeout(() => {
      timer = null;
      Promise.resolve(searcher(trimmed)).then(
        (hits) => {
          if (disposed || activeSeq !== seq) return;
          onPendingChange?.(false);
          onResult(Array.isArray(hits) ? hits : [], trimmed);
        },
        () => {
          if (disposed || activeSeq !== seq) return;
          onPendingChange?.(false);
          onResult([], trimmed);
        },
      );
    }, debounceMs);
  };

  const dispose = () => {
    disposed = true;
    clearTimer();
    seq += 1;
  };

  return { schedule, reset, dispose };
}

export interface PreviewWorkspaceSearchInput {
  query: string;
  canvasId?: string | null;
  limit?: number;
  canvases: readonly CanvasInfo[];
  bundles: readonly WidgetBundleDto[];
  layoutsByCanvas?: Readonly<Record<string, readonly CanvasLayoutItem[]>>;
  sessions: readonly AcpSessionCardRecord[];
  drawerSession?: AcpSessionCardRecord | null;
  runtimeBySession?: Readonly<Record<string, AcpSessionRuntimeState>>;
  locale?: ResolvedLocale;
}

function redactPreviewSensitiveText(input: string): string {
  return input
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{4,}/gi, '$1 [REDACTED]')
    .replace(/\b(?:sk-[A-Za-z0-9_-]{8,}|gh[pousr]_[A-Za-z0-9_]{8,}|github_pat_[A-Za-z0-9_]{12,}|AIza[0-9A-Za-z_-]{16,})\b/g, '[REDACTED]');
}

function collapseWhitespace(input: string): string {
  return input.replace(/\s+/g, ' ').trim();
}

function pushText(out: string[], val: unknown): void {
  if (typeof val === 'string') {
    const clean = val.trim();
    if (clean) out.push(clean);
  } else if (typeof val === 'number' && Number.isFinite(val)) {
    out.push(String(val));
  }
}

function extractRichBlockText(block: unknown, out: string[], depth = 0): void {
  if (depth > 10 || !block || typeof block !== 'object' || Array.isArray(block)) return;
  const obj = block as Record<string, unknown>;
  switch (obj.type) {
    case 'markdown':
      pushText(out, obj.content);
      break;
    case 'callout':
      pushText(out, obj.title);
      pushText(out, obj.badge);
      pushText(out, obj.text);
      pushText(out, obj.detail);
      pushText(out, obj.content);
      pushText(out, obj.body);
      break;
    case 'kpi':
      pushText(out, obj.label);
      pushText(out, obj.value);
      pushText(out, obj.unit);
      pushText(out, obj.delta);
      pushText(out, obj.hint);
      break;
    case 'progress':
      pushText(out, obj.label);
      pushText(out, obj.valueLabel);
      pushText(out, obj.detail);
      break;
    case 'sparkline':
      pushText(out, obj.label);
      pushText(out, obj.valueLabel);
      break;
    case 'status_grid':
      pushText(out, obj.label);
      if (Array.isArray(obj.items)) {
        for (const item of obj.items) {
          if (item && typeof item === 'object') {
            const rec = item as Record<string, unknown>;
            pushText(out, rec.label);
            pushText(out, rec.status);
            pushText(out, rec.detail);
          }
        }
      }
      break;
    case 'table':
      pushText(out, obj.label);
      if (Array.isArray(obj.columns)) {
        for (const col of obj.columns) {
          if (typeof col === 'string') pushText(out, col);
          else if (col && typeof col === 'object') pushText(out, (col as Record<string, unknown>).label);
        }
      }
      if (Array.isArray(obj.rows)) {
        for (const row of obj.rows) {
          const cells = Array.isArray(row)
            ? row
            : row && typeof row === 'object'
              ? Object.values(row as Record<string, unknown>)
              : [];
          for (const cell of cells) {
            if (cell && typeof cell === 'object') {
              const c = cell as Record<string, unknown>;
              pushText(out, c.text);
              pushText(out, c.label);
            } else if (typeof cell !== 'boolean') {
              pushText(out, cell);
            }
          }
        }
      }
      break;
    case 'checklist':
      pushText(out, obj.label);
      if (Array.isArray(obj.items)) {
        for (const item of obj.items) {
          if (typeof item === 'string') pushText(out, item);
          else if (item && typeof item === 'object') {
            const rec = item as Record<string, unknown>;
            pushText(out, rec.label);
            pushText(out, rec.text);
            pushText(out, rec.title);
            pushText(out, rec.meta);
          }
        }
      }
      break;
    case 'timeline':
      pushText(out, obj.label);
      if (Array.isArray(obj.items)) {
        for (const item of obj.items) {
          if (item && typeof item === 'object') {
            const rec = item as Record<string, unknown>;
            pushText(out, rec.title);
            pushText(out, rec.time);
            pushText(out, rec.detail);
            pushText(out, rec.badge);
          }
        }
      }
      break;
    case 'log':
      pushText(out, obj.label);
      if (Array.isArray(obj.entries)) {
        for (const entry of obj.entries) {
          if (typeof entry === 'string') pushText(out, entry);
          else if (entry && typeof entry === 'object') {
            const rec = entry as Record<string, unknown>;
            pushText(out, rec.time);
            pushText(out, rec.level);
            pushText(out, rec.message);
          }
        }
      }
      break;
    case 'bar_chart':
      pushText(out, obj.label);
      pushText(out, obj.unit);
      if (Array.isArray(obj.items)) {
        for (const item of obj.items) {
          if (item && typeof item === 'object') {
            const rec = item as Record<string, unknown>;
            pushText(out, rec.label);
            pushText(out, rec.valueLabel);
            pushText(out, rec.compareLabel);
            pushText(out, rec.hint);
          }
        }
      }
      break;
    case 'flow':
      pushText(out, obj.label);
      if (Array.isArray(obj.nodes)) {
        for (const node of obj.nodes) {
          if (node && typeof node === 'object') {
            const rec = node as Record<string, unknown>;
            pushText(out, rec.label);
            pushText(out, rec.sublabel);
          }
        }
      }
      if (Array.isArray(obj.edges)) {
        for (const edge of obj.edges) {
          if (edge && typeof edge === 'object') {
            pushText(out, (edge as Record<string, unknown>).label);
          }
        }
      }
      break;
    case 'sketch':
      pushText(out, obj.title);
      pushText(out, obj.subtitle);
      if (Array.isArray(obj.shapes)) {
        for (const shape of obj.shapes) {
          if (shape && typeof shape === 'object') {
            const rec = shape as Record<string, unknown>;
            pushText(out, rec.label);
            pushText(out, rec.text);
            pushText(out, rec.content);
          }
        }
      }
      break;
    case 'image':
      pushText(out, obj.alt);
      pushText(out, obj.caption);
      break;
    case 'media_compare':
      pushText(out, obj.label);
      if (obj.before && typeof obj.before === 'object') {
        pushText(out, (obj.before as Record<string, unknown>).label);
      }
      if (obj.after && typeof obj.after === 'object') {
        pushText(out, (obj.after as Record<string, unknown>).label);
      }
      if (Array.isArray(obj.items)) {
        for (const item of obj.items) {
          if (item && typeof item === 'object') {
            const rec = item as Record<string, unknown>;
            pushText(out, rec.caption);
            pushText(out, rec.tag);
          }
        }
      }
      break;
    case 'row':
    case 'grid':
      if (Array.isArray(obj.children)) {
        for (const child of obj.children) extractRichBlockText(child, out, depth + 1);
      }
      if (Array.isArray(obj.blocks)) {
        for (const child of obj.blocks) extractRichBlockText(child, out, depth + 1);
      }
      break;
    case 'tabs':
      if (Array.isArray(obj.tabs)) {
        for (const tab of obj.tabs) {
          if (tab && typeof tab === 'object') {
            const rec = tab as Record<string, unknown>;
            pushText(out, rec.label);
            pushText(out, rec.badge);
            if (Array.isArray(rec.blocks)) {
              for (const child of rec.blocks) extractRichBlockText(child, out, depth + 1);
            }
          }
        }
      }
      break;
    default:
      pushText(out, obj.title);
      pushText(out, obj.label);
      pushText(out, obj.text);
      pushText(out, obj.content);
      break;
  }
}

function stripHtmlPreview(rawHtml: string): string {
  const capped = rawHtml.slice(0, 256 * 1024);
  return collapseWhitespace(
    capped
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<(script|style|noscript)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/&nbsp;/g, ' ')
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;|&apos;/g, "'"),
  );
}

function extractGraphProjectionText(proj: GraphProjection, out: string[]): void {
  for (const g of proj.groups ?? []) pushText(out, g.title);
  for (const node of proj.nodes ?? []) {
    pushText(out, node.title);
    pushText(out, node.summary);
    pushText(out, node.evidence);
    pushText(out, node.fileRef);
    for (const tag of node.tags ?? []) pushText(out, tag);
    for (const block of node.blocks ?? []) extractRichBlockText(block, out);
  }
  for (const edge of proj.edges ?? []) pushText(out, edge.label);
  for (const ms of proj.milestones ?? []) {
    pushText(out, ms.title);
    pushText(out, ms.summary);
  }
}

function extractPreviewArtifactText(bundle: WidgetBundleDto): string {
  const kind: WidgetArtifactKind = bundle.package.manifest.artifact?.kind ?? 'markdown';
  const state = (bundle.state?.state ?? null) as Record<string, unknown> | null;
  const out: string[] = [];

  if (state) {
    pushText(out, state.subtitle);
    pushText(out, state.summary);
    pushText(out, state.footer);
    pushText(out, state.branch);
    pushText(out, state.base);
    pushText(out, state.ci);
    if (Array.isArray(state.metrics)) {
      for (const m of state.metrics) {
        if (m && typeof m === 'object') {
          pushText(out, (m as Record<string, unknown>).label);
          pushText(out, (m as Record<string, unknown>).value);
        }
      }
    }
    if (Array.isArray(state.items)) {
      for (const item of state.items) {
        if (typeof item === 'string') pushText(out, item);
        else if (item && typeof item === 'object') {
          const rec = item as Record<string, unknown>;
          pushText(out, rec.title);
          pushText(out, rec.label);
          pushText(out, rec.detail);
        }
      }
    }
  }

  if (kind === 'markdown') {
    if (state) {
      pushText(out, state.content);
      if (Array.isArray(state.blocks)) {
        for (const block of state.blocks) extractRichBlockText(block, out);
      }
    }
  } else if (kind === 'rich' || kind === 'pr') {
    if (state && Array.isArray(state.blocks)) {
      for (const block of state.blocks) extractRichBlockText(block, out);
    }
  } else if (kind === 'graph') {
    const snapshot = extractGraphSnapshotFromState(
      state,
      bundle.package.manifest.artifact?.artifactId || 'graph',
    );
    if (snapshot?.projection) {
      extractGraphProjectionText(snapshot.projection, out);
    }
  } else if (kind === 'html') {
    if (bundle.package.viewHtml) {
      pushText(out, stripHtmlPreview(bundle.package.viewHtml));
    }
  }

  return collapseWhitespace(out.join(' '));
}

function buildPreviewSnippetAndRanges(
  text: string,
  tokens: readonly string[],
): { score: number; snippet: string; matchRanges: WorkspaceSearchMatchRange[] } | null {
  if (!text || tokens.length === 0) return null;
  const lowerText = text.toLowerCase();
  const spans: Array<{ start: number; end: number }> = [];

  for (const token of tokens) {
    const needle = token.toLowerCase();
    if (!needle) continue;
    let found = false;
    let idx = 0;
    while (idx <= lowerText.length - needle.length) {
      const pos = lowerText.indexOf(needle, idx);
      if (pos === -1) break;
      spans.push({ start: pos, end: pos + needle.length });
      found = true;
      idx = pos + needle.length;
    }
    if (!found) return null;
  }

  if (spans.length === 0) return null;
  spans.sort((a, b) => a.start - b.start || a.end - b.end);
  const anchor = spans[0];

  const chars = Array.from(text);
  // Map UTF-16 code unit offset -> char index safely
  const codeUnitToCharIdx = new Map<number, number>();
  let cu = 0;
  for (let ci = 0; ci < chars.length; ci += 1) {
    codeUnitToCharIdx.set(cu, ci);
    cu += chars[ci].length;
  }
  codeUnitToCharIdx.set(cu, chars.length);

  const anchorStartChar = codeUnitToCharIdx.get(anchor.start) ?? 0;
  const anchorEndChar = codeUnitToCharIdx.get(anchor.end) ?? anchorStartChar;

  const winStartChar = Math.max(0, anchorStartChar - SNIPPET_BEFORE_CHARS);
  const winEndChar = Math.min(
    chars.length,
    Math.min(winStartChar + SNIPPET_MAX_CHARS, anchorEndChar + SNIPPET_AFTER_CHARS),
  );

  const prefix = winStartChar > 0 ? '…' : '';
  const suffix = winEndChar < chars.length ? '…' : '';
  const snippet = `${prefix}${chars.slice(winStartChar, winEndChar).join('')}${suffix}`;

  const lowerSnippet = snippet.toLowerCase();
  const rawRanges: WorkspaceSearchMatchRange[] = [];
  for (const token of tokens) {
    const needle = token.toLowerCase();
    let idx = 0;
    while (idx <= lowerSnippet.length - needle.length) {
      const pos = lowerSnippet.indexOf(needle, idx);
      if (pos === -1) break;
      rawRanges.push({ start: pos, end: pos + needle.length });
      idx = pos + needle.length;
    }
  }
  rawRanges.sort((a, b) => a.start - b.start || a.end - b.end);
  const merged: WorkspaceSearchMatchRange[] = [];
  for (const r of rawRanges) {
    const prev = merged[merged.length - 1];
    if (prev && r.start <= prev.end) {
      prev.end = Math.max(prev.end, r.end);
    } else {
      merged.push({ ...r });
    }
  }
  if (merged.length === 0) return null;

  let score = 100;
  if (tokens.length > 1) score += tokens.length * 15;
  if (merged.length >= tokens.length) score += 30;
  if (anchor.start < 40) score += 10;

  return { score, snippet, matchRanges: merged };
}

function resolvePreviewBundleCanvasId(
  bundle: WidgetBundleDto,
  layoutsByCanvas: Readonly<Record<string, readonly CanvasLayoutItem[]>> | undefined,
  canvasFilter: string | null,
): string | null {
  const widgetId = bundle.package.manifest.id;
  const placements: Array<{ canvasId: string; visible: boolean }> = [];
  if (layoutsByCanvas) {
    for (const [cid, list] of Object.entries(layoutsByCanvas)) {
      for (const item of list) {
        if (item.widgetId === widgetId) {
          placements.push({ canvasId: cid, visible: item.visible ?? true });
        }
      }
    }
  }
  if (bundle.layout) {
    const cid = bundle.layout.canvasId || 'default';
    if (!placements.some((p) => p.canvasId === cid)) {
      placements.push({ canvasId: cid, visible: bundle.layout.visible ?? true });
    }
  }

  if (canvasFilter) {
    if (placements.some((p) => p.canvasId === canvasFilter && p.visible)) {
      return canvasFilter;
    }
    return placements.length === 0 && canvasFilter === 'default' ? 'default' : null;
  }

  const visibleMatch = placements.find((p) => p.visible);
  if (visibleMatch) return visibleMatch.canvasId;
  if (placements.length > 0) return placements[0].canvasId;
  return 'default';
}

export function searchPreviewWorkspaceContent(
  input: PreviewWorkspaceSearchInput,
): WorkspaceSearchHit[] {
  const trimmed = input.query.trim();
  if (Array.from(trimmed).length < WORKSPACE_CONTENT_SEARCH_MIN_QUERY_CHARS) {
    return [];
  }
  const limit = Math.min(
    WORKSPACE_CONTENT_SEARCH_MAX_LIMIT,
    Math.max(0, input.limit ?? WORKSPACE_CONTENT_SEARCH_DEFAULT_LIMIT),
  );
  if (limit === 0) return [];

  const tokens = Array.from(new Set(trimmed.split(/\s+/).filter(Boolean))).slice(0, 8);
  if (tokens.length === 0) return [];

  const locale = input.locale ?? getCurrentLocale();
  const canvasFilter = input.canvasId?.trim() || null;
  const canvasNameMap = new Map<string, string>();
  for (const c of input.canvases) {
    canvasNameMap.set(c.id, resolveCanvasDisplayName(c, locale));
  }

  const scored: Array<{ score: number; hit: WorkspaceSearchHit }> = [];

  for (const bundle of input.bundles) {
    const manifest = bundle.package.manifest;
    if (!manifest.artifact || isArchivedArtifact(bundle)) continue;
    const canvasId = resolvePreviewBundleCanvasId(bundle, input.layoutsByCanvas, canvasFilter);
    if (!canvasId) continue;

    const rawBody = extractPreviewArtifactText(bundle);
    if (!rawBody) continue;
    const cleanBody = collapseWhitespace(redactPreviewSensitiveText(rawBody));
    const match = buildPreviewSnippetAndRanges(cleanBody, tokens);
    if (!match) continue;

    const title = redactPreviewSensitiveText(
      resolveArtifactDisplayTitle(
        bundle,
        {
          artifactId: manifest.artifact.artifactId,
          widgetId: manifest.id,
        },
        locale,
      ),
    );
    const updatedAt = bundle.state?.updatedAt ?? 0;

    scored.push({
      score: match.score,
      hit: {
        kind: 'artifact',
        targetId: manifest.id,
        canvasId,
        canvasName: canvasNameMap.get(canvasId) ?? canvasId,
        title,
        artifactKind: manifest.artifact.kind,
        snippet: match.snippet,
        matchRanges: match.matchRanges,
        updatedAt,
        messageSeq: null,
      },
    });
  }

  const candidateSessions: AcpSessionCardRecord[] = [...input.sessions];
  if (input.drawerSession && !candidateSessions.some((s) => s.sessionId === input.drawerSession?.sessionId)) {
    candidateSessions.push(input.drawerSession);
  }
  candidateSessions.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));

  for (const session of candidateSessions) {
    if (session.archived || session.archivedAt != null) continue;
    if (!session.visible && session.sessionId !== 'acp-drawer') continue;
    if (isAcpObserverSessionId(session.sessionId)) continue;
    const targetCanvasId = session.canvasId || 'default';
    if (canvasFilter && targetCanvasId !== canvasFilter) continue;

    const liveTimeline = input.runtimeBySession?.[session.sessionId]?.items;
    const timeline: readonly AcpTimelineItem[] =
      liveTimeline && liveTimeline.length > 0 ? liveTimeline : (session.timeline ?? []);

    const sessionHits: Array<{ seq: number; ts: number; score: number; hit: WorkspaceSearchHit }> = [];
    for (let idx = timeline.length - 1; idx >= 0; idx -= 1) {
      const item = timeline[idx];
      if (item.kind !== 'user' && item.kind !== 'assistant') continue;
      const cleanText = collapseWhitespace(redactPreviewSensitiveText(item.text));
      const match = buildPreviewSnippetAndRanges(cleanText, tokens);
      if (!match) continue;

      const seq = idx + 1;
      const title = redactPreviewSensitiveText(
        session.title ||
          (session.sessionId === 'acp-drawer'
            ? getDictionary(locale).commandPalette.groupLabels.sessions
            : session.sessionId),
      );
      sessionHits.push({
        seq,
        ts: item.ts,
        score: match.score,
        hit: {
          kind: 'session',
          targetId: session.sessionId,
          canvasId: targetCanvasId,
          canvasName: canvasNameMap.get(targetCanvasId) ?? targetCanvasId,
          title,
          artifactKind: null,
          snippet: match.snippet,
          matchRanges: match.matchRanges,
          updatedAt: Math.max(item.ts, session.updatedAt ?? 0),
          messageSeq: seq,
        },
      });
    }

    sessionHits.sort((a, b) => b.score - a.score || b.ts - a.ts || b.seq - a.seq);
    for (const entry of sessionHits.slice(0, MAX_HITS_PER_SESSION)) {
      scored.push({ score: entry.score, hit: entry.hit });
    }
  }

  scored.sort(
    (a, b) =>
      b.score - a.score ||
      b.hit.updatedAt - a.hit.updatedAt ||
      a.hit.targetId.localeCompare(b.hit.targetId),
  );
  return scored.slice(0, limit).map((entry) => entry.hit);
}

export async function searchWorkspaceContent(
  params: {
    query: string;
    canvasId?: string | null;
    limit?: number;
  },
  previewInput?: Omit<PreviewWorkspaceSearchInput, 'query' | 'canvasId' | 'limit'>,
): Promise<WorkspaceSearchHit[]> {
  const trimmed = params.query.trim();
  if (Array.from(trimmed).length < WORKSPACE_CONTENT_SEARCH_MIN_QUERY_CHARS) {
    return [];
  }
  const limit = Math.min(
    WORKSPACE_CONTENT_SEARCH_MAX_LIMIT,
    Math.max(1, params.limit ?? WORKSPACE_CONTENT_SEARCH_DEFAULT_LIMIT),
  );

  if (isTauriRuntime()) {
    return searchWorkspaceContentApi({
      query: trimmed,
      canvasId: params.canvasId ?? null,
      limit,
    });
  }

  if (!previewInput) {
    return [];
  }

  return searchPreviewWorkspaceContent({
    query: trimmed,
    canvasId: params.canvasId ?? null,
    limit,
    ...previewInput,
  });
}

export function buildContentMatchItems(
  hits: readonly WorkspaceSearchHit[],
  options: {
    canvases: readonly CanvasInfo[];
    activeCanvasId: string;
    developerMode: boolean;
    locale?: ResolvedLocale;
  },
): CommandPaletteItem[] {
  const locale = options.locale ?? getCurrentLocale();
  const cp = getDictionary(locale).commandPalette;
  const canvasNameMap = new Map<string, string>();
  for (const c of options.canvases) {
    canvasNameMap.set(c.id, resolveCanvasDisplayName(c, locale));
  }

  return hits.map((hit, idx) => {
    const isCurrentCanvas = hit.canvasId === options.activeCanvasId;
    const canvasLabel = canvasNameMap.get(hit.canvasId) ?? hit.canvasName ?? hit.canvasId;
    const kindLabel =
      hit.kind === 'artifact' && hit.artifactKind
        ? getArtifactKindBadgeLabel(hit.artifactKind, locale)
        : cp.groupLabels.sessions;
    const devMeta = options.developerMode
      ? hit.kind === 'artifact'
        ? `${hit.artifactKind ?? 'artifact'} · ${hit.targetId}`
        : `${hit.targetId}${hit.messageSeq != null ? ` · #${hit.messageSeq}` : ''}`
      : undefined;

    return {
      id:
        hit.kind === 'session'
          ? `content:session:${hit.targetId}:${hit.messageSeq ?? idx}`
          : `content:artifact:${hit.targetId}:${hit.canvasId}`,
      group: 'contentMatches',
      title: hit.title,
      snippet: hit.snippet,
      matchRanges: hit.matchRanges,
      badge: canvasLabel,
      badgeTone: isCurrentCanvas ? 'accent' : 'muted',
      secondaryBadge: kindLabel,
      devMeta,
      supportsSecondaryAction: true,
      secondaryActionLabel: cp.openFocusAction,
      featuredOnEmpty: false,
      priority: 50 - idx,
      keywords: [],
      techKeywords: [],
      payload: {
        kind: 'contentMatch',
        hit: {
          ...hit,
          canvasName: canvasLabel,
        },
      },
    };
  });
}

export function mergeCommandPaletteContentMatches(
  localResult: CommandPaletteSearchResult,
  contentItems: readonly CommandPaletteItem[],
): CommandPaletteSearchResult {
  if (!localResult.query.trim() || contentItems.length === 0) {
    return localResult;
  }

  const seenArtifacts = new Set<string>();
  const seenSessions = new Set<string>();
  for (const item of localResult.flatItems) {
    if (item.payload.kind === 'artifact') {
      seenArtifacts.add(item.payload.widgetId);
    } else if (item.payload.kind === 'session') {
      seenSessions.add(item.payload.sessionId);
    }
  }

  const dedupedContentItems = contentItems.filter((item) => {
    if (item.payload.kind !== 'contentMatch') return true;
    const { hit } = item.payload;
    if (hit.kind === 'artifact') {
      return !seenArtifacts.has(hit.targetId);
    }
    return !seenSessions.has(hit.targetId);
  });

  if (dedupedContentItems.length === 0) {
    return localResult;
  }

  const nextSections: CommandPaletteSection[] = [
    ...localResult.sections,
    {
      group: 'contentMatches',
      items: dedupedContentItems,
    },
  ];
  const nextFlatItems = [...localResult.flatItems, ...dedupedContentItems];

  return {
    query: localResult.query,
    sections: nextSections,
    flatItems: nextFlatItems,
    totalCount: nextFlatItems.length,
  };
}
