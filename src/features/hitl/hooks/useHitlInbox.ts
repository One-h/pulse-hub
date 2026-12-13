import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  clearAllPresentCards,
  clearCompletedPresentCards,
  dismissHitlPresentCard,
  listHitlCards,
  submitHitlResponse,
} from '@platform/api/hitl';
import { loadPreviewHitlSnapshot } from '@platform/preview/browserPreview';
import { isTauriRuntime } from '@platform/runtime';
import {
  applyPreviewAskSubmission,
  applyPreviewClearAllPresents,
  applyPreviewClearCompletedPresents,
  applyPreviewDismissPresent,
  detectNewAttentionCard,
  EMPTY_HITL_SNAPSHOT,
  HITL_BULK_BUSY_ID,
  isHitlStaleError,
} from '../model/hitlHelpers';
import type {
  HitlAskSubmission,
  HitlInboxSnapshot,
} from '@contracts';
import { getDictionary } from '@shared/i18n';
import type { ShowToastFn } from '@shared/hooks/useToast';

const useIsomorphicLayoutEffect =
  typeof window !== 'undefined' ? useLayoutEffect : useEffect;

export interface HitlCoordinatorPort {
  emit(event: 'hitlTrayOpened'): void;
  on(event: 'notificationCenterOpened', listener: () => void): () => void;
}

export interface UseHitlInboxParams {
  showToast: ShowToastFn;
  coordinator?: HitlCoordinatorPort;
  onTrayOpen?: () => void;
}

export function useHitlInbox({ showToast, coordinator, onTrayOpen }: UseHitlInboxParams) {
  const [hitlSnapshot, setHitlSnapshot] = useState<HitlInboxSnapshot>(() =>
    isTauriRuntime() ? EMPTY_HITL_SNAPSHOT : loadPreviewHitlSnapshot(),
  );
  const hitlSnapshotRef = useRef<HitlInboxSnapshot>(hitlSnapshot);
  const onTrayOpenRef = useRef(onTrayOpen);
  onTrayOpenRef.current = onTrayOpen;
  const [hitlTrayOpen, setHitlTrayOpenState] = useState<boolean>(
    () => !isTauriRuntime() && hitlSnapshot.hasAttention,
  );
  const hitlTrayOpenRef = useRef(hitlTrayOpen);
  hitlTrayOpenRef.current = hitlTrayOpen;
  const setHitlTrayOpen = useCallback((next: boolean | ((prev: boolean) => boolean)) => {
    const resolved = typeof next === 'function' ? next(hitlTrayOpenRef.current) : next;
    hitlTrayOpenRef.current = resolved;
    setHitlTrayOpenState(resolved);
  }, []);
  const [hitlBusyId, setHitlBusyId] = useState<string | null>(null);

  const applyHitlSnapshot = useCallback(
    (next: HitlInboxSnapshot) => {
      const prev = hitlSnapshotRef.current;
      if (detectNewAttentionCard(prev, next)) {
        onTrayOpenRef.current?.();
        coordinator?.emit('hitlTrayOpened');
        hitlTrayOpenRef.current = true;
        setHitlTrayOpen(true);
      }
      hitlSnapshotRef.current = next;
      setHitlSnapshot(next);
    },
    [coordinator, setHitlTrayOpen],
  );

  useIsomorphicLayoutEffect(() => {
    if (!coordinator) return;
    return coordinator.on('notificationCenterOpened', () => {
      setHitlTrayOpen(false);
    });
  }, [coordinator, setHitlTrayOpen]);

  const refreshHitlSnapshot = useCallback(async () => {
    if (!isTauriRuntime()) return;
    try {
      const latest = await listHitlCards();
      applyHitlSnapshot(latest);
    } catch {
      // Ignore transient refresh errors; live bus updates will reconcile.
    }
  }, [applyHitlSnapshot]);

  const toggleHitlTray = useCallback(() => {
    const next = !hitlTrayOpenRef.current;
    if (next) {
      onTrayOpenRef.current?.();
      coordinator?.emit('hitlTrayOpened');
      void refreshHitlSnapshot();
    }
    hitlTrayOpenRef.current = next;
    setHitlTrayOpen(next);
  }, [coordinator, refreshHitlSnapshot, setHitlTrayOpen]);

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
          await submitHitlResponse(submission);
          const latest = await listHitlCards();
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
        if (isTauriRuntime() && isHitlStaleError(err)) {
          await refreshHitlSnapshot();
          showToast(getDictionary().toasts.hitlAlreadyResolved);
        } else {
          showToast(getDictionary().toasts.hitlSubmitFailed, 'error', { details: err });
        }
      } finally {
        setHitlBusyId((cur) => (cur === submission.requestId ? null : cur));
      }
    },
    [applyHitlSnapshot, refreshHitlSnapshot, showToast],
  );

  const handleDismissHitlPresent = useCallback(
    async (cardId: string) => {
      setHitlBusyId(cardId);
      try {
        if (isTauriRuntime()) {
          await dismissHitlPresentCard(cardId);
          const latest = await listHitlCards();
          applyHitlSnapshot(latest);
        } else {
          applyHitlSnapshot(applyPreviewDismissPresent(hitlSnapshotRef.current, cardId));
        }
        showToast(getDictionary().toasts.hitlClearedCard);
      } catch (err) {
        if (isTauriRuntime()) {
          await refreshHitlSnapshot();
        }
        if (isHitlStaleError(err)) {
          showToast(getDictionary().toasts.hitlAlreadyResolved);
        } else {
          showToast(getDictionary().toasts.hitlClearFailed, 'error', { details: err });
        }
      } finally {
        setHitlBusyId((cur) => (cur === cardId ? null : cur));
      }
    },
    [applyHitlSnapshot, refreshHitlSnapshot, showToast],
  );

  const handleClearCompletedHitlPresents = useCallback(async () => {
    setHitlBusyId(HITL_BULK_BUSY_ID);
    try {
      const result = isTauriRuntime()
        ? await clearCompletedPresentCards()
        : applyPreviewClearCompletedPresents(hitlSnapshotRef.current);
      applyHitlSnapshot(result.snapshot);
      const { toasts } = getDictionary();
      if (result.clearedCount > 0) {
        showToast(toasts.hitlClearedCompleted(result.clearedCount), 'success');
      } else {
        showToast(toasts.hitlNothingToClear);
      }
    } catch (err) {
      if (isTauriRuntime()) {
        await refreshHitlSnapshot();
      }
      showToast(getDictionary().toasts.hitlClearFailed, 'error', { details: err });
    } finally {
      setHitlBusyId((cur) => (cur === HITL_BULK_BUSY_ID ? null : cur));
    }
  }, [applyHitlSnapshot, refreshHitlSnapshot, showToast]);

  const handleClearAllHitlPresents = useCallback(async () => {
    setHitlBusyId(HITL_BULK_BUSY_ID);
    try {
      const result = isTauriRuntime()
        ? await clearAllPresentCards()
        : applyPreviewClearAllPresents(hitlSnapshotRef.current);
      applyHitlSnapshot(result.snapshot);
      const { toasts } = getDictionary();
      if (result.clearedCount > 0) {
        showToast(
          toasts.hitlClearedAll(result.clearedCount, result.snapshot.pendingAskCount),
          'success',
        );
      } else {
        showToast(toasts.hitlNothingToClear);
      }
    } catch (err) {
      if (isTauriRuntime()) {
        await refreshHitlSnapshot();
      }
      showToast(getDictionary().toasts.hitlClearFailed, 'error', { details: err });
    } finally {
      setHitlBusyId((cur) => (cur === HITL_BULK_BUSY_ID ? null : cur));
    }
  }, [applyHitlSnapshot, refreshHitlSnapshot, showToast]);

  return {
    hitlSnapshot,
    hitlTrayOpen,
    setHitlTrayOpen,
    toggleHitlTray,
    hitlBusyId,
    applyHitlSnapshot,
    refreshHitlSnapshot,
    handleSubmitHitlAsk,
    handleDismissHitlPresent,
    handleClearCompletedHitlPresents,
    handleClearAllHitlPresents,
  };
}
