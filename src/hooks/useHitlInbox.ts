import { useCallback, useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { loadPreviewHitlSnapshot } from '../canvas-runtime/browserPreview';
import {
  applyPreviewAskSubmission,
  applyPreviewDismissPresent,
  detectNewAttentionCard,
  EMPTY_HITL_SNAPSHOT,
} from '../components/hitlHelpers';
import type {
  HitlAskResult,
  HitlAskSubmission,
  HitlInboxSnapshot,
} from '../generated/protocol';
import { getDictionary } from '../i18n';
import { isTauriRuntime } from './useDesktopSettings';
import type { ShowToastFn } from './useToast';

export interface UseHitlInboxParams {
  showToast: ShowToastFn;
  onTrayOpen?: () => void;
}

export function useHitlInbox({ showToast, onTrayOpen }: UseHitlInboxParams) {
  const [hitlSnapshot, setHitlSnapshot] = useState<HitlInboxSnapshot>(() =>
    isTauriRuntime() ? EMPTY_HITL_SNAPSHOT : loadPreviewHitlSnapshot(),
  );
  const hitlSnapshotRef = useRef<HitlInboxSnapshot>(hitlSnapshot);
  const onTrayOpenRef = useRef(onTrayOpen);
  onTrayOpenRef.current = onTrayOpen;
  const [hitlTrayOpen, setHitlTrayOpen] = useState<boolean>(
    () => !isTauriRuntime() && hitlSnapshot.hasAttention,
  );
  const hitlTrayOpenRef = useRef(hitlTrayOpen);
  hitlTrayOpenRef.current = hitlTrayOpen;
  const [hitlBusyId, setHitlBusyId] = useState<string | null>(null);

  const toggleHitlTray = useCallback(() => {
    const next = !hitlTrayOpenRef.current;
    if (next) {
      onTrayOpenRef.current?.();
    }
    hitlTrayOpenRef.current = next;
    setHitlTrayOpen(next);
  }, []);

  const applyHitlSnapshot = useCallback((next: HitlInboxSnapshot) => {
    const prev = hitlSnapshotRef.current;
    if (detectNewAttentionCard(prev, next)) {
      onTrayOpenRef.current?.();
      setHitlTrayOpen(true);
    }
    hitlSnapshotRef.current = next;
    setHitlSnapshot(next);
  }, []);

  useEffect(() => {
    if (isTauriRuntime()) return;
    const onPreviewHitl = (e: Event) => {
      const custom = e as CustomEvent<HitlInboxSnapshot>;
      if (custom.detail && typeof custom.detail === 'object') {
        applyHitlSnapshot(custom.detail);
      }
    };
    window.addEventListener('pulse-hub:preview-hitl', onPreviewHitl);
    return () => {
      window.removeEventListener('pulse-hub:preview-hitl', onPreviewHitl);
    };
  }, [applyHitlSnapshot]);

  const handleSubmitHitlAsk = useCallback(
    async (submission: HitlAskSubmission) => {
      setHitlBusyId(submission.requestId);
      try {
        if (isTauriRuntime()) {
          await invoke<HitlAskResult>('submit_hitl_response', { submission });
          const latest = await invoke<HitlInboxSnapshot>('list_hitl_cards');
          applyHitlSnapshot(latest);
        } else {
          applyHitlSnapshot(applyPreviewAskSubmission(hitlSnapshotRef.current, submission));
        }
        const { toasts } = getDictionary();
        showToast(
          submission.status === 'dismissed'
            ? toasts.hitlDismissed
            : submission.choice
              ? toasts.hitlSubmittedChoice(submission.choice)
              : toasts.hitlSubmittedForm,
          'success',
        );
      } catch (err) {
        showToast(getDictionary().toasts.hitlSubmitFailed, 'error', { details: err });
      } finally {
        setHitlBusyId((cur) => (cur === submission.requestId ? null : cur));
      }
    },
    [applyHitlSnapshot, showToast],
  );

  const handleDismissHitlPresent = useCallback(
    async (cardId: string) => {
      setHitlBusyId(cardId);
      try {
        if (isTauriRuntime()) {
          await invoke<boolean>('dismiss_hitl_present_card', { cardId });
          const latest = await invoke<HitlInboxSnapshot>('list_hitl_cards');
          applyHitlSnapshot(latest);
        } else {
          applyHitlSnapshot(applyPreviewDismissPresent(hitlSnapshotRef.current, cardId));
        }
        showToast(getDictionary().toasts.hitlClearedCard);
      } catch (err) {
        showToast(getDictionary().toasts.hitlClearFailed, 'error', { details: err });
      } finally {
        setHitlBusyId((cur) => (cur === cardId ? null : cur));
      }
    },
    [applyHitlSnapshot, showToast],
  );

  return {
    hitlSnapshot,
    hitlTrayOpen,
    setHitlTrayOpen,
    toggleHitlTray,
    hitlBusyId,
    applyHitlSnapshot,
    handleSubmitHitlAsk,
    handleDismissHitlPresent,
  };
}
