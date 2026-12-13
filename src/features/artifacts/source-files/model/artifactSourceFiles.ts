import type { WidgetArtifactKind, WidgetArtifactMeta } from '@contracts';
import type { WidgetBundleDto } from '../../../../canvas-runtime/canvasSync'; // TODO(#378)
import { isArchivedArtifact } from '../../model/artifactDeliverables';

export type ArtifactSourceSyncStatus = 'synced' | 'missing' | 'invalid';

export interface ArtifactSourceUiState {
  status: ArtifactSourceSyncStatus;
  busy?: boolean;
  error?: string | null;
  checkedAt?: number;
}

export function isFileBackedArtifactKind(
  kind: WidgetArtifactKind | null | undefined,
): kind is 'markdown' | 'html' {
  return kind === 'markdown' || kind === 'html';
}

export function isFileBackedArtifact(
  bundleOrMeta: WidgetBundleDto | WidgetArtifactMeta | null | undefined,
): boolean {
  if (!bundleOrMeta) return false;
  const meta =
    'package' in bundleOrMeta ? bundleOrMeta.package.manifest.artifact : bundleOrMeta;
  return isFileBackedArtifactKind(meta?.kind);
}

/**
 * Extract only the readable file basename across POSIX (`/`) and Windows (`\`) paths
 * so default non-developer UI never leaks verbose directory prefixes.
 */
export function extractSourceFilename(sourcePath: string | null | undefined): string | null {
  if (typeof sourcePath !== 'string') return null;
  const trimmed = sourcePath.trim().replace(/[\\/]+$/, '');
  if (!trimmed) return null;
  const lastSlash = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
  const base = lastSlash >= 0 ? trimmed.slice(lastSlash + 1) : trimmed;
  return base.trim() || null;
}

export function resolveArtifactExportExtension(
  kind: WidgetArtifactKind,
  sourcePath?: string | null,
): 'md' | 'html' {
  if (kind === 'html') return 'html';
  const filename = extractSourceFilename(sourcePath)?.toLowerCase() ?? '';
  if (filename.endsWith('.htm') || filename.endsWith('.html')) {
    return 'html';
  }
  return 'md';
}

export function resolveArtifactExportFilename(bundle: WidgetBundleDto): string {
  const artifact = bundle.package.manifest.artifact;
  const kind = artifact?.kind ?? 'markdown';
  const fallbackExt = kind === 'html' ? 'html' : 'md';
  const base = extractSourceFilename(artifact?.sourcePath);
  if (base) {
    const lower = base.toLowerCase();
    const valid =
      kind === 'html'
        ? lower.endsWith('.html') || lower.endsWith('.htm')
        : lower.endsWith('.md') || lower.endsWith('.markdown') || lower.endsWith('.txt');
    if (valid) {
      return base;
    }
  }
  const rawSlug = (artifact?.artifactId || bundle.package.manifest.id || 'artifact')
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^[.-]+|[.-]+$/g, '');
  const slug = rawSlug || 'artifact';
  return `${slug}.${fallbackExt}`;
}

/**
 * Collect IDs of non-archived, visible `markdown` / `html` artifact cards on `activeCanvasId`
 * that have a bound `sourcePath`, for lightweight on-demand focus sync (zero polling).
 */
export function collectVisibleFileBackedWidgetIds(
  bundles: readonly WidgetBundleDto[],
  activeCanvasId: string,
): string[] {
  const cleanCanvasId = activeCanvasId.trim() || 'default';
  const ids: string[] = [];
  for (const bundle of bundles) {
    const artifact = bundle.package.manifest.artifact;
    if (!artifact || isArchivedArtifact(bundle)) continue;
    if (!isFileBackedArtifactKind(artifact.kind)) continue;
    if (!artifact.sourcePath?.trim()) continue;
    const layout = bundle.layout;
    if (!layout || !layout.visible) continue;
    const itemCanvasId = layout.canvasId?.trim() || cleanCanvasId;
    if (itemCanvasId !== cleanCanvasId) continue;
    ids.push(bundle.package.manifest.id);
  }
  return ids;
}

export function triggerBrowserArtifactDownload(
  filename: string,
  content: string,
  mimeType: string,
): boolean {
  if (typeof document === 'undefined' || typeof URL === 'undefined' || typeof Blob === 'undefined') {
    return false;
  }
  if (typeof URL.createObjectURL !== 'function') {
    return false;
  }
  const blob = new Blob([content], { type: mimeType });
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = objectUrl;
  anchor.download = filename;
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  try {
    anchor.click();
  } finally {
    anchor.remove();
    window.setTimeout(() => {
      if (typeof URL.revokeObjectURL === 'function') {
        URL.revokeObjectURL(objectUrl);
      }
    }, 1000);
  }
  return true;
}
