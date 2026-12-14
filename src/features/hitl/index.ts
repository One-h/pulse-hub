/**
 * Public entrypoint for the `hitl` feature.
 * Cross-feature and app-level consumers MUST import from `@features/hitl`
 * rather than reaching into internal subpaths (`components/`, `hooks/`, `model/`).
 */
export { HitlTray, type HitlTrayProps } from './components/HitlTray';
export {
  useHitlInbox,
  type HitlCoordinatorPort,
  type UseHitlInboxParams,
} from './hooks/useHitlInbox';
export * from './model/hitlHelpers';
export * from './busHandlers';
