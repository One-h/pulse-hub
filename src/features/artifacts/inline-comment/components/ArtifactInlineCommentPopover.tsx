import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { WidgetArtifactKind } from '@contracts';
import { useI18n } from '@shared/i18n';
import { useDeveloperMode } from '@shared/lib/developerMode';
import type { ParentCardResolution } from '../../model/sessionPort';
import {
  resolveInlineCommentSourceState,
  type ArtifactInlineAnchor,
  type ArtifactInlineCommentSubmitHandler,
  type ArtifactInlineCommentSubmitMode,
} from '../model/artifactInlineComment';
import './artifact-inline-comment.css';

export interface AnchorViewportRect {
  top: number;
  left: number;
  bottom: number;
  right: number;
}

export interface ArtifactInlineCommentPopoverProps {
  open: boolean;
  anchorRect: AnchorViewportRect | null;
  widgetId: string;
  artifactId: string;
  artifactTitle: string;
  artifactKind: WidgetArtifactKind;
  version: number;
  sourceSessionId: string | null;
  sourceInfo?: ParentCardResolution | null;
  allowAiRead: boolean;
  anchor: ArtifactInlineAnchor | null;
  fallbackDirName?: string;
  onSubmit: ArtifactInlineCommentSubmitHandler;
  onOpenSettings?: () => void;
  onClose: () => void;
}

function clampPopoverPosition(
  rect: AnchorViewportRect,
  popoverW: number,
  popoverH: number,
): { top: number; left: number } {
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
  const pad = 12;

  let left = rect.left;
  if (left + popoverW > vw - pad) {
    left = vw - popoverW - pad;
  }
  if (left < pad) left = pad;

  let top = rect.bottom + 8;
  if (top + popoverH > vh - pad) {
    const above = rect.top - popoverH - 8;
    top = above >= pad ? above : Math.max(pad, vh - popoverH - pad);
  }
  return { top: Math.round(top), left: Math.round(left) };
}

function extractDirBasename(cwd: string | null | undefined, fallback: string): string {
  const clean = (cwd ?? '').trim().replace(/[\\/]+$/, '');
  if (!clean) return fallback;
  const parts = clean.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] || clean;
}

export const ArtifactInlineCommentPopover: React.FC<ArtifactInlineCommentPopoverProps> = ({
  open,
  anchorRect,
  widgetId,
  artifactId,
  artifactTitle,
  artifactKind,
  version,
  sourceSessionId,
  sourceInfo = null,
  allowAiRead,
  anchor,
  fallbackDirName = 'workspace',
  onSubmit,
  onOpenSettings,
  onClose,
}) => {
  const { t } = useI18n();
  const isDevMode = useDeveloperMode();
  const ic = t.artifactCard.inlineComment;

  const popoverRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const [comment, setComment] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [submittingMode, setSubmittingMode] = useState<ArtifactInlineCommentSubmitMode | null>(null);
  const [coords, setCoords] = useState<{ top: number; left: number }>({ top: 80, left: 80 });

  useEffect(() => {
    if (!open) return;
    setComment('');
    setErrorMsg(null);
    setSubmittingMode(null);
  }, [open, anchor?.anchorId, artifactId]);

  useEffect(() => {
    if (!open || !allowAiRead) return;
    const timer = window.setTimeout(() => {
      inputRef.current?.focus();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [open, allowAiRead, anchor?.anchorId]);

  useLayoutEffect(() => {
    if (!open || !anchorRect) return;
    const el = popoverRef.current;
    const width = el?.offsetWidth || 356;
    const height = el?.offsetHeight || (allowAiRead ? 250 : 165);
    setCoords(clampPopoverPosition(anchorRect, width, height));
  }, [open, anchorRect, allowAiRead, errorMsg, anchor?.anchorId]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (popoverRef.current && target && !popoverRef.current.contains(target)) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('mousedown', onMouseDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('mousedown', onMouseDown, true);
    };
  }, [open, onClose]);

  if (!open || !anchorRect || !anchor || typeof document === 'undefined') {
    return null;
  }

  const sourceState = resolveInlineCommentSourceState(sourceInfo);
  const targetDirName = extractDirBasename(sourceInfo?.parentSession?.cwd, fallbackDirName);
  const isFallback = sourceState !== 'active';

  const handleAction = async (mode: ArtifactInlineCommentSubmitMode) => {
    if (!allowAiRead) {
      setErrorMsg(ic.blockedTitle);
      return;
    }
    const clean = comment.trim();
    if (!clean) {
      setErrorMsg(ic.emptyCommentHint);
      inputRef.current?.focus();
      return;
    }
    setErrorMsg(null);
    setSubmittingMode(mode);
    try {
      const res = await onSubmit(
        {
          widgetId,
          artifactId,
          artifactTitle,
          artifactKind,
          version,
          sourceSessionId,
          allowAiRead,
          anchor,
          comment: clean,
        },
        mode,
      );
      if (res.ok) {
        onClose();
        return;
      }
      if (res.reason === 'ai_read_disabled') {
        setErrorMsg(ic.blockedTitle);
      } else if (res.reason === 'empty_comment') {
        setErrorMsg(ic.emptyCommentHint);
      } else {
        setErrorMsg(res.message || ic.sendFailedSummary);
      }
    } catch {
      setErrorMsg(ic.sendFailedSummary);
    } finally {
      setSubmittingMode(null);
    }
  };

  const upstreamCount = anchor.upstreamNeighbors?.length ?? 0;
  const downstreamCount = anchor.downstreamNeighbors?.length ?? 0;
  const showNeighborSummary = anchor.type === 'node' && (upstreamCount > 0 || downstreamCount > 0);
  const anchorBadgeLabel = ic.anchorLabels[anchor.type];
  const headerTitle = `${artifactTitle} · v${version}`;

  return createPortal(
    <div
      ref={popoverRef}
      className="inline-comment-popover"
      data-testid="inline-comment-popover"
      data-anchor-type={anchor.type}
      data-anchor-id={anchor.anchorId}
      data-ai-read-allowed={allowAiRead ? 'true' : 'false'}
      data-source-state={sourceState}
      role="dialog"
      aria-label={ic.popoverAria}
      style={{ top: coords.top, left: coords.left }}
      onPointerDown={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
    >
      <div className="inline-comment-popover-header">
        <span className={`inline-comment-anchor-badge is-${anchor.type}`}>{anchorBadgeLabel}</span>
        <span
          className="inline-comment-popover-title"
          title={isDevMode ? `${artifactId} · ${anchor.anchorId}` : `${headerTitle} · ${anchor.label}`}
        >
          {headerTitle}
        </span>
        <button
          type="button"
          className="inline-comment-popover-close"
          data-testid="inline-comment-close-btn"
          aria-label={ic.closeAria}
          onClick={onClose}
        >
          ×
        </button>
      </div>

      {!allowAiRead ? (
        <div
          className="inline-comment-blocked-box"
          data-testid="inline-comment-blocked-notice"
          role="alert"
        >
          <div className="inline-comment-blocked-title">🔒 {ic.blockedTitle}</div>
          <div className="inline-comment-blocked-hint">{ic.blockedHint}</div>
          {isDevMode && (
            <div className="inline-comment-blocked-dev" data-testid="inline-comment-blocked-dev">
              {ic.blockedDevHint}
            </div>
          )}
          <div className="inline-comment-footer">
            {onOpenSettings && (
              <button
                type="button"
                className="inline-comment-btn inline-comment-btn--primary"
                data-testid="inline-comment-open-settings-btn"
                onClick={() => {
                  onClose();
                  onOpenSettings();
                }}
              >
                {ic.openSettingsBtn}
              </button>
            )}
          </div>
        </div>
      ) : (
        <>
          <div
            className="inline-comment-excerpt"
            data-testid="inline-comment-excerpt"
            title={anchor.excerpt}
          >
            {anchor.excerpt}
          </div>

          {showNeighborSummary && (
            <div className="inline-comment-neighbors-row" data-testid="inline-comment-neighbors">
              <span>{ic.neighborsSummary(upstreamCount, downstreamCount)}</span>
            </div>
          )}

          <textarea
            ref={inputRef}
            className="inline-comment-textarea"
            data-testid="inline-comment-input"
            placeholder={ic.placeholder}
            value={comment}
            disabled={submittingMode !== null}
            onChange={(e) => {
              setComment(e.target.value);
              if (errorMsg) setErrorMsg(null);
            }}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                e.preventDefault();
                void handleAction('send');
              }
            }}
          />

          <div
            className={`inline-comment-target-row ${isFallback ? 'is-fallback' : ''}`}
            data-testid="inline-comment-target-hint"
            data-source-state={sourceState}
          >
            <span className="inline-comment-target-dot" aria-hidden="true" />
            <span>
              {sourceState === 'active' && sourceInfo
                ? ic.targetActiveLabel(sourceInfo.title)
                : sourceState === 'archived'
                  ? ic.targetArchivedLabel(targetDirName)
                  : ic.targetMissingLabel(targetDirName)}
            </span>
          </div>

          {errorMsg && (
            <div className="inline-comment-error" data-testid="inline-comment-error" role="alert">
              {errorMsg}
            </div>
          )}

          <div className="inline-comment-footer">
            <button
              type="button"
              className="inline-comment-btn"
              data-testid="inline-comment-attach-btn"
              disabled={submittingMode !== null}
              onClick={() => void handleAction('attach')}
            >
              {ic.attachBtn}
            </button>
            <button
              type="button"
              className="inline-comment-btn inline-comment-btn--primary"
              data-testid="inline-comment-send-btn"
              disabled={submittingMode !== null}
              onClick={() => void handleAction('send')}
            >
              {submittingMode === 'send'
                ? ic.sendingBtn
                : isFallback
                  ? ic.sendNewSessionBtn
                  : ic.sendBtn}
            </button>
          </div>
        </>
      )}
    </div>,
    document.body,
  );
};
