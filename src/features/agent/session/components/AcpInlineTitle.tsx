import React, { useCallback, useEffect, useRef, useState } from 'react';
import { sanitizeAcpTitleInput } from '../../timeline/model/acpSessionTimeline';
import { useI18n } from '@shared/i18n';

export interface AcpInlineTitleProps {
  sessionId: string;
  title: string;
  variant?: 'card' | 'focus';
  onRenameTitle?: (sessionId: string, nextTitle: string) => void | Promise<void>;
  onEditingChange?: (editing: boolean) => void;
}

const EditPencilGlyph: React.FC = () => (
  <svg
    className="acp-title-edit-icon"
    width="11"
    height="11"
    viewBox="0 0 14 14"
    fill="none"
    aria-hidden="true"
  >
    <path
      d="M9.85 2.15a1.2 1.2 0 0 1 1.7 1.7L5.1 10.3l-2.55.65.65-2.55L9.85 2.15Z"
      stroke="currentColor"
      strokeWidth="1.35"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

export const AcpInlineTitle: React.FC<AcpInlineTitleProps> = ({
  sessionId,
  title,
  variant = 'card',
  onRenameTitle,
  onEditingChange,
}) => {
  const { t } = useI18n();
  const s = t.acpSession;
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(title);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const cancelledRef = useRef(false);
  const committedRef = useRef(false);

  useEffect(() => {
    if (!editing) {
      setDraft(title);
    }
  }, [editing, title]);

  useEffect(() => {
    onEditingChange?.(editing);
  }, [editing, onEditingChange]);

  useEffect(() => {
    if (!editing) return;
    const input = inputRef.current;
    if (!input) return;
    input.focus();
    input.select();
  }, [editing]);

  const startEditing = useCallback(() => {
    if (!onRenameTitle) return;
    cancelledRef.current = false;
    committedRef.current = false;
    setDraft(title);
    setEditing(true);
  }, [onRenameTitle, title]);

  const cancelEditing = useCallback(() => {
    cancelledRef.current = true;
    setDraft(title);
    setEditing(false);
  }, [title]);

  const commitEditing = useCallback(() => {
    if (cancelledRef.current || committedRef.current) return;
    committedRef.current = true;
    const cleaned = sanitizeAcpTitleInput(draft);
    setEditing(false);
    if (!cleaned || cleaned === title.trim()) {
      setDraft(title);
      return;
    }
    void onRenameTitle?.(sessionId, cleaned);
  }, [draft, onRenameTitle, sessionId, title]);

  const stopInteractiveEvent = useCallback((e: React.SyntheticEvent) => {
    e.stopPropagation();
  }, []);

  if (editing) {
    return (
      <div
        className={`acp-title-edit-wrap variant-${variant}`}
        onPointerDown={stopInteractiveEvent}
        onMouseDown={stopInteractiveEvent}
        onClick={stopInteractiveEvent}
        onDoubleClick={stopInteractiveEvent}
      >
        <input
          ref={inputRef}
          type="text"
          className={`acp-title-input variant-${variant}`}
          data-testid="acp-title-input"
          value={draft}
          maxLength={200}
          placeholder={s.renameTitlePlaceholder}
          aria-label={s.renameTitleInputAria}
          title={s.renameTitleSaveHint}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commitEditing}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.nativeEvent.isComposing || e.keyCode === 229) {
              return;
            }
            if (e.key === 'Enter') {
              e.preventDefault();
              commitEditing();
            } else if (e.key === 'Escape') {
              e.preventDefault();
              cancelEditing();
            }
          }}
        />
      </div>
    );
  }

  return (
    <div className={`acp-title-wrap variant-${variant}`}>
      <span
        className={`acp-card-title variant-${variant}`}
        data-testid="acp-card-title"
        title={title}
      >
        {title}
      </span>
      {onRenameTitle && (
        <button
          type="button"
          className={`acp-title-edit-btn variant-${variant}`}
          data-testid="acp-rename-btn"
          aria-label={s.renameTitleAria}
          title={s.renameTitleBtn}
          onPointerDown={stopInteractiveEvent}
          onMouseDown={stopInteractiveEvent}
          onDoubleClick={stopInteractiveEvent}
          onClick={(e) => {
            e.stopPropagation();
            startEditing();
          }}
        >
          <EditPencilGlyph />
        </button>
      )}
    </div>
  );
};
