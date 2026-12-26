import { DEFAULT_NOTIFICATION_SETTINGS, NotificationsSettingsTab } from '@features/notifications';
import { UpdatesTab } from '@features/desktop';
import type {
  AcpSessionCardRecord,
  NotificationRule,
  ScheduledTrigger,
  TopicSummary,
  WebhookDeliveryEntry,
  WebhookTarget,
  WidgetBundle,
} from '@contracts';
import {
  getDictionary,
  type LocaleDictionary,
  type ResolvedLocale,
} from '@shared/i18n';
import { ExtensionsTab, WidgetGallery } from '@features/widgets';
import { AgentTab } from '@features/agent';
import { AppearanceTab } from './AppearanceTab';
import { DebugTab } from './DebugTab';
import { DesktopTab } from './DesktopTab';
import type {
  SettingsTab,
  SettingsTabDescriptor,
  SettingsTabGroupDescriptor,
  SettingsTabGroupId,
} from '@shared/ui/settings-kit';

const EMPTY_BUNDLES: WidgetBundle[] = [];
const EMPTY_ACP_SESSIONS: AcpSessionCardRecord[] = [];
const EMPTY_RULES: NotificationRule[] = [];
const EMPTY_SCHEDULES: ScheduledTrigger[] = [];
const EMPTY_WEBHOOK_TARGETS: WebhookTarget[] = [];
const EMPTY_WEBHOOK_DELIVERIES: WebhookDeliveryEntry[] = [];
const EMPTY_TOPICS: TopicSummary[] = [];

export const SETTINGS_TAB_GROUP_ORDER: readonly SettingsTabGroupId[] = [
  'general',
  'ai',
  'cards',
  'system',
];

/** Declarative settings tab registry mapping 8 tab IDs across 4 groups to dedicated views. */
export const SETTINGS_TAB_REGISTRY: readonly SettingsTabDescriptor[] = [
  {
    id: 'appearance',
    group: 'general',
    label: '通用与外观',
    description: '界面语言、主题配色与画布动态效果。',
    render: (ctx) => <AppearanceTab {...ctx} />,
  },
  {
    id: 'desktop',
    group: 'general',
    label: '窗口与快捷键',
    description: '悬浮窗口、托盘行为、全局快捷键与贴边呼出。',
    render: (ctx) => <DesktopTab {...ctx} />,
  },
  {
    id: 'agent',
    group: 'ai',
    label: 'AI 助手',
    description: '选择本地 AI 助手，配置默认目录与会话权限。',
    render: (ctx) => <AgentTab {...ctx} />,
  },
  {
    id: 'notifications',
    group: 'ai',
    label: '通知与事件路由',
    description: '管理系统桌面通知、静音时段与事件自动路由规则。',
    render: (ctx) => (
      <NotificationsSettingsTab
        bundles={ctx.bundles ?? EMPTY_BUNDLES}
        acpSessions={ctx.acpSessions ?? EMPTY_ACP_SESSIONS}
        rules={ctx.notificationRules ?? EMPTY_RULES}
        scheduledTriggers={ctx.scheduledTriggers ?? EMPTY_SCHEDULES}
        webhookTargets={ctx.webhookTargets ?? EMPTY_WEBHOOK_TARGETS}
        webhookDeliveries={ctx.webhookDeliveries ?? EMPTY_WEBHOOK_DELIVERIES}
        settings={ctx.notificationSettings ?? DEFAULT_NOTIFICATION_SETTINGS}
        unreadCount={ctx.unreadNotificationCount ?? 0}
        busTopics={ctx.busTopics ?? EMPTY_TOPICS}
        osNotificationPermission={ctx.osNotificationPermission ?? null}
        topicFilter={ctx.notificationTopicFilter ?? null}
        onClearTopicFilter={() => ctx.onClearNotificationTopicFilter?.()}
        onSaveRule={async (rule) =>
          ctx.onSaveNotificationRule ? ctx.onSaveNotificationRule(rule) : null
        }
        onToggleRule={async (id, enabled) => {
          await ctx.onToggleNotificationRule?.(id, enabled);
        }}
        onDeleteRule={async (id) => {
          await ctx.onDeleteNotificationRule?.(id);
        }}
        onTestFireRule={async (target) => {
          await ctx.onTestFireNotificationRule?.(target);
        }}
        onSaveScheduledTrigger={async (trigger) =>
          ctx.onSaveScheduledTrigger ? ctx.onSaveScheduledTrigger(trigger) : null
        }
        onToggleScheduledTrigger={async (id, enabled) => {
          await ctx.onToggleScheduledTrigger?.(id, enabled);
        }}
        onDeleteScheduledTrigger={async (id) => {
          await ctx.onDeleteScheduledTrigger?.(id);
        }}
        onTestFireScheduledTrigger={async (target) => {
          await ctx.onTestFireScheduledTrigger?.(target);
        }}
        onSaveWebhookTarget={async (target) =>
          ctx.onSaveWebhookTarget ? ctx.onSaveWebhookTarget(target) : null
        }
        onToggleWebhookTarget={async (id, enabled) => {
          await ctx.onToggleWebhookTarget?.(id, enabled);
        }}
        onDeleteWebhookTarget={async (id) => {
          await ctx.onDeleteWebhookTarget?.(id);
        }}
        onTestSendWebhookTarget={async (target) =>
          ctx.onTestSendWebhookTarget ? ctx.onTestSendWebhookTarget(target) : null
        }
        onClearWebhookDeliveries={async () => {
          await ctx.onClearWebhookDeliveries?.();
        }}
        onUpdateSettings={async (next) => {
          await ctx.onUpdateNotificationSettings?.(next);
        }}
        onRequestOsPermission={
          ctx.onRequestOsNotificationPermission
            ? async () => {
                await ctx.onRequestOsNotificationPermission?.();
              }
            : undefined
        }
        onSendTestOsNotification={
          ctx.onSendTestOsNotification
            ? async () => {
                await ctx.onSendTestOsNotification?.();
              }
            : undefined
        }
        onRefreshData={async () => {
          await ctx.onRefreshNotificationData?.();
        }}
        onOpenNotificationCenter={ctx.onOpenNotificationCenter}
        developerMode={ctx.developerMode}
        onNotify={ctx.onNotify}
      />
    ),
  },
  {
    id: 'examples',
    group: 'cards',
    label: '示例卡片库',
    description: '浏览并一键添加内置实用卡片到当前画布。',
    render: (ctx) => (
      <WidgetGallery
        installedIds={ctx.installedWidgetIds}
        busyId={ctx.galleryBusyId}
        developerMode={ctx.developerMode}
        onInstallWidget={ctx.onInstallBuiltinWidget}
        onInstallAll={ctx.onInstallAllBuiltinWidgets}
        onRemoveWidget={ctx.onRemoveBuiltinWidget}
      />
    ),
  },
  {
    id: 'extensions',
    group: 'cards',
    label: '插件与密钥',
    description: '导入本地卡片包并安全保管 API 令牌。',
    render: (ctx) => <ExtensionsTab {...ctx} />,
  },
  {
    id: 'updates',
    group: 'system',
    label: '关于与更新',
    description: '查看应用版本、检查更新并管理升级提示。',
    render: (ctx) => <UpdatesTab {...ctx} />,
  },
  {
    id: 'debug',
    group: 'system',
    label: '开发者与本地服务',
    description: '开发者模式、高级检查器与本机服务连接状态。',
    render: (ctx) => <DebugTab {...ctx} />,
  },
];

const TAB_LABEL_KEY: Record<
  SettingsTab,
  keyof Omit<LocaleDictionary['settingsModal']['tabs'], 'agentDev'>
> = {
  appearance: 'appearance',
  desktop: 'desktop',
  agent: 'agent',
  notifications: 'notifications',
  examples: 'gallery',
  extensions: 'extensions',
  updates: 'updates',
  debug: 'debug',
};

const TAB_DESC_KEY: Record<SettingsTab, keyof LocaleDictionary['settingsModal']['tabDescriptions']> =
  {
    appearance: 'appearance',
    desktop: 'desktop',
    agent: 'agent',
    notifications: 'notifications',
    examples: 'gallery',
    extensions: 'extensions',
    updates: 'updates',
    debug: 'debug',
  };

export function getSettingsTabs(
  locale?: ResolvedLocale,
  developerMode = false,
): SettingsTabDescriptor[] {
  const sm = getDictionary(locale).settingsModal;
  return SETTINGS_TAB_REGISTRY.map((entry) => ({
    ...entry,
    label:
      entry.id === 'agent' && developerMode
        ? sm.tabs.agentDev
        : sm.tabs[TAB_LABEL_KEY[entry.id]],
    description: sm.tabDescriptions[TAB_DESC_KEY[entry.id]],
  }));
}

export function getSettingsTabGroups(
  locale?: ResolvedLocale,
  developerMode = false,
): SettingsTabGroupDescriptor[] {
  const sm = getDictionary(locale).settingsModal;
  const tabs = getSettingsTabs(locale, developerMode);
  return SETTINGS_TAB_GROUP_ORDER.map((groupId) => ({
    id: groupId,
    label: sm.groups[groupId],
    tabs: tabs.filter((entry) => entry.group === groupId),
  }));
}
