import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getDictionary, type ResolvedLocale } from '@shared/i18n';
import {
  buildMentionCandidates,
  candidateToContextChip,
  CANVAS_CONTEXT_DRAG_MIME,
  detectActiveMentionQuery,
  filterMentionCandidates,
  formatContextChipsDisplayPrefix,
  hasContextDragTransfer,
  isWidgetAiReadable,
  MAX_CONTEXT_CHIPS_PER_SESSION,
  parseContextDragPayload,
  removeMentionToken,
  resolveZoneFeedMembers,
  bundleToContextChip,
  type ActiveMentionQuery,
  type CanvasContextChip,
  type CanvasMentionCandidate,
} from '../model/canvasContextChips';
import {
  defaultAcpContextChipsStore,
  useAcpContextChips,
  useAcpContextSkippedNames,
  useCanvasContextFeed,
} from '../model/acpContextChipsStore';
import { packCanvasContextForPrompt } from '../model/canvasContextPacker';

export interface UseAcpContextComposerParams {
  sessionId: string;
  activeCanvasId: string;
  activeCanvasName?: string;
  draft: string;
  locale: ResolvedLocale;
  inputRef: React.RefObject<HTMLTextAreaElement | null>;
  setDraft: (next: string) => void;
  mentionCandidatesOverride?: readonly CanvasMentionCandidate[];
}

export function useAcpContextComposer({
  sessionId,
  activeCanvasId,
  activeCanvasName,
  draft,
  locale,
  inputRef,
  setDraft,
  mentionCandidatesOverride,
}: UseAcpContextComposerParams) {
  const feed = useCanvasContextFeed();
  const chipsStore = feed?.chipsStore ?? defaultAcpContextChipsStore;
  const chips = useAcpContextChips(sessionId, chipsStore);
  const skippedBlockedNames = useAcpContextSkippedNames(sessionId, chipsStore);

  const [activeMention, setActiveMention] = useState<ActiveMentionQuery | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);
  const [noticeMessage, setNoticeMessage] = useState<string | null>(null);
  const [isContextDragOver, setIsContextDragOver] = useState(false);
  const contextDragDepthRef = useRef(0);
  const prevSessionRef = useRef(sessionId);

  useEffect(() => {
    if (prevSessionRef.current !== sessionId) {
      prevSessionRef.current = sessionId;
      setActiveMention(null);
      setActiveIndex(0);
      setNoticeMessage(null);
      setIsContextDragOver(false);
      contextDragDepthRef.current = 0;
    }
  }, [sessionId]);

  const attachedKeys = useMemo(() => new Set(chips.map((c) => c.key)), [chips]);

  // Snapshot candidates only when a mention menu is actively open (zero idle overhead / 0 FPS).
  const candidatePool = useMemo<readonly CanvasMentionCandidate[]>(() => {
    if (!activeMention) return [];
    if (mentionCandidatesOverride) return mentionCandidatesOverride;
    if (!feed) return [];
    return buildMentionCandidates({
      canvasId: activeCanvasId,
      bundles: feed.getBundlesSnapshot(),
      zones: feed.getZonesSnapshot(),
      locale,
    });
  }, [activeCanvasId, activeMention, feed, locale, mentionCandidatesOverride]);

  const filteredCandidates = useMemo(() => {
    if (!activeMention) return [];
    return filterMentionCandidates(candidatePool, activeMention.query, 12);
  }, [activeMention, candidatePool]);

  useEffect(() => {
    setActiveIndex(0);
  }, [activeMention?.query, activeMention?.start]);

  const showNotice = useCallback(
    (message: string, tone: 'info' | 'success' | 'error' = 'info') => {
      setNoticeMessage(message);
      feed?.notify?.(message, tone);
    },
    [feed],
  );

  const syncMentionFromInput = useCallback((value: string, caretPos: number | null) => {
    if (caretPos === null) {
      setActiveMention(null);
      return;
    }
    const detected = detectActiveMentionQuery(value, caretPos);
    setActiveMention(detected);
  }, []);

  const handleDraftChange = useCallback(
    (e: React.ChangeEvent<HTMLTextAreaElement>) => {
      const nextVal = e.target.value;
      const caret = e.target.selectionStart;
      setDraft(nextVal);
      syncMentionFromInput(nextVal, caret);
    },
    [setDraft, syncMentionFromInput],
  );

  const handleComposerClickOrSelect = useCallback(() => {
    const el = inputRef.current;
    if (!el) return;
    syncMentionFromInput(el.value, el.selectionStart);
  }, [inputRef, syncMentionFromInput]);

  const handleSelectMention = useCallback(
    (candidate: CanvasMentionCandidate) => {
      const cf = getDictionary(locale).contextFeed;
      if (candidate.blocked) {
        showNotice(cf.cardBlockedWarning(candidate.title), 'info');
        setActiveMention(null);
        return;
      }
      if (candidate.kind === 'zone' && (candidate.readableCount ?? 0) === 0) {
        if ((candidate.blockedCount ?? 0) > 0) {
          showNotice(
            cf.zoneAllBlockedWarning(candidate.title, candidate.blockedCount ?? 0),
            'info',
          );
        } else {
          showNotice(cf.zoneEmptyWarning(candidate.title), 'info');
        }
        setActiveMention(null);
        return;
      }

      const chip = candidateToContextChip(candidate);
      const res = chipsStore.addChips(sessionId, [chip], MAX_CONTEXT_CHIPS_PER_SESSION);
      if (res.hitLimit) {
        showNotice(cf.cardAttachedLimitToast(MAX_CONTEXT_CHIPS_PER_SESSION), 'info');
      } else if (
        candidate.kind === 'zone' &&
        (candidate.blockedCount ?? 0) > 0 &&
        candidate.blockedNames &&
        candidate.blockedNames.length > 0
      ) {
        const names =
          candidate.blockedNames.length > 3
            ? `${candidate.blockedNames.slice(0, 3).join('、')} +${candidate.blockedNames.length - 3}`
            : candidate.blockedNames.join('、');
        setNoticeMessage(cf.skippedBlockedNotice(candidate.blockedCount ?? 0, names));
      } else {
        setNoticeMessage(null);
      }

      if (activeMention) {
        const { nextText, nextCaret } = removeMentionToken(draft, activeMention);
        setDraft(nextText);
        if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
          window.requestAnimationFrame(() => {
            const el = inputRef.current;
            if (el) {
              el.focus();
              try {
                el.setSelectionRange(nextCaret, nextCaret);
              } catch {
                // Ignore synthetic input selection errors
              }
            }
          });
        }
      }
      setActiveMention(null);
    },
    [activeMention, chipsStore, draft, inputRef, locale, sessionId, setDraft, showNotice],
  );

  const handleMentionKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLTextAreaElement>, isComposing: boolean): boolean => {
      if (!activeMention || isComposing) return false;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setActiveMention(null);
        return true;
      }
      if (filteredCandidates.length === 0) return false;
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setActiveIndex((prev) => (prev + 1) % filteredCandidates.length);
        return true;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setActiveIndex(
          (prev) => (prev - 1 + filteredCandidates.length) % filteredCandidates.length,
        );
        return true;
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        const chosen = filteredCandidates[activeIndex] ?? filteredCandidates[0];
        if (chosen) {
          handleSelectMention(chosen);
        }
        return true;
      }
      return false;
    },
    [activeIndex, activeMention, filteredCandidates, handleSelectMention],
  );

  const handleRemoveChip = useCallback(
    (chipKey: string) => {
      chipsStore.removeChip(sessionId, chipKey);
    },
    [chipsStore, sessionId],
  );

  const handleClearAllChips = useCallback(() => {
    chipsStore.clearChips(sessionId);
    setNoticeMessage(null);
  }, [chipsStore, sessionId]);

  const handleContextDragEnter = useCallback((e: React.DragEvent<HTMLDivElement>) => {
    if (!hasContextDragTransfer(e.dataTransfer)) return;
    e.preventDefault();
    e.stopPropagation();
    contextDragDepthRef.current += 1;
    setIsContextDragOver(true);
  }, []);

  const handleContextDragOver = useCallback((e: React.DragEvent<HTMLDivElement>) => {
    if (!hasContextDragTransfer(e.dataTransfer)) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.dataTransfer) {
      e.dataTransfer.dropEffect = 'copy';
    }
    setIsContextDragOver(true);
  }, []);

  const handleContextDragLeave = useCallback((e: React.DragEvent<HTMLDivElement>) => {
    if (!hasContextDragTransfer(e.dataTransfer)) return;
    e.preventDefault();
    e.stopPropagation();
    contextDragDepthRef.current = Math.max(0, contextDragDepthRef.current - 1);
    if (contextDragDepthRef.current === 0) {
      setIsContextDragOver(false);
    }
  }, []);

  const handleContextDrop = useCallback(
    (e: React.DragEvent<HTMLDivElement>) => {
      if (!hasContextDragTransfer(e.dataTransfer)) return;
      e.preventDefault();
      e.stopPropagation();
      contextDragDepthRef.current = 0;
      setIsContextDragOver(false);
      if (!feed) return;

      const raw = e.dataTransfer?.getData(CANVAS_CONTEXT_DRAG_MIME);
      const ref = parseContextDragPayload(raw);
      if (!ref) return;

      const cf = getDictionary(locale).contextFeed;
      const bundles = feed.getBundlesSnapshot();
      const zones = feed.getZonesSnapshot();

      if (ref.kind === 'zone') {
        const resolved = resolveZoneFeedMembers({
          zoneId: ref.id,
          zones,
          bundles,
          canvasId: activeCanvasId,
          locale,
        });
        if (!resolved) return;
        if (resolved.readableChips.length === 0) {
          if (resolved.blockedNames.length > 0) {
            showNotice(
              cf.zoneAllBlockedWarning(resolved.zone.title, resolved.blockedNames.length),
              'info',
            );
          } else {
            showNotice(cf.zoneEmptyWarning(resolved.zone.title), 'info');
          }
          return;
        }
        const added = chipsStore.addChips(
          sessionId,
          resolved.readableChips,
          MAX_CONTEXT_CHIPS_PER_SESSION,
        );
        if (resolved.blockedNames.length > 0) {
          chipsStore.setSkippedNames(sessionId, [
            ...chipsStore.getSkippedNames(sessionId),
            ...resolved.blockedNames,
          ]);
          const names =
            resolved.blockedNames.length > 3
              ? `${resolved.blockedNames.slice(0, 3).join('、')} +${resolved.blockedNames.length - 3}`
              : resolved.blockedNames.join('、');
          feed.notify?.(cf.skippedBlockedNotice(resolved.blockedNames.length, names), 'info');
        } else if (added.hitLimit) {
          showNotice(cf.cardAttachedLimitToast(MAX_CONTEXT_CHIPS_PER_SESSION), 'info');
        } else {
          showNotice(
            cf.zoneAttachedToast(resolved.zone.title, added.addedCount, 0),
            'success',
          );
        }
        return;
      }

      const bundle = bundles.find((b) => b.package.manifest.id === ref.id);
      if (!bundle) return;
      const chip = bundleToContextChip(bundle, locale);
      if (!isWidgetAiReadable(bundle)) {
        showNotice(cf.cardBlockedWarning(chip.title), 'info');
        return;
      }
      const added = chipsStore.addChips(sessionId, [chip], MAX_CONTEXT_CHIPS_PER_SESSION);
      if (added.hitLimit) {
        showNotice(cf.cardAttachedLimitToast(MAX_CONTEXT_CHIPS_PER_SESSION), 'info');
      } else {
        setNoticeMessage(null);
      }
    },
    [activeCanvasId, chipsStore, feed, locale, sessionId, showNotice],
  );

  const preparePromptWithContext = useCallback(
    async (
      cleanText: string,
    ): Promise<{
      displayText: string;
      contextBlock: string | undefined;
      chipsSnapshot: readonly CanvasContextChip[];
    }> => {
      const currentChips = chipsStore.getChips(sessionId);
      if (currentChips.length === 0) {
        return { displayText: cleanText, contextBlock: undefined, chipsSnapshot: [] };
      }

      chipsStore.clearChips(sessionId);
      setNoticeMessage(null);
      setActiveMention(null);

      const prefix = formatContextChipsDisplayPrefix(currentChips);
      const displayText = cleanText ? `${prefix} ${cleanText}` : prefix;

      if (!feed) {
        return { displayText, contextBlock: undefined, chipsSnapshot: currentChips };
      }

      const packed = await packCanvasContextForPrompt({
        chips: currentChips,
        canvasId: activeCanvasId,
        canvasName: activeCanvasName,
        bundles: feed.getBundlesSnapshot(),
        zones: feed.getZonesSnapshot(),
        states: feed.getStatesSnapshot(),
        configs: feed.getConfigsSnapshot(),
        locale,
      });

      if (packed.skippedBlocked.length > 0) {
        const cf = getDictionary(locale).contextFeed;
        const names = packed.skippedBlocked.map((s) => s.title).join('、');
        feed.notify?.(cf.skippedBlockedNotice(packed.skippedBlocked.length, names), 'info');
      }

      return {
        displayText,
        contextBlock: packed.blockText,
        chipsSnapshot: currentChips,
      };
    },
    [activeCanvasId, activeCanvasName, chipsStore, feed, locale, sessionId],
  );

  return {
    chips,
    skippedBlockedNames,
    attachedKeys,
    activeMention,
    filteredCandidates,
    activeIndex,
    setActiveIndex,
    noticeMessage,
    clearNotice: () => setNoticeMessage(null),
    isContextDragOver,
    handleDraftChange,
    handleComposerClickOrSelect,
    handleMentionKeyDown,
    handleSelectMention,
    handleRemoveChip,
    handleClearAllChips,
    handleContextDragEnter,
    handleContextDragOver,
    handleContextDragLeave,
    handleContextDrop,
    preparePromptWithContext,
  };
}
