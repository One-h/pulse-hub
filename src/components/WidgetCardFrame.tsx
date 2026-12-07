import React from 'react';
import {
  actionRequiresConfirm,
  resolveActionKind,
} from '../canvas-runtime/aiActionRuntime';
import '../styles/context-sharing.css';
import '../styles/pinned-cards.css';
import { getVisibleBarActions } from '../canvas-runtime/AutoLayout';
import {
  WIDGET_FRAME_BORDER_PX,
  WIDGET_HEADER_HEIGHT,
} from '../canvas-runtime/canvasInteraction';
import {
  clampPinnedPosition,
  type PinnedSafeInsets,
  type ViewportDimensions,
} from '../canvas-runtime/pinnedLayout';
import {
  evaluateWidgetConfigReadiness,
  hasConfigSchemaFields,
} from '../canvas-runtime/configSchema';
import { resolvePackageHtml } from '../canvas-runtime/HtmlSandboxProtocol';
import type {
  ActionExecutionOutcome,
  ActionSpec,
  CanvasLayoutItem,
  WidgetBundleDto,
} from '../generated/protocol';
import type { ActionAdoptSignal, CardAiRunState } from '../hooks/useCardAiActions';
import {
  resolveWidgetActionLabel,
  resolveWidgetActions,
  resolveWidgetConfigSchema,
  resolveWidgetName,
  useI18n,
} from '../i18n';
import type { TargetWidgetContext } from '../theme/agentConfig';
import { useDeveloperMode } from '../theme/developerMode';
import type { DesignTokens } from '../theme/tokens';
import { CanvasCard } from './CanvasCard';
import { CardAiResultPanel } from './CardAiResultPanel';
import { HtmlSandboxCard } from './HtmlSandboxCard';
import { PinToggleButton } from './PinToggleButton';
import { SchemaCard } from './SchemaCard';
import { SvgCard } from './SvgCard';
import { WidgetSetupCard } from './WidgetSetupCard';

export interface WidgetAlertHighlight {
  historyId: string;
  ruleId: string;
  ruleName: string;
  title: string;
  body: string;
  firedAt: number;
}

interface WidgetCardFrameProps {
  bundle: WidgetBundleDto & { layout: CanvasLayoutItem };
  widgetState: Record<string, unknown>;
  widgetConfig: Record<string, unknown> | null;
  secretKeySet: Set<string>;
  tokens: DesignTokens;
  windowHidden: boolean;
  lowPower: boolean;
  cardPointerEventsEnabled: boolean;
  isSelected: boolean;
  isLineageDimmed?: boolean;
  alertHighlight?: WidgetAlertHighlight;
  dragPreview: { ids: Set<string>; dx: number; dy: number } | null;
  resizingPreview: { id: string; w: number; h: number } | null;
  arrivingColor?: string;
  runningActionKey: string | null;
  lastActionOutcome: ActionExecutionOutcome | null;
  aiRun?: CardAiRunState | null;
  lastAdoptedAiAction?: ActionAdoptSignal | null;
  onCancelAiAction?: (widgetId: string) => void;
  onCopyAiResult?: (widgetId: string) => void;
  onAdoptAiResult?: (widgetId: string) => void;
  onDismissAiResult?: (widgetId: string) => void;
  registerFrameRef: (widgetId: string, node: HTMLDivElement | null) => void;
  onHoverWidget: (widgetId: string | null) => void;
  onShiftSelectPointerDown: (widgetId: string, e: React.PointerEvent<HTMLDivElement>) => void;
  onDragStart: (widgetId: string, e: React.PointerEvent<HTMLDivElement>) => void;
  onResizeStart: (layout: CanvasLayoutItem, e: React.PointerEvent<HTMLDivElement>) => void;
  onUpdateWidgetState?: (widgetId: string, nextState: Record<string, unknown>) => void;
  onOpenConfig: (bundle: WidgetBundleDto) => void;
  onOpenWidgetNotifications?: (bundle: WidgetBundleDto) => void;
  onDismissWidgetHighlight?: (widgetId: string) => void;
  onTriggerAction: (bundle: WidgetBundleDto, action: ActionSpec) => void;
  onTriggerActionById: (
    widgetId: string,
    actionId: string,
    payload?: Record<string, unknown>,
  ) => { ok: boolean; error?: string };
  onSandboxStateUpdate: (widgetId: string, state: Record<string, unknown>, merge: boolean) => void;
  onRemixWidget: (target: TargetWidgetContext) => void;
  onRemoveFromCanvas: (widgetId: string) => void;
  onExportWidget: (widgetId: string) => void;
  onDeleteWidget: (widgetId: string) => void;
  onTogglePin?: (widgetId: string) => void;
  pinActive?: boolean;
  edgePromotedFromPinned?: boolean;
  pinnedViewportBounds?: {
    viewportSize: ViewportDimensions;
    insets?: Partial<PinnedSafeInsets>;
  };
  onRequestUnhide?: () => void;
  developerMode?: boolean;
}

export const WidgetCardFrame: React.FC<WidgetCardFrameProps> = ({
  bundle,
  widgetState,
  widgetConfig,
  secretKeySet,
  tokens,
  windowHidden,
  lowPower,
  cardPointerEventsEnabled,
  isSelected,
  isLineageDimmed = false,
  alertHighlight,
  dragPreview,
  resizingPreview,
  arrivingColor,
  runningActionKey,
  lastActionOutcome,
  aiRun = null,
  lastAdoptedAiAction = null,
  onCancelAiAction,
  onCopyAiResult,
  onAdoptAiResult,
  onDismissAiResult,
  registerFrameRef,
  onHoverWidget,
  onShiftSelectPointerDown,
  onDragStart,
  onResizeStart,
  onUpdateWidgetState,
  onOpenConfig,
  onOpenWidgetNotifications,
  onDismissWidgetHighlight,
  onTriggerAction,
  onTriggerActionById,
  onSandboxStateUpdate,
  onRemixWidget,
  onRemoveFromCanvas,
  onExportWidget,
  onDeleteWidget,
  onTogglePin,
  pinActive,
  edgePromotedFromPinned = false,
  pinnedViewportBounds,
  onRequestUnhide,
  developerMode,
}) => {
  const { resolvedLocale, t } = useI18n();
  const wf = t.widgetFrame;
  const isDevMode = useDeveloperMode(developerMode);
  const id = bundle.package.manifest.id;
  const layout = bundle.layout;
  const widgetTitle = resolveWidgetName(bundle.package.manifest, resolvedLocale);
  const localizedSchema = resolveWidgetConfigSchema(bundle.package.manifest, resolvedLocale);
  const readiness = evaluateWidgetConfigReadiness(
    localizedSchema,
    widgetConfig,
    secretKeySet,
    resolvedLocale,
  );
  const localizedActions = resolveWidgetActions(bundle.package.manifest, resolvedLocale);
  const actions = bundle.package.manifest.actions ?? [];
  const barActions = getVisibleBarActions({
    ...bundle.package.manifest,
    actions: localizedActions,
  });
  const hasConfig = hasConfigSchemaFields(bundle.package.manifest.configSchema);
  const allowAiRead = bundle.allowAiRead ?? bundle.package.manifest.allowAiRead ?? true;
  const isDraggingThis = Boolean(dragPreview && dragPreview.ids.has(id));
  const isResizingThis = resizingPreview?.id === id;
  const isPinned = Boolean(layout.pinned);
  const showPinActive = pinActive ?? isPinned;

  const displayW = isResizingThis && resizingPreview ? resizingPreview.w : layout.w;
  const displayH = isResizingThis && resizingPreview ? resizingPreview.h : layout.h;
  const baseOuterW = layout.w + WIDGET_FRAME_BORDER_PX;
  const baseOuterH =
    layout.h +
    WIDGET_HEADER_HEIGHT +
    (barActions.length > 0 ? 40 : 0) +
    WIDGET_FRAME_BORDER_PX;
  const clampedOrigin =
    isPinned && pinnedViewportBounds
      ? clampPinnedPosition(
          layout.x,
          layout.y,
          baseOuterW,
          baseOuterH,
          pinnedViewportBounds.viewportSize,
          pinnedViewportBounds.insets,
        )
      : { x: layout.x, y: layout.y };
  const displayX =
    isDraggingThis && dragPreview ? clampedOrigin.x + dragPreview.dx : clampedOrigin.x;
  const displayY =
    isDraggingThis && dragPreview ? clampedOrigin.y + dragPreview.dy : clampedOrigin.y;
  const isPulseArriving = Boolean(arrivingColor);

  return (
    <div
      ref={(node) => registerFrameRef(id, node)}
      data-widget-id={id}
      data-selected={isSelected ? 'true' : 'false'}
      data-pinned={isPinned ? 'true' : 'false'}
      data-edge-pinned-promoted={edgePromotedFromPinned ? 'true' : undefined}
      data-alert-highlighted={alertHighlight ? 'true' : 'false'}
      data-lineage-dimmed={isLineageDimmed ? 'true' : undefined}
      data-pulse-arrival={isPulseArriving ? 'true' : undefined}
      className={[
        'widget-frame',
        isSelected ? 'widget-frame-selected' : '',
        isPinned ? 'widget-frame-pinned' : '',
        isLineageDimmed ? 'acp-lineage-dimmed' : '',
        alertHighlight ? 'widget-frame-alert' : '',
        isDraggingThis ? 'dragging' : '',
        isResizingThis ? 'widget-frame-resizing' : '',
        isPulseArriving ? 'widget-frame-pulse-arrival' : '',
        !readiness.ready ? 'widget-frame-needs-setup' : '',
      ]
        .filter(Boolean)
        .join(' ')}
      style={
        {
          left: displayX,
          top: displayY,
          width: displayW + WIDGET_FRAME_BORDER_PX,
          zIndex: layout.zIndex + (isSelected ? 10 : 0) + (isDraggingThis || isResizingThis ? 20 : 0),
          ...(arrivingColor ? { '--ph-pulse-color': arrivingColor } : {}),
        } as React.CSSProperties
      }
      onMouseEnter={() => onHoverWidget(id)}
      onMouseLeave={() => onHoverWidget(null)}
      onPointerDown={(e) => onShiftSelectPointerDown(id, e)}
    >
      <div className="widget-drag-bar" onPointerDown={(e) => onDragStart(id, e)}>
        <span
          className="widget-bar-title"
          title={isDevMode ? `${widgetTitle} (${id})` : widgetTitle}
        >
          {widgetTitle}
        </span>
        <div className="widget-bar-actions" onPointerDown={(e) => e.stopPropagation()}>
          {alertHighlight && (
            <button
              type="button"
              className="widget-alert-pill"
              title={wf.alertTitle(alertHighlight.title, alertHighlight.body)}
              onClick={() => onDismissWidgetHighlight?.(id)}
            >
              {wf.alertBadge}
            </button>
          )}
          {!allowAiRead && (
            <button
              type="button"
              className="widget-privacy-tag"
              aria-label={t.aiActions.privacyTagAria}
              title={
                isDevMode
                  ? t.aiActions.privacyTagDevTitle
                  : t.aiActions.privacyTagTitle
              }
              onClick={() => onOpenConfig(bundle)}
            >
              🔒
            </button>
          )}
          {isDevMode && (
            <span className="widget-kind-tag">{bundle.package.manifest.renderer}</span>
          )}
          {onOpenWidgetNotifications && bundle.package.manifest.topics.length > 0 && (
            <button
              type="button"
              data-widget-notif-btn={id}
              className="mini-btn"
              title={wf.configureAlertsTitle}
              aria-label={wf.configureAlertsAria(widgetTitle)}
              onClick={() => onOpenWidgetNotifications(bundle)}
            >
              🔔
            </button>
          )}
          <button
            type="button"
            data-widget-config-btn={id}
            className={`mini-btn mini-btn-config ${!readiness.ready ? 'mini-btn-config-pending' : ''}`}
            title={
              !readiness.ready
                ? wf.needsConfigTitle
                : hasConfig
                  ? t.aiActions.configBtnBothTitle
                  : t.aiActions.configBtnAiOnlyTitle
            }
            aria-label={wf.configureAria(widgetTitle)}
            onClick={() => onOpenConfig(bundle)}
          >
            ⚙
          </button>
          <button
            type="button"
            className="mini-btn mini-btn-agent"
            title={wf.editWithAgentTitle(widgetTitle)}
            aria-label={wf.editWithAgentAria(widgetTitle)}
            onClick={() =>
              onRemixWidget({
                widgetId: id,
                name: widgetTitle,
                renderer: bundle.package.manifest.renderer,
                topics: bundle.package.manifest.topics,
              })
            }
          >
            ✦ AI
          </button>
          {onTogglePin && (
            <PinToggleButton
              cardId={id}
              pinned={showPinActive}
              title={showPinActive ? wf.unpinCardTitle : wf.pinCardTitle}
              ariaLabel={showPinActive ? wf.unpinCardAria(widgetTitle) : wf.pinCardAria(widgetTitle)}
              onToggle={onTogglePin}
            />
          )}
          <button
            type="button"
            className="mini-btn"
            title={wf.removeFromCanvasTitle}
            onClick={() => onRemoveFromCanvas(id)}
          >
            −
          </button>
          <button
            type="button"
            className="mini-btn"
            title={wf.exportPkgTitle}
            onClick={() => onExportWidget(id)}
          >
            ↗
          </button>
          <button
            type="button"
            className="mini-btn mini-btn-danger"
            data-testid={`widget-delete-btn-${id}`}
            title={wf.deleteWidgetTitle}
            onClick={() => onDeleteWidget(id)}
          >
            ×
          </button>
        </div>
      </div>

      <div className="widget-content" style={{ width: displayW, height: displayH }}>
        {!readiness.ready ? (
          <WidgetSetupCard
            bundle={bundle}
            readiness={readiness}
            developerMode={isDevMode}
            onConfigure={() => onOpenConfig(bundle)}
          />
        ) : bundle.package.manifest.renderer === 'canvas-worker' ? (
          <CanvasCard
            widgetId={id}
            code={bundle.package.viewJs ?? ''}
            width={displayW}
            height={displayH}
            state={widgetState}
            tokens={tokens}
            locale={resolvedLocale}
            windowHidden={windowHidden}
            lowPower={lowPower}
            pointerEventsEnabled={cardPointerEventsEnabled}
            developerMode={isDevMode}
            onRequestUnhide={onRequestUnhide}
            onPointerAction={(actionId) => {
              const action = actions.find((a) => a.id === actionId);
              if (action) {
                onTriggerAction(bundle, action);
              }
            }}
          />
        ) : bundle.package.manifest.renderer === 'html-sandbox' ? (
          <HtmlSandboxCard
            widgetId={id}
            title={widgetTitle}
            html={resolvePackageHtml(bundle.package)}
            width={displayW}
            height={displayH}
            state={widgetState}
            tokens={tokens}
            locale={resolvedLocale}
            actions={localizedActions}
            windowHidden={windowHidden}
            lowPower={lowPower}
            lastActionOutcome={lastActionOutcome}
            lastAdoptedAiAction={lastAdoptedAiAction}
            developerMode={isDevMode}
            onStateUpdate={onSandboxStateUpdate}
            onTriggerActionById={onTriggerActionById}
          />
        ) : bundle.package.manifest.renderer === 'svg' ? (
          <SvgCard title={widgetTitle} state={widgetState} />
        ) : (
          <SchemaCard
            title={widgetTitle}
            state={widgetState}
            permissions={bundle.package.manifest.permissions}
            onStateChange={
              onUpdateWidgetState
                ? (nextState) => onUpdateWidgetState(id, nextState)
                : undefined
            }
          />
        )}
        {readiness.ready && aiRun && (
          <CardAiResultPanel
            run={aiRun}
            windowHidden={windowHidden}
            developerMode={isDevMode}
            onCancel={(wid) => onCancelAiAction?.(wid)}
            onCopy={(wid) => onCopyAiResult?.(wid)}
            onAdopt={(wid) => onAdoptAiResult?.(wid)}
            onDismiss={(wid) => onDismissAiResult?.(wid)}
          />
        )}
      </div>

      {readiness.ready && barActions.length > 0 && (
        <div className="widget-actions-bar" onPointerDown={(e) => e.stopPropagation()}>
          {barActions.map((action) => {
            const actionKey = `${id}:${action.id}`;
            const actionLabel = resolveWidgetActionLabel(
              bundle.package.manifest,
              action,
              resolvedLocale,
            );
            const kind = resolveActionKind(action);
            const isAiPrompt = kind === 'ai_prompt';
            const isAiRunning = isAiPrompt && aiRun?.status === 'running' && aiRun.actionId === action.id;
            const isPending = runningActionKey === actionKey || isAiRunning;
            const needsConfirm = actionRequiresConfirm(action);
            const targetDesc =
              kind === 'bus_publish'
                ? `BUS ${action.topic ?? ''}`
                : isAiPrompt
                  ? `AI · ${action.cwd ?? t.aiActions.actionCwdFallback}`
                  : `${(action.method ?? 'POST').toUpperCase()} ${action.url ?? ''}`;
            const confirmSuffix = needsConfirm ? wf.actionRequiresConfirmSuffix : '';
            const actionTitle = isDevMode
              ? `${targetDesc}${confirmSuffix}`
              : `${actionLabel}${confirmSuffix}`;
            return (
              <React.Fragment key={action.id}>
                <button
                  type="button"
                  data-testid={`widget-action-${id}-${action.id}`}
                  className={[
                    'widget-action-btn',
                    isAiPrompt ? 'widget-action-btn-ai' : '',
                    isAiRunning ? 'widget-action-btn-loading' : '',
                    needsConfirm ? 'widget-action-confirm' : '',
                  ]
                    .filter(Boolean)
                    .join(' ')}
                  disabled={isPending}
                  title={actionTitle}
                  onClick={() => onTriggerAction(bundle, action)}
                >
                  {isAiRunning ? (
                    <>
                      {!windowHidden && <span className="widget-action-spinner" aria-hidden="true" />}
                      <span>{t.common.executing}</span>
                    </>
                  ) : isAiPrompt ? (
                    <>
                      <span className="widget-action-ai-glyph" aria-hidden="true">
                        ✦
                      </span>
                      <span>{actionLabel}</span>
                    </>
                  ) : isPending ? (
                    t.common.executing
                  ) : (
                    actionLabel
                  )}
                </button>
                {isAiRunning && onCancelAiAction && (
                  <button
                    type="button"
                    className="widget-action-cancel-btn"
                    data-testid={`card-ai-cancel-${id}`}
                    onClick={() => onCancelAiAction(id)}
                  >
                    {t.common.cancel}
                  </button>
                )}
              </React.Fragment>
            );
          })}
        </div>
      )}

      {isResizingThis && (
        <div className="widget-resize-pill">
          {displayW} × {displayH}
        </div>
      )}

      <div
        role="separator"
        aria-label={wf.resizeAria(widgetTitle)}
        title={wf.resizeTitle}
        className="widget-resize-handle"
        onPointerDown={(e) => onResizeStart(layout, e)}
      />
    </div>
  );
};
