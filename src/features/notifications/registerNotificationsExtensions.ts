import {
  registerWidgetFrameExtension,
  registerWidgetNotificationPort,
} from '@features/widgets';
import { createNotificationFrameExtension } from './frame/notificationFrameExtension';
import { isPresetInstalled } from './model/notificationRules';

let registered = false;

export function registerNotificationsExtensions(): void {
  if (registered) return;
  registered = true;
  registerWidgetFrameExtension(createNotificationFrameExtension());
  registerWidgetNotificationPort({ isPresetInstalled });
}
