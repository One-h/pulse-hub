import type React from 'react';
import type {
  AcpRoutingHistoryEntry,
  AcpSessionCardRecord,
  AppUpdateState,
  CanvasInfo,
  DesktopSettings,
  EdgeDirection,
  EdgeSummonSlot,
  NotificationHistoryEntry,
  NotificationRule,
  NotificationSettings,
  OsNotificationPermissionInfo,
  ResolvedLocale,
  RuntimeInfo,
  TopicSummary,
  WidgetBundleDto,
  WidgetPackage,
} from '../../generated/protocol';
import { getDictionary } from '../../i18n';
import type { AgentPreference, DetectedAcpAgent } from '../../theme/agentConfig';
import type { EdgeHotkeysStatus } from '../../theme/desktopConfig';
import type { DesignTokens, ThemeId } from '../../theme/tokens';
import type { NotificationTopicFilter } from './NotificationsTab';

export type SettingsTab =
  | 'appearance'
  | 'desktop'
  | 'notifications'
  | 'examples'
  | 'agent'
  | 'extensions'
  | 'debug';

export interface SettingsModalProps {
  open: boolean;
  tab: SettingsTab;
  runtime: RuntimeInfo | null;
  activeTheme: DesignTokens;
  desktopSettings: DesktopSettings;
  hotkeyRegistered: boolean;
  hotkeyError: string | null;
  edgeHotkeys?: EdgeHotkeysStatus | null;
  edgeErrors?: Partial<Record<EdgeDirection, string>>;
  activeEdge?: EdgeDirection | null;
  canvases: CanvasInfo[];
  agents: DetectedAcpAgent[];
  agentPref: AgentPreference;
  installedWidgetIds: Set<string>;
  galleryBusyId: string | null;
  bundles?: WidgetBundleDto[];
  acpSessions?: AcpSessionCardRecord[];
  notificationRules?: NotificationRule[];
  notificationSettings?: NotificationSettings;
  notificationHistory?: NotificationHistoryEntry[];
  acpRoutingHistory?: AcpRoutingHistoryEntry[];
  busTopics?: TopicSummary[];
  osNotificationPermission?: OsNotificationPermissionInfo | null;
  notificationTopicFilter?: NotificationTopicFilter | null;
  onClearNotificationTopicFilter?: () => void;
  onSaveNotificationRule?: (rule: NotificationRule) => Promise<NotificationRule | null>;
  onToggleNotificationRule?: (id: string, enabled: boolean) => Promise<void>;
  onDeleteNotificationRule?: (id: string) => Promise<void>;
  onTestFireNotificationRule?: (target: { id?: string; rule?: NotificationRule }) => Promise<void>;
  onUpdateNotificationSettings?: (next: NotificationSettings) => Promise<void>;
  onRequestOsNotificationPermission?: () => Promise<void>;
  onSendTestOsNotification?: () => Promise<void>;
  onMarkNotificationHistoryRead?: (id?: string) => Promise<void>;
  onClearNotificationHistory?: () => Promise<void>;
  onClearAcpRoutingHistory?: () => Promise<void>;
  onRefreshNotificationData?: () => Promise<void>;
  onFocusHighlightedWidget?: (widgetId: string) => void;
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
  onSimulatePush: () => void;
  onNotify: (msg: string) => void;
  onClose: () => void;
}

export interface SettingsTabContext extends SettingsModalProps {
  savingDesktop: boolean;
  applyDesktopPatch: (
    patch: Partial<DesktopSettings>,
    targetEdge?: EdgeDirection | null,
  ) => Promise<boolean>;
  applyEdgeSlotPatch: (dir: EdgeDirection, patch: Partial<EdgeSummonSlot>) => Promise<void>;
}

export interface SettingsTabDescriptor {
  id: SettingsTab;
  label: string;
  getBadge?: (
    props: SettingsModalProps,
    locale?: ResolvedLocale,
  ) => { count: number; ariaLabel: string } | null;
  render: (ctx: SettingsTabContext) => React.ReactNode;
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
  await navigator.clipboard.writeText(cfg);
  onNotify(getDictionary().debugTab.copiedMcpToast);
}
