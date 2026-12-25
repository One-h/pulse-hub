import {
  DEFAULT_QUICK_CAPTURE_HOTKEY,
  HUB_TOPICS,
  type CanvasZone,
  type DesktopSettings,
  type DetectedAcpAgent,
  type HubBusEvent,
  type QuickCaptureClipboardSnapshot,
  type QuickCaptureContextDto,
  type QuickCaptureDispatchArgs,
  type QuickCaptureDispatchOutcome,
  type QuickCaptureSaveNoteArgs,
  type QuickCaptureSaveNoteOutcome,
  type RichBlock,
  type WidgetPackage,
} from '@contracts';
import { HOST_EVENT_NAMES } from '@platform/api/transport';
import { getDictionary } from '@shared/i18n';
import {
  loadPreviewBundles,
  loadPreviewCanvases,
  loadPreviewLayoutsByCanvas,
  savePreviewLayoutsByCanvas,
  savePreviewState,
  upsertPreviewCustomPackage,
} from './browserPreview';
import {
  loadPreviewRecentCwds,
  loadPreviewSessions,
  savePreviewRecentCwds,
} from './acpPreviewRuntime';
import {
  previewAcpCreateSession,
  previewAcpReadAttachmentPreview,
  previewAcpSendSessionPrompt,
} from './previewAcpHandlers';
import {
  previewTaskZoneIdForSession,
  previewZoneBoundsFromBoxes,
} from './previewClusterLayout';
import {
  previewUpsertCanvasLayoutMap,
} from './previewHelpers';
import { emitPreviewBusEvent, emitPreviewHostEvent } from './previewEventBridge';
import { placeCardInPreviewSnapshot } from './previewPlacement';

const PREVIEW_SETTINGS_KEY = 'pulse-hub:desktop-settings-preview';
const PREVIEW_ZONES_BY_CANVAS_KEY = 'pulse-hub:preview:zones-by-canvas';
export const PREVIEW_QUICK_CAPTURE_CLIPBOARD_KEY = 'pulse-hub:preview:quick-capture-clipboard';

const PREVIEW_DEFAULT_AGENTS: DetectedAcpAgent[] = [
  { id: 'codex', label: 'Codex', command: 'codex', args: [], installed: true },
  { id: 'claude', label: 'Claude Code', command: 'claude', args: [], installed: true },
  { id: 'agy', label: 'Antigravity', command: 'agy', args: [], installed: true },
];

function readPreviewDesktopSettings(): DesktopSettings {
  try {
    const raw = window.localStorage.getItem(PREVIEW_SETTINGS_KEY);
    if (raw) {
      return JSON.parse(raw) as DesktopSettings;
    }
  } catch {
    // Ignore storage errors
  }
  return {
    activeCanvasId: 'default',
    quickCaptureHotkeyEnabled: true,
    quickCaptureHotkey: DEFAULT_QUICK_CAPTURE_HOTKEY,
  };
}

function writePreviewDesktopSettings(settings: DesktopSettings): void {
  try {
    window.localStorage.setItem(PREVIEW_SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // Ignore storage errors
  }
}

function derivePreviewTitle(primary?: string | null, fallback?: string | null): string {
  for (const candidate of [primary, fallback]) {
    if (!candidate) continue;
    const firstLine = candidate
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line.length > 0);
    if (firstLine) {
      return firstLine.slice(0, 36);
    }
  }
  return getDictionary().quickCapture.dialogAria;
}

export function previewQuickCaptureReadClipboard(): QuickCaptureClipboardSnapshot {
  try {
    const raw = window.localStorage.getItem(PREVIEW_QUICK_CAPTURE_CLIPBOARD_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<QuickCaptureClipboardSnapshot>;
      return {
        text: typeof parsed.text === 'string' && parsed.text.trim() ? parsed.text : null,
        image: parsed.image ?? null,
        capturedAt: typeof parsed.capturedAt === 'number' ? parsed.capturedAt : Date.now(),
      };
    }
  } catch {
    // Ignore malformed preview clipboard seed
  }
  return {
    text: null,
    image: null,
    capturedAt: Date.now(),
  };
}

export function previewQuickCaptureGetContext(): QuickCaptureContextDto {
  const settings = readPreviewDesktopSettings();
  const canvases = loadPreviewCanvases();
  const recentCwds = loadPreviewRecentCwds();
  const defaultCwd = recentCwds[0] ?? '~/workspace/pulse-hub';
  const preferredCanvasId =
    settings.quickCaptureCanvasId && canvases.some((c) => c.id === settings.quickCaptureCanvasId)
      ? settings.quickCaptureCanvasId
      : settings.activeCanvasId && canvases.some((c) => c.id === settings.activeCanvasId)
        ? settings.activeCanvasId
        : canvases[0]?.id ?? 'default';
  const preferredEngine = settings.quickCaptureEngine?.trim() || 'codex';
  const preferredCwd = settings.quickCaptureCwd?.trim() || defaultCwd;

  return {
    canvases,
    agents: PREVIEW_DEFAULT_AGENTS,
    recentCwds,
    defaultCwd,
    preferredCanvasId,
    preferredEngine,
    preferredCwd,
    quickCaptureHotkey: settings.quickCaptureHotkey ?? DEFAULT_QUICK_CAPTURE_HOTKEY,
    quickCaptureHotkeyEnabled: settings.quickCaptureHotkeyEnabled ?? true,
    clipboard: previewQuickCaptureReadClipboard(),
  };
}

export function previewQuickCaptureSummon(): void {
  const snapshot = previewQuickCaptureReadClipboard();
  emitPreviewHostEvent(HOST_EVENT_NAMES.quickCaptureOpened, true);
  emitPreviewHostEvent(HOST_EVENT_NAMES.quickCaptureClipboard, snapshot);
}

function savePreviewZone(canvasId: string, zone: CanvasZone): void {
  try {
    const raw = window.localStorage.getItem(PREVIEW_ZONES_BY_CANVAS_KEY);
    const map = raw ? (JSON.parse(raw) as Record<string, CanvasZone[]>) : {};
    const list = Array.isArray(map[canvasId]) ? map[canvasId] : [];
    const nextList = [...list.filter((z) => z.id !== zone.id), zone];
    map[canvasId] = nextList;
    window.localStorage.setItem(PREVIEW_ZONES_BY_CANVAS_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage errors
  }
}

export function previewQuickCaptureDispatch(
  args: QuickCaptureDispatchArgs,
): QuickCaptureDispatchOutcome {
  const instruction = (args.instruction ?? '').trim();
  const clipText = (args.clipboardText ?? '').trim();
  const attachments = args.attachments ?? [];
  const promptText =
    instruction && clipText
      ? `${instruction}\n\n---\n${clipText}`
      : instruction || clipText;

  if (!promptText && attachments.length === 0) {
    throw new Error('instruction, clipboard context, or attachment is required');
  }

  const canvases = loadPreviewCanvases();
  const settings = readPreviewDesktopSettings();
  const targetCanvasId = args.canvasId?.trim() || settings.quickCaptureCanvasId || settings.activeCanvasId || 'default';
  const canvasInfo = canvases.find((c) => c.id === targetCanvasId) ?? canvases[0] ?? {
    id: 'default',
    name: '默认画布',
    sortOrder: 0,
  };
  const engine = args.engine?.trim() || settings.quickCaptureEngine?.trim() || 'codex';
  const recent = loadPreviewRecentCwds();
  const cwd = args.cwd?.trim() || settings.quickCaptureCwd?.trim() || recent[0] || '~/workspace/pulse-hub';
  const title = derivePreviewTitle(instruction, clipText);

  const session = previewAcpCreateSession({
    canvasId: canvasInfo.id,
    title,
    engine,
    cwd,
  });

  const zoneId = previewTaskZoneIdForSession(session.sessionId);
  const bounds = previewZoneBoundsFromBoxes([
    {
      x: session.x,
      y: session.y,
      width: session.w,
      height: session.h,
    },
  ]);
  if (bounds) {
    const zone: CanvasZone = {
      id: zoneId,
      canvasId: canvasInfo.id,
      title,
      color: 'blue',
      x: bounds.x,
      y: bounds.y,
      w: bounds.w,
      h: bounds.h,
      zIndex: 0,
      collapsed: false,
      updatedAt: Date.now(),
    };
    savePreviewZone(canvasInfo.id, zone);
    emitPreviewBusEvent({
      topic: HUB_TOPICS.zonesUpdated,
      payload: { canvasId: canvasInfo.id, zone },
      ts: Date.now(),
      source: 'ui:quick_capture.dispatch',
    } as HubBusEvent<typeof HUB_TOPICS.zonesUpdated>);
  }

  const sendOutcome = previewAcpSendSessionPrompt({
    sessionId: session.sessionId,
    text: promptText,
    attachments,
  });

  const nextSettings: DesktopSettings = {
    ...settings,
    quickCaptureCanvasId: canvasInfo.id,
    quickCaptureEngine: engine,
    quickCaptureCwd: cwd,
  };
  writePreviewDesktopSettings(nextSettings);
  savePreviewRecentCwds([cwd, ...recent.filter((item) => item !== cwd)].slice(0, 15));

  return {
    sessionId: session.sessionId,
    canvasId: canvasInfo.id,
    canvasName: canvasInfo.name,
    engine,
    title,
    zoneId,
    promptId: sendOutcome.promptId,
  };
}

export function previewQuickCaptureSaveNote(
  args: QuickCaptureSaveNoteArgs,
): QuickCaptureSaveNoteOutcome {
  const noteText = (args.text ?? '').trim();
  const clipText = (args.clipboardText ?? '').trim();
  const attachments = args.attachments ?? [];
  if (!noteText && !clipText && attachments.length === 0) {
    throw new Error('note text, clipboard context, or attachment is required');
  }

  const canvases = loadPreviewCanvases();
  const settings = readPreviewDesktopSettings();
  const targetCanvasId =
    args.canvasId?.trim() || settings.quickCaptureCanvasId || settings.activeCanvasId || 'default';
  const canvasInfo = canvases.find((c) => c.id === targetCanvasId) ?? canvases[0] ?? {
    id: 'default',
    name: '默认画布',
    sortOrder: 0,
  };
  const title = args.title?.trim() || derivePreviewTitle(noteText, clipText);
  const artifactId = `note-${Math.random().toString(36).slice(2, 10)}`;
  const widgetId = `com.pulsehub.artifact.${artifactId}`;

  const blocks: RichBlock[] = [];
  if (noteText) {
    blocks.push({ id: 'note-body', type: 'markdown', content: noteText });
  }
  if (clipText) {
    blocks.push({ id: 'note-clipboard', type: 'markdown', content: `\`\`\`\n${clipText}\n\`\`\`` });
  }
  attachments.forEach((att, idx) => {
    if (att.kind === 'image' && att.path) {
      try {
        const src = previewAcpReadAttachmentPreview(att.path);
        blocks.push({
          id: `note-image-${idx}`,
          type: 'image',
          src,
          alt: att.name,
          caption: att.name,
          height: 220,
          fit: 'contain',
        });
      } catch {
        // Skip preview-missing image silently
      }
    }
  });

  const pkg: WidgetPackage = {
    manifest: {
      schemaVersion: '1.0',
      id: widgetId,
      name: title,
      version: '0.1.0',
      author: 'ui:quick_capture.note',
      renderer: 'schema',
      defaultSize: { w: 380, h: 260 },
      topics: [],
      sources: [],
      resolvers: [],
      permissions: { network: [], commands: [] },
      configSchema: {},
      actions: [],
      allowAiRead: true,
      defaultPinned: false,
      artifact: {
        kind: 'rich',
        artifactId,
        version: 1,
        liveStatus: 'static',
      },
    },
    logicJs: 'export function onEvent() { return null; }',
    viewJs: 'export function render() { return false; }',
  };

  upsertPreviewCustomPackage(pkg);
  savePreviewState(widgetId, { title, blocks });

  const layoutsByCanvas = loadPreviewLayoutsByCanvas();
  const placement = placeCardInPreviewSnapshot({
    args: {
      canvasId: canvasInfo.id,
      kind: 'artifact',
      size: { w: 380, h: 260 },
      pinned: false,
    },
    widgets: loadPreviewBundles().map((b) => b.package),
    layouts: layoutsByCanvas[canvasInfo.id] ?? [],
    acpSessions: loadPreviewSessions(),
  });
  const nextLayoutsByCanvas = previewUpsertCanvasLayoutMap(layoutsByCanvas, {
    canvasId: canvasInfo.id,
    widgetId,
    x: placement.x,
    y: placement.y,
    w: placement.w,
    h: placement.h,
    visible: true,
    zIndex: placement.zIndex,
    pinned: placement.pinned,
  });
  savePreviewLayoutsByCanvas(nextLayoutsByCanvas);

  writePreviewDesktopSettings({
    ...settings,
    quickCaptureCanvasId: canvasInfo.id,
  });

  emitPreviewBusEvent({
    topic: HUB_TOPICS.widgetUpdated,
    payload: {
      widgetId,
      artifactId,
      kind: 'rich',
      canvasId: canvasInfo.id,
      title,
      version: 1,
      updated: false,
      liveStatus: 'static',
    },
    ts: Date.now(),
    source: 'ui:quick_capture.note',
  } as HubBusEvent<typeof HUB_TOPICS.widgetUpdated>);

  return {
    widgetId,
    artifactId,
    canvasId: canvasInfo.id,
    canvasName: canvasInfo.name,
    title,
  };
}
