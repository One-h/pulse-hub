import type { AcpSessionCardRecord } from '@contracts';
import type {
  WidgetFrameExtension,
  WidgetFrameExtensionContext,
} from '@features/widgets';
import { MonitorFeedbackPill } from '../components/MonitorFeedbackPill';
import type { MonitorFeedbackPillState } from '../model/monitorFeedback';

export const NOTIFICATION_FRAME_EXTENSION_ID = 'notifications';

export interface NotificationFrameExtensionData {
  monitorFeedbackPillByWidgetId?: ReadonlyMap<string, MonitorFeedbackPillState>;
  busyWidgetId?: string | null;
  onToggleArtifactFeedback?: (widgetId: string, enabled: boolean) => void;
  onLocateFeedbackSession?: (session: AcpSessionCardRecord) => void;
}

export interface NotificationFrameCardSlice extends Record<string, unknown> {
  pill?: MonitorFeedbackPillState | null;
  busy?: boolean;
  onToggleArtifactFeedback?: (widgetId: string, enabled: boolean) => void;
  onLocateFeedbackSession?: (session: AcpSessionCardRecord) => void;
}

function resolveNotificationSlice(
  widgetId: string,
  extensionData?: Readonly<Record<string, unknown>>,
): NotificationFrameCardSlice | null {
  const raw = extensionData?.[NOTIFICATION_FRAME_EXTENSION_ID];
  if (!raw || typeof raw !== 'object') return null;
  const candidate = raw as NotificationFrameExtensionData & NotificationFrameCardSlice;
  if (candidate.monitorFeedbackPillByWidgetId !== undefined) {
    const pill = candidate.monitorFeedbackPillByWidgetId.get(widgetId) ?? null;
    if (!pill) return null;
    return {
      pill,
      busy: candidate.busyWidgetId === widgetId,
      onToggleArtifactFeedback: candidate.onToggleArtifactFeedback,
      onLocateFeedbackSession: candidate.onLocateFeedbackSession,
    };
  }
  return candidate.pill ? candidate : null;
}

export function createNotificationFrameExtension(): WidgetFrameExtension {
  return {
    id: NOTIFICATION_FRAME_EXTENSION_ID,
    priority: 20,
    selectCardData: (widgetId, bundle, extensionData) => {
      if (!bundle.package.manifest.artifact) return null;
      return resolveNotificationSlice(widgetId, extensionData);
    },
    getExtraChromeHeight: (bundle, extensionData) => {
      if (!bundle.package.manifest.artifact) return null;
      const slice = resolveNotificationSlice(bundle.package.manifest.id, extensionData);
      if (!slice?.pill) return null;
      return { intrinsic: 26 };
    },
    renderSubHeader: (ctx: WidgetFrameExtensionContext) => {
      if (!ctx.bundle.package.manifest.artifact) return null;
      const slice = resolveNotificationSlice(ctx.widgetId, ctx.extensionData);
      if (!slice?.pill) return null;
      return (
        <MonitorFeedbackPill
          widgetId={ctx.widgetId}
          pill={slice.pill}
          busy={Boolean(slice.busy)}
          developerMode={ctx.developerMode}
          onToggleFeedback={slice.onToggleArtifactFeedback}
          onLocateSession={slice.onLocateFeedbackSession}
        />
      );
    },
  };
}
