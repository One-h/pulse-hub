import { WidgetGallery } from '../WidgetGallery';
import { AgentTab } from './AgentTab';
import { AppearanceTab } from './AppearanceTab';
import { DebugTab } from './DebugTab';
import { DesktopTab } from './DesktopTab';
import { ExtensionsTab } from './ExtensionsTab';
import type { SettingsTabDescriptor } from './types';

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
    id: 'examples',
    label: '示例卡片',
    render: (ctx) => (
      <WidgetGallery
        installedIds={ctx.installedWidgetIds}
        busyId={ctx.galleryBusyId}
        onInstallWidget={ctx.onInstallBuiltinWidget}
        onInstallAll={ctx.onInstallAllBuiltinWidgets}
        onRemoveWidget={ctx.onRemoveBuiltinWidget}
      />
    ),
  },
  {
    id: 'agent',
    label: 'Agent (ACP)',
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
