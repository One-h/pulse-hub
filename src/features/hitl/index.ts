/**
 * Public entrypoint for the `hitl` feature.
 * Cross-feature and app-level consumers MUST import from `@features/hitl`
 * rather than reaching into internal subpaths (`components/`, `hooks/`, `model/`).
 * Keep named exports strictly <= 40 symbols.
 */
export { HitlTray } from './components/HitlTray';
export { useHitlInbox } from './hooks/useHitlInbox';
export { hitlBusHandlers } from './busHandlers';
export {
  EMPTY_HITL_SNAPSHOT,
  applyPreviewAskSubmission,
  applyPreviewClearAllPresents,
  applyPreviewClearCompletedPresents,
  applyPreviewDismissPresent,
  buildAskSubmissionPayload,
  buildInitialFormDraft,
  computeHitlHasAttention,
  detectNewAttentionCard,
  getSourceAgentMeta,
  isHitlStaleError,
  isPresentCardDismissible,
  resolveEffectiveAskOptions,
  validateAndNormalizeFormDraft,
} from './model/hitlHelpers';
