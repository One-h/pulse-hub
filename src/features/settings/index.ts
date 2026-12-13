/**
 * Public entrypoint for the `settings` feature.
 * Cross-feature and app-level consumers MUST import from `@features/settings`
 * rather than reaching into internal subpaths (`components/`, `hooks/`, `model/`).
 */
export * from './model/desktopConfig';
export { SettingsModal } from './components/SettingsModal';
export {
  SETTINGS_TAB_GROUP_ORDER,
  SETTINGS_TAB_REGISTRY,
  getSettingsTabGroups,
  getSettingsTabs,
} from './components/tabRegistry';
export {
  copyMcpConfigToClipboard,
  type RuntimeInfo,
  type SettingsModalProps,
  type SettingsTab,
  type SettingsTabContext,
  type SettingsTabDescriptor,
  type SettingsTabGroupDescriptor,
  type SettingsTabGroupId,
} from './components/types';
export { AppearanceTab } from './components/AppearanceTab';
export { DesktopTab } from './components/DesktopTab';
export { DebugTab } from './components/DebugTab';
export {
  useDesktopSettings,
  type DesktopSettingsCoordinatorPort,
  type UseDesktopSettingsParams,
} from './hooks/useDesktopSettings';
export {
  isHotkeyRecordingActive,
  resolveRecordingKeyDown,
  syncHotkeyRecordingMode,
  useHotkeyRecorder,
  type ActiveHotkeyRecordingTarget,
  type HotkeyRecordingAction,
  type HotkeyRecordingTarget,
  type SyncHotkeyRecordingModeOptions,
  type UseHotkeyRecorderParams,
} from './hooks/useHotkeyRecorder';
