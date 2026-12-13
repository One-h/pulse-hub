import { invoke } from '@tauri-apps/api/core';
import type {
  AcpRoutingHistoryEntry,
  NotificationHistoryEntry,
  NotificationRule,
  NotificationSettings,
  NotificationTriggerEvent,
  OsNotificationPermissionInfo,
  OsNotificationTestResult,
  TopicSummary,
} from '@contracts';
import { TAURI_COMMANDS } from './commands';

export function listBusTopics(): Promise<TopicSummary[]> {
  return invoke<TopicSummary[]>(TAURI_COMMANDS.listBusTopics);
}

export function listNotificationRules(): Promise<NotificationRule[]> {
  return invoke<NotificationRule[]>(TAURI_COMMANDS.listNotificationRules);
}

export function saveNotificationRule(rule: NotificationRule): Promise<NotificationRule> {
  return invoke<NotificationRule>(TAURI_COMMANDS.saveNotificationRule, { rule });
}

export function setNotificationRuleEnabled(args: {
  id: string;
  enabled: boolean;
}): Promise<boolean> {
  return invoke<boolean>(TAURI_COMMANDS.setNotificationRuleEnabled, args);
}

export function deleteNotificationRule(id: string): Promise<boolean> {
  return invoke<boolean>(TAURI_COMMANDS.deleteNotificationRule, { id });
}

export function testFireNotificationRule(args: {
  id?: string | null;
  rule?: NotificationRule | null;
}): Promise<NotificationTriggerEvent> {
  return invoke<NotificationTriggerEvent>(TAURI_COMMANDS.testFireNotificationRule, args);
}

export function getNotificationSettings(): Promise<NotificationSettings> {
  return invoke<NotificationSettings>(TAURI_COMMANDS.getNotificationSettings);
}

export function updateNotificationSettings(
  settings: NotificationSettings,
): Promise<NotificationSettings> {
  return invoke<NotificationSettings>(TAURI_COMMANDS.updateNotificationSettings, { settings });
}

export function getOsNotificationPermission(): Promise<OsNotificationPermissionInfo> {
  return invoke<OsNotificationPermissionInfo>(TAURI_COMMANDS.getOsNotificationPermission);
}

export function requestOsNotificationPermission(): Promise<OsNotificationPermissionInfo> {
  return invoke<OsNotificationPermissionInfo>(TAURI_COMMANDS.requestOsNotificationPermission);
}

export function sendTestOsNotificationCommand(args?: {
  title?: string | null;
  body?: string | null;
}): Promise<OsNotificationTestResult> {
  return invoke<OsNotificationTestResult>(TAURI_COMMANDS.sendTestOsNotification, {
    title: args?.title ?? null,
    body: args?.body ?? null,
  });
}

export function listNotificationHistory(
  limit?: number | null,
): Promise<NotificationHistoryEntry[]> {
  return invoke<NotificationHistoryEntry[]>(TAURI_COMMANDS.listNotificationHistory, {
    limit: limit ?? null,
  });
}

export function markNotificationHistoryRead(id?: string | null): Promise<number> {
  return invoke<number>(TAURI_COMMANDS.markNotificationHistoryRead, { id: id ?? null });
}

export function clearNotificationHistory(): Promise<number> {
  return invoke<number>(TAURI_COMMANDS.clearNotificationHistory);
}

export function listAcpRoutingHistory(limit?: number | null): Promise<AcpRoutingHistoryEntry[]> {
  return invoke<AcpRoutingHistoryEntry[]>(TAURI_COMMANDS.listAcpRoutingHistory, {
    limit: limit ?? null,
  });
}

export function clearAcpRoutingHistory(): Promise<number> {
  return invoke<number>(TAURI_COMMANDS.clearAcpRoutingHistory);
}
