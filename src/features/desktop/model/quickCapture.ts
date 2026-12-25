import type {
  CanvasInfo,
  DetectedAcpAgent,
  QuickCaptureAttachmentPreview,
  QuickCaptureMode,
} from '@contracts';
import { resolveCanvasDisplayName, type ResolvedLocale } from '@shared/i18n';

export const QUICK_CAPTURE_QUERY_PARAM = 'window';
export const QUICK_CAPTURE_QUERY_VALUE = 'quick-capture';
export const QUICK_CAPTURE_ATTACHMENT_SCOPE = 'quick-capture';
export const QUICK_CAPTURE_CLOSE_DELAY_MS = 950;

export interface QuickCaptureAttachmentItem extends QuickCaptureAttachmentPreview {
  id: string;
  included: boolean;
  source: 'clipboard' | 'screenshot' | 'paste';
}

export function isQuickCaptureWindowUrl(search?: string): boolean {
  const raw =
    search !== undefined
      ? search
      : typeof window !== 'undefined'
        ? window.location.search
        : '';
  if (!raw) return false;
  const params = new URLSearchParams(raw.startsWith('?') ? raw.slice(1) : raw);
  return params.get(QUICK_CAPTURE_QUERY_PARAM) === QUICK_CAPTURE_QUERY_VALUE;
}

export function resolveQuickCaptureCanvasName(
  canvases: readonly CanvasInfo[],
  canvasId: string,
  locale?: ResolvedLocale,
): string {
  const match = canvases.find((c) => c.id === canvasId);
  if (match) {
    return resolveCanvasDisplayName(match, locale);
  }
  return canvasId;
}

export function resolveQuickCaptureEngineLabel(
  agents: readonly DetectedAcpAgent[],
  engineId: string,
): string {
  const match = agents.find((a) => a.id === engineId);
  return match?.label || engineId;
}

export function buildQuickCaptureAttachmentItem(
  preview: QuickCaptureAttachmentPreview,
  source: QuickCaptureAttachmentItem['source'],
  idSuffix?: string,
): QuickCaptureAttachmentItem {
  const key = preview.attachment.path || preview.attachment.id;
  const id = idSuffix ? `${source}-${idSuffix}` : `${source}-${key}`;
  return {
    ...preview,
    id,
    included: true,
    source,
  };
}

export function countIncludedQuickCaptureAttachments(
  items: readonly QuickCaptureAttachmentItem[],
): number {
  let count = 0;
  for (const item of items) {
    if (item.included) count += 1;
  }
  return count;
}

export function canSubmitQuickCapture(params: {
  mode: QuickCaptureMode;
  text: string;
  clipboardText?: string | null;
  includeClipboardText: boolean;
  attachments: readonly QuickCaptureAttachmentItem[];
}): boolean {
  void params.mode;
  if (params.text.trim().length > 0) return true;
  if (params.includeClipboardText && (params.clipboardText ?? '').trim().length > 0) return true;
  return countIncludedQuickCaptureAttachments(params.attachments) > 0;
}

export function isUnsupportedRegionScreenshotError(rawError: unknown): boolean {
  const message =
    rawError instanceof Error
      ? rawError.message
      : typeof rawError === 'string'
        ? rawError
        : String(rawError ?? '');
  return message.includes('unsupported_region_screenshot');
}

export function isQuickCaptureSubmitKey(e: {
  key: string;
  shiftKey: boolean;
  isComposing?: boolean;
  nativeEvent?: { isComposing?: boolean; keyCode?: number };
}): boolean {
  if (e.key !== 'Enter') return false;
  if (e.shiftKey) return false;
  if (e.isComposing || e.nativeEvent?.isComposing || e.nativeEvent?.keyCode === 229) {
    return false;
  }
  return true;
}

export function resolveQuickCaptureTabShortcut(e: {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
}): QuickCaptureMode | null {
  if (e.altKey) return null;
  if (!(e.metaKey || e.ctrlKey)) return null;
  if (e.key === '1') return 'dispatch_acp';
  if (e.key === '2') return 'canvas_note';
  return null;
}

export function truncateClipboardSnippet(text: string, maxChars = 420): string {
  const normalized = text.replace(/\r\n/g, '\n').trim();
  if (normalized.length <= maxChars) return normalized;
  return `${normalized.slice(0, maxChars).trimEnd()}…`;
}

export function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}
