/**
 * Public entrypoint for the `desktop` feature.
 * Cross-feature and app-level consumers MUST import from `@features/desktop`
 * rather than reaching into internal subpaths (`components/`, `hooks/`, `model/`).
 */
export {
  FramelessTitleBar,
  getCloseActionLabel,
  getFramelessBarLayout,
  performWindowControl,
  type FramelessBarLayout,
  type FramelessTitleBarProps,
  type WindowControlAction,
  type WindowControlApi,
} from './components/FramelessTitleBar';
export {
  EdgeDrawerResizeHandle,
  INWARD_RESIZE_HANDLE_SPECS,
  clampEdgeSizePercent,
  computeInwardDeltaPx,
  computePreviewSizePercent,
  computeSteppedEdgePercent,
  computeTargetInnerExtent,
  getInwardResizeHandleSpec,
  type EdgeDrawerResizeHandleProps,
  type InwardResizeHandleSpec,
  type InwardSide,
  type ResizeAxis,
} from './components/EdgeDrawerResizeHandle';
export { AppUpdateModal, type AppUpdateModalProps } from './components/AppUpdateModal';
export { UpdatesTab } from './components/UpdatesTab';
export { useEdgeSummon, type UseEdgeSummonParams } from './hooks/useEdgeSummon';
export {
  useEdgeAdaptedCanvas,
  type UseEdgeAdaptedCanvasParams,
  type UseEdgeAdaptedCanvasResult,
} from './hooks/useEdgeAdaptedCanvas';
export {
  DEFAULT_APP_UPDATER_ENDPOINT,
  DEFAULT_GITHUB_RELEASES_URL,
  PREVIEW_UPDATE_STATE_EVENT,
  countActiveAcpSessions,
  createInitialUpdateState,
  formatByteSize,
  formatReleasePubDate,
  getBundledAppVersion,
  normalizeVersionTag,
  shouldShowUpdateHudPill,
  useAppUpdater,
  type ActiveAcpSessionsSummary,
  type UseAppUpdaterParams,
} from './hooks/useAppUpdater';
export {
  isSafeExternalUrl,
  isTauriDesktopRuntime,
  openExternalUrl,
  sanitizeExternalUrl,
  type OpenExternalUrlDeps,
} from './model/externalLinks';
