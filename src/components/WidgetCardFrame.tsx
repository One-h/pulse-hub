import React from 'react';
import '../styles/context-sharing.css';
import { getVisibleBarActions } from '../canvas-runtime/AutoLayout';
import { WIDGET_FRAME_BORDER_PX } from '../canvas-runtime/canvasInteraction';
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
import type { TargetWidgetContext } from '../theme/agentConfig';
import { useDeveloperMode } from '../theme/developerMode';
import type { DesignTokens } from '../theme/tokens';
import { UI_COPY } from '../theme/uiCopy';
import { CanvasCard } from './CanvasCard';
import { HtmlSandboxCard } from './HtmlSandboxCard';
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
  alertHighlight?: WidgetAlertHighlight;
  dragPreview: { ids: Set<string>; dx: number; dy: number } | null;
  resizingPreview: { id: string; w: number; h: number } | null;
  arrivingColor?: string;
  runningActionKey: string | null;
  lastActionOutcome: ActionExecutionOutcome | null;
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
  alertHighlight,
  dragPreview,
  resizingPreview,
  arrivingColor,
  runningActionKey,
  lastActionOutcome,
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
  onRequestUnhide,
  developerMode,
}) => {
  const isDevMode = useDeveloperMode(developerMode);
  const id = bundle.package.manifest.id;
  const layout = bundle.layout;
  const readiness = evaluateWidgetConfigReadiness(
    bundle.package.manifest.configSchema,
    widgetConfig,
    secretKeySet,
  );
  const actions = bundle.package.manifest.actions ?? [];
  const barActions = getVisibleBarActions(bundle.package.manifest);
  const hasConfig = hasConfigSchemaFields(bundle.package.manifest.configSchema);
  const allowAiRead = bundle.allowAiRead ?? bundle.package.manifest.allowAiRead ?? true;
  const isDraggingThis = Boolean(dragPreview && dragPreview.ids.has(id));
  const isResizingThis = resizingPreview?.id === id;

  const displayX = isDraggingThis && dragPreview ? layout.x + dragPreview.dx : layout.x;
  const displayY = isDraggingThis && dragPreview ? layout.y + dragPreview.dy : layout.y;
  const displayW = isResizingThis && resizingPreview ? resizingPreview.w : layout.w;
  const displayH = isResizingThis && resizingPreview ? resizingPreview.h : layout.h;
  const isPulseArriving = Boolean(arrivingColor);

  return (
    <div
      ref={(node) => registerFrameRef(id, node)}
      data-widget-id={id}
      data-selected={isSelected ? 'true' : 'false'}
      data-alert-highlighted={alertHighlight ? 'true' : 'false'}
      data-pulse-arrival={isPulseArriving ? 'true' : undefined}
      className={[
        'widget-frame',
        isSelected ? 'widget-frame-selected' : '',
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
          zIndex: layout.zIndex,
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
          title={isDevMode ? `${bundle.package.manifest.name} (${id})` : bundle.package.manifest.name}
        >
          {bundle.package.manifest.name}
        </span>
        <div className="widget-bar-actions" onPointerDown={(e) => e.stopPropagation()}>
          {alertHighlight && (
            <button
              type="button"
              className="widget-alert-pill"
              title={`${alertHighlight.title}：${alertHighlight.body}（点击消除提醒高亮）`}
              onClick={() => onDismissWidgetHighlight?.(id)}
            >
              🔔 提醒 ×
            </button>
          )}
          {!allowAiRead && (
            <button
              type="button"
              className="widget-privacy-tag"
              aria-label="AI 屏蔽 · 已关闭外部 AI 读取"
              title={
                isDevMode
                  ? 'AI 屏蔽：MCP canvas.context 不会读取该卡（点击调整）'
                  : '已屏蔽外部 AI 读取（点击开启）'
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
              className="mini-btn"
              title="配置此卡提醒"
              aria-label={`配置 ${bundle.package.manifest.name} 提醒`}
              onClick={() => onOpenWidgetNotifications(bundle)}
            >
              🔔
            </button>
          )}
          <button
            type="button"
            className={`mini-btn mini-btn-config ${!readiness.ready ? 'mini-btn-config-pending' : ''}`}
            title={
              !readiness.ready
                ? '需完成必填配置'
                : hasConfig
                  ? '配置参数与 AI 共享'
                  : '外部 AI 共享设置'
            }
            aria-label={`配置 ${bundle.package.manifest.name}`}
            onClick={() => onOpenConfig(bundle)}
          >
            ⚙
          </button>
          <button
            type="button"
            className="mini-btn mini-btn-agent"
            title={`用 Agent 修改 ${bundle.package.manifest.name}`}
            aria-label={`用 Agent 修改 ${bundle.package.manifest.name}`}
            onClick={() =>
              onRemixWidget({
                widgetId: id,
                name: bundle.package.manifest.name,
                renderer: bundle.package.manifest.renderer,
                topics: bundle.package.manifest.topics,
              })
            }
          >
            ✦ AI
          </button>
          <button
            type="button"
            className="mini-btn"
            title="从当前画布移出"
            onClick={() => onRemoveFromCanvas(id)}
          >
            −
          </button>
          <button
            type="button"
            className="mini-btn"
            title={UI_COPY.cards.exportPackageTitle}
            onClick={() => onExportWidget(id)}
          >
            ↗
          </button>
          <button
            type="button"
            className="mini-btn mini-btn-danger"
            title="彻底删除卡片"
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
            title={bundle.package.manifest.name}
            html={resolvePackageHtml(bundle.package)}
            width={displayW}
            height={displayH}
            state={widgetState}
            tokens={tokens}
            actions={actions}
            windowHidden={windowHidden}
            lowPower={lowPower}
            lastActionOutcome={lastActionOutcome}
            developerMode={isDevMode}
            onStateUpdate={onSandboxStateUpdate}
            onTriggerActionById={onTriggerActionById}
          />
        ) : bundle.package.manifest.renderer === 'svg' ? (
          <SvgCard title={bundle.package.manifest.name} state={widgetState} />
        ) : (
          <SchemaCard
            title={bundle.package.manifest.name}
            state={widgetState}
            permissions={bundle.package.manifest.permissions}
            onStateChange={
              onUpdateWidgetState
                ? (nextState) => onUpdateWidgetState(id, nextState)
                : undefined
            }
          />
        )}
      </div>

      {readiness.ready && barActions.length > 0 && (
        <div className="widget-actions-bar" onPointerDown={(e) => e.stopPropagation()}>
          {barActions.map((action) => {
            const actionKey = `${id}:${action.id}`;
            const isPending = runningActionKey === actionKey;
            const targetDesc =
              action.type === 'bus_publish'
                ? `BUS ${action.topic ?? ''}`
                : `${(action.method ?? 'POST').toUpperCase()} ${action.url ?? ''}`;
            const confirmSuffix =
              action.requiresConfirm !== false ? UI_COPY.cards.confirmRequiredSuffix : '';
            const actionTitle = isDevMode
              ? `${targetDesc}${confirmSuffix}`
              : `${action.label}${confirmSuffix}`;
            return (
              <button
                key={action.id}
                type="button"
                className={`widget-action-btn ${action.requiresConfirm !== false ? 'widget-action-confirm' : ''}`}
                disabled={isPending}
                title={actionTitle}
                onClick={() => onTriggerAction(bundle, action)}
              >
                {isPending ? '执行中…' : action.label}
              </button>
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
        aria-label={`调整 ${bundle.package.manifest.name} 尺寸`}
        title="拖拽调整卡片大小"
        className="widget-resize-handle"
        onPointerDown={(e) => onResizeStart(layout, e)}
      />
    </div>
  );
};
