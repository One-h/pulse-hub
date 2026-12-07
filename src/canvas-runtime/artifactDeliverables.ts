import type {
  AcpSessionCardRecord,
  CanvasInfo,
  WidgetArtifactKind,
  WidgetArtifactMeta,
  WidgetBundleDto,
} from '../generated/protocol';
import { getCurrentLocale, getDictionary, type ResolvedLocale } from '../i18n';
import { resolveParentCardInfo, type ParentCardResolution } from './acpLineage';
import { extractGraphSnapshotFromState, formatGraphCopyMarkdown } from './artifactGraph';
import { resolvePackageHtml } from './HtmlSandboxProtocol';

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
    case 'missing':
      return {
        label: copy.sourceFromArchived,
        tooltip: copy.sourceArchivedTitle,
      };
  }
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
