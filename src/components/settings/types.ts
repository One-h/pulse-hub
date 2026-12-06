import type React from 'react';
import type {
  CanvasInfo,
  DesktopSettings,
  EdgeDirection,
  EdgeSummonSlot,
  RuntimeInfo,
  WidgetPackage,
} from '../../generated/protocol';
import type { AgentPreference, DetectedAcpAgent } from '../../theme/agentConfig';
import type { EdgeHotkeysStatus } from '../../theme/desktopConfig';
import type { DesignTokens, ThemeId } from '../../theme/tokens';

export type SettingsTab = 'appearance' | 'desktop' | 'examples' | 'agent' | 'extensions' | 'debug';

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
  pulseTopologyEnabled?: boolean;
  onSelectTab: (tab: SettingsTab) => void;
  onSelectTheme: (id: ThemeId) => void;
  onTogglePulseTopology?: (enabled: boolean) => void;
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
  onNotify('已复制本地 MCP Server 配置');
}
