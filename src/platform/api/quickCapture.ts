import { invokeTransport } from '../runtime';
import type {
  QuickCaptureAttachmentPreview,
  QuickCaptureClipboardSnapshot,
  QuickCaptureContextDto,
  QuickCaptureDispatchArgs,
  QuickCaptureDispatchOutcome,
  QuickCaptureSaveNoteArgs,
  QuickCaptureSaveNoteOutcome,
} from '@contracts';
import { TAURI_COMMANDS } from './commands';

export function quickCaptureSummon(): Promise<void> {
  return invokeTransport(TAURI_COMMANDS.quickCaptureSummon);
}

export function quickCaptureHide(restoreFocus = true): Promise<void> {
  return invokeTransport(TAURI_COMMANDS.quickCaptureHide, { restoreFocus });
}

export function quickCaptureGetContext(): Promise<QuickCaptureContextDto> {
  return invokeTransport(TAURI_COMMANDS.quickCaptureGetContext);
}

export function quickCaptureReadClipboard(): Promise<QuickCaptureClipboardSnapshot> {
  return invokeTransport(TAURI_COMMANDS.quickCaptureReadClipboard);
}

export function quickCaptureCaptureScreenshot(): Promise<QuickCaptureAttachmentPreview | null> {
  return invokeTransport(TAURI_COMMANDS.quickCaptureCaptureScreenshot);
}

export function quickCaptureDispatch(
  args: QuickCaptureDispatchArgs,
): Promise<QuickCaptureDispatchOutcome> {
  return invokeTransport(TAURI_COMMANDS.quickCaptureDispatch, { args });
}

export function quickCaptureSaveNote(
  args: QuickCaptureSaveNoteArgs,
): Promise<QuickCaptureSaveNoteOutcome> {
  return invokeTransport(TAURI_COMMANDS.quickCaptureSaveNote, { args });
}
