import { useCallback, useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import type { AcpPromptAttachment } from '../../generated/protocol';
import {
  ACP_MAX_ATTACHMENTS_PER_PROMPT,
  cacheAttachmentPreviewUrl,
  extractBase64FromDataUrl,
  extractClipboardImageFiles,
  formatAttachmentValidationError,
  hasFileTransfer,
  isSafeImagePreviewUrl,
  readFileAsDataUrl,
  readImageDimensionsFromUrl,
  validateAttachmentCandidate,
} from '../../canvas-runtime/acpAttachments';
import { getDictionary, type ResolvedLocale } from '../../i18n';
import { isAcpTauriRuntime } from './acpPreviewRuntime';

export interface UseAcpComposerAttachmentsParams {
  sessionId: string;
  cwd: string;
  locale: ResolvedLocale;
  containerRef: React.RefObject<HTMLDivElement | null>;
}

export function useAcpComposerAttachments({
  sessionId,
  cwd,
  locale,
  containerRef,
}: UseAcpComposerAttachmentsParams) {
  const [attachments, setAttachments] = useState<AcpPromptAttachment[]>([]);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isDragOver, setIsDragOver] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const dragDepthRef = useRef(0);
  const attachmentsRef = useRef(attachments);
  attachmentsRef.current = attachments;
  const prevSessionRef = useRef(sessionId);

  useEffect(() => {
    if (prevSessionRef.current !== sessionId) {
      prevSessionRef.current = sessionId;
      setAttachments([]);
      setErrorMessage(null);
      setIsDragOver(false);
      dragDepthRef.current = 0;
    }
  }, [sessionId]);

  const appendPreparedAttachments = useCallback(
    (incoming: readonly AcpPromptAttachment[]) => {
      if (incoming.length === 0) return;
      setAttachments((prev) => {
        const remaining = Math.max(0, ACP_MAX_ATTACHMENTS_PER_PROMPT - prev.length);
        if (incoming.length > remaining) {
          setErrorMessage(
            getDictionary(locale).acpSession.attachErrTooMany(ACP_MAX_ATTACHMENTS_PER_PROMPT),
          );
        }
        return [...prev, ...incoming.slice(0, remaining)];
      });
    },
    [locale],
  );

  const addFiles = useCallback(
    async (files: readonly File[], preferImage = false) => {
      if (files.length === 0) return;
      const existingCount = attachmentsRef.current.length;
      const added: AcpPromptAttachment[] = [];
      let firstError: string | null = null;
      const tauri = isAcpTauriRuntime();

      for (const file of files) {
        const validation = validateAttachmentCandidate({
          name: file.name || (preferImage ? 'clipboard-image.png' : 'attachment'),
          mimeType: file.type,
          sizeBytes: file.size,
          existingCount: existingCount + added.length,
          preferImage,
        });
        if (!validation.ok) {
          if (!firstError) {
            firstError = formatAttachmentValidationError(validation, locale);
          }
          continue;
        }

        const displayName =
          file.name?.trim() ||
          (validation.kind === 'image'
            ? `clipboard-${Date.now()}.${validation.mimeType.split('/')[1] || 'png'}`
            : 'attachment');

        try {
          const dataUrl = await readFileAsDataUrl(file);
          const dims =
            validation.kind === 'image' && isSafeImagePreviewUrl(dataUrl)
              ? await readImageDimensionsFromUrl(dataUrl)
              : null;

          if (tauri) {
            const saved = await invoke<AcpPromptAttachment>('acp_save_inline_attachment', {
              args: {
                sessionId,
                name: displayName,
                mimeType: validation.mimeType,
                base64Data: extractBase64FromDataUrl(dataUrl),
                kind: validation.kind,
              },
            });
            if (validation.kind === 'image' && isSafeImagePreviewUrl(dataUrl)) {
              cacheAttachmentPreviewUrl(saved, dataUrl, false);
            }
            added.push({
              ...saved,
              width: saved.width ?? dims?.width ?? null,
              height: saved.height ?? dims?.height ?? null,
            });
          } else {
            const att: AcpPromptAttachment = {
              id: `att-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
              kind: validation.kind,
              name: displayName,
              mimeType: validation.mimeType,
              sizeBytes: file.size,
              path: `/preview-attachments/${sessionId}/${displayName}`,
              width: dims?.width ?? null,
              height: dims?.height ?? null,
            };
            if (validation.kind === 'image' && isSafeImagePreviewUrl(dataUrl)) {
              cacheAttachmentPreviewUrl(att, dataUrl, true);
            }
            added.push(att);
          }
        } catch {
          if (!firstError) {
            firstError = getDictionary(locale).acpSession.attachErrPrepareFailed;
          }
        }
      }

      if (added.length > 0) {
        appendPreparedAttachments(added);
      }
      if (firstError) {
        setErrorMessage(firstError);
      } else if (added.length > 0) {
        setErrorMessage(null);
      }
    },
    [appendPreparedAttachments, locale, sessionId],
  );

  const handlePickAttachments = useCallback(async () => {
    if (attachmentsRef.current.length >= ACP_MAX_ATTACHMENTS_PER_PROMPT) {
      setErrorMessage(
        getDictionary(locale).acpSession.attachErrTooMany(ACP_MAX_ATTACHMENTS_PER_PROMPT),
      );
      return;
    }

    if (isAcpTauriRuntime()) {
      try {
        const picked = await invoke<AcpPromptAttachment[]>('acp_pick_attachments', {
          args: {
            sessionId,
            defaultPath: cwd,
            title: getDictionary(locale).acpSession.attachBtnTitle,
          },
        });
        if (picked && picked.length > 0) {
          setErrorMessage(null);
          appendPreparedAttachments(picked);
        }
        return;
      } catch (err) {
        const raw = err instanceof Error ? err.message : String(err);
        if (raw.toLowerCase().includes('unavailable')) {
          fileInputRef.current?.click();
          return;
        }
        if (raw.toLowerCase().includes('too many attachments')) {
          setErrorMessage(
            getDictionary(locale).acpSession.attachErrTooMany(ACP_MAX_ATTACHMENTS_PER_PROMPT),
          );
        } else if (raw.toLowerCase().includes('exceeds')) {
          setErrorMessage(
            raw.toLowerCase().includes('image')
              ? getDictionary(locale).acpSession.attachErrImageTooLarge('', 10)
              : getDictionary(locale).acpSession.attachErrFileTooLarge('', 20),
          );
        } else {
          setErrorMessage(getDictionary(locale).acpSession.attachErrPrepareFailed);
        }
        return;
      }
    }

    fileInputRef.current?.click();
  }, [appendPreparedAttachments, cwd, locale, sessionId]);

  const handleFileInputChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const files = e.target.files ? Array.from(e.target.files) : [];
      e.target.value = '';
      if (files.length > 0) {
        void addFiles(files, false);
      }
    },
    [addFiles],
  );

  const handlePaste = useCallback(
    (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
      const imageFiles = extractClipboardImageFiles(e.clipboardData);
      if (imageFiles.length === 0) return;
      e.preventDefault();
      void addFiles(imageFiles, true);
    },
    [addFiles],
  );

  const handleDragEnter = useCallback((e: React.DragEvent<HTMLDivElement>) => {
    if (!hasFileTransfer(e.dataTransfer)) return;
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current += 1;
    setIsDragOver(true);
  }, []);

  const handleDragOver = useCallback((e: React.DragEvent<HTMLDivElement>) => {
    if (!hasFileTransfer(e.dataTransfer)) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.dataTransfer) {
      e.dataTransfer.dropEffect = 'copy';
    }
    setIsDragOver(true);
  }, []);

  const handleDragLeave = useCallback((e: React.DragEvent<HTMLDivElement>) => {
    if (!hasFileTransfer(e.dataTransfer)) return;
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      setIsDragOver(false);
    }
  }, []);

  const handleDrop = useCallback(
    (e: React.DragEvent<HTMLDivElement>) => {
      if (!hasFileTransfer(e.dataTransfer)) return;
      e.preventDefault();
      e.stopPropagation();
      dragDepthRef.current = 0;
      setIsDragOver(false);
      const files = e.dataTransfer?.files ? Array.from(e.dataTransfer.files) : [];
      if (files.length > 0) {
        void addFiles(files, false);
      }
    },
    [addFiles],
  );

  // Tauri native OS file drag-and-drop bridge (delivers real filesystem paths)
  useEffect(() => {
    if (!isAcpTauriRuntime()) return;
    let disposed = false;
    let unlisten: (() => void) | null = null;

    const isPointInsideContainer = (pos: { x: number; y: number } | undefined): boolean => {
      const el = containerRef.current;
      if (!el || !pos) return false;
      const rect = el.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      const candidates = [
        { x: pos.x, y: pos.y },
        { x: pos.x / dpr, y: pos.y / dpr },
      ];
      return candidates.some(
        (pt) => pt.x >= rect.left && pt.x <= rect.right && pt.y >= rect.top && pt.y <= rect.bottom,
      );
    };

    void import('@tauri-apps/api/webview')
      .then(({ getCurrentWebview }) =>
        getCurrentWebview().onDragDropEvent((event) => {
          if (disposed) return;
          const payload = event.payload;
          if (payload.type === 'enter' || payload.type === 'over') {
            setIsDragOver(isPointInsideContainer(payload.position));
          } else if (payload.type === 'leave') {
            setIsDragOver(false);
          } else if (payload.type === 'drop') {
            const inside = isPointInsideContainer(payload.position);
            setIsDragOver(false);
            if (!inside || !payload.paths || payload.paths.length === 0) return;
            void invoke<AcpPromptAttachment[]>('acp_prepare_attachment_paths', {
              args: { sessionId, paths: payload.paths },
            })
              .then((prepared) => {
                if (disposed || !prepared || prepared.length === 0) return;
                setErrorMessage(null);
                appendPreparedAttachments(prepared);
              })
              .catch(() => {
                if (!disposed) {
                  setErrorMessage(getDictionary(locale).acpSession.attachErrPrepareFailed);
                }
              });
          }
        }),
      )
      .then((fn) => {
        if (disposed) {
          fn();
        } else {
          unlisten = fn;
        }
      })
      .catch(() => {
        // Native drag-drop listener unavailable; DOM drag-drop remains active
      });

    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [appendPreparedAttachments, containerRef, locale, sessionId]);

  const removeAttachment = useCallback((id: string) => {
    setAttachments((prev) => prev.filter((item) => item.id !== id));
    setErrorMessage(null);
  }, []);

  const clearAttachments = useCallback(() => {
    setAttachments([]);
    setErrorMessage(null);
  }, []);

  const clearError = useCallback(() => {
    setErrorMessage(null);
  }, []);

  return {
    attachments,
    errorMessage,
    isDragOver,
    fileInputRef,
    handlePickAttachments,
    handleFileInputChange,
    handlePaste,
    handleDragEnter,
    handleDragOver,
    handleDragLeave,
    handleDrop,
    removeAttachment,
    clearAttachments,
    clearError,
  };
}
