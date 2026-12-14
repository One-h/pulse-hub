/**
 * Public entrypoint for the `settings` feature.
 * Cross-feature and app-level consumers MUST import from `@features/settings`
 * rather than reaching into internal subpaths (`components/`, `hooks/`, `model/`).
 * Keep named exports strictly <= 40 symbols.
 */
export { SettingsModal } from './components/SettingsModal';
export { DesktopTab } from './components/DesktopTab';
export { SETTINGS_TAB_REGISTRY, getSettingsTabGroups } from './components/tabRegistry';
export { useDesktopSettings } from './hooks/useDesktopSettings';
export {
  isHotkeyRecordingActive,
  resolveRecordingKeyDown,
  syncHotkeyRecordingMode,
} from './hooks/useHotkeyRecorder';
export {
  HOTKEY_PRESETS,
  findHotkeyConflict,
  formatHeldModifiers,
  formatHotkeyDisplay,
  keyboardEventToHotkey,
  loadPreviewDesktopSettings,
  savePreviewDesktopSettings,
} from './model/desktopConfig';
