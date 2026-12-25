import type { LocalePreference, ResolvedLocale } from '@contracts';
import type { AcpLocaleMessages } from './types/acp';
import type { CanvasLocaleMessages } from './types/canvas';
import type { CommandPaletteLocaleMessages } from './types/commandPalette';
import type { CommonLocaleMessages } from './types/common';
import type { GraphLocaleMessages } from './types/graph';
import type { HitlLocaleMessages } from './types/hitl';
import type { HudLocaleMessages } from './types/hud';
import type { NotificationsLocaleMessages } from './types/notifications';
import type { QuickCaptureLocaleMessages } from './types/quickCapture';
import type { SettingsLocaleMessages } from './types/settings';
import type { ToastsLocaleMessages } from './types/toasts';
import type { UpdaterLocaleMessages } from './types/updater';
import type { WidgetsLocaleMessages } from './types/widgets';

export type {
  AcpLocaleMessages,
  CanvasLocaleMessages,
  CommandPaletteLocaleMessages,
  CommonLocaleMessages,
  GraphLocaleMessages,
  HitlLocaleMessages,
  HudLocaleMessages,
  LocalePreference,
  NotificationsLocaleMessages,
  QuickCaptureLocaleMessages,
  ResolvedLocale,
  SettingsLocaleMessages,
  ToastsLocaleMessages,
  UpdaterLocaleMessages,
  WidgetsLocaleMessages,
};

export interface LocaleDictionary
  extends CommonLocaleMessages,
    CanvasLocaleMessages,
    CommandPaletteLocaleMessages,
    SettingsLocaleMessages,
    NotificationsLocaleMessages,
    WidgetsLocaleMessages,
    GraphLocaleMessages,
    AcpLocaleMessages,
    HitlLocaleMessages,
    HudLocaleMessages,
    QuickCaptureLocaleMessages,
    ToastsLocaleMessages,
    UpdaterLocaleMessages {}
