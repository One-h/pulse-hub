import type {
  BusEvent,
  CanvasInfo,
  CanvasLayoutItem,
  RenderedBox,
  WidgetPackage,
} from '@contracts';
import type { WidgetBundleDto } from '../../../canvas-runtime/canvasSync'; // TODO(#378)
import {
  getCurrentLocale,
  getDictionary,
  resolveCanvasDisplayName,
  resolveWidgetName,
  type ResolvedLocale,
} from '@shared/i18n';
import { ARTIFACT_SOURCE_BAR_HEIGHT } from './artifactDeliverables';
import { computeRenderedBox } from '../../../canvas-runtime/cardGeometry'; // TODO(#378)
import type { ViewportState } from '../../../canvas-runtime/Viewport'; // TODO(#378)
import {
  isBoxVisibleInViewport,
  type ViewportVisibilityOptions,
} from '../../../canvas-runtime/viewportVisibilityGuard'; // TODO(#378)

export const ARTIFACT_WIDGET_ID_PREFIX = 'com.pulsehub.artifact.';
export const OFFSCREEN_ARTIFACT_TOAST_KEY = 'offscreen-artifact-delivered';
export const OFFSCREEN_ARTIFACT_BURST_WINDOW_MS = 4000;
export const ARTIFACT_LOCATE_HIGHLIGHT_MS = 2200;

export function isArtifactWidgetId(widgetId: string | null | undefined): boolean {
  return typeof widgetId === 'string' && widgetId.startsWith(ARTIFACT_WIDGET_ID_PREFIX);
}

/**
 * Compute outer frame `RenderedBox` for a widget card, accounting for the extra
 * `ARTIFACT_SOURCE_BAR_HEIGHT` chrome bar rendered on deliverable artifact cards.
 */
export function computeArtifactCardRenderedBox(
  layout: Pick<CanvasLayoutItem, 'x' | 'y' | 'w' | 'h'>,
  pkg?: Pick<WidgetPackage, 'manifest'> | null,
): RenderedBox {
  const base = computeRenderedBox(layout, pkg);
  const hasArtifactChrome = Boolean(pkg?.manifest.artifact) || (pkg == null);
  return hasArtifactChrome
    ? { ...base, height: base.height + ARTIFACT_SOURCE_BAR_HEIGHT }
    : base;
}

export interface ParsedNewArtifactDeliveryEvent {
  widgetId: string;
  artifactId: string;
  canvasId: string | null;
  sourceSessionId: string | null;
  titleHint: string | null;
  deliveredAt: number;
}

function asRecord(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  return raw as Record<string, unknown>;
}

/**
 * Parse a `hub.widget.updated` Event Bus message and return delivery metadata
 * ONLY when it represents a brand-new `com.pulsehub.artifact.*` card creation.
 *
 * Strictly excludes:
 * - `hub.graph.patched` and all non-`hub.widget.updated` topics
 * - Non-artifact widgets
 * - In-place `v2/v3` artifact upgrades (`updated === true` or `version > 1`)
 * - UI live-mode toggles / promotions (`source: ui:artifact.*`, `activated`, `paused`, `promoted`)
 */
export function parseNewArtifactDeliveryEvent(
  event: BusEvent,
): ParsedNewArtifactDeliveryEvent | null {
  if (event.topic !== 'hub.widget.updated') {
    return null;
  }
  if (typeof event.source === 'string' && event.source.startsWith('ui:artifact.')) {
    return null;
  }
  const payload = asRecord(event.payload);
  if (!payload) {
    return null;
  }

  const widgetId = typeof payload.widgetId === 'string' ? payload.widgetId.trim() : '';
  if (!isArtifactWidgetId(widgetId)) {
    return null;
  }

  if (
    payload.updated === true ||
    payload.activated === true ||
    payload.paused === true ||
    payload.promoted === true
  ) {
    return null;
  }

  if (typeof payload.version === 'number' && Number.isFinite(payload.version) && payload.version > 1) {
    return null;
  }

  const rawArtifactId =
    typeof payload.artifactId === 'string' && payload.artifactId.trim().length > 0
      ? payload.artifactId.trim()
      : widgetId.slice(ARTIFACT_WIDGET_ID_PREFIX.length);

  const canvasId =
    typeof payload.canvasId === 'string' && payload.canvasId.trim().length > 0
      ? payload.canvasId.trim()
      : null;

  const sourceSessionId =
    typeof payload.sourceSessionId === 'string' && payload.sourceSessionId.trim().length > 0
      ? payload.sourceSessionId.trim()
      : null;

  const titleHint =
    typeof payload.title === 'string' && payload.title.trim().length > 0
      ? payload.title.trim()
      : null;

  return {
    widgetId,
    artifactId: rawArtifactId,
    canvasId,
    sourceSessionId,
    titleHint,
    deliveredAt: typeof event.ts === 'number' && Number.isFinite(event.ts) ? event.ts : Date.now(),
  };
}

/**
 * Extract valid `CanvasLayoutItem` entries from a `hub.layout.updated` bus event.
 */
export function extractLayoutItemsFromBusEvent(event: BusEvent): CanvasLayoutItem[] {
  if (event.topic !== 'hub.layout.updated') {
    return [];
  }
  const payload = asRecord(event.payload);
  if (!payload || !Array.isArray(payload.items)) {
    return [];
  }
  const fallbackCanvasId =
    typeof payload.canvasId === 'string' && payload.canvasId.trim().length > 0
      ? payload.canvasId.trim()
      : 'default';

  const result: CanvasLayoutItem[] = [];
  for (const raw of payload.items) {
    const item = asRecord(raw);
    if (!item) continue;
    const widgetId = typeof item.widgetId === 'string' ? item.widgetId.trim() : '';
    if (
      !widgetId ||
      typeof item.x !== 'number' ||
      !Number.isFinite(item.x) ||
      typeof item.y !== 'number' ||
      !Number.isFinite(item.y) ||
      typeof item.w !== 'number' ||
      !Number.isFinite(item.w) ||
      typeof item.h !== 'number' ||
      !Number.isFinite(item.h)
    ) {
      continue;
    }
    const cid =
      typeof item.canvasId === 'string' && item.canvasId.trim().length > 0
        ? item.canvasId.trim()
        : fallbackCanvasId;
    result.push({
      canvasId: cid,
      widgetId,
      x: item.x,
      y: item.y,
      w: item.w,
      h: item.h,
      visible: item.visible !== false,
      zIndex: typeof item.zIndex === 'number' && Number.isFinite(item.zIndex) ? item.zIndex : 1,
      pinned: Boolean(item.pinned),
    });
  }
  return result;
}

/**
 * Extract the deleted widgetId from a `hub.widget.deleted` bus event.
 */
export function extractDeletedWidgetIdFromBusEvent(event: BusEvent): string | null {
  if (event.topic !== 'hub.widget.deleted') {
    return null;
  }
  const payload = asRecord(event.payload);
  if (!payload) return null;
  const raw =
    typeof payload.widgetId === 'string'
      ? payload.widgetId
      : typeof payload.id === 'string'
        ? payload.id
        : '';
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export type ArtifactVisibilityEvaluationReason =
  | 'window_hidden'
  | 'cross_canvas'
  | 'not_visible_layout'
  | 'pinned'
  | 'in_viewport'
  | 'offscreen';

export interface ArtifactVisibilityEvaluation {
  shouldPrompt: boolean;
  reason: ArtifactVisibilityEvaluationReason;
  isCrossCanvas: boolean;
  targetCanvasId: string;
  renderedBox: RenderedBox | null;
}

export interface EvaluateArtifactVisibilityParams {
  targetCanvasId: string;
  activeCanvasId: string;
  layout: CanvasLayoutItem | null | undefined;
  pkg?: Pick<WidgetPackage, 'manifest'> | null;
  viewport: ViewportState;
  containerSize: { width: number; height: number };
  windowHidden: boolean;
  visibilityOptions?: ViewportVisibilityOptions;
}

/**
 * Determine whether a newly delivered artifact card requires an offscreen locate toast.
 *
 * Reuses `isBoxVisibleInViewport` from `#219` (`viewportVisibilityGuard.ts`) so visibility
 * intersection thresholds and dock-free safe insets stay 100% consistent across the app.
 */
export function evaluateNewArtifactVisibility({
  targetCanvasId,
  activeCanvasId,
  layout,
  pkg,
  viewport,
  containerSize,
  windowHidden,
  visibilityOptions,
}: EvaluateArtifactVisibilityParams): ArtifactVisibilityEvaluation {
  const normalizedTarget = targetCanvasId.trim() || 'default';
  const normalizedActive = activeCanvasId.trim() || 'default';
  const isCrossCanvas = normalizedTarget !== normalizedActive;
  const renderedBox = layout ? computeArtifactCardRenderedBox(layout, pkg) : null;

  if (windowHidden) {
    return {
      shouldPrompt: false,
      reason: 'window_hidden',
      isCrossCanvas,
      targetCanvasId: normalizedTarget,
      renderedBox,
    };
  }

  if (isCrossCanvas) {
    return {
      shouldPrompt: true,
      reason: 'cross_canvas',
      isCrossCanvas: true,
      targetCanvasId: normalizedTarget,
      renderedBox,
    };
  }

  if (!layout || !layout.visible) {
    return {
      shouldPrompt: false,
      reason: 'not_visible_layout',
      isCrossCanvas: false,
      targetCanvasId: normalizedTarget,
      renderedBox: null,
    };
  }

  if (layout.pinned) {
    return {
      shouldPrompt: false,
      reason: 'pinned',
      isCrossCanvas: false,
      targetCanvasId: normalizedTarget,
      renderedBox,
    };
  }

  const visibleInViewport =
    renderedBox !== null &&
    isBoxVisibleInViewport(renderedBox, viewport, containerSize, visibilityOptions);

  if (visibleInViewport) {
    return {
      shouldPrompt: false,
      reason: 'in_viewport',
      isCrossCanvas: false,
      targetCanvasId: normalizedTarget,
      renderedBox,
    };
  }

  return {
    shouldPrompt: true,
    reason: 'offscreen',
    isCrossCanvas: false,
    targetCanvasId: normalizedTarget,
    renderedBox,
  };
}

export function resolveArtifactDisplayTitle(
  bundle: WidgetBundleDto | null | undefined,
  fallback: { titleHint?: string | null; artifactId?: string | null; widgetId: string },
  locale: ResolvedLocale = getCurrentLocale(),
): string {
  if (bundle) {
    const resolved = resolveWidgetName(bundle.package.manifest, locale).trim();
    if (resolved) return resolved;
  }
  if (fallback.titleHint && fallback.titleHint.trim().length > 0) {
    return fallback.titleHint.trim();
  }
  if (fallback.artifactId && fallback.artifactId.trim().length > 0) {
    return fallback.artifactId.trim();
  }
  return fallback.widgetId.startsWith(ARTIFACT_WIDGET_ID_PREFIX)
    ? fallback.widgetId.slice(ARTIFACT_WIDGET_ID_PREFIX.length)
    : fallback.widgetId;
}

export interface FormatOffscreenArtifactToastCopyParams {
  title: string;
  isCrossCanvas: boolean;
  targetCanvasId: string;
  canvases: readonly CanvasInfo[];
  burstCount: number;
  locale?: ResolvedLocale;
}

export interface OffscreenArtifactToastCopy {
  message: string;
  actionLabel: string;
  actionAriaLabel: string;
}

export function formatOffscreenArtifactToastCopy({
  title,
  isCrossCanvas,
  targetCanvasId,
  canvases,
  burstCount,
  locale = getCurrentLocale(),
}: FormatOffscreenArtifactToastCopyParams): OffscreenArtifactToastCopy {
  const toasts = getDictionary(locale).toasts;
  let message: string;
  if (burstCount > 1) {
    message = toasts.artifactDeliveredBurst(title, burstCount);
  } else if (isCrossCanvas) {
    const canvasInfo = canvases.find((c) => c.id === targetCanvasId);
    const canvasName = canvasInfo
      ? resolveCanvasDisplayName(canvasInfo, locale)
      : targetCanvasId;
    message = toasts.artifactDeliveredOtherCanvas(title, canvasName);
  } else {
    message = toasts.artifactDeliveredOffscreen(title);
  }

  return {
    message,
    actionLabel: toasts.artifactDeliveredLocateBtn,
    actionAriaLabel: toasts.artifactDeliveredLocateAria(title),
  };
}
