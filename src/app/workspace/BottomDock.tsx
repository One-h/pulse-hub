import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AddAcpSessionSection,
  ArchivedAcpSessionsSection,
  agentHelpers,
  type CreateAcpSessionCardInput,
} from '@features/agent';
import { ArchivedArtifactsSection, artifactHelpers } from '@features/artifacts';
import {
  canvasGeometry,
  CanvasSwitcher,
  useViewportZoomPercent,
  type AutoLayoutStrategy,
  type ViewportState,
} from '@features/canvas';
import { isMacPlatform } from '@shared/lib/platformInfo';
import type {
  AcpSessionCardRecord,
  CanvasInfo,
  DefaultAcpPermissionMode,
  DetectedAcpAgent,
  EdgeDirection,
  WidgetBundle,
  WidgetPackage,
} from '@contracts';
import {
  resolveCanvasDisplayName,
  resolveWidgetName,
  useI18n,
} from '@shared/i18n';
import { useDeveloperMode } from '@shared/lib/developerMode';
import { getRendererCategoryLabel } from '@shared/i18n/uiCopy';
import { widgetHelpers } from '@features/widgets';

type BottomPopover = 'layout' | 'add-card' | null;

const LAYOUT_STRATEGIES: readonly AutoLayoutStrategy[] = ['cluster', 'grid', 'masonry', 'focus'];

const FitToViewIcon: React.FC = () => (
  <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path
      d="M2.5 5.5V3C2.5 2.72 2.72 2.5 3 2.5H5.5M10.5 2.5H13C13.28 2.5 13.5 2.72 13.5 3V5.5M13.5 10.5V13C13.5 13.28 13.28 13.5 13 13.5H10.5M5.5 13.5H3C2.72 13.5 2.5 13.28 2.5 13V10.5"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
    <rect
      x="5"
      y="5"
      width="6"
      height="6"
      rx="1"
      stroke="currentColor"
      strokeWidth="1.3"
    />
  </svg>
);

const MarqueeIcon: React.FC = () => (
  <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path
      d="M2.5 5.5V3.5C2.5 2.95 2.95 2.5 3.5 2.5H5.5M10.5 2.5H12.5C13.05 2.5 13.5 2.95 13.5 3.5V5.5M13.5 10.5V12.5C13.5 13.05 13.05 13.5 12.5 13.5H10.5M5.5 13.5H3.5C2.95 13.5 2.5 13.05 2.5 12.5V10.5"
      stroke="currentColor"
      strokeWidth="1.45"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
    <rect
      x="5.5"
      y="5.5"
      width="5"
      height="5"
      rx="1"
      fill="currentColor"
      fillOpacity="0.28"
      stroke="currentColor"
      strokeWidth="1.1"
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
  viewport?: ViewportState;
  zoomPercent?: number;
  marqueeMode: boolean;
  selectedCount: number;
  canvases: CanvasInfo[];
  activeCanvasId: string;
  activeEdge?: EdgeDirection | null;
  edgeAutoAdapt?: boolean;
  bundles: WidgetBundle[];
  galleryBusyId: string | null;
  pulseTopologyEnabled?: boolean;
  onViewportChange: React.Dispatch<React.SetStateAction<ViewportState>>;
  onToggleMarqueeMode: () => void;
  onResetViewport: () => void;
  onFitToView?: () => void;
  onAutoLayout: (strategy: AutoLayoutStrategy, options?: { syncZones?: boolean }) => void;
  archivableCompletedCount?: number;
  onOpenBatchArchive?: () => void;
  onTogglePulseTopology?: () => void;
  onSelectCanvas: (canvasId: string) => void;
  onCreateCanvas: (name: string) => void;
  onRenameCanvas: (canvasId: string, name: string) => void;
  onDeleteCanvas: (canvasId: string) => void;
  onAddWidgetToCanvas: (widgetId: string) => void;
  onRemoveWidgetFromCanvas: (widgetId: string) => void;
  onInstallBuiltinWidget: (pkg: WidgetPackage) => Promise<void>;
  onInstallAllBuiltinWidgets: (pkgs: WidgetPackage[]) => Promise<void>;
  agents?: DetectedAcpAgent[];
  acpSessions?: readonly AcpSessionCardRecord[];
  defaultAcpEngine?: string;
  onOpenAgentSettings?: () => void;
  defaultAcpCwd?: string;
  defaultAcpPermissionMode?: DefaultAcpPermissionMode;
  defaultAcpAutoDeliverArtifacts?: boolean;
  recentAcpCwds?: readonly string[];
  addCardOpen?: boolean;
  addCardFocusSeq?: number;
  onAddCardOpenChange?: (open: boolean) => void;
  archivedAcpSessions?: readonly AcpSessionCardRecord[];
  linkedArtifactCountBySessionId?: Readonly<Record<string, number>>;
  archivedArtifacts?: readonly WidgetBundle[];
  creatingAcpSession?: boolean;
  onCreateAcpSessionCard?: (input: CreateAcpSessionCardInput) => Promise<unknown>;
  onPickAcpDirectory?: (defaultPath?: string) => Promise<string | null>;
  onRemoveRecentAcpCwd?: (cwd: string) => void | Promise<void>;
  onRestoreAcpSession?: (sessionId: string) => void | Promise<unknown>;
  onDeleteArchivedAcpSession?: (sessionId: string) => void | Promise<unknown>;
  onPreviewArchivedArtifact?: (widgetId: string) => void;
  onRestoreArchivedArtifact?: (widgetId: string) => void | Promise<unknown>;
  onDeleteArchivedArtifact?: (widgetId: string) => void | Promise<unknown>;
  onClearArchivedArtifacts?: () => void | Promise<unknown>;
  onCreateZoneFromSelection?: () => void;
  onCreateEmptyZone?: () => void;
}

export const BottomDock: React.FC<BottomDockProps> = React.memo(function BottomDock({
  viewport: viewportProp,
  zoomPercent: zoomPercentProp,
  marqueeMode,
  selectedCount,
  canvases,
  activeCanvasId,
  activeEdge = null,
  edgeAutoAdapt = false,
  bundles,
  galleryBusyId,
  pulseTopologyEnabled = true,
  onViewportChange,
  onToggleMarqueeMode,
  onResetViewport,
  onFitToView,
  onAutoLayout,
  archivableCompletedCount = 0,
  onOpenBatchArchive,
  onTogglePulseTopology,
  onSelectCanvas,
  onCreateCanvas,
  onRenameCanvas,
  onDeleteCanvas,
  onAddWidgetToCanvas,
  onRemoveWidgetFromCanvas,
  onInstallBuiltinWidget,
  onInstallAllBuiltinWidgets,
  agents = [],
  acpSessions = [],
  defaultAcpEngine,
  onOpenAgentSettings,
  defaultAcpCwd = '~/workspace/pulse-hub',
  defaultAcpPermissionMode = 'ask',
  defaultAcpAutoDeliverArtifacts = false,
  recentAcpCwds = [],
  addCardOpen,
  addCardFocusSeq = 0,
  onAddCardOpenChange,
  archivedAcpSessions = [],
  linkedArtifactCountBySessionId,
  archivedArtifacts = [],
  creatingAcpSession = false,
  onCreateAcpSessionCard,
  onPickAcpDirectory,
  onRemoveRecentAcpCwd,
  onRestoreAcpSession,
  onDeleteArchivedAcpSession,
  onPreviewArchivedArtifact,
  onRestoreArchivedArtifact,
  onDeleteArchivedArtifact,
  onClearArchivedArtifacts,
  onCreateZoneFromSelection,
  onCreateEmptyZone,
}) {
  const { resolvedLocale, t } = useI18n();
  const dk = t.dock;
  const isDevMode = useDeveloperMode();
  const subscribedZoomPercent = useViewportZoomPercent(viewportProp?.scale);
  const displayZoomPercent = zoomPercentProp ?? subscribedZoomPercent;
  const [internalPopover, setInternalPopover] = useState<BottomPopover>(null);
  const [layoutStrategy, setLayoutStrategy] = useState<AutoLayoutStrategy>('cluster');
  const [clusterSyncZones, setClusterSyncZones] = useState(true);
  const dockRef = useRef<HTMLDivElement | null>(null);
  const addCardPopoverRef = useRef<HTMLDivElement | null>(null);
  const newAcpShortcutHint = useMemo(() => agentHelpers.getNewAcpSessionShortcutHint(isMacPlatform()), []);

  const isAddCardControlled = addCardOpen !== undefined;
  const openPopover: BottomPopover = isAddCardControlled
    ? addCardOpen
      ? 'add-card'
      : internalPopover === 'layout'
        ? 'layout'
        : null
    : internalPopover;

  const setOpenPopover = (
    next: BottomPopover | ((cur: BottomPopover) => BottomPopover),
  ) => {
    const resolved = typeof next === 'function' ? next(openPopover) : next;
    if (isAddCardControlled) {
      if (resolved === 'add-card') {
        setInternalPopover(null);
        onAddCardOpenChange?.(true);
      } else {
        onAddCardOpenChange?.(false);
        setInternalPopover(resolved === 'layout' ? 'layout' : null);
      }
    } else {
      setInternalPopover(resolved);
    }
  };

  useEffect(() => {
    if (openPopover === 'add-card' && addCardFocusSeq > 0 && addCardPopoverRef.current) {
      addCardPopoverRef.current.scrollTop = 0;
    }
  }, [addCardFocusSeq, openPopover]);

  const catalogEntries = useMemo(
    () => widgetHelpers.getBuiltinWidgetCatalog(resolvedLocale),
    [resolvedLocale],
  );
  const catalogGroups = useMemo(
    () => widgetHelpers.groupCatalogByCategory(catalogEntries),
    [catalogEntries],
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

  const activeBundles = useMemo(
    () => bundles.filter((b) => !artifactHelpers.isArchivedArtifact(b)),
    [bundles],
  );

  const availableInstalledCount = useMemo(
    () =>
      activeBundles.filter((b) => !canvasGeometry.isLayoutVisibleOnCanvas(b.layout, activeCanvasId))
        .length,
    [activeBundles, activeCanvasId],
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
                <React.Fragment key={strategy}>
                  <button
                    type="button"
                    role="menuitemradio"
                    data-testid={`layout-strategy-${strategy}`}
                    aria-checked={isSelected}
                    className={`layout-menu-item ${isSelected ? 'active' : ''}`}
                    onClick={() => {
                      setLayoutStrategy(strategy);
                      onAutoLayout(
                        strategy,
                        strategy === 'cluster' ? { syncZones: clusterSyncZones } : undefined,
                      );
                      onResetViewport();
                      setOpenPopover(null);
                    }}
                  >
                    <span className="layout-menu-label">{opt.label}</span>
                    <span className="layout-menu-hint">{opt.hint}</span>
                  </button>
                  {strategy === 'cluster' && (
                    <label
                      className="layout-menu-sync-zones-toggle"
                      title={dk.clusterSyncZonesHint}
                      onClick={(e) => e.stopPropagation()}
                    >
                      <input
                        type="checkbox"
                        data-testid="layout-cluster-sync-zones-checkbox"
                        checked={clusterSyncZones}
                        onChange={(e) => setClusterSyncZones(e.target.checked)}
                      />
                      <span>{dk.clusterSyncZonesLabel}</span>
                    </label>
                  )}
                </React.Fragment>
              );
            })}
            {archivableCompletedCount > 0 && onOpenBatchArchive && (
              <>
                <div className="layout-menu-divider" />
                <button
                  type="button"
                  role="menuitem"
                  className="layout-menu-batch-archive-btn"
                  data-testid="dock-batch-archive-btn"
                  data-archivable-count={archivableCompletedCount}
                  title={dk.batchArchiveEntryHint}
                  onClick={() => {
                    setOpenPopover(null);
                    onOpenBatchArchive();
                  }}
                >
                  <span className="layout-menu-label">
                    {dk.batchArchiveEntryLabel(archivableCompletedCount)}
                  </span>
                </button>
              </>
            )}
          </div>
        )}

        <button
          type="button"
          data-canvas-marquee-toggle="true"
          aria-pressed={marqueeMode}
          aria-label={dk.marqueeToggleAria}
          className={`zoom-btn mode-btn ${marqueeMode ? 'active' : ''}`}
          title={marqueeMode ? dk.marqueeOnTitle : dk.marqueeOffTitle}
          onClick={(e) => {
            e.currentTarget.blur();
            onToggleMarqueeMode();
          }}
        >
          <MarqueeIcon />
          <span>{dk.marqueeToggleLabel}</span>
        </button>

        <span className="zoom-sep" />

        <button
          type="button"
          data-testid="canvas-zoom-out-btn"
          className="zoom-btn"
          title={dk.zoomOut}
          aria-label={dk.zoomOutAria}
          onClick={() =>
            onViewportChange((v) =>
              canvasGeometry.zoomViewportAt(v, 0.88, window.innerWidth / 2, window.innerHeight / 2),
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
          onDoubleClick={() => onFitToView?.()}
        >
          {displayZoomPercent}%
        </button>
        <button
          type="button"
          data-testid="canvas-zoom-in-btn"
          className="zoom-btn"
          title={dk.zoomIn}
          aria-label={dk.zoomInAria}
          onClick={() =>
            onViewportChange((v) =>
              canvasGeometry.zoomViewportAt(v, 1.12, window.innerWidth / 2, window.innerHeight / 2),
            )
          }
        >
          +
        </button>
        <button
          type="button"
          data-testid="canvas-fit-view-btn"
          className="zoom-btn zoom-fit-btn"
          title={dk.fitToViewTitle}
          aria-label={dk.fitToViewAria}
          onClick={() => onFitToView?.()}
        >
          <FitToViewIcon />
          <span className="zoom-fit-label">{dk.fitToViewLabel}</span>
        </button>
        <span className="zoom-sep" />
        <button
          type="button"
          data-testid="canvas-arrange-menu-trigger"
          className={`zoom-btn layout-menu-trigger ${openPopover === 'layout' ? 'active' : ''}`}
          title={dk.arrangeMenuTitle}
          aria-haspopup="menu"
          aria-expanded={openPopover === 'layout'}
          onClick={() => togglePopover('layout')}
        >
          <span>{dk.arrangeLabel}</span>
          {archivableCompletedCount > 0 && (
            <span
              className="layout-menu-archivable-dot"
              data-testid="dock-arrange-archivable-count"
              title={dk.batchArchiveEntryLabel(archivableCompletedCount)}
            >
              {archivableCompletedCount}
            </span>
          )}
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
            {onCreateZoneFromSelection && (
              <button
                type="button"
                className="dock-create-zone-btn"
                data-testid="create-zone-from-selection-btn"
                title={dk.createZoneFromSelectionTitle}
                onClick={onCreateZoneFromSelection}
              >
                {dk.createZoneFromSelection}
              </button>
            )}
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
          <div
            ref={addCardPopoverRef}
            className="add-card-popover"
            role="dialog"
            aria-label={dk.addCardDialogAria}
          >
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

            {onCreateEmptyZone && (
              <div className="add-card-zone-strip">
                <span className="add-card-zone-strip-hint">{dk.newZoneTitle}</span>
                <button
                  type="button"
                  className="dock-create-zone-btn"
                  data-testid="add-card-create-zone-btn"
                  onClick={() => {
                    onCreateEmptyZone();
                    setOpenPopover(null);
                  }}
                >
                  {dk.newZoneBtn}
                </button>
              </div>
            )}

            {onCreateAcpSessionCard && (
              <AddAcpSessionSection
                agents={agents}
                sessions={acpSessions}
                defaultEngine={defaultAcpEngine}
                onOpenAgentSettings={onOpenAgentSettings}
                defaultCwd={defaultAcpCwd}
                defaultPermissionMode={defaultAcpPermissionMode}
                defaultAutoDeliverArtifacts={defaultAcpAutoDeliverArtifacts}
                recentCwds={recentAcpCwds}
                autoFocusToken={addCardFocusSeq}
                creating={creatingAcpSession}
                onCreateSessionCard={onCreateAcpSessionCard}
                onPickDirectory={onPickAcpDirectory}
                onRemoveRecentCwd={onRemoveRecentAcpCwd}
                onCreated={() => setOpenPopover(null)}
              />
            )}

            {onRestoreAcpSession && onDeleteArchivedAcpSession && (
              <ArchivedAcpSessionsSection
                archivedSessions={archivedAcpSessions}
                linkedArtifactCountBySessionId={linkedArtifactCountBySessionId}
                onRestoreSession={onRestoreAcpSession}
                onDeleteArchivedSession={onDeleteArchivedAcpSession}
                onRestored={() => setOpenPopover(null)}
              />
            )}

            {onPreviewArchivedArtifact &&
              onRestoreArchivedArtifact &&
              onDeleteArchivedArtifact &&
              onClearArchivedArtifacts && (
                <ArchivedArtifactsSection
                  archivedArtifacts={archivedArtifacts}
                  canvases={canvases}
                  onPreviewArtifact={onPreviewArchivedArtifact}
                  onRestoreArtifact={onRestoreArchivedArtifact}
                  onDeleteArchivedArtifact={onDeleteArchivedArtifact}
                  onClearArchivedArtifacts={onClearArchivedArtifacts}
                  onRestored={() => setOpenPopover(null)}
                />
              )}

            <div className="add-card-columns">
              <section className="add-card-column" aria-label={dk.installedSectionAria}>
                <div className="add-card-col-header">
                  <span>{dk.installedSectionTitle}</span>
                  <span className="add-card-col-count">{activeBundles.length}</span>
                </div>
                {activeBundles.length === 0 ? (
                  <div className="canvas-popover-empty">{dk.noInstalledCards}</div>
                ) : (
                  <div className="canvas-popover-list">
                    {activeBundles.map((b) => {
                      const id = b.package.manifest.id;
                      const onCanvas = canvasGeometry.isLayoutVisibleOnCanvas(
                        b.layout,
                        activeCanvasId,
                      );
                      return (
                        <div key={id} className="canvas-popover-row">
                          <div className="canvas-popover-meta">
                            <span className="canvas-popover-name">
                              {resolveWidgetName(b.package.manifest, resolvedLocale)}
                            </span>
                            <span className="canvas-popover-kind">
                              {getRendererCategoryLabel(
                                b.package.manifest.renderer,
                                isDevMode,
                                resolvedLocale,
                              )}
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
                        ? dk.addingBusy
                        : dk.installAllMissing(missingExamples.length)}
                    </button>
                  ) : (
                    <span className="add-card-col-count">{catalogEntries.length}</span>
                  )}
                </div>
                <div className="canvas-popover-list">
                  {catalogGroups.map((group) => (
                    <div
                      key={group.category}
                      className="dock-category-group"
                      data-dock-category-group={group.category}
                    >
                      <div className="dock-category-header">
                        <span>{t.widgetGallery.categories[group.category]}</span>
                        <span className="dock-category-count">{group.entries.length}</span>
                      </div>
                      {group.entries.map((entry) => {
                        const installed = bundleById.get(entry.id);
                        const onCanvas = canvasGeometry.isLayoutVisibleOnCanvas(
                          installed?.layout,
                          activeCanvasId,
                        );
                        const { manifest } = entry.package;
                        const requiresApproval =
                          (manifest.permissions?.network?.length ?? 0) > 0 ||
                          (manifest.permissions?.commands?.length ?? 0) > 0;
                        const isBusy = galleryBusyId === entry.id || galleryBusyId === '__all__';

                        return (
                          <div
                            key={entry.id}
                            className="canvas-popover-row"
                            data-catalog-slug={entry.id.replace(/^com\.pulsehub\./, '')}
                            data-catalog-category={entry.category}
                          >
                            <div className="canvas-popover-meta">
                              <span className="canvas-popover-name">{entry.title}</span>
                              <span
                                className="canvas-popover-kind"
                                title={isDevMode ? entry.sourceSummary : entry.description}
                              >
                                {isDevMode
                                  ? `${manifest.renderer} · ${entry.sourceSummary}`
                                  : entry.description}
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
                                  ? dk.addingBusy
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
                  ))}
                </div>
              </section>
            </div>
          </div>
        )}

        <button
          type="button"
          data-testid="dock-add-card-btn"
          className={`canvas-add-card-btn ${openPopover === 'add-card' ? 'active' : ''}`}
          title={dk.addCardBtnTitle(newAcpShortcutHint)}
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
});
