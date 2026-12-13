import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { listWidgetsWithState } from '@platform/api/widgets';
import { isTauriRuntime } from '@platform/runtime';
import type { AutoLayoutStrategy } from '../../../canvas-runtime/AutoLayout'; // TODO(#378)
import {
  loadAcpCreateDefaults,
  resolveInitialAcpCreateFormValues,
} from '../../../canvas-runtime/acpCreateDefaults'; // TODO(#378)
import {
  buildCommandPaletteItems,
  type CommandPaletteItem,
} from '../model/commandPalette';
import {
  buildContentMatchItems,
  searchWorkspaceContent,
} from '../model/workspaceContentSearch';
import {
  ACP_DRAWER_SESSION_ID,
  type AcpSessionRuntimeState,
} from '../../../canvas-runtime/acpSessionTimeline'; // TODO(#378)
import { computeRenderedBox } from '../../../canvas-runtime/cardGeometry'; // TODO(#378)
import type { SettingsTab } from '../../../components/SettingsModal'; // TODO(#378)
import type {
  AcpSessionCardRecord,
  CanvasInfo,
  CanvasLayoutItem,
  DefaultAcpPermissionMode,
  RenderedBox,
  ResolvedLocale,
  WorkspaceSearchHit,
} from '@contracts';
import type { WidgetBundleDto } from '../../../canvas-runtime/canvasSync'; // TODO(#378)
import { getDictionary } from '@shared/i18n';
import { THEMES, type ThemeId } from '@shared/theme/tokens';
import type { RestoredArtifactResult } from '../../../hooks/canvas/useArtifactArchive'; // TODO(#378)
import type { ArtifactLocateTarget } from '../../../hooks/canvas/useOffscreenArtifactLocate'; // TODO(#378)
import type { LocateAcpSessionOptions } from '../../../hooks/acp/useAcpFocusNavigation'; // TODO(#378)
import type { CreateAcpSessionCardInput } from '../../../hooks/useAcpSessions'; // TODO(#378)
import type { ShowToastFn } from '@shared/hooks/useToast';

export interface UseCommandPaletteParams {
  canvases: readonly CanvasInfo[];
  activeCanvasId: string;
  bundles: readonly WidgetBundleDto[];
  bundlesRef: React.MutableRefObject<WidgetBundleDto[]>;
  previewLayoutsByCanvasRef: React.MutableRefObject<Record<string, CanvasLayoutItem[]>>;
  sessions: readonly AcpSessionCardRecord[];
  drawerSession?: AcpSessionCardRecord | null;
  getRuntimeSnapshot?: () => Readonly<Record<string, AcpSessionRuntimeState>>;
  activeThemeId: ThemeId;
  acpDrawerOpen: boolean;
  minimapVisible?: boolean;
  defaultEngine: string;
  defaultAcpCwd: string;
  recentAcpCwds?: readonly string[];
  defaultAcpPermissionMode: DefaultAcpPermissionMode;
  defaultAcpAutoDeliverArtifacts: boolean;
  unreadNotificationCount: number;
  pendingHitlCount: number;
  developerMode: boolean;
  resolvedLocale: ResolvedLocale;
  onSwitchCanvas: (canvasId: string, options?: { silent?: boolean }) => Promise<void>;
  onCreateCanvas: (name: string) => Promise<void>;
  onFitToView: () => void;
  onResetViewport: () => void;
  onAutoLayout: (strategy: AutoLayoutStrategy) => Promise<void>;
  onAddWidgetToCanvas: (widgetId: string) => Promise<CanvasLayoutItem | null | void>;
  onRevealWidget?: (widgetId: string, fallbackLayout?: CanvasLayoutItem | null) => void;
  onLayoutChange?: (item: CanvasLayoutItem, options?: { persist?: boolean }) => void;
  onCenterOnBox: (box: RenderedBox, container?: undefined, canvasId?: string) => void;
  onLocateWidget: (target: ArtifactLocateTarget) => Promise<void>;
  onLocateAcpSession: (
    session: AcpSessionCardRecord,
    options?: LocateAcpSessionOptions,
  ) => Promise<void>;
  onCreateAcpSessionCard: (
    input: CreateAcpSessionCardInput,
  ) => Promise<AcpSessionCardRecord | null>;
  onRestoreAcpSession: (
    sessionId: string,
    availableCanvasIds?: readonly string[],
  ) => Promise<AcpSessionCardRecord | null>;
  onRestoreArtifact?: (widgetId: string) => Promise<RestoredArtifactResult | null>;
  onToggleAcpDrawer: () => void;
  onOpenAcpDrawer?: () => void;
  onSearchWorkspaceContent?: (query: string) => Promise<WorkspaceSearchHit[]>;
  onToggleMinimap?: () => void;
  onOpenSettingsAt: (tab: SettingsTab) => void;
  onSelectTheme: (themeId: ThemeId) => void;
  onOpenNotificationCenter: () => void;
  onOpenHitlInbox: () => void;
  onOpenArtifactFocus: (widgetId: string) => void;
  showToast: ShowToastFn;
}

export function deriveNextNewCanvasName(
  canvases: readonly CanvasInfo[],
  locale: ResolvedLocale,
): string {
  const dict = getDictionary(locale).commandPalette;
  const existingNames = new Set(canvases.map((c) => c.name.trim().toLowerCase()));
  let idx = canvases.length + 1;
  while (existingNames.has(dict.newCanvasDefaultName(idx).trim().toLowerCase())) {
    idx += 1;
  }
  return dict.newCanvasDefaultName(idx);
}

export function useCommandPalette({
  canvases,
  activeCanvasId,
  bundles,
  bundlesRef,
  previewLayoutsByCanvasRef,
  sessions,
  drawerSession = null,
  getRuntimeSnapshot,
  activeThemeId,
  acpDrawerOpen,
  minimapVisible = true,
  defaultEngine,
  defaultAcpCwd,
  recentAcpCwds = [],
  defaultAcpPermissionMode,
  defaultAcpAutoDeliverArtifacts,
  unreadNotificationCount,
  pendingHitlCount,
  developerMode,
  resolvedLocale,
  onSwitchCanvas,
  onCreateCanvas,
  onFitToView,
  onResetViewport,
  onAutoLayout,
  onAddWidgetToCanvas,
  onRevealWidget,
  onLayoutChange,
  onCenterOnBox,
  onLocateWidget,
  onLocateAcpSession,
  onCreateAcpSessionCard,
  onRestoreAcpSession,
  onRestoreArtifact,
  onToggleAcpDrawer,
  onOpenAcpDrawer,
  onSearchWorkspaceContent,
  onToggleMinimap,
  onOpenSettingsAt,
  onSelectTheme,
  onOpenNotificationCenter,
  onOpenHitlInbox,
  onOpenArtifactFocus,
  showToast,
}: UseCommandPaletteParams) {
  const [open, setOpen] = useState(false);
  const openRef = useRef(open);
  openRef.current = open;
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const hydrateSeqRef = useRef(0);
  const [hydratedLayoutsByCanvas, setHydratedLayoutsByCanvas] = useState<
    Record<string, CanvasLayoutItem[]>
  >({});

  const restoreFocusIfNeeded = useCallback(() => {
    const prev = previousFocusRef.current;
    previousFocusRef.current = null;
    if (!prev || typeof window === 'undefined') return;
    window.requestAnimationFrame(() => {
      if (prev.isConnected && typeof prev.focus === 'function') {
        prev.focus();
      }
    });
  }, []);

  const openCommandPalette = useCallback(() => {
    if (openRef.current) return;
    if (typeof document !== 'undefined' && document.activeElement instanceof HTMLElement) {
      previousFocusRef.current = document.activeElement;
    } else {
      previousFocusRef.current = null;
    }
    setOpen(true);
  }, []);

  const closeCommandPalette = useCallback(
    (options?: { restoreFocus?: boolean }) => {
      if (!openRef.current) return;
      setOpen(false);
      if (options?.restoreFocus) {
        restoreFocusIfNeeded();
      } else {
        previousFocusRef.current = null;
      }
    },
    [restoreFocusIfNeeded],
  );

  const toggleCommandPalette = useCallback(() => {
    if (openRef.current) {
      closeCommandPalette({ restoreFocus: true });
    } else {
      openCommandPalette();
    }
  }, [closeCommandPalette, openCommandPalette]);

  // Hydrate widget layouts across all canvases whenever the command palette opens
  useEffect(() => {
    if (!open) return;

    if (!isTauriRuntime()) {
      setHydratedLayoutsByCanvas({ ...previewLayoutsByCanvasRef.current });
      return;
    }

    const otherCanvases = canvases.filter((c) => c.id !== activeCanvasId);
    if (otherCanvases.length === 0) {
      setHydratedLayoutsByCanvas({});
      return;
    }

    const seq = (hydrateSeqRef.current += 1);
    void Promise.all(
      otherCanvases.map(async (c) => {
        try {
          const list = await listWidgetsWithState(c.id);
          const layouts = list
            .map((b) => b.layout)
            .filter((layout): layout is CanvasLayoutItem => Boolean(layout));
          return [c.id, layouts] as const;
        } catch {
          return [c.id, [] as CanvasLayoutItem[]] as const;
        }
      }),
    ).then((entries) => {
      if (hydrateSeqRef.current !== seq) return;
      const next: Record<string, CanvasLayoutItem[]> = {};
      for (const [cid, layouts] of entries) {
        next[cid] = layouts;
      }
      setHydratedLayoutsByCanvas(next);
    });
  }, [activeCanvasId, canvases, open, previewLayoutsByCanvasRef]);

  const items = useMemo<CommandPaletteItem[]>(() => {
    if (!open) return [];
    const layoutsByCanvas = isTauriRuntime()
      ? hydratedLayoutsByCanvas
      : { ...previewLayoutsByCanvasRef.current, ...hydratedLayoutsByCanvas };

    return buildCommandPaletteItems({
      canvases,
      activeCanvasId,
      bundles,
      layoutsByCanvas,
      sessions,
      activeThemeId,
      acpDrawerOpen,
      minimapVisible,
      unreadNotificationCount,
      pendingHitlCount,
      developerMode,
      locale: resolvedLocale,
    });
  }, [
    acpDrawerOpen,
    activeCanvasId,
    activeThemeId,
    bundles,
    canvases,
    developerMode,
    hydratedLayoutsByCanvas,
    minimapVisible,
    open,
    pendingHitlCount,
    previewLayoutsByCanvasRef,
    resolvedLocale,
    sessions,
    unreadNotificationCount,
  ]);

  const executeItem = useCallback(
    async (item: CommandPaletteItem, options?: { secondary?: boolean }) => {
      const secondary = Boolean(options?.secondary);
      closeCommandPalette({ restoreFocus: false });

      const payload = item.payload;
      switch (payload.kind) {
        case 'canvas': {
          if (payload.canvasId !== activeCanvasId) {
            await onSwitchCanvas(payload.canvasId);
          }
          return;
        }

        case 'session': {
          if (payload.archived) {
            const restored = await onRestoreAcpSession(
              payload.sessionId,
              canvases.map((c) => c.id),
            );
            if (restored) {
              await onLocateAcpSession(restored, {
                openFocus: secondary,
                onlyPanIfOutsideViewport: true,
                highlight: true,
              });
            }
            return;
          }
          const targetSession = sessions.find((s) => s.sessionId === payload.sessionId);
          if (targetSession) {
            await onLocateAcpSession(targetSession, { openFocus: secondary });
          }
          return;
        }

        case 'artifact': {
          if (payload.archived) {
            if (secondary) {
              onOpenArtifactFocus(payload.widgetId);
              return;
            }
            if (onRestoreArtifact) {
              const restored = await onRestoreArtifact(payload.widgetId);
              if (restored) {
                await onLocateWidget({
                  widgetId: payload.widgetId,
                  canvasId: restored.canvasId,
                  title: item.title,
                  isCrossCanvas: restored.canvasId !== activeCanvasId,
                  fallbackLayout: restored.layout,
                });
              }
            }
            return;
          }
          if (secondary) {
            if (payload.canvasId !== activeCanvasId) {
              await onSwitchCanvas(payload.canvasId, { silent: true });
            }
            onOpenArtifactFocus(payload.widgetId);
            return;
          }
          const isCrossCanvas = payload.canvasId !== activeCanvasId;
          if (isCrossCanvas) {
            await onSwitchCanvas(payload.canvasId, { silent: true });
          }
          const liveBundle = bundlesRef.current.find(
            (b) => b.package.manifest.id === payload.widgetId,
          );
          const candidateLayout =
            liveBundle?.layout &&
            (liveBundle.layout.canvasId || payload.canvasId) === payload.canvasId
              ? liveBundle.layout
              : payload.layout;
          let resolvedLayout = candidateLayout;
          if (candidateLayout && (payload.collapsed || !candidateLayout.visible)) {
            resolvedLayout = {
              ...candidateLayout,
              canvasId: candidateLayout.canvasId || payload.canvasId,
              visible: true,
            };
            onLayoutChange?.(resolvedLayout, { persist: true });
          }
          await onLocateWidget({
            widgetId: payload.widgetId,
            canvasId: payload.canvasId,
            title: item.title,
            isCrossCanvas: false,
            fallbackLayout: resolvedLayout,
          });
          return;
        }

        case 'widget': {
          if (!payload.canvasId) {
            const addedLayout = await onAddWidgetToCanvas(payload.widgetId);
            if (onRevealWidget) {
              onRevealWidget(payload.widgetId, addedLayout ?? null);
            } else {
              const addedBundle = bundlesRef.current.find(
                (b) => b.package.manifest.id === payload.widgetId,
              );
              if (addedBundle?.layout) {
                onCenterOnBox(
                  computeRenderedBox(addedBundle.layout, addedBundle.package),
                  undefined,
                  activeCanvasId,
                );
              }
            }
            return;
          }
          await onLocateWidget({
            widgetId: payload.widgetId,
            canvasId: payload.canvasId,
            title: item.title,
            isCrossCanvas: payload.canvasId !== activeCanvasId,
            fallbackLayout: payload.layout,
          });
          return;
        }

        case 'action': {
          switch (payload.actionId) {
            case 'fit-to-view':
              onFitToView();
              return;
            case 'reset-viewport':
              onResetViewport();
              return;
            case 'auto-layout-grid':
            case 'auto-layout-masonry':
            case 'auto-layout-focus':
              if (payload.layoutStrategy) {
                await onAutoLayout(payload.layoutStrategy);
              }
              return;
            case 'new-acp-session': {
              const stored = loadAcpCreateDefaults();
              const resolved = resolveInitialAcpCreateFormValues({
                stored,
                defaultEngine,
                defaultCwd: defaultAcpCwd,
                recentCwds: recentAcpCwds,
                defaultPermissionMode: defaultAcpPermissionMode,
                defaultAutoDeliverArtifacts: defaultAcpAutoDeliverArtifacts,
              });
              const created = await onCreateAcpSessionCard({
                engine: resolved.engine,
                cwd: resolved.cwd,
                canvasId: activeCanvasId,
                modelId: resolved.modelId || undefined,
                thoughtLevel: resolved.thoughtLevel || undefined,
                permissionMode: resolved.permissionMode,
                autoDeliverArtifacts: resolved.autoDeliverArtifacts,
              });
              if (created) {
                await onLocateAcpSession(created, {
                  onlyPanIfOutsideViewport: true,
                  highlight: true,
                  focusComposer: true,
                });
              }
              return;
            }
            case 'toggle-agent-drawer':
              onToggleAcpDrawer();
              return;
            case 'new-canvas': {
              const nextName = deriveNextNewCanvasName(canvases, resolvedLocale);
              await onCreateCanvas(nextName);
              return;
            }
            case 'open-settings-appearance':
            case 'open-settings-agent':
            case 'open-settings-notifications':
            case 'open-settings-updates':
            case 'open-settings-desktop':
            case 'open-settings-examples':
              if (payload.settingsTab) {
                onOpenSettingsAt(payload.settingsTab);
              }
              return;
            case 'cycle-theme': {
              if (payload.themeId) {
                onSelectTheme(payload.themeId);
                const theme = THEMES[payload.themeId];
                if (theme) {
                  showToast(getDictionary(resolvedLocale).commandPalette.themeSwitchedToast(theme.name));
                }
              }
              return;
            }
            case 'open-notifications':
              onOpenNotificationCenter();
              return;
            case 'open-hitl-inbox':
              onOpenHitlInbox();
              return;
            case 'toggle-minimap':
              onToggleMinimap?.();
              return;
            default: {
              if (payload.actionId.startsWith('select-theme:') && payload.themeId) {
                onSelectTheme(payload.themeId);
                const theme = THEMES[payload.themeId];
                if (theme) {
                  showToast(getDictionary(resolvedLocale).commandPalette.themeSwitchedToast(theme.name));
                }
              }
              return;
            }
          }
        }

        case 'contentMatch': {
          const { hit } = payload;
          const targetCanvasId = hit.canvasId || activeCanvasId;
          if (hit.kind === 'artifact') {
            if (secondary) {
              if (targetCanvasId !== activeCanvasId) {
                await onSwitchCanvas(targetCanvasId, { silent: true });
              }
              onOpenArtifactFocus(hit.targetId);
              return;
            }
            if (targetCanvasId !== activeCanvasId) {
              await onSwitchCanvas(targetCanvasId, { silent: true });
            }
            const liveBundle = bundlesRef.current.find(
              (b) => b.package.manifest.id === hit.targetId,
            );
            const fallbackFromCanvas =
              hydratedLayoutsByCanvas[targetCanvasId]?.find((l) => l.widgetId === hit.targetId) ??
              previewLayoutsByCanvasRef.current[targetCanvasId]?.find(
                (l) => l.widgetId === hit.targetId,
              ) ??
              null;
            const candidateLayout =
              liveBundle?.layout &&
              (liveBundle.layout.canvasId || targetCanvasId) === targetCanvasId
                ? liveBundle.layout
                : fallbackFromCanvas;
            let resolvedLayout = candidateLayout;
            if (candidateLayout && !candidateLayout.visible) {
              resolvedLayout = {
                ...candidateLayout,
                canvasId: candidateLayout.canvasId || targetCanvasId,
                visible: true,
              };
              onLayoutChange?.(resolvedLayout, { persist: true });
            }
            await onLocateWidget({
              widgetId: hit.targetId,
              canvasId: targetCanvasId,
              title: item.title,
              isCrossCanvas: false,
              fallbackLayout: resolvedLayout,
            });
            return;
          }

          if (hit.targetId === ACP_DRAWER_SESSION_ID) {
            if (targetCanvasId !== activeCanvasId) {
              await onSwitchCanvas(targetCanvasId);
            }
            if (onOpenAcpDrawer) {
              onOpenAcpDrawer();
            } else if (!acpDrawerOpen) {
              onToggleAcpDrawer();
            }
            return;
          }

          const targetSession = sessions.find((s) => s.sessionId === hit.targetId);
          if (targetSession) {
            await onLocateAcpSession(targetSession, {
              openFocus: true,
              highlight: true,
            });
          } else if (targetCanvasId !== activeCanvasId) {
            await onSwitchCanvas(targetCanvasId);
          }
          return;
        }
      }
    },
    [
      acpDrawerOpen,
      activeCanvasId,
      bundlesRef,
      canvases,
      closeCommandPalette,
      defaultAcpAutoDeliverArtifacts,
      defaultAcpCwd,
      defaultAcpPermissionMode,
      defaultEngine,
      hydratedLayoutsByCanvas,
      onAddWidgetToCanvas,
      onAutoLayout,
      onCenterOnBox,
      onCreateAcpSessionCard,
      onCreateCanvas,
      onFitToView,
      onLayoutChange,
      onLocateAcpSession,
      onLocateWidget,
      onOpenAcpDrawer,
      onOpenArtifactFocus,
      onOpenHitlInbox,
      onOpenNotificationCenter,
      onOpenSettingsAt,
      onResetViewport,
      onRestoreAcpSession,
      onRestoreArtifact,
      onRevealWidget,
      onSelectTheme,
      onSwitchCanvas,
      onToggleAcpDrawer,
      onToggleMinimap,
      previewLayoutsByCanvasRef,
      recentAcpCwds,
      resolvedLocale,
      sessions,
      showToast,
    ],
  );

  const searchContent = useCallback(
    async (rawQuery: string): Promise<CommandPaletteItem[]> => {
      const trimmed = rawQuery.trim();
      if (Array.from(trimmed).length < 2) {
        return [];
      }
      const hits = onSearchWorkspaceContent
        ? await onSearchWorkspaceContent(trimmed)
        : await searchWorkspaceContent(
            { query: trimmed, limit: 20 },
            {
              canvases,
              bundles: bundlesRef.current,
              layoutsByCanvas: {
                ...previewLayoutsByCanvasRef.current,
                ...hydratedLayoutsByCanvas,
              },
              sessions,
              drawerSession,
              runtimeBySession: getRuntimeSnapshot?.(),
              locale: resolvedLocale,
            },
          );
      return buildContentMatchItems(hits, {
        canvases,
        activeCanvasId,
        developerMode,
        locale: resolvedLocale,
      });
    },
    [
      activeCanvasId,
      bundlesRef,
      canvases,
      developerMode,
      drawerSession,
      hydratedLayoutsByCanvas,
      onSearchWorkspaceContent,
      previewLayoutsByCanvasRef,
      resolvedLocale,
      getRuntimeSnapshot,
      sessions,
    ],
  );

  return {
    open,
    openRef,
    items,
    searchContent,
    openCommandPalette,
    closeCommandPalette,
    toggleCommandPalette,
    executeItem,
  };
}
