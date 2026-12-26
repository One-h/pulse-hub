import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { WidgetArtifactKind } from '@contracts';
import type { SchemaCard } from '@features/widgets';
import { useI18n } from '@shared/i18n';
import type { ParentCardResolution } from '../../model/sessionPort';
import {
  buildBlockInlineAnchor,
  buildSelectionInlineAnchor,
  type ArtifactInlineAnchor,
  type ArtifactInlineCommentSubmitHandler,
} from '../model/artifactInlineComment';
import {
  ArtifactInlineCommentPopover,
  type AnchorViewportRect,
} from './ArtifactInlineCommentPopover';
import './artifact-inline-comment.css';

type SchemaBlockCommentTarget = Parameters<
  NonNullable<React.ComponentProps<typeof SchemaCard>['onRequestBlockComment']>
>[0];

export interface ArtifactInlineCommentSurfaceProps {
  widgetId: string;
  artifactId: string;
  artifactTitle: string;
  artifactKind: WidgetArtifactKind;
  version: number;
  sourceSessionId: string | null;
  sourceInfo?: ParentCardResolution | null;
  allowAiRead: boolean;
  enabled?: boolean;
  enableTextSelection?: boolean;
  enableBlockComments?: boolean;
  fallbackDirName?: string;
  onSubmitInlineComment?: ArtifactInlineCommentSubmitHandler;
  onOpenSettings?: () => void;
  children: (ctx: {
    onRequestBlockComment?: (target: SchemaBlockCommentTarget, anchorEl: HTMLElement) => void;
    blockCommentLabel?: string;
  }) => React.ReactNode;
}

interface PendingSelectionPill {
  rect: AnchorViewportRect;
  anchor: ArtifactInlineAnchor;
}

function clampSelectionPillPosition(rect: AnchorViewportRect): { top: number; left: number } {
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
  const pillW = 98;
  const pillH = 28;
  const pad = 8;
  let left = rect.left + (rect.right - rect.left) / 2 - pillW / 2;
  if (left + pillW > vw - pad) left = vw - pillW - pad;
  if (left < pad) left = pad;
  const above = rect.top - pillH - 6;
  const top = above >= pad ? above : rect.bottom + 6;
  return { top: Math.round(top), left: Math.round(left) };
}

function readSelectionInside(
  root: HTMLElement,
): { selectedText: string; surroundingText: string; rect: AnchorViewportRect } | null {
  const sel = typeof window !== 'undefined' ? window.getSelection() : null;
  if (!sel || sel.isCollapsed || sel.rangeCount === 0) return null;
  const range = sel.getRangeAt(0);
  if (!root.contains(range.commonAncestorContainer)) return null;

  const anchorEl =
    range.commonAncestorContainer instanceof Element
      ? range.commonAncestorContainer
      : range.commonAncestorContainer.parentElement;
  if (anchorEl?.closest('button, input, textarea, select, [data-testid="inline-comment-popover"]')) {
    return null;
  }

  const selectedText = sel.toString().trim();
  if (!selectedText) return null;

  const rangeRect = range.getBoundingClientRect();
  const rect: AnchorViewportRect =
    rangeRect.width > 0 || rangeRect.height > 0
      ? {
          top: rangeRect.top,
          left: rangeRect.left,
          bottom: rangeRect.bottom,
          right: rangeRect.right,
        }
      : {
          top: root.getBoundingClientRect().top + 16,
          left: root.getBoundingClientRect().left + 16,
          bottom: root.getBoundingClientRect().top + 36,
          right: root.getBoundingClientRect().left + 120,
        };

  const blockEl = anchorEl?.closest('p, li, blockquote, pre, tr, .schema-callout-block, .schema-markdown-block');
  const surroundingText = blockEl?.textContent?.trim() ?? '';
  return { selectedText, surroundingText, rect };
}

/**
 * Lightweight, strictly on-demand inline comment host for native `markdown`, `pr`, and `rich`
 * artifact renderers. Zero polling, zero idle listeners, strictly 0 FPS when idle.
 */
export const ArtifactInlineCommentSurface: React.FC<ArtifactInlineCommentSurfaceProps> = ({
  widgetId,
  artifactId,
  artifactTitle,
  artifactKind,
  version,
  sourceSessionId,
  sourceInfo = null,
  allowAiRead,
  enabled = true,
  enableTextSelection = true,
  enableBlockComments = false,
  fallbackDirName,
  onSubmitInlineComment,
  onOpenSettings,
  children,
}) => {
  const { resolvedLocale, t } = useI18n();
  const ic = t.artifactCard.inlineComment;
  const hostRef = useRef<HTMLDivElement | null>(null);
  const pillRef = useRef<HTMLButtonElement | null>(null);

  const [selectionPill, setSelectionPill] = useState<PendingSelectionPill | null>(null);
  const [popoverOpen, setPopoverOpen] = useState(false);
  const [activeAnchor, setActiveAnchor] = useState<ArtifactInlineAnchor | null>(null);
  const [activeRect, setActiveRect] = useState<AnchorViewportRect | null>(null);

  const active = Boolean(enabled && onSubmitInlineComment);

  const clearSelectionPill = useCallback(() => {
    setSelectionPill(null);
  }, []);

  const closePopover = useCallback(() => {
    setPopoverOpen(false);
    setActiveAnchor(null);
    setActiveRect(null);
  }, []);

  const inspectSelection = useCallback(() => {
    if (!active || !enableTextSelection || popoverOpen) return;
    const root = hostRef.current;
    if (!root) return;
    const found = readSelectionInside(root);
    if (!found) {
      setSelectionPill(null);
      return;
    }
    const anchor = allowAiRead
      ? buildSelectionInlineAnchor({
          selectedText: found.selectedText,
          surroundingText: found.surroundingText,
          locale: resolvedLocale,
        })
      : {
          type: 'selection' as const,
          anchorId: 'blocked',
          label: ic.anchorLabels.selection,
          excerpt: '',
        };
    if (!anchor) {
      setSelectionPill(null);
      return;
    }
    setSelectionPill({ rect: found.rect, anchor });
  }, [active, allowAiRead, enableTextSelection, ic.anchorLabels.selection, popoverOpen, resolvedLocale]);

  // Dismiss selection pill only while it is visible (zero idle global listeners!)
  useEffect(() => {
    if (!selectionPill) return;
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (pillRef.current && target && pillRef.current.contains(target)) {
        return;
      }
      setSelectionPill(null);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setSelectionPill(null);
      }
    };
    window.addEventListener('mousedown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('mousedown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [selectionPill]);

  // Reset transient state if disabled or artifact changes
  useEffect(() => {
    if (!active) {
      setSelectionPill(null);
      setPopoverOpen(false);
      setActiveAnchor(null);
    }
  }, [active]);

  useEffect(() => {
    setSelectionPill(null);
    setPopoverOpen(false);
    setActiveAnchor(null);
  }, [artifactId, version]);

  const handleRequestBlockComment = useCallback(
    (target: SchemaBlockCommentTarget, anchorEl: HTMLElement) => {
      if (!active || !enableBlockComments) return;
      const domRect = anchorEl.getBoundingClientRect();
      const rect: AnchorViewportRect = {
        top: domRect.top,
        left: domRect.left,
        bottom: domRect.bottom,
        right: domRect.right,
      };
      const anchor = allowAiRead
        ? buildBlockInlineAnchor({ target, locale: resolvedLocale })
        : {
            type: 'block' as const,
            anchorId: target.anchorId,
            label: ic.anchorLabels.block,
            excerpt: '',
          };
      if (!anchor) return;
      setSelectionPill(null);
      setActiveAnchor(anchor);
      setActiveRect(rect);
      setPopoverOpen(true);
    },
    [active, allowAiRead, enableBlockComments, ic.anchorLabels.block, resolvedLocale],
  );

  const handleOpenFromSelectionPill = () => {
    if (!selectionPill) return;
    setActiveAnchor(selectionPill.anchor);
    setActiveRect(selectionPill.rect);
    setSelectionPill(null);
    setPopoverOpen(true);
  };

  const pillCoords = selectionPill ? clampSelectionPillPosition(selectionPill.rect) : null;

  return (
    <div
      ref={hostRef}
      className="artifact-inline-comment-surface"
      data-artifact-inline-comment-enabled={active ? 'true' : 'false'}
      data-artifact-inline-comment-kind={artifactKind}
      onMouseUp={() => {
        if (active && enableTextSelection) {
          // Defer one microtask so browser commits selection range after mouseup
          window.setTimeout(inspectSelection, 0);
        }
      }}
      onKeyUp={() => {
        if (active && enableTextSelection) {
          inspectSelection();
        }
      }}
    >
      {children({
        onRequestBlockComment: active && enableBlockComments ? handleRequestBlockComment : undefined,
        blockCommentLabel: ic.blockBtnTitle,
      })}

      {selectionPill && pillCoords && typeof document !== 'undefined' &&
        createPortal(
          <button
            ref={pillRef}
            type="button"
            className={`inline-comment-selection-pill ${!allowAiRead ? 'is-blocked' : ''}`}
            data-testid="inline-comment-selection-btn"
            data-ai-read-allowed={allowAiRead ? 'true' : 'false'}
            title={allowAiRead ? ic.selectionBtnTitle : ic.blockedTitle}
            style={{ top: pillCoords.top, left: pillCoords.left }}
            onMouseDown={(e) => {
              e.preventDefault();
              e.stopPropagation();
            }}
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              handleOpenFromSelectionPill();
            }}
          >
            <span aria-hidden="true">{allowAiRead ? '✎' : '🔒'}</span>
            <span>{allowAiRead ? ic.selectionBtnLabel : ic.selectionBlockedLabel}</span>
          </button>,
          document.body,
        )}

      {active && onSubmitInlineComment && (
        <ArtifactInlineCommentPopover
          open={popoverOpen}
          anchorRect={activeRect}
          widgetId={widgetId}
          artifactId={artifactId}
          artifactTitle={artifactTitle}
          artifactKind={artifactKind}
          version={version}
          sourceSessionId={sourceSessionId}
          sourceInfo={sourceInfo}
          allowAiRead={allowAiRead}
          anchor={activeAnchor}
          fallbackDirName={fallbackDirName}
          onSubmit={onSubmitInlineComment}
          onOpenSettings={onOpenSettings}
          onClose={() => {
            closePopover();
            clearSelectionPill();
          }}
        />
      )}
    </div>
  );
};
