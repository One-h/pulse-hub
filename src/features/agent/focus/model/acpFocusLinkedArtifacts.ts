import type { WidgetArtifactKind, WidgetArtifactMeta } from '@contracts';
import type { WidgetBundleDto } from '../../../../canvas-runtime/canvasSync'; // TODO(#378)
import { getArtifactLiveStatus, getLinkedArtifactsForSession } from '@features/artifacts';

export const ACP_FOCUS_SPLIT_BREAKPOINT_PX = 1080;
export const ACP_FOCUS_MIN_LEFT_PX = 360;
export const ACP_FOCUS_MIN_RIGHT_PX = 380;
export const ACP_FOCUS_DIVIDER_PX = 8;
export const ACP_FOCUS_DEFAULT_SPLIT_RATIO = 0.44;
export const ACP_FOCUS_STORED_MIN_RATIO = 0.25;
export const ACP_FOCUS_STORED_MAX_RATIO = 0.75;

export const ACP_FOCUS_SPLIT_OPEN_STORAGE_KEY = 'pulse-hub:acp-focus:split-open';
export const ACP_FOCUS_SPLIT_RATIO_STORAGE_KEY = 'pulse-hub:acp-focus:split-ratio';

export type AcpFocusLayoutMode = 'split' | 'tabs';
export type AcpFocusNarrowTab = 'chat' | 'artifact';
export type AcpFocusPillLiveBadgeKind = 'live' | 'pending' | null;

export interface AcpFocusSplitClampOptions {
  minLeftPx?: number;
  minRightPx?: number;
  dividerPx?: number;
}

function readPositiveFiniteNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
}

function extractGraphLastStepTs(state: Record<string, unknown> | null | undefined): number {
  if (!state || typeof state !== 'object') return 0;
  const graph = state.graph;
  if (!graph || typeof graph !== 'object' || Array.isArray(graph)) return 0;
  const projection = (graph as Record<string, unknown>).projection;
  if (!projection || typeof projection !== 'object' || Array.isArray(projection)) return 0;
  const lastStep = (projection as Record<string, unknown>).lastStep;
  if (!lastStep || typeof lastStep !== 'object' || Array.isArray(lastStep)) return 0;
  return readPositiveFiniteNumber((lastStep as Record<string, unknown>).ts);
}

/**
 * Derive the most recent known update timestamp (epoch ms) for an artifact bundle,
 * combining state persistence timestamps, live pulse timestamps, graph last-step timestamps,
 * and optional external runtime update timestamps.
 */
export function getArtifactUpdatedAt(
  bundle: Pick<WidgetBundleDto, 'package' | 'state' | 'config'>,
  runtimeUpdatedAt?: number,
): number {
  const rawState = bundle.state?.state;
  const stateObj =
    rawState && typeof rawState === 'object' && !Array.isArray(rawState)
      ? (rawState as Record<string, unknown>)
      : null;
  return Math.max(
    readPositiveFiniteNumber(runtimeUpdatedAt),
    readPositiveFiniteNumber(bundle.state?.updatedAt),
    readPositiveFiniteNumber(stateObj?.lastUpdatedAt),
    readPositiveFiniteNumber(stateObj?.livePulseTs),
    extractGraphLastStepTs(stateObj),
    readPositiveFiniteNumber(bundle.config?.updatedAt),
  );
}

/**
 * Collect all non-archived artifacts linked to `sessionId` (`manifest.artifact.sourceSessionId === sessionId`),
 * sorted descending by most recent update time, with deterministic tie-breakers (higher artifact version
 * first, then stable widget ID).
 */
export function collectLinkedArtifactsForFocus(
  bundles: readonly WidgetBundleDto[],
  sessionId: string,
  runtimeTimestamps?: Readonly<Record<string, number>>,
): WidgetBundleDto[] {
  const linked = getLinkedArtifactsForSession(bundles, sessionId, { includeArchived: false });
  if (linked.length <= 1) return linked;

  const scored = linked.map((bundle, index) => ({
    bundle,
    index,
    updatedAt: getArtifactUpdatedAt(bundle, runtimeTimestamps?.[bundle.package.manifest.id]),
    version: bundle.package.manifest.artifact?.version ?? 0,
  }));

  scored.sort((a, b) => {
    if (b.updatedAt !== a.updatedAt) return b.updatedAt - a.updatedAt;
    if (b.version !== a.version) return b.version - a.version;
    return a.index - b.index;
  });

  return scored.map((entry) => entry.bundle);
}

/**
 * Determine the micro-badge for live monitoring status on a linked-artifact pill:
 * - `'live'` when actively monitoring (`liveStatus === 'active'`)
 * - `'pending'` when awaiting user approval (`liveStatus === 'pending_approval'`)
 * - `null` otherwise
 */
export function getArtifactPillLiveBadge(
  artifact: WidgetArtifactMeta | null | undefined,
): AcpFocusPillLiveBadgeKind {
  const status = getArtifactLiveStatus(artifact);
  if (status === 'active') return 'live';
  if (status === 'pending_approval') return 'pending';
  return null;
}

/**
 * Reconcile the selected artifact ID against the latest linked artifact list.
 * Preserves the user's current selection if still present; otherwise, when
 * `previousOrderedIds` is provided, steps smoothly to the nearest adjacent
 * artifact (next item at the same index first, or previous item if the deleted
 * entry was the tail); otherwise falls back to the most recently updated item.
 */
export function reconcileSelectedArtifactId(
  currentSelectedId: string | null,
  linkedArtifacts: readonly WidgetBundleDto[],
  previousOrderedIds?: readonly string[],
): string | null {
  if (linkedArtifacts.length === 0) return null;
  if (
    currentSelectedId &&
    linkedArtifacts.some((bundle) => bundle.package.manifest.id === currentSelectedId)
  ) {
    return currentSelectedId;
  }
  if (currentSelectedId && previousOrderedIds && previousOrderedIds.length > 0) {
    const prevIndex = previousOrderedIds.indexOf(currentSelectedId);
    if (prevIndex >= 0) {
      const remainingIds = new Set(linkedArtifacts.map((bundle) => bundle.package.manifest.id));
      for (let i = prevIndex + 1; i < previousOrderedIds.length; i += 1) {
        const candidate = previousOrderedIds[i];
        if (candidate && remainingIds.has(candidate)) {
          return candidate;
        }
      }
      for (let i = prevIndex - 1; i >= 0; i -= 1) {
        const candidate = previousOrderedIds[i];
        if (candidate && remainingIds.has(candidate)) {
          return candidate;
        }
      }
    }
  }
  return linkedArtifacts[0]?.package.manifest.id ?? null;
}

/**
 * Reconcile both selected artifact and split-pane visibility after linked artifacts change.
 * Collapses the split pane and resets narrow tab state when the final artifact is removed.
 */
export function resolveFocusSplitAfterArtifactsChange(params: {
  prevCount: number;
  nextArtifacts: readonly WidgetBundleDto[];
  currentSelectedId: string | null;
  previousOrderedIds?: readonly string[];
  splitOpen: boolean;
  narrowActiveTab: AcpFocusNarrowTab;
}): {
  selectedWidgetId: string | null;
  splitOpen: boolean;
  narrowActiveTab: AcpFocusNarrowTab;
} {
  const selectedWidgetId = reconcileSelectedArtifactId(
    params.currentSelectedId,
    params.nextArtifacts,
    params.previousOrderedIds,
  );
  if (params.prevCount > 0 && params.nextArtifacts.length === 0) {
    return {
      selectedWidgetId: null,
      splitOpen: false,
      narrowActiveTab: 'chat',
    };
  }
  return {
    selectedWidgetId,
    splitOpen: params.splitOpen,
    narrowActiveTab: params.narrowActiveTab,
  };
}

/**
 * Identify newly delivered linked artifacts compared to the previously observed set.
 */
export function detectNewLinkedArtifactIds(
  previousWidgetIds: ReadonlySet<string>,
  nextLinkedArtifacts: readonly WidgetBundleDto[],
): string[] {
  const newlyDelivered: string[] = [];
  for (const bundle of nextLinkedArtifacts) {
    const id = bundle.package.manifest.id;
    if (!previousWidgetIds.has(id)) {
      newlyDelivered.push(id);
    }
  }
  return newlyDelivered;
}

/**
 * Resolve responsive presentation mode for ACP Focus workspace:
 * - `viewportWidth >= 1080` -> `'split'` (side-by-side chat + artifact)
 * - `viewportWidth < 1080` -> `'tabs'` (in-modal Chat | Artifact tab switch)
 */
export function resolveAcpFocusLayoutMode(viewportWidth: number): AcpFocusLayoutMode {
  if (!Number.isFinite(viewportWidth)) return 'split';
  return viewportWidth >= ACP_FOCUS_SPLIT_BREAKPOINT_PX ? 'split' : 'tabs';
}

/**
 * Clamp left-pane split ratio so both the left chat pane (`>= minLeftPx`) and
 * right artifact pane (`>= minRightPx`) respect safe minimum widths.
 */
export function clampAcpFocusSplitRatio(
  ratio: number,
  containerWidth: number,
  options?: AcpFocusSplitClampOptions,
): number {
  const minLeftPx = options?.minLeftPx ?? ACP_FOCUS_MIN_LEFT_PX;
  const minRightPx = options?.minRightPx ?? ACP_FOCUS_MIN_RIGHT_PX;
  const dividerPx = options?.dividerPx ?? ACP_FOCUS_DIVIDER_PX;
  const safeRatio = Number.isFinite(ratio) ? ratio : ACP_FOCUS_DEFAULT_SPLIT_RATIO;

  if (!Number.isFinite(containerWidth) || containerWidth <= dividerPx) {
    return Math.min(ACP_FOCUS_STORED_MAX_RATIO, Math.max(ACP_FOCUS_STORED_MIN_RATIO, safeRatio));
  }

  const usableWidth = containerWidth - dividerPx;
  const minTotal = minLeftPx + minRightPx;
  if (usableWidth <= minTotal) {
    return minTotal > 0 ? minLeftPx / minTotal : ACP_FOCUS_DEFAULT_SPLIT_RATIO;
  }

  const minRatio = minLeftPx / usableWidth;
  const maxRatio = 1 - minRightPx / usableWidth;
  return Math.min(maxRatio, Math.max(minRatio, safeRatio));
}

/**
 * Compute clamped split ratio from a horizontal pointer coordinate relative to the split container.
 */
export function computeAcpFocusSplitRatioFromPointer(
  pointerClientX: number,
  containerLeft: number,
  containerWidth: number,
  options?: AcpFocusSplitClampOptions,
): number {
  const dividerPx = options?.dividerPx ?? ACP_FOCUS_DIVIDER_PX;
  const usableWidth = Math.max(1, containerWidth - dividerPx);
  const rawRatio = (pointerClientX - containerLeft - dividerPx / 2) / usableWidth;
  return clampAcpFocusSplitRatio(rawRatio, containerWidth, options);
}

/**
 * Find a matching linked artifact bundle by `widgetId` or `artifactId`.
 */
export function findLinkedArtifactByRef(
  linkedArtifacts: readonly WidgetBundleDto[],
  widgetId: string | null | undefined,
  artifactId?: string | null,
): WidgetBundleDto | null {
  const cleanWidgetId = widgetId?.trim();
  if (cleanWidgetId) {
    const exact = linkedArtifacts.find((b) => b.package.manifest.id === cleanWidgetId);
    if (exact) return exact;
  }
  const cleanArtifactId = artifactId?.trim();
  if (cleanArtifactId) {
    const byArtifactId = linkedArtifacts.find(
      (b) => b.package.manifest.artifact?.artifactId === cleanArtifactId,
    );
    if (byArtifactId) return byArtifactId;
  }
  return null;
}

export function loadAcpFocusSplitOpenPreference(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.localStorage.getItem(ACP_FOCUS_SPLIT_OPEN_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

export function saveAcpFocusSplitOpenPreference(open: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(ACP_FOCUS_SPLIT_OPEN_STORAGE_KEY, open ? 'true' : 'false');
  } catch {
    // Ignore storage quota or private mode errors
  }
}

export function loadAcpFocusSplitRatioPreference(): number {
  if (typeof window === 'undefined') return ACP_FOCUS_DEFAULT_SPLIT_RATIO;
  try {
    const raw = window.localStorage.getItem(ACP_FOCUS_SPLIT_RATIO_STORAGE_KEY);
    if (!raw) return ACP_FOCUS_DEFAULT_SPLIT_RATIO;
    const parsed = Number.parseFloat(raw);
    if (!Number.isFinite(parsed)) return ACP_FOCUS_DEFAULT_SPLIT_RATIO;
    return Math.min(ACP_FOCUS_STORED_MAX_RATIO, Math.max(ACP_FOCUS_STORED_MIN_RATIO, parsed));
  } catch {
    return ACP_FOCUS_DEFAULT_SPLIT_RATIO;
  }
}

export function saveAcpFocusSplitRatioPreference(ratio: number): void {
  if (typeof window === 'undefined' || !Number.isFinite(ratio)) return;
  try {
    const bounded = Math.min(
      ACP_FOCUS_STORED_MAX_RATIO,
      Math.max(ACP_FOCUS_STORED_MIN_RATIO, ratio),
    );
    window.localStorage.setItem(ACP_FOCUS_SPLIT_RATIO_STORAGE_KEY, bounded.toFixed(4));
  } catch {
    // Ignore storage quota or private mode errors
  }
}

export type AcpFocusArtifactKindLabelMap = Record<WidgetArtifactKind, string>;
