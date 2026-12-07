import React, { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import type { AcpPromptAttachment, AcpPromptCapabilities } from '../generated/protocol';
import {
  cacheAttachmentPreviewUrl,
  formatAttachmentSize,
  getAttachmentCapabilityNotice,
  getCachedAttachmentPreviewUrl,
  isSafeImagePreviewUrl,
  isSafeRasterImageMime,
} from '../canvas-runtime/acpAttachments';
import { isAcpTauriRuntime } from '../hooks/acp/acpPreviewRuntime';
import type { LocaleDictionary, ResolvedLocale } from '../i18n';

type AcpSessionLabels = LocaleDictionary['acpSession'];

const DraftImageThumb: React.FC<{ attachment: AcpPromptAttachment }> = React.memo(
  function DraftImageThumb({ attachment }) {
    const [src, setSrc] = useState<string | null>(() =>
      isSafeRasterImageMime(attachment.mimeType) ? getCachedAttachmentPreviewUrl(attachment) : null,
    );

    useEffect(() => {
      if (!isSafeRasterImageMime(attachment.mimeType)) {
        setSrc(null);
        return;
      }
      const cached = getCachedAttachmentPreviewUrl(attachment);
      if (cached) {
        setSrc(cached);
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
          setSrc(url);
        })
        .catch(() => {
          if (!cancelled) setSrc(null);
        });
      return () => {
        cancelled = true;
      };
    }, [attachment]);

    if (src && isSafeImagePreviewUrl(src)) {
      return (
        <img
          className="acp-draft-attachment-thumb"
          src={src}
          alt={attachment.name}
          draggable={false}
        />
      );
    }
    return (
      <span className="acp-draft-attachment-icon" aria-hidden="true">
        🖼
      </span>
    );
  },
);

export interface AcpAttachmentPreviewBarProps {
  attachments: readonly AcpPromptAttachment[];
  promptCapabilities?: AcpPromptCapabilities | null;
  labels: AcpSessionLabels;
  locale: ResolvedLocale;
  onRemove: (attachmentId: string) => void;
}

export const AcpAttachmentPreviewBar: React.FC<AcpAttachmentPreviewBarProps> = React.memo(
  function AcpAttachmentPreviewBar({
    attachments,
    promptCapabilities,
    labels,
    locale,
    onRemove,
  }) {
    if (attachments.length === 0) return null;

    const capabilityNotice = getAttachmentCapabilityNotice(
      attachments,
      promptCapabilities,
      locale,
    );

    return (
      <div
        className="acp-attachment-preview-bar"
        data-testid="acp-attachment-preview-bar"
        aria-label={labels.attachPreviewListAria}
      >
        <div className="acp-attachment-preview-list">
          {attachments.map((att) => {
            const isImage = att.kind === 'image' && isSafeRasterImageMime(att.mimeType);
            const dimText =
              isImage && att.width && att.height ? `${att.width}×${att.height}` : null;
            const subText = dimText
              ? `${dimText} · ${formatAttachmentSize(att.sizeBytes)}`
              : formatAttachmentSize(att.sizeBytes);
            return (
              <div
                key={att.id}
                className="acp-draft-attachment"
                data-testid="acp-draft-attachment"
                data-attachment-id={att.id}
                data-attachment-kind={att.kind}
                data-attachment-mime={att.mimeType}
                title={att.path || att.name}
              >
                {isImage ? (
                  <DraftImageThumb attachment={att} />
                ) : (
                  <span className="acp-draft-attachment-icon" aria-hidden="true">
                    📄
                  </span>
                )}
                <div className="acp-draft-attachment-meta">
                  <span className="acp-draft-attachment-name">{att.name}</span>
                  <span className="acp-draft-attachment-sub">{subText}</span>
                </div>
                <button
                  type="button"
                  className="acp-draft-attachment-remove"
                  data-testid="acp-draft-attachment-remove"
                  aria-label={labels.attachRemoveAria(att.name)}
                  title={labels.attachRemoveTitle}
                  onClick={() => onRemove(att.id)}
                >
                  ✕
                </button>
              </div>
            );
          })}
        </div>
        {capabilityNotice && (
          <div
            className="acp-attachment-capability-notice"
            data-testid="acp-attachment-capability-notice"
            role="status"
          >
            <span aria-hidden="true">ℹ</span>
            <span>{capabilityNotice}</span>
          </div>
        )}
      </div>
    );
  },
);
