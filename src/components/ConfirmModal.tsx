import React, { useEffect, useId, useRef } from 'react';
import type { ActiveConfirmDialog, ConfirmModalTone } from '../hooks/useConfirmDialog';
import { useI18n } from '../i18n';
import '../styles/confirm-modal.css';

export interface ConfirmModalKeyEventLike {
  key: string;
  code?: string;
  metaKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  isComposing?: boolean;
  repeat?: boolean;
}

export type ConfirmModalKeyAction = 'confirm' | 'cancel' | null;

export function resolveConfirmModalKeyAction(
  event: ConfirmModalKeyEventLike,
  options: {
    busy: boolean;
    cancelFocused?: boolean;
  },
): ConfirmModalKeyAction {
  if (options.busy || event.isComposing || event.repeat) {
    return null;
  }
  if (event.key === 'Escape' || event.code === 'Escape') {
    return 'cancel';
  }
  if (
    (event.key === 'Enter' || event.code === 'Enter') &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.altKey &&
    !event.shiftKey
  ) {
    return options.cancelFocused ? 'cancel' : 'confirm';
  }
  return null;
}

export interface ConfirmModalProps {
  dialog: Pick<
    ActiveConfirmDialog,
    'title' | 'message' | 'detail' | 'confirmLabel' | 'cancelLabel' | 'busyLabel' | 'tone'
  > | null;
  busy?: boolean;
  onConfirm: () => Promise<void> | void;
  onCancel: () => void;
}

export const ConfirmModal: React.FC<ConfirmModalProps> = ({
  dialog,
  busy = false,
  onConfirm,
  onCancel,
}) => {
  const { t } = useI18n();
  const titleId = useId();
  const messageId = useId();
  const detailId = useId();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const cancelBtnRef = useRef<HTMLButtonElement | null>(null);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const onConfirmRef = useRef(onConfirm);
  onConfirmRef.current = onConfirm;
  const onCancelRef = useRef(onCancel);
  onCancelRef.current = onCancel;
  const busyRef = useRef(busy);
  busyRef.current = busy;

  const isOpen = dialog !== null;

  useEffect(() => {
    if (!isOpen || typeof document === 'undefined') return;
    const prevActive = document.activeElement as HTMLElement | null;
    dialogRef.current?.focus({ preventScroll: true });
    return () => {
      if (prevActive && typeof prevActive.focus === 'function' && prevActive.isConnected) {
        prevActive.focus({ preventScroll: true });
      }
    };
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen || typeof window === 'undefined') return;
    const handleKeyDown = (e: KeyboardEvent) => {
      const activeEl = typeof document !== 'undefined' ? document.activeElement : null;
      const cancelFocused =
        activeEl !== null &&
        (activeEl === cancelBtnRef.current || activeEl === closeBtnRef.current);
      const action = resolveConfirmModalKeyAction(e, {
        busy: busyRef.current,
        cancelFocused,
      });
      if (!action) return;
      e.preventDefault();
      e.stopPropagation();
      if (action === 'cancel') {
        onCancelRef.current();
      } else {
        void onConfirmRef.current();
      }
    };
    window.addEventListener('keydown', handleKeyDown, { capture: true });
    return () => window.removeEventListener('keydown', handleKeyDown, { capture: true });
  }, [isOpen]);

  if (!dialog) return null;

  const cm = t.confirmModal;
  const tone: ConfirmModalTone = dialog.tone ?? 'default';
  const cancelLabel = dialog.cancelLabel ?? t.common.cancel;
  const confirmLabel = dialog.confirmLabel ?? t.common.confirm;
  const busyLabel = dialog.busyLabel ?? t.common.executing;
  const describedBy = dialog.detail ? `${messageId} ${detailId}` : messageId;

  return (
    <div
      className="modal-backdrop confirm-modal-backdrop"
      data-testid="confirm-modal-backdrop"
      role="presentation"
      onMouseDown={(e) => {
        if (!busy && e.target === e.currentTarget) {
          onCancel();
        }
      }}
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        className="modal-card confirm-modal"
        data-testid="confirm-modal"
        data-tone={tone}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={describedBy}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="confirm-modal-header">
          <div className="confirm-modal-title-group">
            <span
              className={`confirm-modal-icon ${tone === 'danger' ? 'tone-danger' : 'tone-default'}`}
              aria-hidden="true"
            >
              {tone === 'danger' ? '!' : '?'}
            </span>
            <h3 id={titleId} className="confirm-modal-title" data-testid="confirm-modal-title">
              {dialog.title}
            </h3>
          </div>
          <button
            ref={closeBtnRef}
            type="button"
            className="icon-btn"
            data-testid="confirm-modal-close"
            aria-label={cm.closeAria}
            disabled={busy}
            onClick={onCancel}
          >
            ✕
          </button>
        </div>

        <div className="confirm-modal-body">
          <p id={messageId} className="confirm-modal-message" data-testid="confirm-modal-message">
            {dialog.message}
          </p>
          {dialog.detail && (
            <div id={detailId} className="confirm-modal-detail" data-testid="confirm-modal-detail">
              {dialog.detail}
            </div>
          )}
        </div>

        <div className="confirm-modal-footer">
          <div className="confirm-modal-shortcuts" aria-hidden="true">
            <span className="confirm-modal-shortcut-pill">{cm.escHint}</span>
            <span className="confirm-modal-shortcut-pill">{cm.enterHint}</span>
          </div>
          <div className="btn-row">
            <button
              ref={cancelBtnRef}
              type="button"
              className="ghost-btn"
              data-testid="confirm-modal-cancel"
              disabled={busy}
              onClick={onCancel}
            >
              {cancelLabel}
            </button>
            <button
              type="button"
              className={tone === 'danger' ? 'confirm-modal-danger-btn' : 'primary-btn'}
              data-testid="confirm-modal-confirm"
              disabled={busy}
              onClick={() => void onConfirm()}
            >
              {busy ? busyLabel : confirmLabel}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
