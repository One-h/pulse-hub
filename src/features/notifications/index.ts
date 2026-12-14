/**
 * Public entrypoint for the `notifications` feature.
 * Cross-feature and app-level consumers MUST import from `@features/notifications`
 * rather than reaching into internal subpaths (`components/`, `hooks/`, `model/`, `settings/`).
 * Keep named exports strictly <= 40 symbols.
 */
export { NotificationCenterDrawer } from './components/NotificationCenterDrawer';
export {
  useNotifications,
  type PreviewAcpRouteDeliveryResult,
} from './hooks/useNotifications';
export {
  DEFAULT_NOTIFICATION_SETTINGS,
  collectDiscoveredTopics,
  createEmptyPreviewRuleRuntime,
  evaluatePreviewEventAgainstRules,
  extractPreviewJsonPath,
  filterRulesForTopics,
  interpolatePreviewTemplate,
  isPresetInstalled,
  parseConditionInputValue,
  presetToNotificationRule,
  topicMatchesPattern,
  type NotificationTopicFilter,
} from './model/notificationRules';
export {
  checkOsNotificationPermission,
  normalizeNotificationSettings,
  requestOsNotificationPermission,
  sendTestOsNotification,
} from './model/osNotifications';
export {
  buildPreviewManagedFeedbackRules,
  deriveMonitorFeedbackPillState,
  formatFeedbackLastTime,
  type MonitorFeedbackPillState,
} from './model/monitorFeedback';
export { NotificationsSettingsTab } from './settings/NotificationsTab';
export { createDraftFromRule, draftToRule } from './settings/notifications';
export {
  NOTIFICATION_FRAME_EXTENSION_ID,
  type NotificationFrameExtensionData,
} from './frame/notificationFrameExtension';
export { registerNotificationsExtensions } from './registerNotificationsExtensions';
export { notificationsBusHandlers } from './busHandlers';
