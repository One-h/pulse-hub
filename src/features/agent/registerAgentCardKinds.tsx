import React from 'react';
import {
  ACP_DRAWER_SESSION_ID,
  HUB_TOPICS,
  WIDGET_FRAME_BORDER_PX,
  WIDGET_HEADER_HEIGHT,
  type AcpSessionCardRecord,
  type BusEvent,
  type CanvasLayoutItem,
  type RenderedBox,
} from '@contracts';
import {
  registerCardKind,
  type CardKindDefinition,
  type CardRenderProps,
  type PulseTopicResolver,
  type ResizeCorner,
} from '@features/canvas';
import { getCurrentLocale } from '@shared/i18n';
import type { ParentCardResolution } from './lineage/model/acpLineage';
import { createAcpLineageOverlay } from './lineage/model/acpLineageOverlay';
import { AcpSessionCard } from './session/components/AcpSessionCard';
import { computeAcpCardChrome, computeAcpCardRenderedBox } from './session/model/acpCardGeometry';
import { extractAcpSemanticModel } from './session/model/acpSemantic';
import {
  createInitialAcpRuntimeState,
  type AcpSessionRuntimeState,
} from './timeline/model/acpSessionTimeline';
import { acpRecordToCanvasLayoutItem } from './timeline/model/acp-timeline/layout';

export const ACP_CARD_KIND = 'acp';

const NOOP = () => {};
const fallbackAcpRuntimeCache = new WeakMap<AcpSessionCardRecord, AcpSessionRuntimeState>();

type AcpCardMeasureContext = Parameters<CardKindDefinition<AcpSessionCardRecord>['measure']>[1];
type AcpCardMinimapMeta = ReturnType<CardKindDefinition<AcpSessionCardRecord>['minimap']>;
type AcpCardSemanticMeta = ReturnType<CardKindDefinition<AcpSessionCardRecord>['semantic']>;
type AcpMinimapTone = AcpCardMinimapMeta['tone'];
type AcpOffscreenCategory = AcpCardMinimapMeta['offscreenCategory'];
type AcpPulseResolutionList = NonNullable<ReturnType<PulseTopicResolver>>;

function getFallbackAcpRuntime(session: AcpSessionCardRecord): AcpSessionRuntimeState {
  let cached = fallbackAcpRuntimeCache.get(session);
  if (!cached) {
    cached = createInitialAcpRuntimeState(
      session.status,
      session.lastError ?? null,
      session.timeline ?? [],
    );
    fallbackAcpRuntimeCache.set(session, cached);
  }
  return cached;
}

type AcpSessionCardPropsBase = React.ComponentProps<typeof AcpSessionCard>;

export type AcpCardRuntimeContext = Partial<
  Pick<
    AcpSessionCardPropsBase,
    | 'onOpenFocus'
    | 'onDelete'
    | 'onSendPrompt'
    | 'onCancelTurn'
    | 'onRespondPermission'
    | 'onRemoveQueuedPrompt'
  >
> &
  Omit<
    AcpSessionCardPropsBase,
    | 'session'
    | 'runtime'
    | 'zoomLod'
    | 'offscreenCulled'
    | 'zoneCollapsed'
    | 'onDiveInCard'
    | 'activeCanvasId'
    | 'isSelected'
    | 'isLocateHighlighted'
    | 'focusInputNonce'
    | 'isLineageHighlighted'
    | 'isLineageDimmed'
    | 'isLineageSpawning'
    | 'parentInfo'
    | 'childCount'
    | 'linkedArtifactsTotal'
    | 'linkedArtifactsVisible'
    | 'arrivingColor'
    | 'dragPreview'
    | 'resizingPreview'
    | 'cardRefCallback'
    | 'onHoverCard'
    | 'onShiftSelectPointerDown'
    | 'onDragStart'
    | 'onResizeStart'
    | 'onTogglePin'
    | 'pinActive'
    | 'edgePromotedFromPinned'
    | 'pinnedViewportBounds'
    | 'onOpenFocus'
    | 'onDelete'
    | 'onSendPrompt'
    | 'onCancelTurn'
    | 'onRespondPermission'
    | 'onRemoveQueuedPrompt'
  > & {
    acpRuntimeById?: Record<string, AcpSessionRuntimeState>;
    composerFocusRequest?: { sessionId: string; seq: number } | null;
    highlightedLineageSessionIds?: ReadonlySet<string>;
    isLineageSpotlightActive?: boolean;
    spawningChildSessionIds?: ReadonlySet<string>;
    parentInfoBySessionId?: ReadonlyMap<string, ParentCardResolution>;
    childCountByParentId?: ReadonlyMap<string, number>;
    artifactCollapseBySessionId?: ReadonlyMap<
      string,
      { totalCount: number; visibleCount: number }
    >;
    originallyPinnedIds?: ReadonlySet<string>;
    isEdgeAdapted?: boolean;
    canTogglePin?: boolean;
    onToggleAcpPin?: (sessionId: string) => void;
  };

export function isAcpSessionCardItem(item: unknown): item is AcpSessionCardRecord {
  if (!item || typeof item !== 'object') return false;
  const candidate = item as Partial<AcpSessionCardRecord>;
  return (
    typeof candidate.sessionId === 'string' &&
    'engine' in candidate &&
    typeof candidate.x === 'number' &&
    typeof candidate.y === 'number'
  );
}

export function isActiveVisibleAcpCard(
  session: AcpSessionCardRecord,
  canvasId?: string,
): boolean {
  const archived = Boolean(session.archived) || session.archivedAt != null;
  if (!session.visible || archived || session.sessionId === ACP_DRAWER_SESSION_ID) {
    return false;
  }
  if (canvasId !== undefined) {
    return (session.canvasId || 'default') === canvasId;
  }
  return true;
}

function hasUnresolvedPermission(runtime: AcpSessionRuntimeState | undefined): boolean {
  if (!runtime || !Array.isArray(runtime.items)) {
    return false;
  }
  return runtime.items.some((item) => item.kind === 'permission' && !item.resolution);
}

function resolveAcpCardMeasureBox(
  session: AcpSessionCardRecord,
  context?: AcpCardMeasureContext,
): RenderedBox {
  const override = context?.layoutOverride;
  return computeAcpCardRenderedBox({
    x: (override?.x ?? session.x) + (override?.dx ?? 0),
    y: (override?.y ?? session.y) + (override?.dy ?? 0),
    w: override?.w ?? session.w,
    h: override?.h ?? session.h,
  });
}

function extractEmitSourceCardId(source: string, knownIds: ReadonlySet<string>): string | null {
  const trimmed = source.trim();
  if (!trimmed) return null;
  if (knownIds.has(trimmed)) return trimmed;
  for (const prefix of ['widget:', 'action:']) {
    if (!trimmed.startsWith(prefix)) continue;
    const rest = trimmed.slice(prefix.length).trim();
    if (!rest) return null;
    if (knownIds.has(rest)) return rest;
    for (const id of knownIds) {
      if (rest.startsWith(`${id}:`)) return id;
    }
    const colonIdx = rest.indexOf(':');
    return colonIdx > 0 ? rest.slice(0, colonIdx).trim() || null : rest;
  }
  return null;
}

const resolveTargetedSessionPulse: PulseTopicResolver = (
  event: BusEvent,
  allKnownCardIds: ReadonlySet<string>,
): AcpPulseResolutionList | null => {
  const payload =
    event.payload && typeof event.payload === 'object'
      ? (event.payload as Record<string, unknown>)
      : null;
  const targetSessionId =
    payload && typeof payload.targetSessionId === 'string'
      ? payload.targetSessionId.trim()
      : '';
  if (!targetSessionId) {
    return [];
  }
  const explicitSourceId =
    payload &&
    (typeof payload.sourceSessionId === 'string' && payload.sourceSessionId.trim()
      ? payload.sourceSessionId.trim()
      : typeof payload.sourceWidgetId === 'string'
        ? payload.sourceWidgetId.trim()
        : '');
  const parsedSourceId =
    explicitSourceId || extractEmitSourceCardId(event.source ?? '', allKnownCardIds);
  return [
    {
      targetCardId: targetSessionId,
      sourceCardId:
        parsedSourceId && parsedSourceId !== targetSessionId ? parsedSourceId : null,
      deferIfMissing: event.topic === HUB_TOPICS.acpDispatched,
    },
  ];
};

const RegisteredAcpSessionCard: React.FC<CardRenderProps<AcpSessionCardRecord>> = React.memo(
  function RegisteredAcpSessionCard(props) {
    const session = props.descriptor.raw;
    const sid = session.sessionId;
    const ctx = (props.runtimeContext ?? {}) as AcpCardRuntimeContext;
    const runtimeMap = ctx.acpRuntimeById;
    const artifactCollapse = ctx.artifactCollapseBySessionId?.get(sid);
    const originallyPinned = Boolean(ctx.originallyPinnedIds?.has(sid));
    const composerFocus = ctx.composerFocusRequest;
    const onResizeStartProp = props.onResizeStart;
    const onTogglePinProp = props.onTogglePin;
    const onToggleAcpPin = ctx.onToggleAcpPin;

    const handleResizeStart = React.useCallback(
      (
        rec: AcpSessionCardRecord,
        e: React.PointerEvent<HTMLDivElement>,
        corner?: ResizeCorner,
      ) => {
        onResizeStartProp(acpRecordToCanvasLayoutItem(rec), e, corner);
      },
      [onResizeStartProp],
    );

    const handleTogglePin = React.useCallback(
      (sessionId: string) => {
        if (onToggleAcpPin) {
          onToggleAcpPin(sessionId);
        } else {
          onTogglePinProp?.(sessionId);
        }
      },
      [onToggleAcpPin, onTogglePinProp],
    );

    return (
      <AcpSessionCard
        session={session}
        zoomLod={props.zoomLod}
        offscreenCulled={props.offscreenCulled}
        zoneCollapsed={props.zoneCollapsed}
        onDiveInCard={props.onDiveInCard}
        runtime={runtimeMap ? (runtimeMap[sid] ?? getFallbackAcpRuntime(session)) : undefined}
        activeCanvasId={props.activeCanvasId}
        activeCanvasName={ctx.activeCanvasName}
        windowHidden={ctx.windowHidden}
        isSelected={props.isSelected}
        isLocateHighlighted={props.isLocateHighlighted}
        focusInputNonce={composerFocus?.sessionId === sid ? composerFocus.seq : 0}
        isLineageHighlighted={Boolean(ctx.highlightedLineageSessionIds?.has(sid))}
        isLineageDimmed={
          Boolean(ctx.isLineageSpotlightActive) &&
          !ctx.highlightedLineageSessionIds?.has(sid) &&
          !props.isSelected
        }
        isLineageSpawning={Boolean(ctx.spawningChildSessionIds?.has(sid))}
        parentInfo={ctx.parentInfoBySessionId?.get(sid) ?? null}
        childCount={ctx.childCountByParentId?.get(sid) ?? 0}
        linkedArtifactsTotal={artifactCollapse?.totalCount ?? 0}
        linkedArtifactsVisible={artifactCollapse?.visibleCount ?? 0}
        arrivingColor={props.arrivingColor}
        dragPreview={props.dragPreview}
        resizingPreview={props.resizingPreview}
        cardRefCallback={props.registerFrameRef}
        onHoverCard={props.onHoverCard}
        onFocusParentSession={ctx.onFocusParentSession}
        onFocusFamily={ctx.onFocusFamily}
        onToggleArtifactsCollapse={ctx.onToggleArtifactsCollapse}
        onGatherLinkedArtifacts={ctx.onGatherLinkedArtifacts}
        onShiftSelectPointerDown={props.onShiftSelectPointerDown}
        onDragStart={props.onDragStart}
        onResizeStart={handleResizeStart}
        onTogglePin={ctx.canTogglePin ? handleTogglePin : undefined}
        pinActive={originallyPinned || Boolean(session.pinned)}
        edgePromotedFromPinned={Boolean(ctx.isEdgeAdapted) && originallyPinned}
        pinnedViewportBounds={props.pinnedViewportBounds}
        onOpenFocus={ctx.onOpenFocus ?? NOOP}
        onRenameTitle={ctx.onRenameTitle}
        onMarkRead={ctx.onMarkRead}
        onDelete={ctx.onDelete ?? NOOP}
        onSendPrompt={ctx.onSendPrompt ?? NOOP}
        onCancelTurn={ctx.onCancelTurn ?? NOOP}
        onRespondPermission={ctx.onRespondPermission ?? NOOP}
        onChangeModel={ctx.onChangeModel}
        onChangeThoughtLevel={ctx.onChangeThoughtLevel}
        onChangePermissionMode={ctx.onChangePermissionMode}
        onToggleAutoDeliverArtifacts={ctx.onToggleAutoDeliverArtifacts}
        canvasObserverEnabled={ctx.canvasObserverEnabled}
        onToggleObserverPaused={ctx.onToggleObserverPaused}
        onRunQueuedPrompt={ctx.onRunQueuedPrompt}
        onRemoveQueuedPrompt={ctx.onRemoveQueuedPrompt ?? NOOP}
        onLoadEarlierHistory={ctx.onLoadEarlierHistory}
        resolveTimelineArtifact={ctx.resolveTimelineArtifact}
        onLocateTimelineArtifact={ctx.onLocateTimelineArtifact}
      />
    );
  },
);

function renderRegisteredAcpSessionCard(
  props: CardRenderProps<AcpSessionCardRecord>,
): React.ReactNode {
  return (
    <RegisteredAcpSessionCard
      key={`${props.activeCanvasId}:acp:${props.descriptor.id}`}
      {...props}
    />
  );
}

export function createAcpCardKindDefinition(): CardKindDefinition<AcpSessionCardRecord> {
  return {
    kind: ACP_CARD_KIND,
    priority: 15,
    focusPriority: 1,
    matches: isAcpSessionCardItem,
    getId: (session) => session.sessionId,
    getLayout: (session): CanvasLayoutItem => acpRecordToCanvasLayoutItem(session),
    isVisibleOnCanvas: (session, canvasId) => isActiveVisibleAcpCard(session, canvasId),
    isAutoLayoutEligible: (session, canvasId) =>
      isActiveVisibleAcpCard(session, canvasId) && !session.pinned,
    isArchived: (session) => Boolean(session.archived) || session.archivedAt != null,
    getPreferredSize: (session) => ({
      w: session.w,
      h: session.h,
      minContentH:
        computeAcpCardRenderedBox({ x: 0, y: 0, w: session.w, h: session.h }).height -
        WIDGET_HEADER_HEIGHT -
        WIDGET_FRAME_BORDER_PX,
    }),
    getChrome: () => computeAcpCardChrome(),
    measure: resolveAcpCardMeasureBox,
    zoneBox: (session) => resolveAcpCardMeasureBox(session),
    minimap: (session, context): AcpCardMinimapMeta => {
      const runtimeMap = context?.getRuntimeById?.() ?? context?.runtimeById;
      const runtime = runtimeMap?.[session.sessionId] as
        | AcpSessionRuntimeState
        | undefined;
      const effectiveStatus = runtime?.status ?? session.status;
      const waitingPermission = hasUnresolvedPermission(runtime);

      let tone: AcpMinimapTone = 'neutral';
      let offscreenCategory: AcpOffscreenCategory = null;
      let attentionRank = 0;

      if (effectiveStatus === 'error') {
        tone = 'danger';
        offscreenCategory = 'attention';
        attentionRank = 3;
      } else if (effectiveStatus === 'waiting' || waitingPermission) {
        tone = 'warning';
        offscreenCategory = 'attention';
        attentionRank = 2;
      } else if (effectiveStatus === 'running') {
        tone = 'accent';
        offscreenCategory = 'running';
        attentionRank = 1;
      } else if (effectiveStatus === 'done' && Boolean(runtime?.hasUnreadReply)) {
        tone = 'success';
      }

      return {
        title: session.title || session.sessionId,
        tone,
        offscreenCategory,
        attentionRank,
      };
    },
    semantic: (session, _zoomLevel, context): AcpCardSemanticMeta => {
      const runtimeMap = context?.getRuntimeById?.() ?? context?.runtimeById;
      const runtime =
        (runtimeMap?.[session.sessionId] as AcpSessionRuntimeState | undefined) ??
        getFallbackAcpRuntime(session);
      const model = extractAcpSemanticModel({
        session,
        runtime,
        locale: context?.locale ?? getCurrentLocale(),
      });
      return {
        title: model.title,
        badge: model.badgeLabel ?? null,
        tone: model.tone,
        summaryModel: model,
      };
    },
    render: renderRegisteredAcpSessionCard,
    isActiveForCulling: (session, context) => {
      const sid = session.sessionId;
      const runtimeMap = context?.getRuntimeById?.() ?? context?.runtimeById;
      const runtime = runtimeMap?.[sid] as AcpSessionRuntimeState | undefined;
      const status = runtime?.status ?? session.status;
      const highlightedLineage = context?.extras?.highlightedLineageSessionIds as
        | ReadonlySet<string>
        | undefined;
      const composerFocusSessionId = context?.extras?.composerFocusSessionId as
        | string
        | null
        | undefined;
      return (
        context?.locatedCardId === sid ||
        Boolean(highlightedLineage?.has(sid)) ||
        composerFocusSessionId === sid ||
        status === 'waiting'
      );
    },
    editableControlSelector: '.acp-session-card',
    blockedOverlaySelectors: ['.acp-drawer'],
    pulseTopicResolvers: {
      [HUB_TOPICS.acpDispatched]: resolveTargetedSessionPulse,
      [HUB_TOPICS.notificationRouted]: resolveTargetedSessionPulse,
    },
    overlay: createAcpLineageOverlay(),
  };
}

let registered = false;

export function registerAgentCardKinds(): void {
  if (registered) return;
  registered = true;
  registerCardKind(createAcpCardKindDefinition());
}
