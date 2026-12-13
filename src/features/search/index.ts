/**
 * Public entrypoint for the `search` feature.
 * Cross-feature and app-level consumers MUST import from `@features/search`
 * rather than reaching into internal subpaths (`components/`, `hooks/`, `model/`).
 */
export {
  CommandPaletteModal,
  type CommandPaletteModalProps,
} from './components/CommandPaletteModal';
export {
  deriveNextNewCanvasName,
  useCommandPalette,
  type UseCommandPaletteParams,
} from './hooks/useCommandPalette';
export * from './model/commandPalette';
export * from './model/workspaceContentSearch';
