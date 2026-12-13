import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  collectFamilyRenderedBoxes,
  countActiveChildSessions,
  isActiveVisibleAcpSession,
  resolveParentCardInfo,
  type ParentCardResolution,
} from '../../lineage/model/acpLineage';
import { computeAcpCardRenderedBox } from '../../../../canvas-runtime/cardGeometry'; // TODO(#378)
import type { ViewportState } from '../../../../canvas-runtime/Viewport'; // TODO(#378)
import { isBoxFullyInViewport } from '../../../../canvas-runtime/viewportVisibilityGuard'; // TODO(#378)
import type { AcpSessionCardRecord, CanvasInfo, RenderedBox } from '@contracts';
import type { ResolvedLocale } from '@shared/i18n';
import { measureViewportSafeMetrics } from '../../../../hooks/canvas/useCanvasViewport'; // TODO(#378)
import type { FocusSelectRequest } from '../../../../hooks/useCanvasGestures'; // TODO(#378)

export interface AcpComposerFocusRequest {
  sessionId: string;
  seq: number;
}

export interface LocateAcpSessionOptions {
  openFocus?: boolean;
  onlyPanIfOutsideViewport?: boolean;
  highlight?: boolean;
  focusComposer?: boolean;
}

export interface UseAcpFocusNavigationParams {
  sessions: readonly AcpSessionCardRecord[];
  focusSessionId: string | null;
  setFocusSessionId: React.Dispatch<React.SetStateAction<string | null>>;
  removeSessionsForCanvas: (canvasId: string) => void;
  canvases: readonly CanvasInfo[];
  activeCanvasId: string;
  resolvedLocale: ResolvedLocale;
  viewportRef: React.MutableRefObject<ViewportState>;
  onSwitchCanvas: (canvasId: string) => Promise<void>;
  onCenterOnBox: (box: RenderedBox, container?: undefined, canvasId?: string) => void;
  onRevealBox?: (box: RenderedBox, container?: undefined, canvasId?: string) => void;
  onFitBoxesToView: (boxes: readonly RenderedBox[], container?: undefined, canvasId?: string) => void;
  onHighlightCard?: (cardId: string) => void;
}

export function useAcpFocusNavigation({
  sessions,
  focusSessionId,
  setFocusSessionId,
  removeSessionsForCanvas,
  canvases,
  activeCanvasId,
  resolvedLocale,
  viewportRef,
  onSwitchCanvas,
  onCenterOnBox,
  onRevealBox,
  onFitBoxesToView,
  onHighlightCard,
}: UseAcpFocusNavigationParams) {
  const focusSelectSeqRef = useRef(0);
  const composerFocusSeqRef = useRef(0);
  const composerFocusTimerRef = useRef<number | null>(null);
  const [focusSelectRequest, setFocusSelectRequest] = useState<FocusSelectRequest | null>(null);
  const [composerFocusRequest, setComposerFocusRequest] =
    useState<AcpComposerFocusRequest | null>(null);

  useEffect(() => {
    return () => {
      if (composerFocusTimerRef.current !== null && typeof window !== 'undefined') {
        window.clearTimeout(composerFocusTimerRef.current);
        composerFocusTimerRef.current = null;
      }
    };
  }, []);

  const triggerComposerFocus = useCallback((sessionId: string) => {
    composerFocusSeqRef.current += 1;
    const seq = composerFocusSeqRef.current;
    setComposerFocusRequest({ sessionId, seq });
    if (typeof window === 'undefined') return;
    if (composerFocusTimerRef.current !== null) {
      window.clearTimeout(composerFocusTimerRef.current);
    }
    composerFocusTimerRef.current = window.setTimeout(() => {
      composerFocusTimerRef.current = null;
      setComposerFocusRequest((cur) => (cur?.seq === seq ? null : cur));
    }, 650);
  }, []);

  const focusAcpSession = useMemo(
    () =>
      focusSessionId
        ? sessions.find((s) => s.sessionId === focusSessionId && isActiveVisibleAcpSession(s)) ??
          null
        : null,
    [focusSessionId, sessions],
  );

  const focusAcpParentInfo = useMemo(
    () =>
      focusAcpSession
        ? resolveParentCardInfo(
            focusAcpSession,
            sessions,
            canvases,
            activeCanvasId,
            resolvedLocale,
          )
        : null,
    [activeCanvasId, canvases, focusAcpSession, resolvedLocale, sessions],
  );

  const focusAcpChildCount = useMemo(() => {
    if (!focusAcpSession) return 0;
    return countActiveChildSessions(sessions).get(focusAcpSession.sessionId) ?? 0;
  }, [focusAcpSession, sessions]);

  const handleLocateAcpSession = useCallback(
    async (target: AcpSessionCardRecord, options?: LocateAcpSessionOptions) => {
      if (focusSessionId && !options?.openFocus) {
        setFocusSessionId(null);
      }
      const targetCanvasId = target.canvasId || 'default';
      if (targetCanvasId !== activeCanvasId) {
        await onSwitchCanvas(targetCanvasId);
      }
      const box = computeAcpCardRenderedBox(target);
      if (!target.pinned) {
        if (options?.onlyPanIfOutsideViewport) {
          const { width, height, topInset, bottomInset } = measureViewportSafeMetrics();
          const fullyVisible = isBoxFullyInViewport(
            box,
            viewportRef.current,
            { width, height },
            { topInset, bottomInset },
          );
          if (!fullyVisible) {
            if (onRevealBox) {
              onRevealBox(box, undefined, targetCanvasId);
            } else {
              onCenterOnBox(box, undefined, targetCanvasId);
            }
          }
        } else {
          onCenterOnBox(box, undefined, targetCanvasId);
        }
      }
      if (options?.highlight !== false) {
        onHighlightCard?.(target.sessionId);
      }
      focusSelectSeqRef.current += 1;
      setFocusSelectRequest({ cardId: target.sessionId, seq: focusSelectSeqRef.current });
      if (options?.openFocus) {
        setFocusSessionId(target.sessionId);
      } else if (options?.focusComposer) {
        triggerComposerFocus(target.sessionId);
      }
    },
    [
      activeCanvasId,
      focusSessionId,
      onCenterOnBox,
      onHighlightCard,
      onRevealBox,
      onSwitchCanvas,
      setFocusSessionId,
      triggerComposerFocus,
      viewportRef,
    ],
  );

  const handleFocusParentAcpSession = useCallback(
    async (info: ParentCardResolution) => {
      if (!info.clickable || !info.parentSession) return;
      await handleLocateAcpSession(info.parentSession, { openFocus: false });
    },
    [handleLocateAcpSession],
  );

  const handleFocusAcpFamily = useCallback(
    (parentSessionId: string) => {
      const familyBoxes = collectFamilyRenderedBoxes(
        parentSessionId,
        sessions,
        activeCanvasId,
        computeAcpCardRenderedBox,
      );
      if (familyBoxes.length > 0) {
        onFitBoxesToView(familyBoxes, undefined, activeCanvasId);
        focusSelectSeqRef.current += 1;
        setFocusSelectRequest({ cardId: parentSessionId, seq: focusSelectSeqRef.current });
      }
    },
    [activeCanvasId, onFitBoxesToView, sessions],
  );

  useEffect(() => {
    if (canvases.length === 0) return;
    const validIds = new Set(canvases.map((c) => c.id));
    for (const session of sessions) {
      const sidCanvas = session.canvasId ?? 'default';
      if (session.visible && session.archivedAt == null && !validIds.has(sidCanvas)) {
        removeSessionsForCanvas(sidCanvas);
      }
    }
  }, [canvases, sessions, removeSessionsForCanvas]);

  return {
    focusSelectRequest,
    composerFocusRequest,
    focusAcpSession,
    focusAcpParentInfo,
    focusAcpChildCount,
    handleLocateAcpSession,
    handleFocusParentAcpSession,
    handleFocusAcpFamily,
  };
}
