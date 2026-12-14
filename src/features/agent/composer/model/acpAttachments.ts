import type { AcpAttachmentKind, AcpPromptAttachment, AcpPromptCapabilities } from '@contracts';
import { getCurrentLocale, getDictionary, type ResolvedLocale } from '@shared/i18n';
import { normalizeAcpEngineId } from '../../timeline/model/acp-timeline/metadata';

export function getPreviewDefaultPromptCapabilities(engine: string): AcpPromptCapabilities {
  const norm = normalizeAcpEngineId(engine);
  if (norm === 'dsh') {
    return { image: false, audio: false, embeddedContext: true };
  }
  return { image: true, audio: false, embeddedContext: true };
}

export const ACP_MAX_ATTACHMENTS_PER_PROMPT = 8;
export const ACP_MAX_IMAGE_ATTACHMENT_BYTES = 10 * 1024 * 1024;
export const ACP_MAX_FILE_ATTACHMENT_BYTES = 20 * 1024 * 1024;
export const ACP_MAX_IMAGE_ATTACHMENT_MB = 10;
export const ACP_MAX_FILE_ATTACHMENT_MB = 20;

export const ACP_SAFE_IMAGE_MIME_TYPES = [
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
] as const;

export const PREVIEW_ACP_ATTACHMENT_THUMBS_KEY = 'pulse-hub:preview:acp-attachment-thumbs';

const SAFE_IMAGE_MIME_SET = new Set<string>(ACP_SAFE_IMAGE_MIME_TYPES);
const SAFE_DATA_IMAGE_URL_RE = /^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/=\s]+$/i;
const DANGEROUS_IMAGE_EXTS = ['.svg', '.svgz', '.html', '.htm', '.xhtml'];

export type AcpAttachmentValidationErrorCode =
  | 'too_many'
  | 'image_too_large'
  | 'file_too_large'
  | 'unsupported_image'
  | 'empty_file';

export type AcpAttachmentValidationResult =
  | {
      ok: true;
      kind: AcpAttachmentKind;
      mimeType: string;
    }
  | {
      ok: false;
      code: AcpAttachmentValidationErrorCode;
      name: string;
    };

export function normalizeMimeType(raw: string | null | undefined): string {
  return (raw ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
}

export function isSafeRasterImageMime(mime: string | null | undefined): boolean {
  return SAFE_IMAGE_MIME_SET.has(normalizeMimeType(mime));
}

export function isDangerousImageFile(mime: string | null | undefined, name: string): boolean {
  const norm = normalizeMimeType(mime);
  if (norm === 'image/svg+xml' || norm === 'text/html' || norm === 'application/xhtml+xml') {
    return true;
  }
  const lower = name.trim().toLowerCase();
  return DANGEROUS_IMAGE_EXTS.some((ext) => lower.endsWith(ext));
}

export function inferAttachmentMimeFromName(name: string): string {
  const dot = name.lastIndexOf('.');
  const ext = dot > 0 ? name.slice(dot + 1).trim().toLowerCase() : '';
  switch (ext) {
    case 'png':
      return 'image/png';
    case 'jpg':
    case 'jpeg':
      return 'image/jpeg';
    case 'webp':
      return 'image/webp';
    case 'gif':
      return 'image/gif';
    case 'svg':
    case 'svgz':
      return 'image/svg+xml';
    case 'html':
    case 'htm':
      return 'text/html';
    case 'pdf':
      return 'application/pdf';
    case 'json':
      return 'application/json';
    case 'md':
    case 'markdown':
      return 'text/markdown';
    case 'txt':
    case 'log':
    case 'toml':
    case 'rs':
    case 'py':
    case 'go':
    case 'java':
    case 'swift':
    case 'sh':
    case 'sql':
      return 'text/plain';
    case 'ts':
    case 'tsx':
      return 'text/typescript';
    case 'js':
    case 'jsx':
    case 'mjs':
    case 'cjs':
      return 'text/javascript';
    case 'css':
      return 'text/css';
    case 'csv':
      return 'text/csv';
    case 'xml':
      return 'application/xml';
    case 'yaml':
    case 'yml':
      return 'text/yaml';
    case 'zip':
      return 'application/zip';
    default:
      return 'application/octet-stream';
  }
}

export function classifyAttachmentCandidate(
  mimeType: string | null | undefined,
  name: string,
  preferImage = false,
): { kind: AcpAttachmentKind; mimeType: string; rejectedUnsafeImage: boolean } {
  const effectiveMime = normalizeMimeType(mimeType) || inferAttachmentMimeFromName(name);
  if (isDangerousImageFile(effectiveMime, name)) {
    return {
      kind: 'file',
      mimeType: effectiveMime || 'application/octet-stream',
      rejectedUnsafeImage: preferImage || effectiveMime === 'image/svg+xml',
    };
  }
  if (isSafeRasterImageMime(effectiveMime)) {
    return { kind: 'image', mimeType: effectiveMime, rejectedUnsafeImage: false };
  }
  if (preferImage && effectiveMime.startsWith('image/')) {
    return { kind: 'file', mimeType: effectiveMime, rejectedUnsafeImage: true };
  }
  return {
    kind: 'file',
    mimeType: effectiveMime || 'application/octet-stream',
    rejectedUnsafeImage: false,
  };
}

export function validateAttachmentCandidate(params: {
  name: string;
  mimeType?: string | null;
  sizeBytes: number;
  existingCount: number;
  preferImage?: boolean;
}): AcpAttachmentValidationResult {
  const cleanName = params.name.trim() || 'attachment';
  if (params.existingCount >= ACP_MAX_ATTACHMENTS_PER_PROMPT) {
    return { ok: false, code: 'too_many', name: cleanName };
  }
  if (!Number.isFinite(params.sizeBytes) || params.sizeBytes <= 0) {
    return { ok: false, code: 'empty_file', name: cleanName };
  }
  const classified = classifyAttachmentCandidate(
    params.mimeType,
    cleanName,
    Boolean(params.preferImage),
  );
  if (classified.rejectedUnsafeImage) {
    return { ok: false, code: 'unsupported_image', name: cleanName };
  }
  if (classified.kind === 'image') {
    if (params.sizeBytes > ACP_MAX_IMAGE_ATTACHMENT_BYTES) {
      return { ok: false, code: 'image_too_large', name: cleanName };
    }
    return { ok: true, kind: 'image', mimeType: classified.mimeType };
  }
  if (params.sizeBytes > ACP_MAX_FILE_ATTACHMENT_BYTES) {
    return { ok: false, code: 'file_too_large', name: cleanName };
  }
  return { ok: true, kind: 'file', mimeType: classified.mimeType };
}

export function formatAttachmentValidationError(
  error: { code: AcpAttachmentValidationErrorCode; name: string },
  locale: ResolvedLocale = getCurrentLocale(),
): string {
  const s = getDictionary(locale).acpSession;
  switch (error.code) {
    case 'too_many':
      return s.attachErrTooMany(ACP_MAX_ATTACHMENTS_PER_PROMPT);
    case 'image_too_large':
      return s.attachErrImageTooLarge(error.name, ACP_MAX_IMAGE_ATTACHMENT_MB);
    case 'file_too_large':
      return s.attachErrFileTooLarge(error.name, ACP_MAX_FILE_ATTACHMENT_MB);
    case 'unsupported_image':
      return s.attachErrUnsupportedImage(error.name);
    case 'empty_file':
      return s.attachErrEmptyFile(error.name);
  }
}

export function formatAttachmentSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb < 10 ? kb.toFixed(1) : Math.round(kb)} KB`;
  const mb = kb / 1024;
  return `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB`;
}

export function isSafeImagePreviewUrl(url: string | null | undefined): boolean {
  if (!url) return false;
  const trimmed = url.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('blob:')) return true;
  return SAFE_DATA_IMAGE_URL_RE.test(trimmed);
}

export function hasFileTransfer(dataTransfer: DataTransfer | null | undefined): boolean {
  if (!dataTransfer) return false;
  if (dataTransfer.files && dataTransfer.files.length > 0) return true;
  if (dataTransfer.types) {
    for (let i = 0; i < dataTransfer.types.length; i += 1) {
      if (dataTransfer.types[i] === 'Files') return true;
    }
  }
  return false;
}

export function extractClipboardImageFiles(
  clipboardData: DataTransfer | null | undefined,
): File[] {
  if (!clipboardData) return [];
  const files: File[] = [];
  if (clipboardData.items && clipboardData.items.length > 0) {
    for (let i = 0; i < clipboardData.items.length; i += 1) {
      const item = clipboardData.items[i];
      if (item.kind === 'file') {
        const file = item.getAsFile();
        if (
          file &&
          (file.type.toLowerCase().startsWith('image/') ||
            isSafeRasterImageMime(inferAttachmentMimeFromName(file.name)))
        ) {
          files.push(file);
        }
      }
    }
  }
  if (files.length === 0 && clipboardData.files && clipboardData.files.length > 0) {
    for (let i = 0; i < clipboardData.files.length; i += 1) {
      const file = clipboardData.files[i];
      if (
        file.type.toLowerCase().startsWith('image/') ||
        isSafeRasterImageMime(inferAttachmentMimeFromName(file.name))
      ) {
        files.push(file);
      }
    }
  }
  return files;
}

export function getAttachmentCapabilityNotice(
  attachments: readonly AcpPromptAttachment[],
  promptCapabilities: AcpPromptCapabilities | null | undefined,
  locale: ResolvedLocale = getCurrentLocale(),
): string | null {
  if (!promptCapabilities || attachments.length === 0) return null;
  const s = getDictionary(locale).acpSession;
  const hasImage = attachments.some((att) => att.kind === 'image');
  if (hasImage && !promptCapabilities.image) {
    return s.attachImageFallbackNotice;
  }
  const hasFile = attachments.some((att) => att.kind === 'file');
  if (hasFile && !promptCapabilities.embeddedContext) {
    return s.attachFileFallbackNotice;
  }
  return null;
}

// Runtime preview thumbnail cache (never written into SQLite)
const memoryPreviewCache = new Map<string, string>();
const MAX_PREVIEW_STORAGE_ITEMS = 32;
const MAX_STORED_THUMB_CHARS = 180_000;

function readPreviewThumbStore(): Record<string, string> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(PREVIEW_ACP_ATTACHMENT_THUMBS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return parsed as Record<string, string>;
  } catch {
    return {};
  }
}

function writePreviewThumbStore(map: Record<string, string>): void {
  if (typeof window === 'undefined') return;
  try {
    const entries = Object.entries(map).slice(-MAX_PREVIEW_STORAGE_ITEMS);
    window.localStorage.setItem(
      PREVIEW_ACP_ATTACHMENT_THUMBS_KEY,
      JSON.stringify(Object.fromEntries(entries)),
    );
  } catch {
    // Ignore storage quota errors in browser preview
  }
}

export function cacheAttachmentPreviewUrl(
  attachment: Pick<AcpPromptAttachment, 'id' | 'path'>,
  url: string,
  persistForBrowserPreview = false,
): void {
  if (!isSafeImagePreviewUrl(url)) return;
  memoryPreviewCache.set(attachment.id, url);
  if (attachment.path) {
    memoryPreviewCache.set(attachment.path, url);
  }
  if (
    persistForBrowserPreview &&
    url.startsWith('data:image/') &&
    url.length <= MAX_STORED_THUMB_CHARS
  ) {
    const store = readPreviewThumbStore();
    store[attachment.id] = url;
    writePreviewThumbStore(store);
  }
}

export function getCachedAttachmentPreviewUrl(
  attachment: Pick<AcpPromptAttachment, 'id' | 'path'>,
): string | null {
  const fromId = memoryPreviewCache.get(attachment.id);
  if (fromId && isSafeImagePreviewUrl(fromId)) return fromId;
  if (attachment.path) {
    const fromPath = memoryPreviewCache.get(attachment.path);
    if (fromPath && isSafeImagePreviewUrl(fromPath)) return fromPath;
  }
  const store = readPreviewThumbStore();
  const persisted = store[attachment.id];
  if (persisted && isSafeImagePreviewUrl(persisted)) {
    memoryPreviewCache.set(attachment.id, persisted);
    return persisted;
  }
  return null;
}

export function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result);
      } else {
        reject(new Error('failed to read file as data URL'));
      }
    };
    reader.onerror = () => reject(reader.error ?? new Error('failed to read file'));
    reader.readAsDataURL(file);
  });
}

export function readImageDimensionsFromUrl(
  url: string,
): Promise<{ width: number; height: number } | null> {
  if (typeof Image === 'undefined' || !isSafeImagePreviewUrl(url)) {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const width = img.naturalWidth;
      const height = img.naturalHeight;
      resolve(width > 0 && height > 0 ? { width, height } : null);
    };
    img.onerror = () => resolve(null);
    img.src = url;
  });
}

export function extractBase64FromDataUrl(dataUrl: string): string {
  const comma = dataUrl.indexOf(',');
  return comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl;
}
