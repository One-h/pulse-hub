import type { LocaleDictionary } from './types';
import { zhCNAcp } from './locales/zh-CN/acp';
import { zhCNCanvas } from './locales/zh-CN/canvas';
import { zhCNCommandPalette } from './locales/zh-CN/commandPalette';
import { zhCNCommon } from './locales/zh-CN/common';
import { zhCNGraph } from './locales/zh-CN/graph';
import { zhCNHitl } from './locales/zh-CN/hitl';
import { zhCNHud } from './locales/zh-CN/hud';
import { zhCNNotifications } from './locales/zh-CN/notifications';
import { zhCNQuickCapture } from './locales/zh-CN/quickCapture';
import { zhCNSettings } from './locales/zh-CN/settings';
import { zhCNToasts } from './locales/zh-CN/toasts';
import { zhCNUpdater } from './locales/zh-CN/updater';
import { zhCNWidgets } from './locales/zh-CN/widgets';

export const zhCN: LocaleDictionary = {
  ...zhCNCommon,
  ...zhCNCanvas,
  ...zhCNCommandPalette,
  ...zhCNSettings,
  ...zhCNNotifications,
  ...zhCNWidgets,
  ...zhCNGraph,
  ...zhCNAcp,
  ...zhCNHitl,
  ...zhCNHud,
  ...zhCNQuickCapture,
  ...zhCNToasts,
  ...zhCNUpdater,
};
