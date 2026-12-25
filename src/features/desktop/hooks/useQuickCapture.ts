import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  CanvasInfo,
  DetectedAcpAgent,
  QuickCaptureClipboardSnapshot,
  QuickCaptureMode,
} from '@contracts';
import {
  readAcpAttachmentPreview,
  saveInlineAcpAttachment,
} from '@platform/api/acp';
import {
  quickCaptureCaptureScreenshot,
  quickCaptureDispatch,
  quickCaptureGetContext,
  quickCaptureHide,
  quickCaptureReadClipboard,
  quickCaptureSaveNote,
} from '@platform/api/quickCapture';
import {
  listenQuickCaptureClipboard,
  listenQuickCaptureOpened,
} from '@platform/events/hostEvents';
import { useI18n } from '@shared/i18n';
import { formatErrorFeedback } from '@shared/lib/errorFeedback';
import {
  QUICK_CAPTURE_ATTACHMENT_SCOPE,
  QUICK_CAPTURE_CLOSE_DELAY_MS,
  arrayBufferToBase64,
  buildQuickCaptureAttachmentItem,
  canSubmitQuickCapture,
  isUnsupportedRegionScreenshotError,
  resolveQuickCaptureCanvasName,
  resolveQuickCaptureEngineLabel,
  type QuickCaptureAttachmentItem,
} from '../model/quickCapture';

export interface QuickCaptureBannerState {
  kind: 'error' | 'success';
  message: string;
  rawDetails?: string;
}

export function useQuickCapture() {
  const { resolvedLocale, t } = useI18n();
  const qc = t.quickCapture;

  const [mode, setMode] = useState<QuickCaptureMode>('dispatch_acp');
  const [text, setText] = useState('');
  const [noteTitle, setNoteTitle] = useState('');
  const [canvases, setCanvases] = useState<CanvasInfo[]>([
    { id: 'default', name: '默认画布', sortOrder: 0 },
  ]);
  const [agents, setAgents] = useState<DetectedAcpAgent[]>([]);
  const [recentCwds, setRecentCwds] = useState<string[]>([]);
  const [canvasId, setCanvasId] = useState('default');
  const [engine, setEngine] = useState('codex');
  const [cwd, setCwd] = useState('');
  const [clipboardText, setClipboardText] = useState<string | null>(null);
  const [includeClipboardText, setIncludeClipboardText] = useState(true);
  const [attachments, setAttachments] = useState<QuickCaptureAttachmentItem[]>([]);
  const [loadingContext, setLoadingContext] = useState(true);
  const [refreshingClipboard, setRefreshingClipboard] = useState(false);
  const [capturingScreenshot, setCapturingScreenshot] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [banner, setBanner] = useState<QuickCaptureBannerState | null>(null);

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const closeTimerRef = useRef<ReturnType<typeof globalThis.setTimeout> | null>(null);
  const pasteCounterRef = useRef(0);
  const disposedRef = useRef(false);

  const clearCloseTimer = useCallback(() => {
    if (closeTimerRef.current !== null) {
      globalThis.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  const focusInput = useCallback(() => {
    globalThis.setTimeout(() => {
      if (!disposedRef.current) {
        textareaRef.current?.focus();
      }
    }, 0);
  }, []);

  const applyClipboardSnapshot = useCallback((snapshot: QuickCaptureClipboardSnapshot) => {
    const nextText = snapshot.text?.trim() ? snapshot.text : null;
    setClipboardText(nextText);
    setIncludeClipboardText(Boolean(nextText));
    setAttachments((prev) => {
      const preserved = prev.filter((item) => item.source !== 'clipboard');
      if (!snapshot.image) {
        return preserved;
      }
      return [
        buildQuickCaptureAttachmentItem(snapshot.image, 'clipboard', String(snapshot.capturedAt)),
        ...preserved,
      ];
    });
  }, []);

  const hydrateContext = useCallback(
    async (options: { applyClipboard?: boolean } = {}) => {
      try {
        const ctx = await quickCaptureGetContext();
        if (disposedRef.current) return;
        if (ctx.canvases.length > 0) {
          setCanvases(ctx.canvases);
        }
        setAgents(ctx.agents);
        setRecentCwds(ctx.recentCwds);
        setCanvasId(ctx.preferredCanvasId || ctx.canvases[0]?.id || 'default');
        setEngine(ctx.preferredEngine || ctx.agents.find((a) => a.installed)?.id || ctx.agents[0]?.id || 'codex');
        setCwd(ctx.preferredCwd || ctx.defaultCwd || ctx.recentCwds[0] || '');
        if (options.applyClipboard && ctx.clipboard) {
          applyClipboardSnapshot(ctx.clipboard);
        }
      } catch (err) {
        if (disposedRef.current) return;
        const feedback = formatErrorFeedback(
          qc.clipboardReadFailedSummary,
          err,
          undefined,
          resolvedLocale,
        );
        setBanner({
          kind: 'error',
          message: feedback.summary,
          rawDetails: feedback.technicalDetails,
        });
      } finally {
        if (!disposedRef.current) {
          setLoadingContext(false);
        }
      }
    },
    [applyClipboardSnapshot, qc.clipboardReadFailedSummary, resolvedLocale],
  );

  useEffect(() => {
    disposedRef.current = false;
    void hydrateContext({ applyClipboard: true });
    focusInput();

    const unlisteners: Array<() => void> = [];
    let setupCancelled = false;

    const register = async () => {
      const unOpened = await listenQuickCaptureOpened(() => {
        clearCloseTimer();
        setBanner(null);
        setText('');
        setNoteTitle('');
        setSubmitting(false);
        void hydrateContext({ applyClipboard: false });
        focusInput();
      });
      if (setupCancelled) {
        unOpened();
      } else {
        unlisteners.push(unOpened);
      }

      const unClipboard = await listenQuickCaptureClipboard((snapshot) => {
        applyClipboardSnapshot(snapshot);
      });
      if (setupCancelled) {
        unClipboard();
      } else {
        unlisteners.push(unClipboard);
      }
    };

    void register().catch(() => {
      // Ignore listener setup errors in stripped test environments
    });

    return () => {
      disposedRef.current = true;
      setupCancelled = true;
      clearCloseTimer();
      for (const unlisten of unlisteners) {
        unlisten();
      }
    };
  }, [applyClipboardSnapshot, clearCloseTimer, focusInput, hydrateContext]);

  const dismiss = useCallback(async () => {
    clearCloseTimer();
    setBanner(null);
    await quickCaptureHide(true).catch(() => {});
  }, [clearCloseTimer]);

  const refreshClipboard = useCallback(async () => {
    if (refreshingClipboard) return;
    setRefreshingClipboard(true);
    setBanner(null);
    try {
      const snapshot = await quickCaptureReadClipboard();
      if (!disposedRef.current) {
        applyClipboardSnapshot(snapshot);
      }
    } catch (err) {
      if (!disposedRef.current) {
        const feedback = formatErrorFeedback(
          qc.clipboardReadFailedSummary,
          err,
          undefined,
          resolvedLocale,
        );
        setBanner({
          kind: 'error',
          message: feedback.summary,
          rawDetails: feedback.technicalDetails,
        });
      }
    } finally {
      if (!disposedRef.current) {
        setRefreshingClipboard(false);
        focusInput();
      }
    }
  }, [
    applyClipboardSnapshot,
    focusInput,
    qc.clipboardReadFailedSummary,
    refreshingClipboard,
    resolvedLocale,
  ]);

  const captureScreenshot = useCallback(async () => {
    if (capturingScreenshot) return;
    setCapturingScreenshot(true);
    setBanner(null);
    try {
      const shot = await quickCaptureCaptureScreenshot();
      if (disposedRef.current) return;
      if (shot) {
        setAttachments((prev) => [
          ...prev,
          buildQuickCaptureAttachmentItem(shot, 'screenshot', String(Date.now())),
        ]);
      }
    } catch (err) {
      if (disposedRef.current) return;
      if (isUnsupportedRegionScreenshotError(err)) {
        setBanner({
          kind: 'error',
          message: qc.screenshotUnsupported,
        });
      } else {
        const feedback = formatErrorFeedback(
          qc.screenshotFailedSummary,
          err,
          undefined,
          resolvedLocale,
        );
        setBanner({
          kind: 'error',
          message: feedback.summary,
          rawDetails: feedback.technicalDetails,
        });
      }
    } finally {
      if (!disposedRef.current) {
        setCapturingScreenshot(false);
        focusInput();
      }
    }
  }, [
    capturingScreenshot,
    focusInput,
    qc.screenshotFailedSummary,
    qc.screenshotUnsupported,
    resolvedLocale,
  ]);

  const handlePaste = useCallback(
    async (e: React.ClipboardEvent<HTMLElement>) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      const imageFiles: File[] = [];
      for (const item of Array.from(items)) {
        if (item.kind === 'file' && item.type.startsWith('image/')) {
          const file = item.getAsFile();
          if (file) imageFiles.push(file);
        }
      }
      if (imageFiles.length === 0) return;
      const hasText = Boolean(e.clipboardData.getData('text/plain'));
      if (!hasText) {
        e.preventDefault();
      }
      for (const file of imageFiles) {
        try {
          const buffer = await file.arrayBuffer();
          const base64Data = arrayBufferToBase64(buffer);
          pasteCounterRef.current += 1;
          const name = file.name?.trim() || qc.inlineImageName(pasteCounterRef.current);
          const saved = await saveInlineAcpAttachment({
            sessionId: QUICK_CAPTURE_ATTACHMENT_SCOPE,
            name,
            mimeType: file.type || 'image/png',
            kind: 'image',
            base64Data,
          });
          let previewDataUrl: string | null = null;
          if (saved.path) {
            previewDataUrl = await readAcpAttachmentPreview(saved.path).catch(() => null);
          }
          if (!disposedRef.current && saved.path) {
            setAttachments((prev) => [
              ...prev,
              buildQuickCaptureAttachmentItem(
                {
                  attachment: saved,
                  previewDataUrl,
                },
                'paste',
                String(Date.now()) + '-' + String(pasteCounterRef.current),
              ),
            ]);
          }
        } catch (err) {
          if (!disposedRef.current) {
            const feedback = formatErrorFeedback(
              qc.clipboardReadFailedSummary,
              err,
              undefined,
              resolvedLocale,
            );
            setBanner({
              kind: 'error',
              message: feedback.summary,
              rawDetails: feedback.technicalDetails,
            });
          }
        }
      }
    },
    [qc, resolvedLocale],
  );

  const toggleAttachmentIncluded = useCallback((id: string) => {
    setAttachments((prev) =>
      prev.map((item) => (item.id === id ? { ...item, included: !item.included } : item)),
    );
  }, []);

  const removeAttachment = useCallback((id: string) => {
    setAttachments((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const canSubmit = canSubmitQuickCapture({
    mode,
    text,
    clipboardText,
    includeClipboardText,
    attachments,
  });

  const submit = useCallback(async () => {
    if (submitting) return;
    if (!canSubmit) {
      setBanner({ kind: 'error', message: qc.emptyInputError });
      return;
    }

    setSubmitting(true);
    setBanner(null);

    const selectedAttachments = attachments
      .filter((item) => item.included)
      .map((item) => item.attachment);
    const selectedClipboardText =
      includeClipboardText && clipboardText?.trim() ? clipboardText : null;

    try {
      if (mode === 'dispatch_acp') {
        const outcome = await quickCaptureDispatch({
          instruction: text,
          clipboardText: selectedClipboardText,
          attachments: selectedAttachments,
          canvasId,
          engine,
          cwd: cwd.trim() || null,
        });
        if (disposedRef.current) return;
        const resolvedCanvas = resolveQuickCaptureCanvasName(
          canvases,
          outcome.canvasId,
          resolvedLocale,
        );
        const resolvedEngine = resolveQuickCaptureEngineLabel(agents, outcome.engine);
        setText('');
        setBanner({
          kind: 'success',
          message: qc.dispatchedToast(resolvedEngine, resolvedCanvas),
        });
      } else {
        const outcome = await quickCaptureSaveNote({
          title: noteTitle.trim() || null,
          text,
          clipboardText: selectedClipboardText,
          attachments: selectedAttachments,
          canvasId,
        });
        if (disposedRef.current) return;
        const resolvedCanvas = resolveQuickCaptureCanvasName(
          canvases,
          outcome.canvasId,
          resolvedLocale,
        );
        setText('');
        setNoteTitle('');
        setBanner({
          kind: 'success',
          message: qc.savedNoteToast(resolvedCanvas),
        });
      }

      clearCloseTimer();
      closeTimerRef.current = globalThis.setTimeout(() => {
        if (!disposedRef.current) {
          void quickCaptureHide(true).catch(() => {});
        }
      }, QUICK_CAPTURE_CLOSE_DELAY_MS);
    } catch (err) {
      if (disposedRef.current) return;
      const summary = mode === 'dispatch_acp' ? qc.dispatchFailedSummary : qc.saveNoteFailedSummary;
      const feedback = formatErrorFeedback(summary, err, undefined, resolvedLocale);
      setBanner({
        kind: 'error',
        message: feedback.summary,
        rawDetails: feedback.technicalDetails,
      });
    } finally {
      if (!disposedRef.current) {
        setSubmitting(false);
      }
    }
  }, [
    agents,
    attachments,
    canSubmit,
    canvasId,
    canvases,
    clearCloseTimer,
    clipboardText,
    cwd,
    engine,
    includeClipboardText,
    mode,
    noteTitle,
    qc,
    resolvedLocale,
    submitting,
    text,
  ]);

  return {
    mode,
    setMode,
    text,
    setText,
    noteTitle,
    setNoteTitle,
    canvases,
    agents,
    recentCwds,
    canvasId,
    setCanvasId,
    engine,
    setEngine,
    cwd,
    setCwd,
    clipboardText,
    includeClipboardText,
    setIncludeClipboardText,
    attachments,
    toggleAttachmentIncluded,
    removeAttachment,
    loadingContext,
    refreshingClipboard,
    capturingScreenshot,
    submitting,
    banner,
    canSubmit,
    textareaRef,
    dismiss,
    refreshClipboard,
    captureScreenshot,
    handlePaste,
    submit,
  };
}
