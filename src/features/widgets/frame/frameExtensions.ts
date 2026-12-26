import type React from 'react';
import type { CanvasLayoutItem, WidgetBundle } from '@contracts';
import type { SemanticCardSummaryModel } from '@features/canvas';
import type { ResolvedLocale } from '@shared/i18n';

export interface WidgetFrameExtensionContext {
  bundle: WidgetBundle & { layout: CanvasLayoutItem };
  widgetId: string;
  widgetTitle: string;
  widgetState: Record<string, unknown>;
  resolvedLocale: ResolvedLocale;
  developerMode: boolean;
  windowHidden: boolean;
  lowPower: boolean;
  isSelected: boolean;
  isCanvasZoomPassThrough: boolean;
  isLineageHighlighted: boolean;
  isLineageDimmed: boolean;
  isLineageSpawning: boolean;
  readinessReady: boolean;
  onActivateCard?: (widgetId: string) => void;
  onUpdateWidgetState?: (widgetId: string, nextState: Record<string, unknown>) => void;
  frameElementRef?: React.RefObject<HTMLDivElement | null>;
  /** Opaque per-extension data map keyed by extension ID. */
  extensionData?: Readonly<Record<string, unknown>>;
}

export interface WidgetFrameChromeDelta {
  base?: number;
  intrinsic?: number;
  semantic?: number;
}

export interface WidgetFrameAttributes {
  classNames?: readonly string[];
  dataAttributes?: Readonly<Record<string, string | undefined>>;
}

export interface WidgetFrameExtension {
  id: string;
  /** Lower runs earlier (default 0). */
  priority?: number;
  /**
   * Optional per-card data extractor used for `React.memo` shallow equality
   * isolation across sibling cards when workspace maps change.
   */
  selectCardData?: (
    widgetId: string,
    bundle: WidgetBundle,
    extensionData: Readonly<Record<string, unknown>> | undefined,
  ) => Readonly<Record<string, unknown>> | null | undefined;
  /** Extra chrome height contributed by sub-headers / footer bars. */
  getExtraChromeHeight?: (
    bundle: WidgetBundle,
    extensionData?: Readonly<Record<string, unknown>>,
  ) => WidgetFrameChromeDelta | number | null | undefined;
  /** Extra CSS classes and `data-*` attributes applied on the root `.widget-frame`. */
  getFrameAttributes?: (
    ctx: WidgetFrameExtensionContext,
  ) => WidgetFrameAttributes | null | undefined;
  /** Semantic zoom summary model override when zoomLod !== 'detail'. */
  resolveSemanticModel?: (
    ctx: WidgetFrameExtensionContext & { hasAlert: boolean },
  ) => SemanticCardSummaryModel | null | undefined;
  /** Double-click handler on the card header bar. */
  onHeaderDoubleClick?: (ctx: WidgetFrameExtensionContext) => void;
  /** Optional header badges/pills rendered beside the title. */
  renderHeaderBadges?: (ctx: WidgetFrameExtensionContext) => React.ReactNode;
  /** Toolbar action buttons inside `.widget-bar-actions` (before built-in actions). */
  renderToolbarActions?: (ctx: WidgetFrameExtensionContext) => React.ReactNode;
  /** Sub-header bars rendered immediately below `.widget-drag-bar`. */
  renderSubHeader?: (ctx: WidgetFrameExtensionContext) => React.ReactNode;
  /** Custom body content override inside `.widget-content` when readinessReady is true. */
  renderContent?: (
    ctx: WidgetFrameExtensionContext,
    renderDefaultContent?: () => React.ReactNode,
  ) => React.ReactNode | null | undefined;
  /** Optional footer slot rendered below the content / action bar. */
  renderFooter?: (ctx: WidgetFrameExtensionContext) => React.ReactNode;
  /** Optional extra export items rendered in the card export slot. */
  renderExportItems?: (ctx: WidgetFrameExtensionContext) => React.ReactNode;
}

interface RegisteredFrameExtensionEntry {
  ext: WidgetFrameExtension;
  seq: number;
}

const extensionRegistry = new Map<string, RegisteredFrameExtensionEntry>();
let extensionSeq = 0;

function computeSortedExtensions(): WidgetFrameExtension[] {
  return Array.from(extensionRegistry.values())
    .sort((a, b) => (a.ext.priority ?? 0) - (b.ext.priority ?? 0) || a.seq - b.seq)
    .map((entry) => entry.ext);
}

let cachedSortedExtensions: WidgetFrameExtension[] = [];

export function registerWidgetFrameExtension(extension: WidgetFrameExtension): () => void {
  const prev = extensionRegistry.get(extension.id);
  const seq = prev ? prev.seq : ++extensionSeq;
  extensionRegistry.set(extension.id, { ext: extension, seq });
  cachedSortedExtensions = computeSortedExtensions();

  return () => {
    const current = extensionRegistry.get(extension.id);
    if (current?.ext === extension) {
      extensionRegistry.delete(extension.id);
      cachedSortedExtensions = computeSortedExtensions();
    }
  };
}

export function getRegisteredWidgetFrameExtensions(): readonly WidgetFrameExtension[] {
  return cachedSortedExtensions;
}

export function clearWidgetFrameExtensionsForTests(): void {
  extensionRegistry.clear();
  cachedSortedExtensions = [];
  extensionSeq = 0;
}

export function normalizeChromeDelta(
  raw: WidgetFrameChromeDelta | number | null | undefined,
): Required<WidgetFrameChromeDelta> {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return { base: raw, intrinsic: raw, semantic: raw };
  }
  if (!raw || typeof raw !== 'object') {
    return { base: 0, intrinsic: 0, semantic: 0 };
  }
  return {
    base: raw.base ?? 0,
    intrinsic: raw.intrinsic ?? 0,
    semantic: raw.semantic ?? 0,
  };
}
