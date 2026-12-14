/**
 * Public entrypoint for the `search` feature.
 * Cross-feature and app-level consumers MUST import from `@features/search`
 * rather than reaching into internal subpaths (`components/`, `hooks/`, `model/`).
 * Keep named exports strictly <= 40 symbols.
 */
export { CommandPaletteModal } from './components/CommandPaletteModal';
export { deriveNextNewCanvasName, useCommandPalette } from './hooks/useCommandPalette';
export {
  COMMAND_PALETTE_EMPTY_GROUP_ORDER,
  COMMAND_PALETTE_SEARCH_GROUP_ORDER,
  buildCommandPaletteItems,
  fuzzyScoreText,
  getCommandPaletteShortcutHint,
  isCommandPaletteShortcut,
  scoreCommandPaletteItem,
  searchCommandPalette,
  shouldTriggerCommandPaletteShortcut,
  type CommandPaletteBuildInput,
} from './model/commandPalette';
export {
  WORKSPACE_CONTENT_SEARCH_DEBOUNCE_MS,
  buildContentMatchItems,
  createWorkspaceContentSearchController,
  mergeCommandPaletteContentMatches,
  searchPreviewWorkspaceContent,
} from './model/workspaceContentSearch';
