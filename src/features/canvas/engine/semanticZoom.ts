import type React from 'react';
import type { RenderedBox } from '@contracts';
import {
  computeCenterOnBoxViewport,
  FIT_MIN_SCALE,
  MAX_SCALE,
  MIN_SCALE,
  type FitToViewOptions,
  type ViewportState,
} from './Viewport';

export type SemanticZoomLod = 'detail' | 'summary' | 'overview';
export type SemanticCardTone =
  | 'accent'
  | 'warning'
  | 'danger'
  | 'success'
  | 'neutral'
  | (string & {});
export type SemanticCardCategory = string;
export type SemanticIconKind = string;

export const SEMANTIC_ZOOM_DETAIL_DEFAULT_MIN = 0.55;
export const SEMANTIC_ZOOM_DETAIL_EXIT_BELOW = 0.52;
export const SEMANTIC_ZOOM_DETAIL_ENTER_ABOVE = 0.56;

export const SEMANTIC_ZOOM_SUMMARY_DEFAULT_MIN = 0.28;
export const SEMANTIC_ZOOM_OVERVIEW_ENTER_BELOW = 0.26;
export const SEMANTIC_ZOOM_OVERVIEW_EXIT_ABOVE = 0.3;

export interface SemanticZoomCompensation {
  lod: SemanticZoomLod;
  scale: number;
  titleFontPx: number;
  summaryFontPx: number;
  badgeFontPx: number;
  metricFontPx: number;
  iconPx: number;
  paddingPx: number;
}

export interface SemanticCardSummaryModel {
  category: SemanticCardCategory;
  tone: SemanticCardTone;
  iconKind: SemanticIconKind;
  /** Optional custom icon node provided by the registered card kind. */
  icon?: React.ReactNode;
  title: string;
  badgeLabel: string | null;
  secondaryBadgeLabel: string | null;
  summaryText: string;
  primaryMetricValue: string | null;
  primaryMetricLabel: string | null;
  metaText: string | null;
}

function clampNumber(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function round2(value: number): number {
  const rounded = Math.round(value * 100) / 100;
  return rounded === 0 ? 0 : rounded;
}

/**
 * Resolve the current semantic zoom LOD tier (`detail` / `summary` / `overview`)
 * with hysteresis around boundaries to prevent flickering while zooming near cutoffs.
 */
export function resolveSemanticZoomLod(
  scale: number,
  previousLod?: SemanticZoomLod,
): SemanticZoomLod {
  if (!Number.isFinite(scale) || scale <= 0) {
    return previousLod ?? 'detail';
  }

  if (!previousLod) {
    if (scale >= SEMANTIC_ZOOM_DETAIL_DEFAULT_MIN) return 'detail';
    if (scale >= SEMANTIC_ZOOM_SUMMARY_DEFAULT_MIN) return 'summary';
    return 'overview';
  }

  switch (previousLod) {
    case 'detail':
      if (scale < SEMANTIC_ZOOM_OVERVIEW_ENTER_BELOW) return 'overview';
      if (scale < SEMANTIC_ZOOM_DETAIL_EXIT_BELOW) return 'summary';
      return 'detail';
    case 'summary':
      if (scale > SEMANTIC_ZOOM_DETAIL_ENTER_ABOVE) return 'detail';
      if (scale < SEMANTIC_ZOOM_OVERVIEW_ENTER_BELOW) return 'overview';
      return 'summary';
    case 'overview':
      if (scale > SEMANTIC_ZOOM_DETAIL_ENTER_ABOVE) return 'detail';
      if (scale > SEMANTIC_ZOOM_OVERVIEW_EXIT_ABOVE) return 'summary';
      return 'overview';
  }
}

/**
 * Compute clamped inverse-scale typography & spacing metrics for summary / overview LODs
 * so labels remain crisp at 12%–55% zoom without overflowing compact card bounds.
 */
export function computeSemanticZoomCompensation(
  scale: number,
  lod: SemanticZoomLod,
  cardSize?: { width?: number; height?: number },
): SemanticZoomCompensation {
  const safeScale =
    Number.isFinite(scale) && scale > 0
      ? clampNumber(scale, Math.min(FIT_MIN_SCALE, MIN_SCALE), MAX_SCALE)
      : 1;

  if (lod === 'detail') {
    return {
      lod,
      scale: safeScale,
      titleFontPx: 13,
      summaryFontPx: 12,
      badgeFontPx: 10,
      metricFontPx: 22,
      iconPx: 16,
      paddingPx: 12,
    };
  }

  const cardH =
    typeof cardSize?.height === 'number' && Number.isFinite(cardSize.height) && cardSize.height > 0
      ? cardSize.height
      : null;

  if (lod === 'summary') {
    const rawMetric = clampNumber(round2(19 / safeScale), 24, 54);
    const metricFontPx = cardH
      ? round2(Math.min(rawMetric, Math.max(20, cardH * 0.25)))
      : rawMetric;
    const rawTitle = clampNumber(round2(13.5 / safeScale), 18, 44);
    const titleFontPx = cardH
      ? round2(Math.min(rawTitle, Math.max(18, cardH * 0.2)))
      : rawTitle;
    return {
      lod,
      scale: safeScale,
      titleFontPx,
      summaryFontPx: clampNumber(round2(11.5 / safeScale), 14, 34),
      badgeFontPx: clampNumber(round2(10 / safeScale), 12, 26),
      metricFontPx,
      iconPx: clampNumber(round2(15 / safeScale), 18, 38),
      paddingPx: clampNumber(round2(10 / safeScale), 12, 26),
    };
  }

  // 'overview' (L3 bird's-eye kanban tile)
  const rawOverviewTitle = clampNumber(round2(11.5 / safeScale), 30, 74);
  const titleFontPx = cardH
    ? round2(Math.min(rawOverviewTitle, Math.max(28, cardH * 0.34)))
    : rawOverviewTitle;
  const rawOverviewIcon = clampNumber(round2(14 / safeScale), 26, 56);
  const iconPx = cardH
    ? round2(Math.min(rawOverviewIcon, Math.max(22, cardH * 0.28)))
    : rawOverviewIcon;

  return {
    lod,
    scale: safeScale,
    titleFontPx,
    summaryFontPx: 0,
    badgeFontPx: 0,
    metricFontPx: 0,
    iconPx,
    paddingPx: clampNumber(round2(9 / safeScale), 12, 26),
  };
}

/**
 * Compute the target viewport for double-clicking a card in `summary` or `overview` LOD:
 * smoothly centers on the card inside the dock-free safe area at `1.0x` (or the largest
 * safe scale that fits the whole card inside the viewport).
 */
export function computeDiveInViewport(
  box: RenderedBox,
  containerSize: { width: number; height: number },
  options: FitToViewOptions = {},
): ViewportState {
  return computeCenterOnBoxViewport(
    box,
    containerSize,
    { offsetX: 0, offsetY: 0, scale: 1 },
    {
      ...options,
      minComfortScale: 1.0,
      maxComfortScale: 1.0,
    },
  );
}
