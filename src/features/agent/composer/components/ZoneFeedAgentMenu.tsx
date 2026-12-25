import React, { useEffect, useMemo, useRef } from 'react';
import { ACP_DRAWER_SESSION_ID, type AcpSessionCardRecord } from '@contracts';
import { useI18n } from '@shared/i18n';
import {
  deriveDefaultAcpCardTitle,
  getAcpEngineMeta,
} from '../../timeline/model/acpSessionTimeline';
import './acp-context-feed.css';

export interface ZoneFeedMenuRequest {
  zoneId: string;
  zoneTitle: string;
  readableCount: number;
  blockedCount: number;
  anchorRect: { left: number; top: number; right: number; bottom: number };
}

export interface ZoneFeedAgentMenuProps {
  request: ZoneFeedMenuRequest | null;
  sessions: readonly AcpSessionCardRecord[];
  activeCanvasId: string;
  preferredSessionId?: string | null;
  onSelectTarget: (targetSessionId: string | 'new') => void;
  onClose: () => void;
}

export const ZoneFeedAgentMenu: React.FC<ZoneFeedAgentMenuProps> = ({
  request,
  sessions,
  activeCanvasId,
  preferredSessionId,
  onSelectTarget,
  onClose,
}) => {
  const { resolvedLocale, t } = useI18n();
  const cf = t.contextFeed;
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!request) return;
    const handlePointerDown = (e: PointerEvent) => {
      if (menuRef.current && e.target instanceof Node && !menuRef.current.contains(e.target)) {
        onClose();
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('pointerdown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown, { capture: true });
    return () => {
      window.removeEventListener('pointerdown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown, { capture: true });
    };
  }, [onClose, request]);

  const canvasSessions = useMemo(() => {
    if (!request) return [];
    const list = sessions.filter(
      (s) =>
        s.visible &&
        s.archivedAt == null &&
        s.sessionId !== ACP_DRAWER_SESSION_ID &&
        (s.canvasId || 'default') === activeCanvasId,
    );
    list.sort((a, b) => {
      const aPref = a.sessionId === preferredSessionId ? 1 : 0;
      const bPref = b.sessionId === preferredSessionId ? 1 : 0;
      if (aPref !== bPref) return bPref - aPref;
      return (b.updatedAt ?? 0) - (a.updatedAt ?? 0);
    });
    return list.slice(0, 6);
  }, [activeCanvasId, preferredSessionId, request, sessions]);

  if (!request) return null;

  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
  const menuWidth = 264;
  const estimatedHeight = 160 + canvasSessions.length * 40;
  const left = Math.max(12, Math.min(vw - menuWidth - 12, request.anchorRect.right - menuWidth));
  const preferBelow = request.anchorRect.bottom + 8 + estimatedHeight <= vh - 12;
  const top = preferBelow
    ? Math.max(12, request.anchorRect.bottom + 6)
    : Math.max(12, request.anchorRect.top - estimatedHeight - 6);

  return (
    <div
      ref={menuRef}
      className="zone-feed-agent-menu"
      data-testid="zone-feed-agent-menu"
      role="menu"
      aria-label={cf.menuTitle(request.zoneTitle)}
      style={{ left, top, width: menuWidth }}
    >
      <div className="zone-feed-agent-menu-header">
        <div className="zone-feed-agent-menu-heading">
          <strong className="zone-feed-agent-menu-title">{cf.menuTitle(request.zoneTitle)}</strong>
          <span className="zone-feed-agent-menu-stats">
            {cf.menuStats(request.readableCount, request.blockedCount)}
          </span>
        </div>
        <button
          type="button"
          className="zone-feed-agent-menu-close"
          aria-label={cf.menuCloseAria}
          onClick={onClose}
        >
          ×
        </button>
      </div>

      <button
        type="button"
        role="menuitem"
        className="zone-feed-agent-menu-item"
        data-testid="zone-feed-target-drawer"
        onClick={() => onSelectTarget(ACP_DRAWER_SESSION_ID)}
      >
        <span className="zone-feed-agent-item-main">{cf.menuDrawerLabel}</span>
        <span className="zone-feed-agent-item-sub">{cf.menuDrawerHint}</span>
      </button>

      {canvasSessions.length > 0 && (
        <div className="zone-feed-agent-menu-group">
          <div className="zone-feed-agent-menu-group-label">{cf.menuSessionsLabel}</div>
          {canvasSessions.map((session) => {
            const title =
              session.title?.trim() ||
              deriveDefaultAcpCardTitle(session.engine, session.cwd, resolvedLocale);
            const engineMeta = getAcpEngineMeta(session.engine, resolvedLocale);
            const isPreferred = session.sessionId === preferredSessionId;
            return (
              <button
                key={session.sessionId}
                type="button"
                role="menuitem"
                className="zone-feed-agent-menu-item"
                data-testid={`zone-feed-target-session-${session.sessionId}`}
                onClick={() => onSelectTarget(session.sessionId)}
              >
                <span className="zone-feed-agent-item-row">
                  <span className="zone-feed-agent-item-main">{title}</span>
                  {isPreferred && (
                    <span className="zone-feed-agent-item-badge">{cf.menuActiveBadge}</span>
                  )}
                </span>
                <span className="zone-feed-agent-item-sub">{engineMeta.shortLabel}</span>
              </button>
            );
          })}
        </div>
      )}

      <button
        type="button"
        role="menuitem"
        className="zone-feed-agent-menu-item is-create"
        data-testid="zone-feed-target-new"
        onClick={() => onSelectTarget('new')}
      >
        <span className="zone-feed-agent-item-main">{cf.menuNewSessionLabel}</span>
        <span className="zone-feed-agent-item-sub">{cf.menuNewSessionHint}</span>
      </button>
    </div>
  );
};
