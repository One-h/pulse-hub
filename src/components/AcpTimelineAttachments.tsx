import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { invoke } from '@tauri-apps/api/core';
import type { AcpPromptAttachment } from '../generated/protocol';
import {
  cacheAttachmentPreviewUrl,
  formatAttachmentSize,
  getCachedAttachmentPreviewUrl,
  isSafeImagePreviewUrl,
  isSafeRasterImageMime,
} from '../canvas-runtime/acpAttachments';
import { isAcpTauriRuntime } from '../hooks/acp/acpPreviewRuntime';
import type { LocaleDictionary } from '../i18n';

type AcpSessionLabels = LocaleDictionary['acpSession'];

export interface AcpImageLightboxState {
  attachment: AcpPromptAttachment;
  url: string;
}

export const AcpImageLightbox: React.FC<{
  state: AcpImageLightboxState | null;
  labels: AcpSessionLabels;
  onClose: () => void;
}> = ({ state, labels, onClose }) => {
  useEffect(() => {
    if (!state) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, { capture: true });
    return () => window.removeEventListener('keydown', onKeyDown, { capture: true });
  }, [onClose, state]);

  if (!state || !isSafeImagePreviewUrl(state.url) || typeof document === 'undefined') {
    return null;
  }

  const { attachment, url } = state;
  const metaParts: string[] = [];
  if (attachment.width && attachment.height) {
    metaParts.push(`${attachment.width}×${attachment.height}`);
  }
  metaParts.push(formatAttachmentSize(attachment.sizeBytes));

  return createPortal(
    <div
      className="acp-image-lightbox-backdrop"
      data-testid="acp-image-lightbox"
      role="dialog"
      aria-modal="true"
      aria-label={attachment.name}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <div className="acp-image-lightbox-card">
        <div className="acp-image-lightbox-header">
          <div className="acp-image-lightbox-title" title={attachment.path || attachment.name}>
            <span>{attachment.name}</span>
            <span className="acp-image-lightbox-meta">{metaParts.join(' · ')}</span>
          </div>
          <button
            type="button"
            className="ghost-btn"
            data-testid="acp-image-lightbox-close"
            aria-label={labels.attachLightboxCloseAria}
            onClick={onClose}
          >
            {labels.attachLightboxCloseBtn}
          </button>
        </div>
        <img
          className="acp-image-lightbox-img"
          src={url}
          alt={attachment.name}
          draggable={false}
        />
      </div>
    </div>,
    document.body,
  );
};

const SentImageAttachment: React.FC<{
  attachment: AcpPromptAttachment;
  labels: AcpSessionLabels;
  onOpenLightbox: (attachment: AcpPromptAttachment, url: string) => void;
}> = React.memo(function SentImageAttachment({ attachment, labels, onOpenLightbox }) {
  const [previewUrl, setPreviewUrl] = useState<string | null>(() =>
    isSafeRasterImageMime(attachment.mimeType) ? getCachedAttachmentPreviewUrl(attachment) : null,
  );

  useEffect(() => {
    if (!isSafeRasterImageMime(attachment.mimeType)) {
      setPreviewUrl(null);
      return;
    }
    const cached = getCachedAttachmentPreviewUrl(attachment);
    if (cached) {
      setPreviewUrl(cached);
      return;
    }
    if (!isAcpTauriRuntime() || !attachment.path) {
      return;
    }
    let cancelled = false;
    void invoke<string>('acp_read_attachment_preview', {
      args: { path: attachment.path },
    })
      .then((url) => {
        if (cancelled || !isSafeImagePreviewUrl(url)) return;
        cacheAttachmentPreviewUrl(attachment, url, false);
        setPreviewUrl(url);
      })
      .catch(() => {
        if (!cancelled) setPreviewUrl(null);
      });
    return () => {
      cancelled = true;
    };
  }, [attachment]);

  const safeUrl = previewUrl && isSafeImagePreviewUrl(previewUrl) ? previewUrl : null;

  return (
    <button
      type="button"
      className="acp-msg-attachment-image-btn"
      data-testid="acp-message-attachment-image"
      data-attachment-id={attachment.id}
      data-attachment-name={attachment.name}
      data-attachment-path={attachment.path ?? undefined}
      aria-label={labels.attachImageZoomAria(attachment.name)}
      title={attachment.path || attachment.name}
      disabled={!safeUrl}
      onClick={() => {
        if (safeUrl) {
          onOpenLightbox(attachment, safeUrl);
        }
      }}
    >
      {safeUrl ? (
        <img
          className="acp-msg-attachment-thumb"
          src={safeUrl}
          alt={attachment.name}
          draggable={false}
        />
      ) : (
        <span className="acp-msg-attachment-thumb-placeholder" aria-hidden="true">
          🖼
        </span>
      )}
      <span className="acp-msg-attachment-caption">{attachment.name}</span>
    </button>
  );
});

export const AcpTimelineAttachments: React.FC<{
  attachments: readonly AcpPromptAttachment[];
  labels: AcpSessionLabels;
  onOpenLightbox?: (attachment: AcpPromptAttachment, url: string) => void;
}> = React.memo(function AcpTimelineAttachments({ attachments, labels, onOpenLightbox }) {
  const [localLightbox, setLocalLightbox] = useState<AcpImageLightboxState | null>(null);

  if (attachments.length === 0) return null;

  const handleOpen = (attachment: AcpPromptAttachment, url: string) => {
    if (onOpenLightbox) {
      onOpenLightbox(attachment, url);
    } else {
      setLocalLightbox({ attachment, url });
    }
  };

  return (
    <>
      <div className="acp-msg-attachments" data-testid="acp-message-attachments">
        {attachments.map((att) => {
          if (att.kind === 'image' && isSafeRasterImageMime(att.mimeType)) {
            return (
              <SentImageAttachment
                key={att.id}
                attachment={att}
                labels={labels}
                onOpenLightbox={handleOpen}
              />
            );
          }
          return (
            <span
              key={att.id}
              className="acp-msg-attachment-file"
              data-testid="acp-message-attachment-file"
              data-attachment-id={att.id}
              data-attachment-name={att.name}
              data-attachment-path={att.path ?? undefined}
              title={att.path || att.name}
            >
              <span className="acp-msg-attachment-file-icon" aria-hidden="true">
                📄
              </span>
              <span className="acp-msg-attachment-file-name">{att.name}</span>
              <span className="acp-msg-attachment-file-size">
                {formatAttachmentSize(att.sizeBytes)}
              </span>
            </span>
          );
        })}
      </div>
      {!onOpenLightbox && (
        <AcpImageLightbox
          state={localLightbox}
          labels={labels}
          onClose={() => setLocalLightbox(null)}
        />
      )}
    </>
  );
});
