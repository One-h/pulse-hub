import type React from 'react';
import type {
  AcpSessionCardRecord,
  AppUpdateState,
  CanvasInfo,
  DesktopSettings,
  DetectedAcpAgent,
  EdgeDirection,
  EdgeHotkeysStatus,
  EdgeSummonSlot,
  NotificationRule,
  NotificationSettings,
  OsNotificationPermissionInfo,
  ResolvedLocale,
  RuntimeInfo,
  ScheduledTrigger,
  SharedResolverSpec,
  SharedResolverSummary,
  SharedResolverTestResult,
  TopicSummary,
  WebhookDeliveryEntry,
  WebhookTarget,
  WebhookTestSendResult,
  WidgetBundle,
  WidgetPackage,
} from '@contracts';
import type { AgentPreference } from '@shared/config/desktopSettings';
import { getDictionary } from '@shared/i18n';
import { copyTextToClipboard } from '@shared/lib/clipboard';
import type { DesignTokens, ThemeId } from '@shared/theme/tokens';

export type SettingsTab =
  | 'appearance'
  | 'desktop'
  | 'agent'
  | 'notifications'
  | 'examples'
  | 'extensions'
  | 'updates'
  | 'debug';

export type SettingsTabGroupId = 'general' | 'ai' | 'cards' | 'system';

export interface SettingsModalProps {
  open: boolean;
  tab: SettingsTab;
  runtime: RuntimeInfo | null;
  activeTheme: DesignTokens;
  desktopSettings: DesktopSettings;
  hotkeyRegistered: boolean;
  hotkeyError: string | null;
  quickCaptureHotkeyRegistered?: boolean;
  quickCaptureHotkeyError?: string | null;
  edgeHotkeys?: EdgeHotkeysStatus | null;
  edgeErrors?: Partial<Record<EdgeDirection, string>>;
  activeEdge?: EdgeDirection | null;
  canvases: CanvasInfo[];
  agents: DetectedAcpAgent[];
  agentPref: AgentPreference;
  installedWidgetIds: Set<string>;
  galleryBusyId: string | null;
  bundles?: WidgetBundle[];
  acpSessions?: AcpSessionCardRecord[];
  notificationRules?: NotificationRule[];
  scheduledTriggers?: ScheduledTrigger[];
  webhookTargets?: WebhookTarget[];
  webhookDeliveries?: WebhookDeliveryEntry[];
  notificationSettings?: NotificationSettings;
  unreadNotificationCount?: number;
  busTopics?: TopicSummary[];
  osNotificationPermission?: OsNotificationPermissionInfo | null;
  notificationTopicFilter?: {
    widgetId: string;
    widgetName: string;
    topics: string[];
  } | null;
  onClearNotificationTopicFilter?: () => void;
  onSaveNotificationRule?: (rule: NotificationRule) => Promise<NotificationRule | null>;
  onToggleNotificationRule?: (id: string, enabled: boolean) => Promise<void>;
  onDeleteNotificationRule?: (id: string) => Promise<void>;
  onTestFireNotificationRule?: (target: { id?: string; rule?: NotificationRule }) => Promise<void>;
  onSaveScheduledTrigger?: (trigger: ScheduledTrigger) => Promise<ScheduledTrigger | null>;
  onToggleScheduledTrigger?: (id: string, enabled: boolean) => Promise<void>;
  onDeleteScheduledTrigger?: (id: string) => Promise<void>;
  onTestFireScheduledTrigger?: (target: { id?: string; trigger?: ScheduledTrigger }) => Promise<void>;
  onSaveWebhookTarget?: (target: WebhookTarget) => Promise<WebhookTarget | null>;
  onToggleWebhookTarget?: (id: string, enabled: boolean) => Promise<void>;
  onDeleteWebhookTarget?: (id: string) => Promise<void>;
  onTestSendWebhookTarget?: (target: {
    id?: string;
    target?: WebhookTarget;
  }) => Promise<WebhookTestSendResult | null>;
  onClearWebhookDeliveries?: () => Promise<void>;
  onUpdateNotificationSettings?: (next: NotificationSettings) => Promise<void>;
  onRequestOsNotificationPermission?: () => Promise<void>;
  onSendTestOsNotification?: () => Promise<void>;
  onRefreshNotificationData?: () => Promise<void>;
  onOpenNotificationCenter?: () => void;
  pulseTopologyEnabled?: boolean;
  developerMode?: boolean;
  appUpdateState?: AppUpdateState;
  onCheckAppUpdate?: () => Promise<unknown> | void;
  onOpenAppUpdateModal?: () => void;
  onClearSkippedUpdateVersion?: () => Promise<void> | void;
  onSelectTab: (tab: SettingsTab) => void;
  onSelectTheme: (id: ThemeId) => void;
  onTogglePulseTopology?: (enabled: boolean) => void;
  onToggleDeveloperMode?: (enabled: boolean) => void;
  onUpdateDesktopSettings: (
    next: DesktopSettings | ((prev: DesktopSettings) => DesktopSettings),
    targetEdge?: EdgeDirection | null,
    targetSlot?: 'quickCapture',
  ) => Promise<boolean>;
  onSummonEdge?: (edge: EdgeDirection | null) => void;
  onSwitchCanvas: (canvasId: string) => void;
  onCreateCanvas: (name: string) => void;
  onDeleteCanvas: (canvasId: string) => void;
  onToggleWindowVisibility: () => void;
  onChangeAgentPref: (pref: AgentPreference) => void;
  onDisconnectAgent: () => void;
  onPickDirectory?: (defaultPath?: string) => Promise<string | null>;
  onRecordRecentCwd?: (cwd: string) => void;
  onInstallBuiltinWidget: (pkg: WidgetPackage) => Promise<void>;
  onInstallAllBuiltinWidgets: (pkgs: WidgetPackage[]) => Promise<void>;
  onRemoveBuiltinWidget: (widgetId: string) => Promise<void>;
  onWidgetInstalled: () => void;
  onSecretsChanged?: () => void;
  sharedResolvers?: SharedResolverSummary[];
  onSaveSharedResolver?: (spec: SharedResolverSpec) => Promise<SharedResolverSummary>;
  onDeleteSharedResolver?: (id: string) => Promise<boolean>;
  onResetSharedResolver?: (id: string) => Promise<SharedResolverSummary | null>;
  onTestSharedResolver?: (target: {
    id?: string;
    spec?: SharedResolverSpec;
  }) => Promise<SharedResolverTestResult>;
  onPromoteWidgetResolver?: (input: {
    widgetId: string;
    privateResolverId: string;
    sharedId: string;
    name?: string;
    description?: string;
    allowedTargetHosts?: string[];
  }) => Promise<unknown>;
  onRefreshSharedResolvers?: () => Promise<void>;
  onSimulatePush: () => void;
  onNotify: (msg: string) => void;
  onClose: () => void;
}

export interface SettingsTabContext extends SettingsModalProps {
  savingDesktop: boolean;
  applyDesktopPatch: (
    patch: Partial<DesktopSettings>,
    targetEdge?: EdgeDirection | null,
    targetSlot?: 'quickCapture',
  ) => Promise<boolean>;
  applyEdgeSlotPatch: (dir: EdgeDirection, patch: Partial<EdgeSummonSlot>) => Promise<void>;
}

export interface SettingsTabDescriptor {
  id: SettingsTab;
  group: SettingsTabGroupId;
  label: string;
  description: string;
  getBadge?: (
    props: SettingsModalProps,
    locale?: ResolvedLocale,
  ) => { count: number; ariaLabel: string } | null;
  render: (ctx: SettingsTabContext) => React.ReactNode;
}

export interface SettingsTabGroupDescriptor {
  id: SettingsTabGroupId;
  label: string;
  tabs: SettingsTabDescriptor[];
}

export async function copyMcpConfigToClipboard(
  runtime: RuntimeInfo | null,
  onNotify: (msg: string) => void,
): Promise<void> {
  if (!runtime) return;
  const cfg = JSON.stringify(
    {
      mcpServers: {
        'pulse-hub': {
          type: 'http',
          url: runtime.mcpUrl,
          headers: { Authorization: `Bearer ${runtime.token}` },
        },
      },
    },
    null,
    2,
  );
  const copied = await copyTextToClipboard(cfg);
  if (copied) {
    onNotify(getDictionary().debugTab.copiedMcpToast);
  }
}
