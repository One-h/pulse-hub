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
import type { ToastTone } from './useAgentSession';
import { isTauriRuntime } from './useDesktopSettings';

export interface UseHitlInboxParams {
  showToast: (message: string, tone?: ToastTone) => void;
}

export function useHitlInbox({ showToast }: UseHitlInboxParams) {
  const [hitlSnapshot, setHitlSnapshot] = useState<HitlInboxSnapshot>(() =>
    isTauriRuntime() ? EMPTY_HITL_SNAPSHOT : loadPreviewHitlSnapshot(),
  );
  const hitlSnapshotRef = useRef<HitlInboxSnapshot>(hitlSnapshot);
  const [hitlTrayOpen, setHitlTrayOpen] = useState<boolean>(
    () => !isTauriRuntime() && hitlSnapshot.hasAttention,
  );
  const [hitlBusyId, setHitlBusyId] = useState<string | null>(null);

  const applyHitlSnapshot = useCallback((next: HitlInboxSnapshot) => {
    const prev = hitlSnapshotRef.current;
    if (detectNewAttentionCard(prev, next)) {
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
        showToast(
          getDictionary().toasts.hitlSubmitFailed(err instanceof Error ? err.message : String(err)),
          'error',
        );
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
        showToast(
          getDictionary().toasts.hitlClearFailed(err instanceof Error ? err.message : String(err)),
          'error',
        );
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
    hitlBusyId,
    applyHitlSnapshot,
    handleSubmitHitlAsk,
    handleDismissHitlPresent,
  };
}
