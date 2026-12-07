import type { LocaleDictionary } from './types';
import { enUSAcp } from './locales/en-US/acp';
import { enUSCanvas } from './locales/en-US/canvas';
import { enUSCommon } from './locales/en-US/common';
import { enUSGraph } from './locales/en-US/graph';
import { enUSHitl } from './locales/en-US/hitl';
import { enUSNotifications } from './locales/en-US/notifications';
import { enUSSettings } from './locales/en-US/settings';
import { enUSToasts } from './locales/en-US/toasts';
import { enUSUpdater } from './locales/en-US/updater';
import { enUSWidgets } from './locales/en-US/widgets';

export const enUS: LocaleDictionary = {
  ...enUSCommon,
  ...enUSCanvas,
  ...enUSSettings,
  ...enUSNotifications,
  ...enUSWidgets,
  ...enUSGraph,
  ...enUSAcp,
  ...enUSHitl,
  ...enUSToasts,
  ...enUSUpdater,
};
