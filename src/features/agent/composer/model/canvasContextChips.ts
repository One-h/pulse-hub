import type {
  CanvasZone,
  CanvasZoneColor,
  RendererKind,
  WidgetArtifactKind,
  WidgetBundle,
} from '@contracts';
import {
  artifactHelpers,
  type ArtifactInlineAnchor,
  type ArtifactInlineCommentRequest,
} from '@features/artifacts';
import { canvasGeometry } from '@features/canvas';
import { widgetHelpers } from '@features/widgets';
import { resolveWidgetName, type ResolvedLocale } from '@shared/i18n';

export const CANVAS_CONTEXT_DRAG_MIME = 'application/x-pulse-hub-context-ref';
export const MAX_CONTEXT_CHIPS_PER_SESSION = 16;

export type CanvasContextChipKind = 'widget' | 'artifact' | 'zone';

export interface CanvasContextChip {
  key: string;
  kind: CanvasContextChipKind;
  id: string;
  title: string;
  renderer?: RendererKind;
  artifactKind?: WidgetArtifactKind;
  topics?: string[];
  zoneColor?: CanvasZoneColor;
  isTargetEdit?: boolean;
  memberCount?: number;
  skippedBlockedCount?: number;
  skippedBlockedNames?: string[];
  sourceZoneId?: string;
  /** Optional inline comment anchor (Issue #474) for localized artifact revision / drill-down. */
  artifactId?: string;
  artifactVersion?: number;
  inlineAnchor?: ArtifactInlineAnchor;
  inlineCommentText?: string;
}

export interface CanvasContextDragRef {
  kind: 'widget' | 'artifact' | 'zone';
  id: string;
}

export interface CanvasMentionCandidate {
  key: string;
  kind: CanvasContextChipKind;
  id: string;
  title: string;
  renderer?: RendererKind;
  artifactKind?: WidgetArtifactKind;
  topics?: string[];
  zoneColor?: CanvasZoneColor;
  blocked: boolean;
  readableCount?: number;
  blockedCount?: number;
  blockedNames?: string[];
}

export interface ActiveMentionQuery {
  start: number;
  end: number;
  query: string;
}

export interface ZoneFeedResolution {
  zone: CanvasZone;
  readableBundles: WidgetBundle[];
  blockedBundles: WidgetBundle[];
  readableChips: CanvasContextChip[];
  blockedNames: string[];
}

export function buildContextChipKey(kind: CanvasContextChipKind, id: string): string {
  return `${kind}:${id.trim()}`;
}

export function isWidgetAiReadable(bundle: Pick<WidgetBundle, 'allowAiRead' | 'package'>): boolean {
  return bundle.allowAiRead ?? bundle.package.manifest.allowAiRead ?? true;
}

export function bundleToContextChip(
  bundle: WidgetBundle,
  locale: ResolvedLocale,
  extras?: { sourceZoneId?: string; isTargetEdit?: boolean },
): CanvasContextChip {
  const manifest = bundle.package.manifest;
  const kind: CanvasContextChipKind = manifest.artifact ? 'artifact' : 'widget';
  const title = resolveWidgetName(manifest, locale);
  return {
    key: buildContextChipKey(kind, manifest.id),
    kind,
    id: manifest.id,
    title,
    renderer: manifest.renderer,
    artifactKind: manifest.artifact?.kind,
    topics: manifest.topics,
    ...(extras?.sourceZoneId ? { sourceZoneId: extras.sourceZoneId } : {}),
    ...(extras?.isTargetEdit ? { isTargetEdit: true } : {}),
  };
}

/**
 * Resolve unpinned visible WidgetBundles on `canvasId` into their owning topmost zone,
 * mirroring `computeZoneMemberships` overlap precedence (`zIndex` desc, `updatedAt` desc, `id` asc).
 */
export function resolveZoneBundlesForCanvas(
  zones: readonly CanvasZone[],
  bundles: readonly WidgetBundle[],
  canvasId: string,
): Map<string, WidgetBundle[]> {
  const safeZones = Array.isArray(zones) ? zones : [];
  const byZone = new Map<string, WidgetBundle[]>();
  const activeZones = safeZones
    .filter((z) => z && (z.canvasId || 'default') === canvasId && z.w > 0 && z.h > 0)
    .sort((a, b) => b.zIndex - a.zIndex || b.updatedAt - a.updatedAt || a.id.localeCompare(b.id));

  for (const z of activeZones) {
    byZone.set(z.id, []);
  }
  if (activeZones.length === 0) return byZone;

  for (const bundle of bundles) {
    if (artifactHelpers.isArchivedArtifact(bundle)) continue;
    const layout = bundle.layout;
    if (!canvasGeometry.isLayoutVisibleOnCanvas(layout, canvasId) || !layout || layout.pinned) {
      continue;
    }
    const box = widgetHelpers.computeRenderedBox(layout, bundle.package);
    const owner = activeZones.find((z) => canvasGeometry.isCardCenterInZone(box, z));
    if (owner) {
      byZone.get(owner.id)?.push(bundle);
    }
  }
  return byZone;
}

export function resolveZoneFeedMembers(params: {
  zoneId: string;
  zones: readonly CanvasZone[];
  bundles: readonly WidgetBundle[];
  canvasId: string;
  locale: ResolvedLocale;
}): ZoneFeedResolution | null {
  const { zoneId, zones, bundles, canvasId, locale } = params;
  const zone = zones.find((z) => z.id === zoneId && (z.canvasId || 'default') === canvasId);
  if (!zone) return null;

  const zoneMap = resolveZoneBundlesForCanvas(zones, bundles, canvasId);
  const memberBundles = zoneMap.get(zone.id) ?? [];
  const readableBundles: WidgetBundle[] = [];
  const blockedBundles: WidgetBundle[] = [];

  for (const bundle of memberBundles) {
    if (isWidgetAiReadable(bundle)) {
      readableBundles.push(bundle);
    } else {
      blockedBundles.push(bundle);
    }
  }

  return {
    zone,
    readableBundles,
    blockedBundles,
    readableChips: readableBundles.map((b) =>
      bundleToContextChip(b, locale, { sourceZoneId: zone.id }),
    ),
    blockedNames: blockedBundles.map((b) => resolveWidgetName(b.package.manifest, locale)),
  };
}

export function buildMentionCandidates(params: {
  canvasId: string;
  bundles: readonly WidgetBundle[];
  zones: readonly CanvasZone[];
  locale: ResolvedLocale;
}): CanvasMentionCandidate[] {
  const { canvasId, bundles, zones, locale } = params;
  const out: CanvasMentionCandidate[] = [];

  const activeZones = zones
    .filter((z) => z && (z.canvasId || 'default') === canvasId && z.w > 0 && z.h > 0)
    .sort((a, b) => a.title.localeCompare(b.title));
  const zoneMap = resolveZoneBundlesForCanvas(zones, bundles, canvasId);

  for (const zone of activeZones) {
    const members = zoneMap.get(zone.id) ?? [];
    let readableCount = 0;
    const blockedNames: string[] = [];
    for (const bundle of members) {
      if (isWidgetAiReadable(bundle)) {
        readableCount += 1;
      } else {
        blockedNames.push(resolveWidgetName(bundle.package.manifest, locale));
      }
    }
    out.push({
      key: buildContextChipKey('zone', zone.id),
      kind: 'zone',
      id: zone.id,
      title: zone.title,
      zoneColor: zone.color,
      blocked: false,
      readableCount,
      blockedCount: blockedNames.length,
      blockedNames,
    });
  }

  for (const bundle of bundles) {
    if (artifactHelpers.isArchivedArtifact(bundle)) continue;
    if (!canvasGeometry.isLayoutVisibleOnCanvas(bundle.layout, canvasId)) continue;
    const manifest = bundle.package.manifest;
    const kind: CanvasContextChipKind = manifest.artifact ? 'artifact' : 'widget';
    const title = resolveWidgetName(manifest, locale);
    out.push({
      key: buildContextChipKey(kind, manifest.id),
      kind,
      id: manifest.id,
      title,
      renderer: manifest.renderer,
      artifactKind: manifest.artifact?.kind,
      topics: manifest.topics,
      blocked: !isWidgetAiReadable(bundle),
    });
  }

  return out;
}

export function candidateToContextChip(candidate: CanvasMentionCandidate): CanvasContextChip {
  return {
    key: candidate.key,
    kind: candidate.kind,
    id: candidate.id,
    title: candidate.title,
    ...(candidate.renderer ? { renderer: candidate.renderer } : {}),
    ...(candidate.artifactKind ? { artifactKind: candidate.artifactKind } : {}),
    ...(candidate.topics ? { topics: candidate.topics } : {}),
    ...(candidate.zoneColor ? { zoneColor: candidate.zoneColor } : {}),
    ...(candidate.kind === 'zone'
      ? {
          memberCount: candidate.readableCount ?? 0,
          skippedBlockedCount: candidate.blockedCount ?? 0,
          skippedBlockedNames: candidate.blockedNames ?? [],
        }
      : {}),
  };
}

function isAllowedMentionBoundary(ch: string): boolean {
  return /[\s([{"'（【「『]/.test(ch);
}

/**
 * Detect active `@query` token ending at `caretPos`.
 * Rejects email-like mid-word `@` (e.g. `user@example.com`).
 */
export function detectActiveMentionQuery(
  text: string,
  caretPos: number,
): ActiveMentionQuery | null {
  const safeCaret = Math.max(0, Math.min(caretPos, text.length));
  const before = text.slice(0, safeCaret);
  const atIdx = before.lastIndexOf('@');
  if (atIdx < 0) return null;
  if (atIdx > 0 && !isAllowedMentionBoundary(before[atIdx - 1])) {
    return null;
  }
  const query = before.slice(atIdx + 1);
  if (/\s/.test(query)) {
    return null;
  }
  return { start: atIdx, end: safeCaret, query };
}

function stripTechnicalIdPrefix(id: string): string {
  return id
    .toLowerCase()
    .replace(/^com\.pulsehub\./, '')
    .replace(/^artifact\./, '')
    .replace(/^zone-/, '');
}

function scoreMentionMatch(
  title: string,
  id: string,
  kind: CanvasContextChipKind,
  rawQuery: string,
): number {
  const query = rawQuery.trim().toLowerCase();
  if (!query) return 1;
  const titleLower = title.toLowerCase();
  if (titleLower === query) return 1000;
  if (titleLower.startsWith(query)) return 800;
  const wordIdx = titleLower.search(new RegExp(`(?:^|[\\s\\-_./])${escapeRegExp(query)}`));
  if (wordIdx >= 0) return 650 - Math.min(wordIdx, 100);
  const subIdx = titleLower.indexOf(query);
  if (subIdx >= 0) return 500 - Math.min(subIdx, 100);

  // Ordered subsequence fuzzy match against visible title (e.g. "pr" -> "Pulse Radar")
  let qi = 0;
  let score = 0;
  let lastMatchIdx = -2;
  for (let i = 0; i < titleLower.length && qi < query.length; i += 1) {
    if (titleLower[i] === query[qi]) {
      score += i === lastMatchIdx + 1 ? 12 : 6;
      lastMatchIdx = i;
      qi += 1;
    }
  }
  if (qi === query.length) {
    return 240 + score;
  }

  // Fallback for widget/artifact slug word-starts (e.g. typing "@pr" or "@git" on localized titles).
  // Skip zones so internal ids like "zone-dev-sprint" never pollute user-visible title filtering.
  if (kind !== 'zone') {
    const slug = stripTechnicalIdPrefix(id);
    if (slug.startsWith(query)) return 210;
    const slugParts = slug.split(/[-_./\s]+/).filter(Boolean);
    if (slugParts.some((part) => part.startsWith(query))) return 180;
    const initials = slugParts.map((part) => part[0]).join('');
    if (initials && initials.startsWith(query)) return 160;
  }
  return 0;
}

function escapeRegExp(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function filterMentionCandidates(
  candidates: readonly CanvasMentionCandidate[],
  query: string,
  limit = 12,
): CanvasMentionCandidate[] {
  const scored: Array<{ item: CanvasMentionCandidate; score: number }> = [];
  for (const item of candidates) {
    const score = scoreMentionMatch(item.title, item.id, item.kind, query);
    if (score > 0) {
      // Slightly prefer zones when query is empty so users immediately notice both @zone and @card
      const kindBoost = !query.trim() && item.kind === 'zone' ? 10 : 0;
      const blockedPenalty = item.blocked ? -50 : 0;
      scored.push({ item, score: score + kindBoost + blockedPenalty });
    }
  }
  scored.sort(
    (a, b) =>
      b.score - a.score ||
      a.item.kind.localeCompare(b.item.kind) ||
      a.item.title.localeCompare(b.item.title),
  );
  return scored.slice(0, Math.max(1, limit)).map((entry) => entry.item);
}

/**
 * Remove the `@query` token cleanly when a candidate is selected as a Context Chip.
 */
export function removeMentionToken(
  text: string,
  mention: ActiveMentionQuery,
): { nextText: string; nextCaret: number } {
  const before = text.slice(0, mention.start);
  const after = text.slice(mention.end);
  const needsTrimmedSpace = before.endsWith(' ') && after.startsWith(' ');
  const cleanedAfter = needsTrimmedSpace ? after.slice(1) : after;
  const nextText = `${before}${cleanedAfter}`;
  return { nextText, nextCaret: before.length };
}

export function mergeContextChips(
  existing: readonly CanvasContextChip[],
  incoming: readonly CanvasContextChip[],
  maxCount = MAX_CONTEXT_CHIPS_PER_SESSION,
): { chips: CanvasContextChip[]; addedCount: number; hitLimit: boolean } {
  const byKey = new Map<string, CanvasContextChip>();
  const ordered: CanvasContextChip[] = [];
  for (const chip of existing) {
    if (!byKey.has(chip.key)) {
      byKey.set(chip.key, chip);
      ordered.push(chip);
    }
  }
  let addedCount = 0;
  let hitLimit = false;
  for (const chip of incoming) {
    if (byKey.has(chip.key)) continue;
    if (ordered.length >= maxCount) {
      hitLimit = true;
      break;
    }
    byKey.set(chip.key, chip);
    ordered.push(chip);
    addedCount += 1;
  }
  return { chips: ordered, addedCount, hitLimit };
}

export function buildInlineCommentContextChip(
  request: ArtifactInlineCommentRequest,
): CanvasContextChip {
  return {
    key: artifactHelpers.buildInlineCommentChipKey(request.widgetId, request.anchor),
    kind: 'artifact',
    id: request.widgetId,
    title: request.artifactTitle,
    artifactKind: request.artifactKind,
    artifactId: request.artifactId,
    artifactVersion: request.version,
    inlineAnchor: request.anchor,
    ...(request.comment.trim() ? { inlineCommentText: request.comment.trim() } : {}),
  };
}

export function formatContextChipsDisplayPrefix(chips: readonly CanvasContextChip[]): string {
  if (chips.length === 0) return '';
  return chips
    .map((chip) =>
      chip.inlineAnchor
        ? artifactHelpers.buildInlineCommentDisplayPrefix({
            title: chip.title,
            version: chip.artifactVersion,
            anchor: chip.inlineAnchor,
          })
        : `[@${chip.title}]`,
    )
    .join(' ');
}

export function writeContextDragData(
  dataTransfer: DataTransfer,
  ref: CanvasContextDragRef,
): void {
  dataTransfer.setData(CANVAS_CONTEXT_DRAG_MIME, JSON.stringify(ref));
  dataTransfer.effectAllowed = 'copy';
}

export function hasContextDragTransfer(dataTransfer: DataTransfer | null | undefined): boolean {
  if (!dataTransfer || !dataTransfer.types) return false;
  for (let i = 0; i < dataTransfer.types.length; i += 1) {
    if (dataTransfer.types[i] === CANVAS_CONTEXT_DRAG_MIME) {
      return true;
    }
  }
  return false;
}

export function parseContextDragPayload(raw: string | null | undefined): CanvasContextDragRef | null {
  if (!raw || !raw.trim()) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const obj = parsed as Partial<CanvasContextDragRef>;
    if (
      (obj.kind === 'widget' || obj.kind === 'artifact' || obj.kind === 'zone') &&
      typeof obj.id === 'string' &&
      obj.id.trim().length > 0
    ) {
      return { kind: obj.kind, id: obj.id.trim() };
    }
    return null;
  } catch {
    return null;
  }
}
