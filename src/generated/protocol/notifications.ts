// Synced with schemas/*.schema.json exported from crates/widget-pkg

import type { RouteToAcpSessionAction } from './acp';
import type { EdgeDirection } from './desktop';

export type ConditionOperator =
  | 'eq'
  | 'neq'
  | 'gt'
  | 'gte'
  | 'lt'
  | 'lte'
  | 'contains'
  | 'exists';

export type ConditionMatchMode = 'all' | 'any';

export interface NotificationCondition {
  path: string;
  op: ConditionOperator;
  value?: unknown;
}

export interface OsNotificationAction {
  enabled: boolean;
  title: string;
  body: string;
}

export interface NotificationActions {
  osNotification?: OsNotificationAction | null;
  highlightWidgetId?: string | null;
  summonEdge?: EdgeDirection | null;
  routeToAcpSession?: RouteToAcpSessionAction | null;
}

export interface NotificationPreset {
  id: string;
  name: string;
  description?: string | null;
  topic: string;
  matchMode: ConditionMatchMode;
  conditions: NotificationCondition[];
  forSec: number;
  cooldownSec: number;
  dedupKeyTemplate?: string | null;
  dedupTtlSec?: number;
  actions: NotificationActions;
}

export interface NotificationRule {
  id: string;
  name: string;
  enabled: boolean;
  topic: string;
  matchMode: ConditionMatchMode;
  conditions: NotificationCondition[];
  forSec: number;
  cooldownSec: number;
  dedupKeyTemplate?: string | null;
  dedupTtlSec?: number;
  actions: NotificationActions;
  sourceWidgetId?: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface QuietHoursConfig {
  enabled: boolean;
  startHhmm: string;
  endHhmm: string;
}

export interface NotificationSettings {
  notificationsMuted: boolean;
  quietHours?: QuietHoursConfig | null;
  autoRoutingPaused?: boolean;
  osNotifyOnHitlAsk?: boolean;
  osNotifyOnAcpPermission?: boolean;
  osNotifyOnAcpComplete?: boolean;
  osNotifyOnlyWhenUnfocused?: boolean;
}

export type OsNotificationPermissionState = 'granted' | 'denied' | 'prompt' | 'unknown';

export interface OsNotificationPermissionInfo {
  state: OsNotificationPermissionState;
  pluginAvailable: boolean;
  platform: string;
  detail?: string | null;
}

export interface OsNotificationTestResult {
  sent: boolean;
  permissionState: OsNotificationPermissionState;
  error?: string | null;
}

export interface NotificationHistoryEntry {
  id: string;
  ruleId: string;
  ruleName: string;
  topic: string;
  title: string;
  body: string;
  highlightWidgetId?: string | null;
  summonEdge?: EdgeDirection | null;
  payloadPreview?: string | null;
  read: boolean;
  isTest: boolean;
  firedAt: number;
}

export interface NotificationTriggerEvent {
  historyId: string;
  ruleId: string;
  ruleName: string;
  topic: string;
  title: string;
  body: string;
  osNotification?: OsNotificationAction | null;
  highlightWidgetId?: string | null;
  summonEdge?: EdgeDirection | null;
  payloadPreview?: string | null;
  isTest: boolean;
  firedAt: number;
}

export interface TopicSummary {
  topic: string;
  sampleCount: number;
  lastTs: number;
}
