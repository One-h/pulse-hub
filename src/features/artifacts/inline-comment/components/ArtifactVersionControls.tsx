import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useI18n } from '@shared/i18n';
import type { ArtifactVersionTrackRecord } from '../model/artifactVersionHistory';
import './artifact-inline-comment.css';

export interface ArtifactVersionControlsProps {
  record: ArtifactVersionTrackRecord;
  currentVersion: number;
  viewingVersion: number | null;
  pillTestId?: string;
  titleTooltip?: string;
  onSelectVersion: (version: number | null) => void;
  onDismissNotice: () => void;
}

export const ArtifactVersionControls: React.FC<ArtifactVersionControlsProps> = ({
  record,
  currentVersion,
  viewingVersion,
  pillTestId = 'artifact-version-pill',
  titleTooltip,
  onSelectVersion,
  onDismissNotice,
}) => {
  const { t } = useI18n();
  const ac = t.artifactCard;
  const ic = ac.inlineComment;

  const btnRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuCoords, setMenuCoords] = useState<{ top: number; left: number }>({ top: 0, left: 0 });

  const versions = record.versions;
  const hasMultipleVersions = versions.length > 1;
  const displayVersion = viewingVersion ?? currentVersion;
  const notice = record.notice;

  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (
        menuRef.current &&
        target &&
        !menuRef.current.contains(target) &&
        btnRef.current &&
        !btnRef.current.contains(target)
      ) {
        setMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setMenuOpen(false);
      }
    };
    window.addEventListener('mousedown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('mousedown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [menuOpen]);

  const toggleMenu = (e: React.MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    if (!hasMultipleVersions) return;
    if (!menuOpen && btnRef.current) {
      const rect = btnRef.current.getBoundingClientRect();
      const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
      const left = Math.max(8, Math.min(rect.left, vw - 160));
      setMenuCoords({ top: Math.round(rect.bottom + 4), left: Math.round(left) });
    }
    setMenuOpen((prev) => !prev);
  };

  const noticeText = notice
    ? notice.isGraphPatchOnly
      ? ic.revisedGraphBadge
      : notice.fromPendingComment
        ? ic.revisedBadge(notice.prevVersion, notice.nextVersion)
        : ic.updatedBadge(notice.prevVersion, notice.nextVersion)
    : null;

  return (
    <span className="artifact-version-control-wrap" onPointerDown={(e) => e.stopPropagation()}>
      {hasMultipleVersions ? (
        <button
          ref={btnRef}
          type="button"
          className="artifact-version-pill artifact-version-pill--interactive"
          data-testid={pillTestId}
          data-version-switcher="true"
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          aria-label={ic.versionMenuAria}
          title={titleTooltip ?? ic.versionSwitchTitle(displayVersion)}
          onClick={toggleMenu}
        >
          <span>{ac.versionBadge(displayVersion)}</span>
          <svg
            className="artifact-version-caret"
            viewBox="0 0 8 8"
            width="8"
            height="8"
            aria-hidden="true"
            focusable="false"
          >
            <path
              d="M1.5 2.75 4 5.25 6.5 2.75"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.25"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </button>
      ) : (
        <span
          className="artifact-version-pill"
          data-testid={pillTestId}
          title={titleTooltip}
        >
          {ac.versionBadge(displayVersion)}
        </span>
      )}

      {notice && noticeText && (
        <span
          className="artifact-version-notice-pill"
          data-testid="artifact-version-updated-badge"
          data-from-comment={notice.fromPendingComment ? 'true' : 'false'}
          title={notice.summary}
        >
          <button
            type="button"
            className="artifact-version-notice-pill--btn"
            onClick={(e) => {
              e.stopPropagation();
              if (hasMultipleVersions) {
                if (viewingVersion !== null) {
                  onSelectVersion(null);
                } else {
                  onSelectVersion(notice.prevVersion);
                }
              }
            }}
          >
            {noticeText}
          </button>
          <button
            type="button"
            className="artifact-version-notice-dismiss"
            data-testid="artifact-version-notice-dismiss"
            aria-label={ic.dismissBadgeAria}
            onClick={(e) => {
              e.stopPropagation();
              onDismissNotice();
            }}
          >
            ×
          </button>
        </span>
      )}

      {menuOpen && hasMultipleVersions && typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={menuRef}
            className="artifact-version-menu"
            data-testid="artifact-version-menu"
            role="menu"
            aria-label={ic.versionMenuAria}
            style={{ top: menuCoords.top, left: menuCoords.left }}
            onPointerDown={(e) => e.stopPropagation()}
            onMouseDown={(e) => e.stopPropagation()}
          >
            {[...versions]
              .sort((a, b) => b.version - a.version)
              .map((snap) => {
                const isLatest = snap.version === currentVersion;
                const isSelected = (viewingVersion ?? currentVersion) === snap.version;
                return (
                  <button
                    key={snap.version}
                    type="button"
                    role="menuitemradio"
                    aria-checked={isSelected}
                    className={`artifact-version-menu-item ${isSelected ? 'is-active' : ''}`}
                    data-testid={`artifact-version-option-${snap.version}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      onSelectVersion(isLatest ? null : snap.version);
                      setMenuOpen(false);
                    }}
                  >
                    <span>{ac.versionBadge(snap.version)}</span>
                    {isLatest && (
                      <span className="artifact-version-menu-tag">{ic.versionCurrentTag}</span>
                    )}
                  </button>
                );
              })}
          </div>,
          document.body,
        )}
    </span>
  );
};

export interface ArtifactVersionPreviewBannerProps {
  viewingVersion: number;
  latestVersion: number;
  onBackToLatest: () => void;
}

export const ArtifactVersionPreviewBanner: React.FC<ArtifactVersionPreviewBannerProps> = ({
  viewingVersion,
  latestVersion,
  onBackToLatest,
}) => {
  const { t } = useI18n();
  const ic = t.artifactCard.inlineComment;
  return (
    <div
      className="artifact-version-preview-banner"
      data-testid="artifact-version-preview-banner"
      role="status"
      onPointerDown={(e) => e.stopPropagation()}
    >
      <span>{ic.versionPreviewBanner(viewingVersion, latestVersion)}</span>
      <button
        type="button"
        className="artifact-version-back-btn"
        data-testid="artifact-version-back-latest-btn"
        onClick={onBackToLatest}
      >
        {ic.versionBackToLatestBtn(latestVersion)}
      </button>
    </div>
  );
};
