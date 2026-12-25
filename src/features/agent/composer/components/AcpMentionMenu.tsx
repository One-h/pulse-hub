import React, { useLayoutEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { useI18n } from '@shared/i18n';
import type { CanvasMentionCandidate } from '../model/canvasContextChips';
import './acp-context-feed.css';

export interface AcpMentionMenuProps {
  sessionId?: string;
  anchorRef?: React.RefObject<HTMLElement | null>;
  candidates: readonly CanvasMentionCandidate[];
  activeIndex: number;
  attachedKeys: ReadonlySet<string>;
  onHoverIndex: (index: number) => void;
  onSelect: (candidate: CanvasMentionCandidate) => void;
}

interface FloatingPos {
  left: number;
  width: number;
  bottom?: number;
  top?: number;
}

export const AcpMentionMenu: React.FC<AcpMentionMenuProps> = React.memo(
  function AcpMentionMenu({
    sessionId,
    anchorRef,
    candidates,
    activeIndex,
    attachedKeys,
    onHoverIndex,
    onSelect,
  }) {
    const { t } = useI18n();
    const cf = t.contextFeed;
    const [floatingPos, setFloatingPos] = useState<FloatingPos | null>(null);

    useLayoutEffect(() => {
      if (!anchorRef || typeof window === 'undefined') {
        setFloatingPos(null);
        return;
      }
      const updatePos = () => {
        const el = anchorRef.current;
        if (!el) return;
        const rect = el.getBoundingClientRect();
        const width = Math.max(240, Math.min(rect.width - 12, window.innerWidth - 24));
        const left = Math.max(12, Math.min(window.innerWidth - width - 12, rect.left + 6));
        const spaceAbove = rect.top - 12;
        if (spaceAbove >= 160 || spaceAbove >= window.innerHeight - rect.bottom) {
          setFloatingPos({
            left,
            width,
            bottom: Math.max(12, window.innerHeight - rect.top + 4),
          });
        } else {
          setFloatingPos({
            left,
            width,
            top: Math.max(12, rect.bottom + 4),
          });
        }
      };
      updatePos();
      window.addEventListener('resize', updatePos);
      window.addEventListener('scroll', updatePos, true);
      return () => {
        window.removeEventListener('resize', updatePos);
        window.removeEventListener('scroll', updatePos, true);
      };
    }, [anchorRef, candidates.length]);

    const usePortal = Boolean(anchorRef && floatingPos && typeof document !== 'undefined');
    const menuStyle: React.CSSProperties | undefined =
      usePortal && floatingPos
        ? {
            position: 'fixed',
            left: floatingPos.left,
            width: floatingPos.width,
            right: 'auto',
            ...(floatingPos.bottom !== undefined
              ? { bottom: floatingPos.bottom, top: 'auto' }
              : { top: floatingPos.top, bottom: 'auto' }),
            zIndex: 280,
          }
        : undefined;

    const menuNode = (
      <div
        className={`acp-mention-menu${usePortal ? ' is-floating' : ''}`}
        data-testid="acp-mention-menu"
        data-mention-session={sessionId}
        role="listbox"
        aria-label={cf.mentionAria}
        style={menuStyle}
      >
        <div className="acp-mention-menu-header">
          <span>{cf.mentionHeader}</span>
          <span className="acp-mention-menu-hint">{cf.mentionShortcutHint}</span>
        </div>
        {candidates.length === 0 ? (
          <div className="acp-mention-menu-empty" data-testid="acp-mention-empty">
            {cf.mentionEmpty}
          </div>
        ) : (
          <div className="acp-mention-menu-list">
            {candidates.map((item, index) => {
              const isActive = index === activeIndex;
              const isAdded = attachedKeys.has(item.key);
              const badge =
                item.kind === 'zone'
                  ? cf.zoneBadge
                  : item.kind === 'artifact'
                    ? cf.artifactBadge
                    : cf.widgetBadge;
              const zoneMeta =
                item.kind === 'zone'
                  ? cf.zoneCountMeta(item.readableCount ?? 0, item.blockedCount ?? 0)
                  : null;
              return (
                <button
                  key={item.key}
                  type="button"
                  role="option"
                  aria-selected={isActive}
                  aria-disabled={item.blocked || undefined}
                  data-testid="acp-mention-option"
                  data-mention-kind={item.kind}
                  data-mention-id={item.id}
                  data-mention-blocked={item.blocked ? 'true' : 'false'}
                  className={[
                    'acp-mention-option',
                    isActive ? 'is-active' : '',
                    item.blocked ? 'is-blocked' : '',
                  ]
                    .filter(Boolean)
                    .join(' ')}
                  onMouseEnter={() => onHoverIndex(index)}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    onSelect(item);
                  }}
                >
                  <span className={`acp-mention-badge is-${item.kind}`}>{badge}</span>
                  <span className="acp-mention-title">{item.title}</span>
                  {zoneMeta && <span className="acp-mention-meta">{zoneMeta}</span>}
                  {item.blocked && (
                    <span className="acp-mention-tag is-blocked">🔒 {cf.mentionBlockedTag}</span>
                  )}
                  {!item.blocked && isAdded && (
                    <span className="acp-mention-tag is-added">{cf.mentionAddedTag}</span>
                  )}
                </button>
              );
            })}
          </div>
        )}
      </div>
    );

    if (usePortal) {
      return createPortal(menuNode, document.body);
    }
    return menuNode;
  },
);
