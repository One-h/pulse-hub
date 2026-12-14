import { canvasGeometry, type CardRenderProps } from '@features/canvas';
// TODO(#407): decouple ACP session card box sizing via generic card registry
import { computeAcpCardRenderedBox } from '@features/agent';
import { computeRenderedBox, getVisibleBarActions } from '../model/widgetGeometry';
import {
  ACP_DRAWER_SESSION_ID,
  CANVAS_SAFE_ORIGIN_X,
  CANVAS_SAFE_ORIGIN_Y,
  WIDGET_ACTION_BAR_HEIGHT,
  WIDGET_FRAME_BORDER_PX,
  WIDGET_HEADER_HEIGHT,
  type AcpSessionCardRecord,
  type CanvasLayoutItem,
  type RenderedBox,
  type WidgetBundle,
  type WidgetManifest,
  type WidgetPackage,
  type WidgetSize,
} from '@contracts';
import {
  getCurrentLocale,
  getDictionary,
  resolveLocaleBundle,
  resolveWidgetDescription,
  resolveWidgetName,
  type ResolvedLocale,
} from '@shared/i18n';

export type BuiltinWidgetCategory = 'dev' | 'monitoring' | 'productivity';

export const BUILTIN_WIDGET_CATEGORIES: readonly BuiltinWidgetCategory[] = [
  'dev',
  'monitoring',
  'productivity',
] as const;

export interface BuiltinCatalogLocaleMeta {
  title?: string;
  description?: string;
  permissionSummary?: string;
  sourceSummary?: string;
  tokenNotes?: string;
  highlights?: string[];
}

export interface BuiltinWidgetEntry {
  id: string;
  category: BuiltinWidgetCategory;
  title: string;
  description: string;
  permissionSummary?: string;
  sourceSummary: string;
  tokenNotes: string;
  highlights?: string[];
  starter: boolean;
  i18n?: Record<string, BuiltinCatalogLocaleMeta>;
  package: WidgetPackage;
}

interface WidgetCatalogMeta {
  order?: number;
  category?: BuiltinWidgetCategory;
  title?: string;
  description?: string;
  permissionSummary?: string;
  sourceSummary?: string;
  tokenNotes?: string;
  highlights?: string[];
  starter?: boolean;
  i18n?: Record<string, BuiltinCatalogLocaleMeta>;
}

const manifestModules = import.meta.glob('../../../../widgets/*/manifest.json', {
  eager: true,
  query: '?raw',
  import: 'default',
}) as Record<string, string>;

const logicModules = import.meta.glob('../../../../widgets/*/logic.js', {
  eager: true,
  query: '?raw',
  import: 'default',
}) as Record<string, string>;

const viewJsModules = import.meta.glob('../../../../widgets/*/view.js', {
  eager: true,
  query: '?raw',
  import: 'default',
}) as Record<string, string>;

const viewHtmlModules = import.meta.glob('../../../../widgets/*/view.html', {
  eager: true,
  query: '?raw',
  import: 'default',
}) as Record<string, string>;

const catalogMetaModules = import.meta.glob('../../../../widgets/*/catalog.json', {
  eager: true,
  query: '?raw',
  import: 'default',
}) as Record<string, string>;

function deriveSourceSummary(manifest: WidgetManifest): string {
  const types = Array.from(new Set((manifest.sources ?? []).map((s) => s.type)));
  return types.length > 0 ? types.join(' + ') : 'Push';
}

function normalizeCatalogCategory(raw: unknown): BuiltinWidgetCategory {
  if (raw === 'dev' || raw === 'monitoring' || raw === 'productivity') {
    return raw;
  }
  return 'productivity';
}

function discoverBuiltinWidgets(): BuiltinWidgetEntry[] {
  const discovered: Array<{ order: number; entry: BuiltinWidgetEntry }> = [];

  for (const [manifestPath, manifestRaw] of Object.entries(manifestModules)) {
    const dirPrefix = manifestPath.slice(0, manifestPath.length - '/manifest.json'.length);
    const manifest = JSON.parse(manifestRaw) as WidgetManifest;
    const logicJs = logicModules[`${dirPrefix}/logic.js`];
    const viewJs = viewJsModules[`${dirPrefix}/view.js`] ?? '';
    const viewHtml = viewHtmlModules[`${dirPrefix}/view.html`];
    const metaRaw = catalogMetaModules[`${dirPrefix}/catalog.json`];
    const meta = metaRaw ? (JSON.parse(metaRaw) as WidgetCatalogMeta) : {};

    const pkg: WidgetPackage = {
      manifest,
      ...(logicJs !== undefined ? { logicJs } : {}),
      viewJs,
      ...(viewHtml !== undefined ? { viewHtml } : {}),
    };

    discovered.push({
      order: typeof meta.order === 'number' ? meta.order : Number.MAX_SAFE_INTEGER,
      entry: {
        id: manifest.id,
        category: normalizeCatalogCategory(meta.category),
        title: meta.title ?? manifest.name,
        description: meta.description ?? `${manifest.name}卡片`,
        ...(meta.permissionSummary ? { permissionSummary: meta.permissionSummary } : {}),
        sourceSummary: meta.sourceSummary ?? deriveSourceSummary(manifest),
        tokenNotes: meta.tokenNotes ?? getDictionary('zh-CN').cards.builtinDefaultTokenNotes,
        ...(meta.highlights && meta.highlights.length > 0 ? { highlights: meta.highlights } : {}),
        ...(meta.i18n ? { i18n: meta.i18n } : {}),
        starter: Boolean(meta.starter),
        package: pkg,
      },
    });
  }

  discovered.sort((a, b) => a.order - b.order || a.entry.id.localeCompare(b.entry.id));
  return discovered.map((item) => item.entry);
}

/** Auto-discovered built-in widgets sourced directly from `widgets/<id>/`. */
export const BUILTIN_WIDGET_CATALOG: BuiltinWidgetEntry[] = discoverBuiltinWidgets();

export function resolveCatalogEntry(
  entry: BuiltinWidgetEntry,
  locale: ResolvedLocale = getCurrentLocale(),
): BuiltinWidgetEntry {
  const metaBundle = resolveLocaleBundle(entry.i18n, locale);
  const title =
    metaBundle?.title ??
    resolveWidgetName(entry.package.manifest, locale, entry.title);
  const description =
    metaBundle?.description ??
    resolveWidgetDescription(entry.package.manifest, locale, entry.description) ??
    entry.description;
  const permissionSummary = metaBundle?.permissionSummary ?? entry.permissionSummary;
  const sourceSummary = metaBundle?.sourceSummary ?? entry.sourceSummary;
  const tokenNotes =
    metaBundle?.tokenNotes ??
    (locale === 'zh-CN' ? entry.tokenNotes : getDictionary(locale).cards.builtinDefaultTokenNotes);
  const highlights =
    metaBundle?.highlights && metaBundle.highlights.length > 0
      ? metaBundle.highlights
      : entry.highlights;
  return {
    ...entry,
    title,
    description,
    ...(permissionSummary ? { permissionSummary } : {}),
    sourceSummary,
    tokenNotes,
    ...(highlights ? { highlights } : {}),
  };
}

export function getBuiltinWidgetCatalog(
  locale: ResolvedLocale = getCurrentLocale(),
): BuiltinWidgetEntry[] {
  return BUILTIN_WIDGET_CATALOG.map((entry) => resolveCatalogEntry(entry, locale));
}

export interface BuiltinWidgetCategoryGroup {
  category: BuiltinWidgetCategory;
  entries: BuiltinWidgetEntry[];
}

/** Group catalog entries by practical scenario category in canonical display order. */
export function groupCatalogByCategory(
  entries: readonly BuiltinWidgetEntry[],
): BuiltinWidgetCategoryGroup[] {
  const buckets = new Map<BuiltinWidgetCategory, BuiltinWidgetEntry[]>();
  for (const cat of BUILTIN_WIDGET_CATEGORIES) {
    buckets.set(cat, []);
  }
  for (const entry of entries) {
    const list = buckets.get(entry.category);
    if (list) list.push(entry);
  }
  return BUILTIN_WIDGET_CATEGORIES.map((category) => ({
    category,
    entries: buckets.get(category) ?? [],
  })).filter((group) => group.entries.length > 0);
}

export function extractConfigDefaults(
  configSchema: Record<string, unknown> | undefined,
): Record<string, unknown> {
  const props = configSchema?.properties;
  if (!props || typeof props !== 'object') return {};
  const defaults: Record<string, unknown> = {};
  for (const [key, spec] of Object.entries(props as Record<string, unknown>)) {
    if (spec && typeof spec === 'object' && 'default' in spec) {
      defaults[key] = (spec as { default: unknown }).default;
    }
  }
  return defaults;
}

const SLOT_GAP_PX = 20;

export function computeNextWidgetLayout(
  existingBundles: WidgetBundle[],
  widgetId: string,
  defaultSize: WidgetSize,
  canvasId = 'default',
  hasActions = false,
  defaultPinned = false,
  viewportSize?: CardRenderProps['pinnedViewportBounds']['viewportSize'],
  viewportWorldRect?: RenderedBox | null,
  acpSessions?: readonly AcpSessionCardRecord[],
): CanvasLayoutItem {
  const candidateChromeH = canvasGeometry.totalChromeHeight({
    headerHeight: WIDGET_HEADER_HEIGHT,
    actionBarHeight: hasActions ? WIDGET_ACTION_BAR_HEIGHT : 0,
    borderPx: WIDGET_FRAME_BORDER_PX,
  });

  if (defaultPinned) {
    const existingPinned = existingBundles
      .filter((b) => b.package.manifest.id !== widgetId)
      .map((b) => b.layout)
      .filter((l): l is CanvasLayoutItem => Boolean(l && l.visible && l.pinned));
    const slot = canvasGeometry.computeNextPinnedViewportSlot(
      existingPinned,
      defaultSize.w,
      defaultSize.h,
      { w: WIDGET_FRAME_BORDER_PX, h: candidateChromeH },
      viewportSize,
    );
    return {
      canvasId,
      widgetId,
      x: slot.x,
      y: slot.y,
      w: defaultSize.w,
      h: defaultSize.h,
      visible: true,
      zIndex: slot.zIndex,
      pinned: true,
    };
  }

  const occupied = existingBundles
    .filter((b) => b.package.manifest.id !== widgetId)
    .map((b) => {
      const l = b.layout;
      if (!l || !l.visible || l.pinned) {
        return null;
      }
      const box = computeRenderedBox(l, b.package);
      return {
        x: box.x,
        y: box.y,
        w: box.width,
        h: box.height,
        visible: l.visible,
        zIndex: l.zIndex,
      };
    })
    .filter((box): box is NonNullable<typeof box> => box !== null);

  let maxZ = occupied.reduce((acc, box) => Math.max(acc, box.zIndex ?? 0), 0);
  const candidateW = defaultSize.w + WIDGET_FRAME_BORDER_PX;
  const candidateH = defaultSize.h + candidateChromeH;

  if (canvasGeometry.isValidViewportWorldRect(viewportWorldRect)) {
    const occupiedBoxes: RenderedBox[] = occupied.map((box) => ({
      x: box.x,
      y: box.y,
      width: box.w,
      height: box.h,
    }));
    if (acpSessions) {
      for (const card of acpSessions) {
        if (
          !card.visible ||
          card.archived ||
          card.archivedAt != null ||
          card.pinned ||
          card.sessionId === ACP_DRAWER_SESSION_ID ||
          card.canvasId !== canvasId
        ) {
          continue;
        }
        occupiedBoxes.push(computeAcpCardRenderedBox(card));
        maxZ = Math.max(maxZ, card.zIndex ?? 0);
      }
    }
    const vpSlot = canvasGeometry.findViewportFirstSlot(
      occupiedBoxes,
      candidateW,
      candidateH,
      viewportWorldRect,
      SLOT_GAP_PX,
    );
    return {
      canvasId,
      widgetId,
      x: vpSlot.x,
      y: vpSlot.y,
      w: defaultSize.w,
      h: defaultSize.h,
      visible: true,
      zIndex: maxZ + 1,
      pinned: false,
    };
  }

  const candidateCols = [CANVAS_SAFE_ORIGIN_X, 540, 1020];

  for (let row = 0; row < 40; row++) {
    const y = canvasGeometry.snapToGrid(CANVAS_SAFE_ORIGIN_Y + row * 160);
    for (const rawX of candidateCols) {
      const x = canvasGeometry.snapToGrid(rawX);
      const overlaps = occupied.some(
        (box) =>
          x < box.x + box.w + SLOT_GAP_PX &&
          x + candidateW + SLOT_GAP_PX > box.x &&
          y < box.y + box.h + SLOT_GAP_PX &&
          y + candidateH + SLOT_GAP_PX > box.y,
      );
      if (!overlaps) {
        return {
          canvasId,
          widgetId,
          x,
          y,
          w: defaultSize.w,
          h: defaultSize.h,
          visible: true,
          zIndex: maxZ + 1,
          pinned: false,
        };
      }
    }
  }

  return {
    canvasId,
    widgetId,
    x: CANVAS_SAFE_ORIGIN_X,
    y: canvasGeometry.snapToGrid(CANVAS_SAFE_ORIGIN_Y + existingBundles.length * 40),
    w: defaultSize.w,
    h: defaultSize.h,
    visible: true,
    zIndex: maxZ + 1,
    pinned: false,
  };
}

export function buildPreviewStarterBundles(canvasId = 'default'): WidgetBundle[] {
  const starters = BUILTIN_WIDGET_CATALOG.filter((entry) => entry.starter);
  const bundles: WidgetBundle[] = [];
  for (const entry of starters) {
    const layout =
      entry.id === 'com.pulsehub.pulse-radar'
        ? {
            canvasId,
            widgetId: entry.id,
            x: 60,
            y: 80,
            w: entry.package.manifest.defaultSize.w,
            h: entry.package.manifest.defaultSize.h,
            visible: true,
            zIndex: 1,
          }
        : entry.id === 'com.pulsehub.service-metrics'
          ? {
              canvasId,
              widgetId: entry.id,
              x: 440,
              y: 80,
              w: entry.package.manifest.defaultSize.w,
              h: entry.package.manifest.defaultSize.h,
              visible: true,
              zIndex: 2,
            }
          : computeNextWidgetLayout(
              bundles,
              entry.id,
              entry.package.manifest.defaultSize,
              canvasId,
              getVisibleBarActions(entry.package.manifest).length > 0,
            );
    bundles.push({
      package: entry.package,
      state: null,
      layout,
      allowAiRead: entry.package.manifest.allowAiRead ?? true,
    });
  }
  return bundles;
}
