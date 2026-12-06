import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { AutoLayoutStrategy } from '../canvas-runtime/AutoLayout';
import type { CanvasInteractionMode } from '../canvas-runtime/canvasInteraction';
import { isLayoutVisibleOnCanvas } from '../canvas-runtime/canvasSync';
import { zoomViewportAt, type ViewportState } from '../canvas-runtime/Viewport';
import type {
  CanvasInfo,
  EdgeDirection,
  WidgetBundleDto,
  WidgetPackage,
} from '../generated/protocol';
import {
  resolveCanvasDisplayName,
  resolveWidgetName,
  useI18n,
} from '../i18n';
import { getBuiltinWidgetCatalog } from '../widgets/builtinCatalog';
import { CanvasSwitcher } from './CanvasSwitcher';

type BottomPopover = 'layout' | 'add-card' | null;

const LAYOUT_STRATEGIES: readonly AutoLayoutStrategy[] = ['grid', 'masonry', 'focus'];

const SelectIcon: React.FC = () => (
  <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path
      d="M3.2 2.2L12.8 8.3L8.3 9.4L10.6 13.4L8.9 14.3L6.6 10.3L3.5 12.8L3.2 2.2Z"
      fill="currentColor"
    />
  </svg>
);

const HandIcon: React.FC = () => (
  <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path
      d="M6.2 7.5V3.1C6.2 2.5 6.7 2 7.2 2C7.8 2 8.2 2.5 8.2 3.1V6.8M8.2 6.8V2.5C8.2 1.9 8.7 1.5 9.2 1.5C9.8 1.5 10.2 1.9 10.2 2.5V6.8M10.2 6.8V3.4C10.2 2.8 10.7 2.4 11.2 2.4C11.8 2.4 12.2 2.8 12.2 3.4V8.9C12.2 11.8 10.2 14 7.5 14C5.4 14 4 12.7 3.1 10.7L2.2 8.5C1.9 7.9 2.2 7.2 2.8 7C3.3 6.8 3.9 7 4.2 7.5L5.2 9.1V4.5C5.2 3.9 5.7 3.5 6.2 3.5"
      stroke="currentColor"
      strokeWidth="1.35"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

const PulseTopologyIcon: React.FC = () => (
  <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <circle cx="3.2" cy="4.2" r="1.7" fill="currentColor" />
    <circle cx="12.8" cy="11.8" r="1.7" fill="currentColor" />
    <path
      d="M4.8 4.4C8.4 4.4 7.6 11.6 11.2 11.6"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
    />
  </svg>
);

interface BottomDockProps {
  viewport: ViewportState;
  effectiveMode: CanvasInteractionMode;
  selectedCount: number;
  canvases: CanvasInfo[];
  activeCanvasId: string;
  activeEdge?: EdgeDirection | null;
  edgeAutoAdapt?: boolean;
  bundles: WidgetBundleDto[];
  galleryBusyId: string | null;
  pulseTopologyEnabled?: boolean;
  onViewportChange: React.Dispatch<React.SetStateAction<ViewportState>>;
  onChangeToolMode: (mode: CanvasInteractionMode) => void;
  onResetViewport: () => void;
  onAutoLayout: (strategy: AutoLayoutStrategy) => void;
  onTogglePulseTopology?: () => void;
  onSelectCanvas: (canvasId: string) => void;
  onCreateCanvas: (name: string) => void;
  onRenameCanvas: (canvasId: string, name: string) => void;
  onDeleteCanvas: (canvasId: string) => void;
  onAddWidgetToCanvas: (widgetId: string) => void;
  onRemoveWidgetFromCanvas: (widgetId: string) => void;
  onInstallBuiltinWidget: (pkg: WidgetPackage) => Promise<void>;
  onInstallAllBuiltinWidgets: (pkgs: WidgetPackage[]) => Promise<void>;
}

export const BottomDock: React.FC<BottomDockProps> = ({
  viewport,
  effectiveMode,
  selectedCount,
  canvases,
  activeCanvasId,
  activeEdge = null,
  edgeAutoAdapt = false,
  bundles,
  galleryBusyId,
  pulseTopologyEnabled = true,
  onViewportChange,
  onChangeToolMode,
  onResetViewport,
  onAutoLayout,
  onTogglePulseTopology,
  onSelectCanvas,
  onCreateCanvas,
  onRenameCanvas,
  onDeleteCanvas,
  onAddWidgetToCanvas,
  onRemoveWidgetFromCanvas,
  onInstallBuiltinWidget,
  onInstallAllBuiltinWidgets,
}) => {
  const { resolvedLocale, t } = useI18n();
  const dk = t.dock;
  const [openPopover, setOpenPopover] = useState<BottomPopover>(null);
  const [layoutStrategy, setLayoutStrategy] = useState<AutoLayoutStrategy>('grid');
  const dockRef = useRef<HTMLDivElement | null>(null);

  const catalogEntries = useMemo(
    () => getBuiltinWidgetCatalog(resolvedLocale),
    [resolvedLocale],
  );

  useEffect(() => {
    if (!openPopover) return;

    const handlePointerDown = (e: PointerEvent) => {
      if (dockRef.current && e.target instanceof Node && !dockRef.current.contains(e.target)) {
        setOpenPopover(null);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpenPopover(null);
      }
    };

    window.addEventListener('pointerdown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('pointerdown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [openPopover]);

  const bundleById = useMemo(
    () => new Map(bundles.map((b) => [b.package.manifest.id, b])),
    [bundles],
  );

  const missingExamples = useMemo(
    () =>
      catalogEntries
        .filter((entry) => !bundleById.has(entry.id))
        .map((entry) => entry.package),
    [bundleById, catalogEntries],
  );

  const availableInstalledCount = useMemo(
    () => bundles.filter((b) => !isLayoutVisibleOnCanvas(b.layout, activeCanvasId)).length,
    [bundles, activeCanvasId],
  );

  const activeCanvas = canvases.find((c) => c.id === activeCanvasId);
  const activeCanvasName = activeCanvas
    ? resolveCanvasDisplayName(activeCanvas, resolvedLocale)
    : t.canvasSwitcher.defaultCanvasName;

  const togglePopover = (target: Exclude<BottomPopover, null>) => {
    setOpenPopover((cur) => (cur === target ? null : target));
  };

  return (
    <div ref={dockRef} className="bottom-dock">
      {/* Left Capsule: Viewport & Auto-Layout */}
      <div
        className="bottom-dock-left"
        onPointerDown={(e) => e.stopPropagation()}
        onWheel={(e) => e.stopPropagation()}
      >
        {openPopover === 'layout' && (
          <div className="layout-menu-popover" role="menu" aria-label={dk.arrangeMenuAria}>
            <div className="layout-menu-header">{dk.arrangeMenuHeader}</div>
            {LAYOUT_STRATEGIES.map((strategy) => {
              const opt = dk.layouts[strategy];
              const isSelected = layoutStrategy === strategy;
              return (
                <button
                  key={strategy}
                  type="button"
                  role="menuitemradio"
                  aria-checked={isSelected}
                  className={`layout-menu-item ${isSelected ? 'active' : ''}`}
                  onClick={() => {
                    setLayoutStrategy(strategy);
                    onAutoLayout(strategy);
                    onResetViewport();
                    setOpenPopover(null);
                  }}
                >
                  <span className="layout-menu-label">{opt.label}</span>
                  <span className="layout-menu-hint">{opt.hint}</span>
                </button>
              );
            })}
          </div>
        )}

        <div className="canvas-mode-group" role="group" aria-label={dk.canvasModeGroupAria}>
          <button
            type="button"
            data-canvas-mode-btn="select"
            aria-pressed={effectiveMode === 'select'}
            className={`zoom-btn mode-btn ${effectiveMode === 'select' ? 'active' : ''}`}
            title={dk.selectModeTitle}
            onClick={(e) => {
              e.currentTarget.blur();
              onChangeToolMode('select');
            }}
          >
            <SelectIcon />
            <span>{dk.selectModeLabel}</span>
            <kbd>V</kbd>
          </button>
          <button
            type="button"
            data-canvas-mode-btn="pan"
            aria-pressed={effectiveMode === 'pan'}
            className={`zoom-btn mode-btn ${effectiveMode === 'pan' ? 'active' : ''}`}
            title={dk.handModeTitle}
            onClick={(e) => {
              e.currentTarget.blur();
              onChangeToolMode('pan');
            }}
          >
            <HandIcon />
            <span>{dk.handModeLabel}</span>
            <kbd>H</kbd>
          </button>
        </div>

        <span className="zoom-sep" />

        <button
          type="button"
          className="zoom-btn"
          title={dk.zoomOut}
          aria-label={dk.zoomOutAria}
          onClick={() =>
            onViewportChange((v) =>
              zoomViewportAt(v, 0.88, window.innerWidth / 2, window.innerHeight / 2),
            )
          }
        >
          −
        </button>
        <button
          type="button"
          className="zoom-btn zoom-readout-btn"
          title={dk.resetZoomTitle}
          aria-label={dk.resetZoomAria}
          onClick={onResetViewport}
        >
          {Math.round(viewport.scale * 100)}%
        </button>
        <button
          type="button"
          className="zoom-btn"
          title={dk.zoomIn}
          aria-label={dk.zoomInAria}
          onClick={() =>
            onViewportChange((v) =>
              zoomViewportAt(v, 1.12, window.innerWidth / 2, window.innerHeight / 2),
            )
          }
        >
          +
        </button>
        <span className="zoom-sep" />
        <button
          type="button"
          className={`zoom-btn layout-menu-trigger ${openPopover === 'layout' ? 'active' : ''}`}
          title={dk.arrangeMenuTitle}
          aria-haspopup="menu"
          aria-expanded={openPopover === 'layout'}
          onClick={() => togglePopover('layout')}
        >
          <span>{dk.arrangeLabel}</span>
          <span className="layout-menu-caret" aria-hidden="true">
            ▾
          </span>
        </button>
        {onTogglePulseTopology && (
          <>
            <span className="zoom-sep" />
            <button
              type="button"
              data-pulse-topology-toggle="true"
              aria-pressed={pulseTopologyEnabled}
              className={`zoom-btn mode-btn ${pulseTopologyEnabled ? 'active' : ''}`}
              title={pulseTopologyEnabled ? dk.pulseOnTitle : dk.pulseOffTitle}
              onClick={(e) => {
                e.currentTarget.blur();
                onTogglePulseTopology();
              }}
            >
              <PulseTopologyIcon />
              <span className="pulse-toggle-label">{dk.pulseLabel}</span>
            </button>
          </>
        )}
        {selectedCount > 0 && (
          <>
            <span className="zoom-sep" />
            <span className="dock-selection-pill" data-testid="selection-status">
              {dk.selectedCount(selectedCount)}
            </span>
          </>
        )}
        {activeEdge && edgeAutoAdapt && (
          <>
            <span className="zoom-sep" />
            <span
              className="zoom-edge-badge"
              data-testid="edge-adapted-badge"
              title={
                activeEdge === 'left' || activeEdge === 'right'
                  ? dk.edgeAdaptTooltipVertical
                  : dk.edgeAdaptTooltipHorizontal
              }
              aria-label={
                activeEdge === 'left' || activeEdge === 'right'
                  ? dk.edgeAdaptTooltipVertical
                  : dk.edgeAdaptTooltipHorizontal
              }
            >
              {activeEdge === 'left' || activeEdge === 'right'
                ? dk.edgeAdaptVertical
                : dk.edgeAdaptHorizontal}
            </span>
          </>
        )}
      </div>

      {/* Center Capsule: Multi-Canvas Switcher */}
      <CanvasSwitcher
        canvases={canvases}
        activeCanvasId={activeCanvasId}
        onSelectCanvas={onSelectCanvas}
        onCreateCanvas={onCreateCanvas}
        onRenameCanvas={onRenameCanvas}
        onDeleteCanvas={onDeleteCanvas}
        onInteraction={() => setOpenPopover(null)}
      />

      {/* Right Capsule: Unified Add-Card Entry */}
      <div
        className="bottom-dock-right"
        onPointerDown={(e) => e.stopPropagation()}
        onWheel={(e) => e.stopPropagation()}
      >
        {openPopover === 'add-card' && (
          <div className="add-card-popover" role="dialog" aria-label={dk.addCardDialogAria}>
            <div className="canvas-popover-header">
              <span>{dk.addCardHeader(activeCanvasName)}</span>
              <button
                type="button"
                className="icon-btn"
                onClick={() => setOpenPopover(null)}
                title={t.common.close}
                aria-label={dk.closeAddCardAria}
              >
                ✕
              </button>
            </div>

            <div className="add-card-columns">
              <section className="add-card-column" aria-label={dk.installedSectionAria}>
                <div className="add-card-col-header">
                  <span>{dk.installedSectionTitle}</span>
                  <span className="add-card-col-count">{bundles.length}</span>
                </div>
                {bundles.length === 0 ? (
                  <div className="canvas-popover-empty">{dk.noInstalledCards}</div>
                ) : (
                  <div className="canvas-popover-list">
                    {bundles.map((b) => {
                      const id = b.package.manifest.id;
                      const onCanvas = isLayoutVisibleOnCanvas(b.layout, activeCanvasId);
                      return (
                        <div key={id} className="canvas-popover-row">
                          <div className="canvas-popover-meta">
                            <span className="canvas-popover-name">
                              {resolveWidgetName(b.package.manifest, resolvedLocale)}
                            </span>
                            <span className="canvas-popover-kind">
                              {b.package.manifest.renderer}
                            </span>
                          </div>
                          {onCanvas ? (
                            <button
                              type="button"
                              className="canvas-popover-action canvas-popover-action-remove"
                              onClick={() => onRemoveWidgetFromCanvas(id)}
                            >
                              {dk.removeFromCanvas}
                            </button>
                          ) : (
                            <button
                              type="button"
                              className="canvas-popover-action canvas-popover-action-add"
                              onClick={() => onAddWidgetToCanvas(id)}
                            >
                              {dk.addToCanvas}
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>

              <section className="add-card-column" aria-label={dk.builtinSectionAria}>
                <div className="add-card-col-header">
                  <span>{dk.builtinSectionTitle}</span>
                  {missingExamples.length > 0 ? (
                    <button
                      type="button"
                      data-testid="dock-install-all-btn"
                      className="add-card-install-all-btn"
                      disabled={galleryBusyId !== null}
                      onClick={() => void onInstallAllBuiltinWidgets(missingExamples)}
                    >
                      {galleryBusyId === '__all__'
                        ? t.common.installing
                        : dk.installAllMissing(missingExamples.length)}
                    </button>
                  ) : (
                    <span className="add-card-col-count">{catalogEntries.length}</span>
                  )}
                </div>
                <div className="canvas-popover-list">
                  {catalogEntries.map((entry) => {
                    const installed = bundleById.get(entry.id);
                    const onCanvas = isLayoutVisibleOnCanvas(installed?.layout, activeCanvasId);
                    const { manifest } = entry.package;
                    const requiresApproval =
                      manifest.permissions.network.length > 0 ||
                      (manifest.permissions.commands?.length ?? 0) > 0;
                    const isBusy = galleryBusyId === entry.id || galleryBusyId === '__all__';

                    return (
                      <div key={entry.id} className="canvas-popover-row">
                        <div className="canvas-popover-meta">
                          <span className="canvas-popover-name">{entry.title}</span>
                          <span className="canvas-popover-kind" title={entry.sourceSummary}>
                            {manifest.renderer} · {entry.sourceSummary}
                          </span>
                        </div>
                        {!installed ? (
                          <button
                            type="button"
                            className="canvas-popover-action canvas-popover-action-add"
                            disabled={galleryBusyId !== null}
                            onClick={() => void onInstallBuiltinWidget(entry.package)}
                          >
                            {isBusy
                              ? t.common.installing
                              : requiresApproval
                                ? dk.approveInstall
                                : dk.install}
                          </button>
                        ) : !onCanvas ? (
                          <button
                            type="button"
                            className="canvas-popover-action canvas-popover-action-add"
                            onClick={() => onAddWidgetToCanvas(entry.id)}
                          >
                            {dk.addToCanvas}
                          </button>
                        ) : (
                          <span className="add-card-installed-tag">{dk.installedOnWall}</span>
                        )}
                      </div>
                    );
                  })}
                </div>
              </section>
            </div>
          </div>
        )}

        <button
          type="button"
          data-testid="dock-add-card-btn"
          className={`canvas-add-card-btn ${openPopover === 'add-card' ? 'active' : ''}`}
          aria-haspopup="dialog"
          aria-expanded={openPopover === 'add-card'}
          onClick={() => togglePopover('add-card')}
        >
          <span>{dk.addCardBtn}</span>
          {availableInstalledCount > 0 && (
            <span className="add-card-count-badge">{availableInstalledCount}</span>
          )}
        </button>
      </div>
    </div>
  );
};
