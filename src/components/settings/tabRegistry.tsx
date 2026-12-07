import { DEFAULT_NOTIFICATION_SETTINGS } from '../../canvas-runtime/notificationRules';
import type {
  AcpRoutingHistoryEntry,
  AcpSessionCardRecord,
  NotificationHistoryEntry,
  NotificationRule,
  TopicSummary,
  WidgetBundleDto,
} from '../../generated/protocol';
import {
  getDictionary,
  type LocaleDictionary,
  type ResolvedLocale,
} from '../../i18n';
import { WidgetGallery } from '../WidgetGallery';
import { AgentTab } from './AgentTab';
import { AppearanceTab } from './AppearanceTab';
import { DebugTab } from './DebugTab';
import { DesktopTab } from './DesktopTab';
import { ExtensionsTab } from './ExtensionsTab';
import { NotificationsSettingsTab } from './NotificationsTab';
import type { SettingsTab, SettingsTabDescriptor } from './types';

const EMPTY_BUNDLES: WidgetBundleDto[] = [];
const EMPTY_ACP_SESSIONS: AcpSessionCardRecord[] = [];
const EMPTY_RULES: NotificationRule[] = [];
const EMPTY_HISTORY: NotificationHistoryEntry[] = [];
const EMPTY_ROUTING_HISTORY: AcpRoutingHistoryEntry[] = [];
const EMPTY_TOPICS: TopicSummary[] = [];

/** Declarative settings tab registry mapping tab IDs to dedicated tab views. */
export const SETTINGS_TAB_REGISTRY: readonly SettingsTabDescriptor[] = [
  {
    id: 'appearance',
    label: '外观与窗口',
    render: (ctx) => <AppearanceTab {...ctx} />,
  },
  {
    id: 'desktop',
    label: '托盘与快捷键',
    render: (ctx) => <DesktopTab {...ctx} />,
  },
  {
    id: 'notifications',
    label: '通知规则',
    getBadge: (props, locale) => {
      const unreadCount = (props.notificationHistory ?? EMPTY_HISTORY).filter(
        (item) => !item.read,
      ).length;
      return unreadCount > 0
        ? {
            count: unreadCount,
            ariaLabel: getDictionary(locale).settingsModal.unreadBadgeAria(unreadCount),
          }
        : null;
    },
    render: (ctx) => (
      <NotificationsSettingsTab
        bundles={ctx.bundles ?? EMPTY_BUNDLES}
        acpSessions={ctx.acpSessions ?? EMPTY_ACP_SESSIONS}
        rules={ctx.notificationRules ?? EMPTY_RULES}
        settings={ctx.notificationSettings ?? DEFAULT_NOTIFICATION_SETTINGS}
        history={ctx.notificationHistory ?? EMPTY_HISTORY}
        acpRoutingHistory={ctx.acpRoutingHistory ?? EMPTY_ROUTING_HISTORY}
        busTopics={ctx.busTopics ?? EMPTY_TOPICS}
        osNotificationPermission={ctx.osNotificationPermission ?? null}
        topicFilter={ctx.notificationTopicFilter ?? null}
        onClearTopicFilter={() => ctx.onClearNotificationTopicFilter?.()}
        onSaveRule={async (rule) => (ctx.onSaveNotificationRule ? ctx.onSaveNotificationRule(rule) : null)}
        onToggleRule={async (id, enabled) => {
          await ctx.onToggleNotificationRule?.(id, enabled);
        }}
        onDeleteRule={async (id) => {
          await ctx.onDeleteNotificationRule?.(id);
        }}
        onTestFireRule={async (target) => {
          await ctx.onTestFireNotificationRule?.(target);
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
        onMarkHistoryRead={async (id) => {
          await ctx.onMarkNotificationHistoryRead?.(id);
        }}
        onClearHistory={async () => {
          await ctx.onClearNotificationHistory?.();
        }}
        onClearRoutingHistory={async () => {
          await ctx.onClearAcpRoutingHistory?.();
        }}
        onRefreshData={async () => {
          await ctx.onRefreshNotificationData?.();
        }}
        onFocusWidget={(widgetId) => ctx.onFocusHighlightedWidget?.(widgetId)}
        developerMode={ctx.developerMode}
        onNotify={ctx.onNotify}
      />
    ),
  },
  {
    id: 'examples',
    label: '示例卡片',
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
    id: 'agent',
    label: 'AI 助手',
    render: (ctx) => <AgentTab {...ctx} />,
  },
  {
    id: 'extensions',
    label: '插件与密钥',
    render: (ctx) => <ExtensionsTab {...ctx} />,
  },
  {
    id: 'debug',
    label: '本地服务',
    render: (ctx) => <DebugTab {...ctx} />,
  },
];

const TAB_DICTIONARY_KEY: Record<SettingsTab, keyof LocaleDictionary['settingsModal']['tabs']> = {
  appearance: 'appearance',
  desktop: 'desktop',
  notifications: 'notifications',
  examples: 'gallery',
  agent: 'agent',
  extensions: 'extensions',
  debug: 'debug',
};

export function getSettingsTabs(locale?: ResolvedLocale): SettingsTabDescriptor[] {
  const tabs = getDictionary(locale).settingsModal.tabs;
  return SETTINGS_TAB_REGISTRY.map((entry) => ({
    ...entry,
    label: tabs[TAB_DICTIONARY_KEY[entry.id]],
  }));
}
