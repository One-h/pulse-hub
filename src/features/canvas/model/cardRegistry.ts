import type React from 'react';
import type {
  BusEvent,
  CanvasLayoutItem,
  CardChromeMetrics,
  RenderedBox,
} from '@contracts';
import {
  WIDGET_FRAME_BORDER_PX,
  WIDGET_HEADER_HEIGHT,
} from '@contracts';
import type { ResolvedLocale } from '@shared/i18n';
import type { DesignTokens } from '@shared/theme/tokens';
import type { PinnedSafeInsets, ViewportDimensions } from '../engine/pinnedLayout';
import type { SemanticCardSummaryModel, SemanticCardTone, SemanticZoomLod } from '../engine/semanticZoom';
import type { ResizeCorner, ViewportState } from '../engine/Viewport';

export interface DragPreviewState {
  ids: Set<string>;
  dx: number;
  dy: number;
}

export interface ResizingPreviewState {
  id: string;
  corner: ResizeCorner;
  x: number;
  y: number;
  w: number;
  h: number;
}

export type MinimapCardKind = string;
export type MinimapCardTone =
  | 'danger'
  | 'warning'
  | 'accent'
  | 'success'
  | 'neutral'
  | (string & {});
export type MinimapOffscreenCategory = 'attention' | 'running';

export interface CardLookupContext {
  canvasId?: string;
  locale?: ResolvedLocale;
  locatedCardId?: string | null;
  highlightedIds?: ReadonlySet<string> | Readonly<Record<string, unknown>>;
  /** Optional runtime map keyed by card ID. */
  runtimeById?: Readonly<Record<string, unknown>>;
  /** Lazy getter for runtime map so descriptor memos avoid invalidating on streaming updates. */
  getRuntimeById?: () => Readonly<Record<string, unknown>> | undefined;
  /** Optional card state map keyed by card ID. */
  statesById?: Readonly<Record<string, Record<string, unknown>>>;
  /** Lazy getter for card state map so descriptor memos avoid invalidating on state updates. */
  getStatesById?: () => Readonly<Record<string, Record<string, unknown>>> | undefined;
  /** Optional card ids promoted from pinned state during edge adaptation. */
  originallyPinnedIds?: ReadonlySet<string>;
  /** Include unplaced cards by synthesizing fallback layouts from preferred size (for auto-layout). */
  includeUnplaced?: boolean;
  /** Optional feature-specific context payload. */
  extras?: Readonly<Record<string, unknown>>;
}

export interface CardMeasureContext extends CardLookupContext {
  layoutOverride?: {
    x?: number;
    y?: number;
    dx?: number;
    dy?: number;
    w?: number;
    h?: number;
  };
}

export interface CardPreferredSize {
  w: number;
  h: number;
  minContentH?: number;
}

export interface CardMinimapMeta {
  title: string;
  tone: MinimapCardTone;
  statusDot?: 'danger' | 'warning' | 'accent' | 'success' | null;
  offscreenCategory?: MinimapOffscreenCategory | null;
  attentionRank?: number;
}

export interface CardSemanticMeta {
  title: string;
  badge?: string | null;
  tone: SemanticCardTone;
  summaryModel?: SemanticCardSummaryModel;
}

export interface CardPulseMetadata {
  topics: readonly string[];
  sourceTopics: readonly string[];
}

export interface WheelCardTargetDecision {
  cardId: string | null;
  captureWheel: boolean;
}

export interface PulseTargetResolution {
  targetCardId: string;
  sourceCardId?: string | null;
  canvasId?: string | null;
  deferIfMissing?: boolean;
}

export type PulseTopicResolver = (
  event: BusEvent,
  allKnownCardIds: ReadonlySet<string>,
) => PulseTargetResolution[] | null;

export interface CanvasOverlayAnimationNeed {
  highFreq: boolean;
  throttledIntervalMs?: number;
}

export interface CanvasOverlayPaintEnv {
  ctx: CanvasRenderingContext2D;
  activeCanvasId: string;
  cards: readonly CardDescriptor[];
  screenBoxById: ReadonlyMap<string, RenderedBox>;
  hoveredCardId: string | null;
  selectedCardIds: ReadonlySet<string>;
  viewport: ViewportState;
  viewportAnimating: boolean;
  tokens: DesignTokens;
  nowMs: number;
  reducedMotion: boolean;
  runtimeContext?: Readonly<Record<string, unknown>>;
}

export interface CanvasOverlayDefinition {
  id: string;
  /** Called during canvas paint before active pulse beams are drawn. */
  paint: (env: CanvasOverlayPaintEnv) => void;
  /** Report whether the overlay needs a next animation frame or throttled timer tick. */
  getAnimationNeed?: (env: Omit<CanvasOverlayPaintEnv, 'ctx' | 'screenBoxById'>) => CanvasOverlayAnimationNeed;
  /** Optional imperative subscription (e.g. external store status changes) that triggers a redraw. */
  subscribe?: (
    onInvalidate: () => void,
    runtimeContext?: Readonly<Record<string, unknown>>,
  ) => (() => void) | void;
  /** Reset transient state when switching canvases or toggling reduced motion. */
  reset?: () => void;
}

export interface CardRenderProps<TItem = unknown> {
  descriptor: CardDescriptor<TItem>;
  activeCanvasId: string;
  zoomLod: SemanticZoomLod;
  offscreenCulled: boolean;
  zoneCollapsed: boolean;
  isSelected: boolean;
  isLocateHighlighted: boolean;
  cardPointerEventsEnabled: boolean;
  isCanvasZoomPassThrough: boolean;
  dragPreview: DragPreviewState | null;
  resizingPreview: ResizingPreviewState | null;
  arrivingColor?: string;
  pinnedViewportBounds: {
    viewportSize: ViewportDimensions;
    insets?: Partial<PinnedSafeInsets>;
  };
  registerFrameRef: (cardId: string, node: HTMLDivElement | null) => void;
  onHoverCard: (cardId: string | null, leftId?: string) => void;
  onDiveInCard: (box: RenderedBox) => void;
  onShiftSelectPointerDown: (id: string, e: React.PointerEvent<HTMLDivElement>) => void;
  onActivateCard: (id: string) => void;
  onDragStart: (id: string, e: React.PointerEvent<HTMLDivElement>) => void;
  onResizeStart: (
    layout: CanvasLayoutItem,
    e: React.PointerEvent<HTMLDivElement>,
    corner?: ResizeCorner,
  ) => void;
  onTogglePin?: (cardId: string) => void;
  /** Opaque workspace/feature context forwarded from the app assembly layer. */
  runtimeContext?: Readonly<Record<string, unknown>>;
}

export interface CardDescriptor<TItem = unknown> {
  id: string;
  kind: string;
  canvasId: string;
  layout: CanvasLayoutItem;
  pinned: boolean;
  originallyPinned?: boolean;
  focusPriority: number;
  box: RenderedBox;
  zoneBox: RenderedBox;
  chrome: CardChromeMetrics;
  preferredSize: CardPreferredSize;
  autoLayoutEligible: boolean;
  isActive: boolean;
  topics: readonly string[];
  sourceTopics: readonly string[];
  minimapMeta: CardMinimapMeta;
  semanticMeta: (zoomLevel: SemanticZoomLod) => CardSemanticMeta;
  raw: TItem;
}

export interface CardKindDefinition<
  TItem = unknown,
  TContext extends CardLookupContext = CardLookupContext,
> {
  kind: string;
  /** Higher priority matches first when multiple definitions could match an item. */
  priority?: number;
  /** Higher focusPriority cards take precedence in viewport visibility guard fallback. */
  focusPriority?: number;
  matches: (item: unknown) => item is TItem;
  getId: (item: TItem) => string;
  getLayout: (item: TItem, context?: TContext) => CanvasLayoutItem | null;
  isVisibleOnCanvas?: (item: TItem, canvasId: string, context?: TContext) => boolean;
  isAutoLayoutEligible?: (item: TItem, canvasId: string, context?: TContext) => boolean;
  isArchived?: (item: TItem) => boolean;
  getPreferredSize?: (item: TItem, context?: TContext) => CardPreferredSize;
  getChrome?: (item: TItem, context?: TContext) => CardChromeMetrics;
  measure: (item: TItem, context?: TContext & CardMeasureContext) => RenderedBox;
  zoneBox: (item: TItem, context?: TContext) => RenderedBox;
  minimap: (item: TItem, context?: TContext) => CardMinimapMeta;
  semantic: (
    item: TItem,
    zoomLevel: SemanticZoomLod,
    context?: TContext,
  ) => CardSemanticMeta;
  render: (props: CardRenderProps<TItem>) => React.ReactNode;
  getPulseMetadata?: (item: TItem, context?: TContext) => CardPulseMetadata;
  isActiveForCulling?: (item: TItem, context?: TContext) => boolean;
  editableControlSelector?: string;
  blockedOverlaySelectors?: readonly string[];
  shouldCaptureWheel?: (
    target: Element,
    deltaX: number,
    deltaY: number,
    isZoomGesture: boolean,
  ) => WheelCardTargetDecision | null;
  pulseTopicResolvers?: Readonly<Record<string, PulseTopicResolver>>;
  overlay?: CanvasOverlayDefinition;
}

const DEFAULT_CARD_CHROME: CardChromeMetrics = {
  headerHeight: WIDGET_HEADER_HEIGHT,
  actionBarHeight: 0,
  borderPx: WIDGET_FRAME_BORDER_PX,
};

interface RegisteredKindEntry {
  def: CardKindDefinition<unknown, CardLookupContext>;
  seq: number;
}

const kindRegistry = new Map<string, RegisteredKindEntry>();
const overlayRegistry = new Map<string, CanvasOverlayDefinition>();
const pulseTopicResolverRegistry = new Map<string, PulseTopicResolver>();
let registrationSeq = 0;

function getSortedKinds(): RegisteredKindEntry[] {
  return Array.from(kindRegistry.values()).sort(
    (a, b) => (b.def.priority ?? 0) - (a.def.priority ?? 0) || a.seq - b.seq,
  );
}

export function registerCardKind<
  TItem = unknown,
  TContext extends CardLookupContext = CardLookupContext,
>(definition: CardKindDefinition<TItem, TContext>): () => void {
  const normalizedDef = definition as unknown as CardKindDefinition<unknown, CardLookupContext>;
  const prev = kindRegistry.get(definition.kind);
  const seq = prev ? prev.seq : ++registrationSeq;
  kindRegistry.set(definition.kind, { def: normalizedDef, seq });

  if (definition.overlay) {
    overlayRegistry.set(definition.overlay.id, definition.overlay);
  }
  if (definition.pulseTopicResolvers) {
    for (const [topic, resolver] of Object.entries(definition.pulseTopicResolvers)) {
      pulseTopicResolverRegistry.set(topic, resolver);
    }
  }

  return () => {
    const current = kindRegistry.get(definition.kind);
    if (current?.def === normalizedDef) {
      kindRegistry.delete(definition.kind);
      if (definition.overlay && overlayRegistry.get(definition.overlay.id) === definition.overlay) {
        overlayRegistry.delete(definition.overlay.id);
      }
      if (definition.pulseTopicResolvers) {
        for (const [topic, resolver] of Object.entries(definition.pulseTopicResolvers)) {
          if (pulseTopicResolverRegistry.get(topic) === resolver) {
            pulseTopicResolverRegistry.delete(topic);
          }
        }
      }
    }
  };
}

export function registerCanvasOverlay(overlay: CanvasOverlayDefinition): () => void {
  overlayRegistry.set(overlay.id, overlay);
  return () => {
    if (overlayRegistry.get(overlay.id) === overlay) {
      overlayRegistry.delete(overlay.id);
    }
  };
}

export function getRegisteredCardKinds(): CardKindDefinition[] {
  return getSortedKinds().map((entry) => entry.def);
}

export function getCardKind(kind: string): CardKindDefinition | undefined {
  return kindRegistry.get(kind)?.def;
}

export function findCardKind(item: unknown): CardKindDefinition | undefined {
  for (const entry of getSortedKinds()) {
    if (entry.def.matches(item)) {
      return entry.def;
    }
  }
  return undefined;
}

export function getRegisteredCanvasOverlays(): CanvasOverlayDefinition[] {
  return Array.from(overlayRegistry.values());
}

export function getRegisteredPulseTopicResolvers(): ReadonlyMap<string, PulseTopicResolver> {
  return pulseTopicResolverRegistry;
}

export function getRegisteredEditableControlSelectors(): string[] {
  const selectors: string[] = [];
  for (const entry of getSortedKinds()) {
    if (entry.def.editableControlSelector) {
      selectors.push(entry.def.editableControlSelector);
    }
  }
  return selectors;
}

export function getRegisteredBlockedOverlaySelectors(): string[] {
  const selectors: string[] = [];
  for (const entry of getSortedKinds()) {
    if (entry.def.blockedOverlaySelectors) {
      selectors.push(...entry.def.blockedOverlaySelectors);
    }
  }
  return selectors;
}

export function findMatchingWheelCaptureRule(
  target: Element,
  deltaX: number,
  deltaY: number,
  isZoomGesture: boolean,
): WheelCardTargetDecision | null {
  for (const entry of getSortedKinds()) {
    const result = entry.def.shouldCaptureWheel?.(target, deltaX, deltaY, isZoomGesture);
    if (result) {
      return result;
    }
  }
  return null;
}

export function clearCardKindRegistryForTests(): void {
  kindRegistry.clear();
  overlayRegistry.clear();
  pulseTopicResolverRegistry.clear();
  registrationSeq = 0;
}

function resolveCardDescriptorWithDef<TItem = unknown>(
  def: CardKindDefinition<unknown, CardLookupContext>,
  item: TItem,
  context?: CardMeasureContext,
): CardDescriptor<TItem> | null {
  if (def.isArchived?.(item)) return null;

  const layout = def.getLayout(item, context);
  if (!layout) return null;

  const id = def.getId(item);
  const canvasId = layout.canvasId || context?.canvasId || 'default';
  const chrome = def.getChrome ? def.getChrome(item, context) : DEFAULT_CARD_CHROME;
  const preferredSize = def.getPreferredSize
    ? def.getPreferredSize(item, context)
    : { w: layout.w, h: layout.h };
  const box = def.measure(item, context);
  const zoneBox = def.zoneBox(item, context);
  const pulseMeta = def.getPulseMetadata
    ? def.getPulseMetadata(item, context)
    : { topics: [], sourceTopics: [] };
  const minimapMeta = def.minimap(item, context);
  const autoLayoutEligible = def.isAutoLayoutEligible
    ? def.isAutoLayoutEligible(item, canvasId, context)
    : !layout.pinned && layout.visible !== false;
  const isActive = def.isActiveForCulling ? def.isActiveForCulling(item, context) : false;

  return {
    id,
    kind: def.kind,
    canvasId,
    layout: layout.canvasId === canvasId ? layout : { ...layout, canvasId },
    pinned: Boolean(layout.pinned),
    originallyPinned: context?.originallyPinnedIds?.has(id),
    focusPriority: def.focusPriority ?? 0,
    box,
    zoneBox,
    chrome,
    preferredSize,
    autoLayoutEligible,
    isActive,
    topics: pulseMeta.topics,
    sourceTopics: pulseMeta.sourceTopics,
    minimapMeta,
    semanticMeta: (zoomLevel: SemanticZoomLod) => def.semantic(item, zoomLevel, context),
    raw: item,
  };
}

export function resolveCardDescriptor<TItem = unknown>(
  item: TItem,
  context?: CardMeasureContext,
): CardDescriptor<TItem> | null {
  const def = findCardKind(item);
  if (!def) return null;
  return resolveCardDescriptorWithDef(def, item, context);
}

export function resolveCardDescriptors(
  items: readonly unknown[],
  context?: CardMeasureContext & { filterVisibleOnCanvas?: boolean },
): CardDescriptor[] {
  const out: CardDescriptor[] = [];
  const targetCanvasId = context?.canvasId ?? 'default';

  const shouldFilterVisible = context?.filterVisibleOnCanvas ?? !context?.includeUnplaced;

  for (const item of items) {
    const def = findCardKind(item);
    if (!def) continue;
    if (def.isArchived?.(item)) continue;
    if (shouldFilterVisible) {
      const visible = def.isVisibleOnCanvas
        ? def.isVisibleOnCanvas(item, targetCanvasId, context)
        : (() => {
            const l = def.getLayout(item, context);
            return Boolean(l && l.visible && l.canvasId === targetCanvasId);
          })();
      if (!visible) continue;
    }
    const descriptor = resolveCardDescriptorWithDef(def, item, context);
    if (descriptor) {
      out.push(descriptor);
    }
  }
  return out;
}

export function measureDescriptorWithOverride(
  descriptor: CardDescriptor,
  override?: CardMeasureContext['layoutOverride'],
  context?: CardLookupContext,
): RenderedBox {
  if (!override) return descriptor.box;
  const def = getCardKind(descriptor.kind);
  if (def) {
    return def.measure(descriptor.raw, {
      ...context,
      canvasId: descriptor.canvasId,
      layoutOverride: override,
    });
  }
  const x = (override.x ?? descriptor.layout.x) + (override.dx ?? 0);
  const y = (override.y ?? descriptor.layout.y) + (override.dy ?? 0);
  const w = override.w ?? descriptor.layout.w;
  const h = Math.max(descriptor.preferredSize.minContentH ?? 0, override.h ?? descriptor.layout.h);
  return {
    x,
    y,
    width: w + descriptor.chrome.borderPx,
    height: h + descriptor.chrome.headerHeight + descriptor.chrome.actionBarHeight + descriptor.chrome.borderPx,
  };
}
