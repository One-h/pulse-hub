import type { CanvasInfo, CanvasLayoutItem, WidgetArtifactKind } from '@contracts';
import type { WidgetBundleDto } from '../../../../canvas-runtime/canvasSync'; // TODO(#378)
import {
  getCurrentLocale,
  getDictionary,
  resolveCanvasDisplayName,
  resolveWidgetName,
  type ResolvedLocale,
} from '@shared/i18n';
import { isToolFailedStatus, isToolRunningStatus } from './acp-timeline/metadata';
import type { AcpTimelineItem } from './acp-timeline/types';
import { isArchivedArtifact } from '@features/artifacts';
import { isLayoutVisibleOnCanvas } from '../../../../canvas-runtime/canvasSync'; // TODO(#378)
import { ARTIFACT_WIDGET_ID_PREFIX, isArtifactWidgetId } from '@features/artifacts';

export type TimelineArtifactToolKind =
  | 'canvas_deliver'
  | 'canvas_rich_patch'
  | 'canvas_graph_patch';

export interface TimelineArtifactRef {
  toolKind: TimelineArtifactToolKind;
  widgetId: string;
  artifactId: string | null;
  canvasId: string | null;
  title: string | null;
  artifactKind: WidgetArtifactKind | null;
  version: number | null;
  fallbackLayout: CanvasLayoutItem | null;
}

export type TimelineArtifactStatus = 'same-canvas' | 'cross-canvas' | 'archived' | 'removed';

export interface ResolvedTimelineArtifact {
  ref: TimelineArtifactRef;
  widgetId: string;
  title: string;
  status: TimelineArtifactStatus;
  canvasId: string | null;
  canvasName: string | null;
  clickable: boolean;
  fallbackLayout: CanvasLayoutItem | null;
}

export interface TimelineArtifactResolveContext {
  bundles: readonly WidgetBundleDto[];
  canvases: readonly CanvasInfo[];
  activeCanvasId: string;
  previewLayoutsByCanvas?: Readonly<Record<string, readonly CanvasLayoutItem[]>>;
  locale?: ResolvedLocale;
}

export type ResolveTimelineArtifactFn = (ref: TimelineArtifactRef) => ResolvedTimelineArtifact;

type ToolStepLike = Pick<
  Extract<AcpTimelineItem, { kind: 'tool' }>,
  'title' | 'status' | 'toolKind' | 'detail' | 'rawInput' | 'rawOutput'
>;

const ARTIFACT_KINDS: ReadonlySet<string> = new Set(['markdown', 'html', 'pr', 'rich', 'graph']);
const DELIVER_NAME_RE = /(?:^|[^a-z0-9_])canvas_deliver(?:$|[^a-z0-9_])/i;
const RICH_PATCH_NAME_RE = /(?:^|[^a-z0-9_])canvas_rich_patch(?:$|[^a-z0-9_])/i;
const GRAPH_PATCH_NAME_RE = /(?:^|[^a-z0-9_])canvas_graph_patch(?:$|[^a-z0-9_])/i;
const GRAPH_READ_NAME_RE = /(?:^|[^a-z0-9_])canvas_graph_read(?:$|[^a-z0-9_])/i;

function fnv1a64Hex(input: string): string {
  const bytes = new TextEncoder().encode(input);
  let hash = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  const mask = 0xffffffffffffffffn;
  for (const byte of bytes) {
    hash ^= BigInt(byte);
    hash = (hash * prime) & mask;
  }
  return hash.toString(16).padStart(16, '0');
}

/**
 * Deterministic slug sanitizer matching Rust `tools_deliver::sanitize_artifact_slug`.
 */
export function sanitizeArtifactSlug(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 128) return null;
  for (let i = 0; i < trimmed.length; i += 1) {
    const code = trimmed.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return null;
  }

  let slug = '';
  let prevDash = false;
  for (const ch of trimmed) {
    const lower = ch.toLowerCase();
    const isAsciiAlphaNum =
      (lower >= 'a' && lower <= 'z') || (lower >= '0' && lower <= '9') || lower === '_';
    if (isAsciiAlphaNum) {
      slug += lower;
      prevDash = false;
    } else if (lower === '.' || lower === '-') {
      if (slug.length > 0 && !prevDash) {
        slug += lower;
        prevDash = lower === '-';
      }
    } else if (slug.length > 0 && !prevDash) {
      slug += '-';
      prevDash = true;
    }
  }

  const trimmedSlug = slug.replace(/^[-.]+|[-.]+$/g, '');
  if (!trimmedSlug) {
    return `a-${fnv1a64Hex(trimmed)}`;
  }
  if (trimmedSlug.length > 72) {
    const hash = fnv1a64Hex(trimmed);
    return `${trimmedSlug.slice(0, 56)}-${hash.slice(0, 8)}`;
  }
  return trimmedSlug;
}

function asRecord(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  return raw as Record<string, unknown>;
}

function readTrimmedString(obj: Record<string, unknown> | null, key: string): string | null {
  if (!obj) return null;
  const val = obj[key];
  if (typeof val !== 'string') return null;
  const trimmed = val.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function readFiniteNumber(obj: Record<string, unknown> | null, key: string): number | null {
  if (!obj) return null;
  const val = obj[key];
  return typeof val === 'number' && Number.isFinite(val) ? val : null;
}

function tryParseJsonObject(raw: string): Record<string, unknown> | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const start = trimmed.indexOf('{');
  const end = trimmed.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    return asRecord(JSON.parse(trimmed.slice(start, end + 1)));
  } catch {
    return null;
  }
}

function collectCandidateRecords(raw: unknown, depth = 0): Record<string, unknown>[] {
  if (raw == null || depth > 3) return [];
  if (typeof raw === 'string') {
    const parsed = tryParseJsonObject(raw);
    return parsed ? collectCandidateRecords(parsed, depth + 1) : [];
  }
  if (Array.isArray(raw)) {
    const out: Record<string, unknown>[] = [];
    for (const item of raw) {
      out.push(...collectCandidateRecords(item, depth + 1));
    }
    return out;
  }
  const rec = asRecord(raw);
  if (!rec) return [];

  const results: Record<string, unknown>[] = [];
  // Prefer nested structuredContent / arguments / input / result payloads first
  for (const wrapperKey of ['structuredContent', 'result', 'output', 'arguments', 'input']) {
    if (rec[wrapperKey] !== undefined) {
      results.push(...collectCandidateRecords(rec[wrapperKey], depth + 1));
    }
  }
  // MCP CallToolResult content blocks: [{ type: 'text', text: '{...}' }]
  if (Array.isArray(rec.content)) {
    for (const block of rec.content) {
      const bRec = asRecord(block);
      if (bRec && typeof bRec.text === 'string') {
        const parsed = tryParseJsonObject(bRec.text);
        if (parsed) {
          results.push(...collectCandidateRecords(parsed, depth + 1));
        }
      }
    }
  }
  results.push(rec);
  return results;
}

function extractLayoutItem(
  rawLayout: unknown,
  fallbackWidgetId: string,
  fallbackCanvasId: string | null,
): CanvasLayoutItem | null {
  const rec = asRecord(rawLayout);
  if (!rec) return null;
  const x = readFiniteNumber(rec, 'x');
  const y = readFiniteNumber(rec, 'y');
  const w = readFiniteNumber(rec, 'w');
  const h = readFiniteNumber(rec, 'h');
  if (x === null || y === null || w === null || h === null) return null;
  const widgetId = readTrimmedString(rec, 'widgetId') ?? fallbackWidgetId;
  const canvasId = readTrimmedString(rec, 'canvasId') ?? fallbackCanvasId ?? 'default';
  return {
    canvasId,
    widgetId,
    x,
    y,
    w,
    h,
    visible: rec.visible !== false,
    zIndex: readFiniteNumber(rec, 'zIndex') ?? 1,
    pinned: Boolean(rec.pinned),
  };
}

function extractRegexStringField(text: string, field: string): string | null {
  const escaped = field.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = text.match(new RegExp(`"${escaped}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)+)"`));
  if (!match) return null;
  try {
    const parsed = JSON.parse(`"${match[1]}"`) as unknown;
    return typeof parsed === 'string' && parsed.trim().length > 0 ? parsed.trim() : null;
  } catch {
    return match[1].trim() || null;
  }
}

function detectToolKind(
  step: ToolStepLike,
  outputRecords: readonly Record<string, unknown>[],
  inputRecords: readonly Record<string, unknown>[],
): TimelineArtifactToolKind | null {
  const titleText = `${step.title ?? ''} ${step.toolKind ?? ''}`;
  if (GRAPH_READ_NAME_RE.test(titleText)) return null;
  if (DELIVER_NAME_RE.test(titleText)) return 'canvas_deliver';
  if (RICH_PATCH_NAME_RE.test(titleText)) return 'canvas_rich_patch';
  if (GRAPH_PATCH_NAME_RE.test(titleText)) return 'canvas_graph_patch';

  // Structural fallback when an ACP engine rewrites tool title to a human summary
  for (const rec of outputRecords) {
    if (rec.projection !== undefined && rec.endSeq === undefined) {
      return null;
    }
    const wid = readTrimmedString(rec, 'widgetId');
    if (wid && isArtifactWidgetId(wid)) {
      if (rec.endSeq !== undefined || rec.changedNodeIds !== undefined) {
        return 'canvas_graph_patch';
      }
      if (rec.appliedOps !== undefined && rec.blockCount !== undefined) {
        return 'canvas_rich_patch';
      }
      if (
        rec.replyHint !== undefined ||
        rec.layout !== undefined ||
        rec.liveStatus !== undefined ||
        rec.version !== undefined
      ) {
        return 'canvas_deliver';
      }
    }
  }
  for (const rec of inputRecords) {
    const artifactId = readTrimmedString(rec, 'artifactId');
    const kind = readTrimmedString(rec, 'kind');
    if (artifactId && kind && ARTIFACT_KINDS.has(kind)) {
      return 'canvas_deliver';
    }
    if (artifactId && Array.isArray(rec.ops)) {
      return 'canvas_graph_patch';
    }
  }
  return null;
}

function isStepTerminalSuccess(status: string): boolean {
  const norm = status.trim().toLowerCase();
  if (isToolRunningStatus(norm) || isToolFailedStatus(norm)) return false;
  if (norm === 'cancelled' || norm === 'canceled' || norm === 'rejected') return false;
  return true;
}

/**
 * Extract delivered/patched canvas artifact reference metadata from an ACP timeline tool step
 * (`canvas_deliver` or `canvas_graph_patch`). Returns `null` for unrelated, in-flight, or failed steps.
 */
export function extractTimelineArtifactRef(step: ToolStepLike): TimelineArtifactRef | null {
  if (!isStepTerminalSuccess(step.status)) {
    return null;
  }

  const outputRecords = collectCandidateRecords(step.rawOutput);
  const inputRecords = collectCandidateRecords(step.rawInput);
  const detailRecords: Record<string, unknown>[] = [];
  if (step.detail) {
    for (const part of step.detail.split('\n---\n')) {
      const parsed = tryParseJsonObject(part);
      if (parsed) {
        detailRecords.push(...collectCandidateRecords(parsed));
      }
    }
  }

  const toolKind = detectToolKind(step, [...outputRecords, ...detailRecords], inputRecords);
  if (!toolKind) return null;

  // Guard against MCP error payloads that still reported completed status
  for (const rec of outputRecords) {
    if (rec.ok === false || rec.isError === true) {
      return null;
    }
  }

  const pickFirstString = (
    sources: readonly Record<string, unknown>[],
    key: string,
  ): string | null => {
    for (const rec of sources) {
      const val = readTrimmedString(rec, key);
      if (val) return val;
    }
    return null;
  };

  const pickFirstNumber = (
    sources: readonly Record<string, unknown>[],
    key: string,
  ): number | null => {
    for (const rec of sources) {
      const val = readFiniteNumber(rec, key);
      if (val !== null) return val;
    }
    return null;
  };

  const allOrdered = [...outputRecords, ...inputRecords, ...detailRecords];
  let widgetId =
    pickFirstString(outputRecords, 'widgetId') ??
    pickFirstString(detailRecords, 'widgetId') ??
    pickFirstString(inputRecords, 'widgetId') ??
    (step.detail ? extractRegexStringField(step.detail, 'widgetId') : null);

  let artifactId =
    pickFirstString(outputRecords, 'artifactId') ??
    pickFirstString(inputRecords, 'artifactId') ??
    pickFirstString(detailRecords, 'artifactId') ??
    (step.detail ? extractRegexStringField(step.detail, 'artifactId') : null);

  if (!widgetId && artifactId) {
    const slug = sanitizeArtifactSlug(artifactId);
    if (slug) {
      widgetId = `${ARTIFACT_WIDGET_ID_PREFIX}${slug}`;
    }
  }
  if (!widgetId) {
    return null;
  }
  if (!artifactId && widgetId.startsWith(ARTIFACT_WIDGET_ID_PREFIX)) {
    artifactId = widgetId.slice(ARTIFACT_WIDGET_ID_PREFIX.length) || null;
  }

  let canvasId =
    pickFirstString(outputRecords, 'canvasId') ??
    pickFirstString(detailRecords, 'canvasId') ??
    pickFirstString(inputRecords, 'canvasId') ??
    (step.detail ? extractRegexStringField(step.detail, 'canvasId') : null);

  let fallbackLayout: CanvasLayoutItem | null = null;
  for (const rec of [...outputRecords, ...detailRecords]) {
    if (rec.layout !== undefined) {
      const parsedLayout = extractLayoutItem(rec.layout, widgetId, canvasId);
      if (parsedLayout) {
        fallbackLayout = parsedLayout;
        if (!canvasId) {
          canvasId = parsedLayout.canvasId ?? null;
        }
        break;
      }
    }
  }

  const title =
    pickFirstString(outputRecords, 'title') ??
    pickFirstString(inputRecords, 'title') ??
    pickFirstString(detailRecords, 'title') ??
    (step.detail ? extractRegexStringField(step.detail, 'title') : null);

  const rawArtifactKind =
    pickFirstString(allOrdered, 'kind') ??
    (step.detail ? extractRegexStringField(step.detail, 'kind') : null);
  const artifactKind: WidgetArtifactKind | null =
    rawArtifactKind && ARTIFACT_KINDS.has(rawArtifactKind)
      ? (rawArtifactKind as WidgetArtifactKind)
      : toolKind === 'canvas_graph_patch'
        ? 'graph'
        : toolKind === 'canvas_rich_patch'
          ? 'rich'
          : null;

  const version = pickFirstNumber([...outputRecords, ...detailRecords], 'version');

  return {
    toolKind,
    widgetId,
    artifactId,
    canvasId,
    title,
    artifactKind,
    version,
    fallbackLayout,
  };
}

/**
 * Collect deduplicated artifact references from a tool group's steps, merging
 * metadata across repeated `canvas_deliver` / `canvas_graph_patch` calls targeting
 * the same artifact card so the UI stays crisp and noise-free.
 */
export function collectToolGroupArtifactRefs(steps: readonly ToolStepLike[]): TimelineArtifactRef[] {
  const byWidgetId = new Map<string, TimelineArtifactRef>();
  const order: string[] = [];

  for (const step of steps) {
    const ref = extractTimelineArtifactRef(step);
    if (!ref) continue;
    const existing = byWidgetId.get(ref.widgetId);
    if (!existing) {
      byWidgetId.set(ref.widgetId, ref);
      order.push(ref.widgetId);
    } else {
      byWidgetId.set(ref.widgetId, {
        toolKind:
          existing.toolKind === 'canvas_deliver' || ref.toolKind === 'canvas_deliver'
            ? 'canvas_deliver'
            : ref.toolKind,
        widgetId: ref.widgetId,
        artifactId: ref.artifactId ?? existing.artifactId,
        canvasId: ref.canvasId ?? existing.canvasId,
        title: ref.title ?? existing.title,
        artifactKind: ref.artifactKind ?? existing.artifactKind,
        version: ref.version ?? existing.version,
        fallbackLayout: ref.fallbackLayout ?? existing.fallbackLayout,
      });
    }
  }

  return order
    .map((id) => byWidgetId.get(id))
    .filter((item): item is TimelineArtifactRef => Boolean(item));
}

function findMatchingBundle(
  ref: TimelineArtifactRef,
  bundles: readonly WidgetBundleDto[],
): WidgetBundleDto | null {
  const byId = bundles.find((b) => b.package.manifest.id === ref.widgetId);
  if (byId) return byId;
  if (ref.artifactId) {
    const byArtifactId = bundles.find(
      (b) => b.package.manifest.artifact?.artifactId === ref.artifactId,
    );
    if (byArtifactId) return byArtifactId;
  }
  return null;
}

function findVisiblePreviewLayoutOnOtherCanvas(
  widgetId: string,
  activeCanvasId: string,
  canvases: readonly CanvasInfo[],
  previewLayoutsByCanvas: Readonly<Record<string, readonly CanvasLayoutItem[]>>,
): { canvasId: string; layout: CanvasLayoutItem } | null {
  const validIds = new Set(canvases.map((c) => c.id));
  for (const [cid, list] of Object.entries(previewLayoutsByCanvas)) {
    if (cid === activeCanvasId) continue;
    if (validIds.size > 0 && !validIds.has(cid)) continue;
    const hit = list.find((item) => item.widgetId === widgetId && item.visible !== false);
    if (hit) {
      return { canvasId: cid, layout: hit };
    }
  }
  return null;
}

/**
 * Resolve a timeline artifact reference against current workspace state to determine
 * whether the artifact card is focusable on the current canvas, located on another canvas,
 * archived, or removed.
 */
export function resolveTimelineArtifact(
  ref: TimelineArtifactRef,
  context: TimelineArtifactResolveContext,
): ResolvedTimelineArtifact {
  const locale = context.locale ?? getCurrentLocale();
  const labels = getDictionary(locale).acpSession;
  const activeCanvasId = context.activeCanvasId.trim() || 'default';
  const bundle = findMatchingBundle(ref, context.bundles);
  const resolvedWidgetId = bundle?.package.manifest.id ?? ref.widgetId;

  const fallbackName =
    ref.title?.trim() ||
    ref.artifactId?.trim() ||
    (resolvedWidgetId.startsWith(ARTIFACT_WIDGET_ID_PREFIX)
      ? resolvedWidgetId.slice(ARTIFACT_WIDGET_ID_PREFIX.length)
      : '') ||
    labels.artifactFallbackTitle;
  const title = bundle
    ? resolveWidgetName(bundle.package.manifest, locale).trim() || fallbackName
    : fallbackName;

  if (!bundle) {
    return {
      ref,
      widgetId: resolvedWidgetId,
      title,
      status: 'removed',
      canvasId: ref.canvasId,
      canvasName: null,
      clickable: false,
      fallbackLayout: null,
    };
  }

  if (isArchivedArtifact(bundle)) {
    return {
      ref,
      widgetId: resolvedWidgetId,
      title,
      status: 'archived',
      canvasId: bundle.package.manifest.artifact?.archivedFromCanvasId ?? ref.canvasId,
      canvasName: null,
      clickable: false,
      fallbackLayout: null,
    };
  }

  const activeLayout: CanvasLayoutItem | null | undefined = bundle.layout;
  if (isLayoutVisibleOnCanvas(activeLayout, activeCanvasId)) {
    const activeCanvas = context.canvases.find((c) => c.id === activeCanvasId);
    return {
      ref,
      widgetId: resolvedWidgetId,
      title,
      status: 'same-canvas',
      canvasId: activeCanvasId,
      canvasName: activeCanvas ? resolveCanvasDisplayName(activeCanvas, locale) : null,
      clickable: true,
      fallbackLayout: activeLayout ?? ref.fallbackLayout,
    };
  }

  // Check explicit preview layouts across other canvases when available
  if (context.previewLayoutsByCanvas) {
    const previewOther = findVisiblePreviewLayoutOnOtherCanvas(
      resolvedWidgetId,
      activeCanvasId,
      context.canvases,
      context.previewLayoutsByCanvas,
    );
    if (previewOther) {
      const otherCanvas = context.canvases.find((c) => c.id === previewOther.canvasId);
      return {
        ref,
        widgetId: resolvedWidgetId,
        title,
        status: 'cross-canvas',
        canvasId: previewOther.canvasId,
        canvasName: otherCanvas
          ? resolveCanvasDisplayName(otherCanvas, locale)
          : previewOther.canvasId,
        clickable: true,
        fallbackLayout: previewOther.layout,
      };
    }
    return {
      ref,
      widgetId: resolvedWidgetId,
      title,
      status: 'removed',
      canvasId: ref.canvasId,
      canvasName: null,
      clickable: false,
      fallbackLayout: null,
    };
  }

  // Tauri mode: `bundles` includes all installed widgets, while `layout` is hydrated for `activeCanvasId`.
  const hintedCanvasId = ref.canvasId?.trim() || null;
  if (hintedCanvasId && hintedCanvasId !== activeCanvasId) {
    const targetCanvas = context.canvases.find((c) => c.id === hintedCanvasId);
    if (targetCanvas) {
      return {
        ref,
        widgetId: resolvedWidgetId,
        title,
        status: 'cross-canvas',
        canvasId: targetCanvas.id,
        canvasName: resolveCanvasDisplayName(targetCanvas, locale),
        clickable: true,
        fallbackLayout: ref.fallbackLayout,
      };
    }
  }

  // If no explicit canvasId was captured (e.g. `canvas_graph_patch`) and the widget is not
  // explicitly hidden on activeCanvasId, allow cross-canvas lookup if other canvases exist.
  const rawLayout: CanvasLayoutItem | null | undefined = bundle.layout;
  const hiddenOnActive =
    rawLayout != null &&
    (rawLayout.canvasId || 'default') === activeCanvasId &&
    !rawLayout.visible;
  const hasOtherCanvases = context.canvases.some((c) => c.id !== activeCanvasId);
  if (!hiddenOnActive && !hintedCanvasId && hasOtherCanvases) {
    return {
      ref,
      widgetId: resolvedWidgetId,
      title,
      status: 'cross-canvas',
      canvasId: null,
      canvasName: null,
      clickable: true,
      fallbackLayout: ref.fallbackLayout,
    };
  }

  return {
    ref,
    widgetId: resolvedWidgetId,
    title,
    status: 'removed',
    canvasId: hintedCanvasId,
    canvasName: null,
    clickable: false,
    fallbackLayout: null,
  };
}
