/**
 * Public entrypoint for the `notifications` feature.
 * Cross-feature and app-level consumers MUST import from `@features/notifications`
 * rather than reaching into internal subpaths (`components/`, `hooks/`, `model/`, `settings/`).
 */
export {
  NotificationCenterDrawer,
  type NotificationCenterDrawerProps,
  type NotificationCenterView,
  type NotificationHistoryFilter,
} from './components/NotificationCenterDrawer';
export {
  MonitorFeedbackPill,
  type MonitorFeedbackPillProps,
} from './components/MonitorFeedbackPill';
export {
  useNotifications,
  type NotificationsCoordinatorPort,
  type PreviewAcpRouteDeliveryResult,
  type UseNotificationsParams,
} from './hooks/useNotifications';
export * from './model/notificationRules';
export * from './model/osNotifications';
export * from './model/monitorFeedback';
export {
  NotificationsSettingsTab,
  type NotificationsSubView,
} from './settings/NotificationsTab';
export {
  OsNotificationsSection,
  type OsNotificationsSectionProps,
} from './settings/OsNotificationsSection';
export * from './settings/notifications';
export * from './frame/notificationFrameExtension';
export * from './registerNotificationsExtensions';
export * from './busHandlers';
