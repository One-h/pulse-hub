import { invokeTransport } from '../runtime';
import type {
  AcpRoutingHistoryEntry,
  NotificationHistoryEntry,
  NotificationRule,
  NotificationSettings,
  NotificationTriggerEvent,
  OsNotificationPermissionInfo,
  OsNotificationTestResult,
  ScheduleTestFireResult,
  ScheduledTrigger,
  TopicSummary,
  WebhookDeliveryEntry,
  WebhookTarget,
  WebhookTestSendResult,
} from '@contracts';
import { TAURI_COMMANDS } from './commands';

export function listBusTopics(): Promise<TopicSummary[]> {
  return invokeTransport(TAURI_COMMANDS.listBusTopics);
}

export function listNotificationRules(): Promise<NotificationRule[]> {
  return invokeTransport(TAURI_COMMANDS.listNotificationRules);
}

export function saveNotificationRule(rule: NotificationRule): Promise<NotificationRule> {
  return invokeTransport(TAURI_COMMANDS.saveNotificationRule, { rule });
}

export function setNotificationRuleEnabled(args: {
  id: string;
  enabled: boolean;
}): Promise<boolean> {
  return invokeTransport(TAURI_COMMANDS.setNotificationRuleEnabled, args);
}

export function deleteNotificationRule(id: string): Promise<boolean> {
  return invokeTransport(TAURI_COMMANDS.deleteNotificationRule, { id });
}

export function testFireNotificationRule(args: {
  id?: string | null;
  rule?: NotificationRule | null;
}): Promise<NotificationTriggerEvent> {
  return invokeTransport(TAURI_COMMANDS.testFireNotificationRule, args);
}

export function getNotificationSettings(): Promise<NotificationSettings> {
  return invokeTransport(TAURI_COMMANDS.getNotificationSettings);
}

export function updateNotificationSettings(
  settings: NotificationSettings,
): Promise<NotificationSettings> {
  return invokeTransport(TAURI_COMMANDS.updateNotificationSettings, { settings });
}

export function getOsNotificationPermission(): Promise<OsNotificationPermissionInfo> {
  return invokeTransport(TAURI_COMMANDS.getOsNotificationPermission);
}

export function requestOsNotificationPermission(): Promise<OsNotificationPermissionInfo> {
  return invokeTransport(TAURI_COMMANDS.requestOsNotificationPermission);
}

export function sendTestOsNotificationCommand(args?: {
  title?: string | null;
  body?: string | null;
}): Promise<OsNotificationTestResult> {
  return invokeTransport(TAURI_COMMANDS.sendTestOsNotification, {
    title: args?.title ?? null,
    body: args?.body ?? null,
  });
}

export function listNotificationHistory(
  limit?: number | null,
): Promise<NotificationHistoryEntry[]> {
  return invokeTransport(TAURI_COMMANDS.listNotificationHistory, {
    limit: limit ?? null,
  });
}

export function markNotificationHistoryRead(id?: string | null): Promise<number> {
  return invokeTransport(TAURI_COMMANDS.markNotificationHistoryRead, { id: id ?? null });
}

export function clearNotificationHistory(): Promise<number> {
  return invokeTransport(TAURI_COMMANDS.clearNotificationHistory);
}

export function listAcpRoutingHistory(limit?: number | null): Promise<AcpRoutingHistoryEntry[]> {
  return invokeTransport(TAURI_COMMANDS.listAcpRoutingHistory, {
    limit: limit ?? null,
  });
}

export function clearAcpRoutingHistory(): Promise<number> {
  return invokeTransport(TAURI_COMMANDS.clearAcpRoutingHistory);
}

export function listScheduledTriggers(): Promise<ScheduledTrigger[]> {
  return invokeTransport(TAURI_COMMANDS.listScheduledTriggers);
}

export function saveScheduledTrigger(trigger: ScheduledTrigger): Promise<ScheduledTrigger> {
  return invokeTransport(TAURI_COMMANDS.saveScheduledTrigger, { trigger });
}

export function setScheduledTriggerEnabled(args: {
  id: string;
  enabled: boolean;
}): Promise<ScheduledTrigger | null> {
  return invokeTransport(TAURI_COMMANDS.setScheduledTriggerEnabled, args);
}

export function deleteScheduledTrigger(id: string): Promise<boolean> {
  return invokeTransport(TAURI_COMMANDS.deleteScheduledTrigger, { id });
}

export function testFireScheduledTrigger(args: {
  id?: string | null;
  trigger?: ScheduledTrigger | null;
}): Promise<ScheduleTestFireResult> {
  return invokeTransport(TAURI_COMMANDS.testFireScheduledTrigger, args);
}

export function listWebhookTargets(): Promise<WebhookTarget[]> {
  return invokeTransport(TAURI_COMMANDS.listWebhookTargets);
}

export function saveWebhookTarget(target: WebhookTarget): Promise<WebhookTarget> {
  return invokeTransport(TAURI_COMMANDS.saveWebhookTarget, { target });
}

export function setWebhookTargetEnabled(args: {
  id: string;
  enabled: boolean;
}): Promise<WebhookTarget | null> {
  return invokeTransport(TAURI_COMMANDS.setWebhookTargetEnabled, args);
}

export function deleteWebhookTarget(id: string): Promise<boolean> {
  return invokeTransport(TAURI_COMMANDS.deleteWebhookTarget, { id });
}

export function testSendWebhookTarget(args: {
  id?: string | null;
  target?: WebhookTarget | null;
}): Promise<WebhookTestSendResult> {
  return invokeTransport(TAURI_COMMANDS.testSendWebhookTarget, args);
}

export function listWebhookDeliveries(args?: {
  targetId?: string | null;
  limit?: number | null;
}): Promise<WebhookDeliveryEntry[]> {
  return invokeTransport(TAURI_COMMANDS.listWebhookDeliveries, {
    targetId: args?.targetId ?? null,
    limit: args?.limit ?? null,
  });
}

export function clearWebhookDeliveries(): Promise<number> {
  return invokeTransport(TAURI_COMMANDS.clearWebhookDeliveries);
}
