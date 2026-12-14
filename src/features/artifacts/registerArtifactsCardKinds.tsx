import {
  WIDGET_ACTION_BAR_HEIGHT,
  WIDGET_FRAME_BORDER_PX,
  WIDGET_HEADER_HEIGHT,
  type CanvasLayoutItem,
  type RenderedBox,
  type WidgetBundle,
} from '@contracts';
import {
  registerCardKind,
  type CardKindDefinition,
} from '@features/canvas';
import {
  createWidgetCardKindDefinition,
  getVisibleBarActions,
  isWidgetBundleItem,
} from '@features/widgets';
import { getCurrentLocale } from '@shared/i18n';
import {
  ARTIFACT_SOURCE_BAR_HEIGHT,
  getArtifactLiveStatus,
  isArchivedArtifact,
} from './model/artifactDeliverables';
import { extractArtifactSemanticModel } from './model/artifactSemantic';
import {
  computeArtifactCardRenderedBox,
  isArtifactWidgetId,
  resolveArtifactDisplayTitle,
} from './model/offscreenArtifactLocate';

export const ARTIFACT_CARD_KIND = 'artifact';

const EMPTY_STATE: Record<string, unknown> = {};

type ArtifactCardLookupContext = Parameters<CardKindDefinition<WidgetBundle>['getLayout']>[1];
type ArtifactCardMeasureContext = Parameters<CardKindDefinition<WidgetBundle>['measure']>[1];
type ArtifactCardMinimapMeta = ReturnType<CardKindDefinition<WidgetBundle>['minimap']>;
type ArtifactCardSemanticMeta = ReturnType<CardKindDefinition<WidgetBundle>['semantic']>;
type ArtifactMinimapTone = ArtifactCardMinimapMeta['tone'];
type ArtifactOffscreenCategory = ArtifactCardMinimapMeta['offscreenCategory'];

function isArtifactHighlighted(id: string, context?: ArtifactCardLookupContext): boolean {
  const highlights = context?.highlightedIds;
  if (!highlights) return false;
  if (highlights instanceof Set) return highlights.has(id);
  return Boolean((highlights as Readonly<Record<string, unknown>>)[id]);
}

function resolveArtifactMeasureBox(
  bundle: WidgetBundle,
  context?: ArtifactCardMeasureContext,
): RenderedBox {
  const baseLayout = context?.layoutOverride ? null : bundle.layout;
  const override = context?.layoutOverride;
  const fallback = bundle.package.manifest.defaultSize;
  const layout: CanvasLayoutItem = {
    canvasId: bundle.layout?.canvasId ?? context?.canvasId ?? 'default',
    widgetId: bundle.package.manifest.id,
    x: (override?.x ?? baseLayout?.x ?? bundle.layout?.x ?? 0) + (override?.dx ?? 0),
    y: (override?.y ?? baseLayout?.y ?? bundle.layout?.y ?? 0) + (override?.dy ?? 0),
    w: override?.w ?? baseLayout?.w ?? bundle.layout?.w ?? fallback.w,
    h: override?.h ?? baseLayout?.h ?? bundle.layout?.h ?? fallback.h,
    visible: bundle.layout?.visible ?? true,
    zIndex: bundle.layout?.zIndex ?? 0,
    pinned: bundle.layout?.pinned,
  };
  return computeArtifactCardRenderedBox(layout, bundle.package);
}

export function createArtifactCardKindDefinition(): CardKindDefinition<WidgetBundle> {
  const widgetBase = createWidgetCardKindDefinition();
  return {
    ...widgetBase,
    kind: ARTIFACT_CARD_KIND,
    priority: 20,
    focusPriority: 0,
    matches: (item: unknown): item is WidgetBundle =>
      isWidgetBundleItem(item) &&
      (Boolean(item.package.manifest.artifact) || isArtifactWidgetId(item.package.manifest.id)),
    isArchived: (bundle) => isArchivedArtifact(bundle),
    getChrome: (bundle) => {
      const hasActions = getVisibleBarActions(bundle.package.manifest).length > 0;
      const hasArtifact = Boolean(bundle.package.manifest.artifact);
      return {
        headerHeight: WIDGET_HEADER_HEIGHT,
        actionBarHeight:
          (hasArtifact ? ARTIFACT_SOURCE_BAR_HEIGHT : 0) +
          (hasActions ? WIDGET_ACTION_BAR_HEIGHT : 0),
        borderPx: WIDGET_FRAME_BORDER_PX,
      };
    },
    measure: resolveArtifactMeasureBox,
    zoneBox: (bundle) => resolveArtifactMeasureBox(bundle),
    minimap: (bundle, context): ArtifactCardMinimapMeta => {
      const manifest = bundle.package.manifest;
      const id = manifest.id;
      const hasAlert = isArtifactHighlighted(id, context);
      const artifactLiveStatus = getArtifactLiveStatus(manifest.artifact);
      const isPendingApproval = artifactLiveStatus === 'pending_approval';
      let tone: ArtifactMinimapTone = 'artifact';
      let offscreenCategory: ArtifactOffscreenCategory = null;
      let attentionRank = 0;

      if (hasAlert) {
        tone = 'danger';
        offscreenCategory = 'attention';
        attentionRank = 3;
      } else if (isPendingApproval) {
        tone = 'warning';
        offscreenCategory = 'attention';
        attentionRank = 2;
      }

      return {
        title: resolveArtifactDisplayTitle(
          bundle,
          {
            artifactId: manifest.artifact?.artifactId ?? null,
            widgetId: id,
          },
          context?.locale ?? getCurrentLocale(),
        ),
        tone,
        offscreenCategory,
        attentionRank,
      };
    },
    semantic: (bundle, _zoomLevel, context): ArtifactCardSemanticMeta => {
      const id = bundle.package.manifest.id;
      const hasAlert = isArtifactHighlighted(id, context);
      const model = extractArtifactSemanticModel({
        bundle,
        widgetState: (context?.getStatesById?.()?.[id] ??
          context?.statesById?.[id] ??
          bundle.state?.state ??
          EMPTY_STATE) as Record<string, unknown>,
        hasAlert,
        locale: context?.locale,
      });
      return {
        title: model.title,
        badge: model.badgeLabel ?? null,
        tone: model.tone,
        summaryModel: model,
      };
    },
    shouldCaptureWheel: (target) => {
      const graphCard = target.closest('.artifact-graph-root, [data-testid="artifact-graph-card"]');
      if (!graphCard) return null;
      if (target.closest('.artifact-graph-detail-panel, .artifact-graph-inspector')) {
        return { cardId: null, captureWheel: false };
      }
      const frame = target.closest('.widget-frame');
      const cardId =
        frame?.getAttribute('data-widget-id') ??
        frame?.getAttribute('data-session-id') ??
        'card';
      const activeStage =
        graphCard.getAttribute('data-graph-wheel-active') === 'true' &&
        Boolean(target.closest('[data-testid="graph-stage"]'));
      return activeStage
        ? { cardId, captureWheel: true }
        : { cardId: null, captureWheel: false };
    },
  };
}

let registered = false;

export function registerArtifactsCardKinds(): void {
  if (registered) return;
  registered = true;
  registerCardKind(createArtifactCardKindDefinition());
}
