/**
 * Public entrypoint for the `desktop` feature.
 * Cross-feature and app-level consumers MUST import from `@features/desktop`
 * rather than reaching into internal subpaths (`components/`, `hooks/`, `model/`).
 * Keep named exports strictly <= 40 symbols.
 */
export {
  FramelessTitleBar,
  getCloseActionLabel,
  getFramelessBarLayout,
  performWindowControl,
  type WindowControlApi,
} from './components/FramelessTitleBar';
export {
  EdgeDrawerResizeHandle,
  clampEdgeSizePercent,
  computePreviewSizePercent,
  computeSteppedEdgePercent,
  computeTargetInnerExtent,
  getInwardResizeHandleSpec,
} from './components/EdgeDrawerResizeHandle';
export { AppUpdateModal } from './components/AppUpdateModal';
export { UpdatesTab } from './components/UpdatesTab';
export { useEdgeSummon } from './hooks/useEdgeSummon';
export { useEdgeAdaptedCanvas } from './hooks/useEdgeAdaptedCanvas';
export {
  countActiveAcpSessions,
  createInitialUpdateState,
  formatByteSize,
  formatReleasePubDate,
  shouldShowUpdateHudPill,
  useAppUpdater,
} from './hooks/useAppUpdater';
export { QuickCapturePanel } from './components/QuickCapturePanel';
export { isQuickCaptureWindowUrl } from './model/quickCapture';
export {
  isSafeExternalUrl,
  openExternalUrl,
  sanitizeExternalUrl,
} from './model/externalLinks';
