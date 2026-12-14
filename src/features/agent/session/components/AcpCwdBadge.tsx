import React, { useEffect, useRef, useState } from 'react';
import { splitCompactCwdDisplay } from '../../timeline/model/acpSessionTimeline';
import { copyTextToClipboard } from '@shared/lib/clipboard';
import { useI18n } from '@shared/i18n';

export interface AcpCwdBadgeProps {
  cwd: string;
  variant: 'card' | 'focus' | 'drawer';
  onCopy?: (cwd: string) => Promise<boolean> | boolean;
}

const COPY_FEEDBACK_MS = 1800;

export const AcpCwdBadge: React.FC<AcpCwdBadgeProps> = ({
  cwd,
  variant,
  onCopy,
}) => {
  const { t } = useI18n();
  const s = t.acpSession;
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    setCopied(false);
  }, [cwd]);

  const display = splitCompactCwdDisplay(
    cwd,
    variant === 'focus'
      ? { maxLength: 96, preferFullWhenFits: true }
      : variant === 'drawer'
        ? { maxLength: 40, preferFullWhenFits: false }
        : { maxLength: 34, preferFullWhenFits: false },
  );

  const handleCopy = async (e: React.MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    const target = cwd || display.full;
    const ok = onCopy ? await onCopy(target) : await copyTextToClipboard(target);
    if (!ok) return;
    setCopied(true);
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
    }
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      setCopied(false);
    }, COPY_FEEDBACK_MS);
  };

  return (
    <button
      type="button"
      className={`acp-cwd-copy-btn variant-${variant} ${copied ? 'is-copied' : ''}`}
      data-testid="acp-cwd-copy-btn"
      data-cwd={cwd}
      data-copied={copied ? 'true' : 'false'}
      title={copied ? s.cwdCopiedTitle(display.full) : s.cwdCopyTitle(display.full)}
      aria-label={copied ? s.cwdCopiedAria(display.full) : s.cwdCopyAria(display.full)}
      onPointerDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onClick={(e) => void handleCopy(e)}
    >
      <svg className="acp-cwd-icon" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path
          d="M1.75 3.75A1.25 1.25 0 0 1 3 2.5h3.1l1.3 1.4H13a1.25 1.25 0 0 1 1.25 1.25v7.1A1.25 1.25 0 0 1 13 13.5H3a1.25 1.25 0 0 1-1.25-1.25v-8.5Z"
          stroke="currentColor"
          strokeWidth="1.25"
          strokeLinejoin="round"
        />
      </svg>

      <span className="acp-cwd-path" data-testid="acp-cwd-display">
        {display.prefix && <span className="acp-cwd-prefix">{display.prefix}</span>}
        <span className="acp-cwd-leaf">{display.leaf}</span>
      </span>

      <span className="acp-cwd-copy-chip" aria-hidden="true">
        {copied ? (
          <>
            <svg className="acp-cwd-chip-icon" viewBox="0 0 16 16" fill="none">
              <path
                d="M3.25 8.5 6.5 11.75 12.75 4.5"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
            <span className="acp-cwd-chip-label">{s.cwdCopiedBtn}</span>
          </>
        ) : (
          <>
            <svg className="acp-cwd-chip-icon" viewBox="0 0 16 16" fill="none">
              <rect
                x="5.5"
                y="5.5"
                width="8"
                height="8"
                rx="1.25"
                stroke="currentColor"
                strokeWidth="1.25"
              />
              <path
                d="M3.5 10.5H3A1.25 1.25 0 0 1 1.75 9.25v-6A1.25 1.25 0 0 1 3 2h6A1.25 1.25 0 0 1 10.25 3.25v.5"
                stroke="currentColor"
                strokeWidth="1.25"
                strokeLinecap="round"
              />
            </svg>
            {variant === 'focus' && <span className="acp-cwd-chip-label">{s.cwdCopyBtn}</span>}
          </>
        )}
      </span>
    </button>
  );
};
