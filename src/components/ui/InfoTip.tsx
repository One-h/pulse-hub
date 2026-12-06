import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { useI18n } from '../../i18n';
import '../../styles/ui-disclosure.css';

interface InfoTipProps {
  text: string;
  label?: string;
  align?: 'left' | 'right';
}

export function InfoTip({ text, label, align = 'left' }: InfoTipProps) {
  const { t } = useI18n();
  const effectiveLabel = label ?? t.common.infoTipLabel;
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLSpanElement | null>(null);
  const popoverId = useId();

  useEffect(() => {
    if (!open) {
      return;
    }
    const handleOutside = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    window.addEventListener('mousedown', handleOutside);
    return () => window.removeEventListener('mousedown', handleOutside);
  }, [open]);

  return (
    <span ref={rootRef} className="ui-info-tip">
      <button
        type="button"
        className="ui-info-tip-trigger"
        aria-label={effectiveLabel}
        aria-expanded={open}
        aria-controls={open ? popoverId : undefined}
        title={text}
        onClick={(event) => {
          event.stopPropagation();
          setOpen((prev) => !prev);
        }}
      >
        ?
      </button>
      {open && (
        <span
          id={popoverId}
          role="tooltip"
          className={`ui-info-tip-popover${align === 'right' ? ' ui-info-tip-popover--right' : ''}`}
        >
          {text}
        </span>
      )}
    </span>
  );
}

interface CollapsibleDetailsProps {
  summary: string;
  children: ReactNode;
  defaultOpen?: boolean;
  className?: string;
}

export function CollapsibleDetails({
  summary,
  children,
  defaultOpen = false,
  className = '',
}: CollapsibleDetailsProps) {
  return (
    <details className={`ui-collapsible-details ${className}`.trim()} open={defaultOpen}>
      <summary className="ui-collapsible-summary">{summary}</summary>
      <div className="ui-collapsible-body">{children}</div>
    </details>
  );
}
