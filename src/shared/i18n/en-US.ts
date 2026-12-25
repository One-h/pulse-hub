import type { LocaleDictionary } from './types';
import { enUSAcp } from './locales/en-US/acp';
import { enUSCanvas } from './locales/en-US/canvas';
import { enUSCommandPalette } from './locales/en-US/commandPalette';
import { enUSCommon } from './locales/en-US/common';
import { enUSGraph } from './locales/en-US/graph';
import { enUSHitl } from './locales/en-US/hitl';
import { enUSHud } from './locales/en-US/hud';
import { enUSNotifications } from './locales/en-US/notifications';
import { enUSQuickCapture } from './locales/en-US/quickCapture';
import { enUSSettings } from './locales/en-US/settings';
import { enUSToasts } from './locales/en-US/toasts';
import { enUSUpdater } from './locales/en-US/updater';
import { enUSWidgets } from './locales/en-US/widgets';

export const enUS: LocaleDictionary = {
  ...enUSCommon,
  ...enUSCanvas,
  ...enUSCommandPalette,
  ...enUSSettings,
  ...enUSNotifications,
  ...enUSWidgets,
  ...enUSGraph,
  ...enUSAcp,
  ...enUSHitl,
  ...enUSHud,
  ...enUSQuickCapture,
  ...enUSToasts,
  ...enUSUpdater,
};
