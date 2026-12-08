import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  collectFamilyRenderedBoxes,
  countActiveChildSessions,
  isActiveVisibleAcpSession,
  resolveParentCardInfo,
  type ParentCardResolution,
} from '../../canvas-runtime/acpLineage';
import { computeAcpCardRenderedBox } from '../../canvas-runtime/cardGeometry';
import type { AcpSessionCardRecord, CanvasInfo, RenderedBox } from '../../generated/protocol';
import type { ResolvedLocale } from '../../i18n';
import type { FocusSelectRequest } from '../useCanvasGestures';

export interface UseAcpFocusNavigationParams {
  sessions: readonly AcpSessionCardRecord[];
  focusSessionId: string | null;
  setFocusSessionId: React.Dispatch<React.SetStateAction<string | null>>;
  removeSessionsForCanvas: (canvasId: string) => void;
  canvases: readonly CanvasInfo[];
  activeCanvasId: string;
  resolvedLocale: ResolvedLocale;
  onSwitchCanvas: (canvasId: string) => Promise<void>;
  onCenterOnBox: (box: RenderedBox, container?: undefined, canvasId?: string) => void;
  onFitBoxesToView: (boxes: readonly RenderedBox[], container?: undefined, canvasId?: string) => void;
}

export function useAcpFocusNavigation({
  sessions,
  focusSessionId,
  setFocusSessionId,
  removeSessionsForCanvas,
  canvases,
  activeCanvasId,
  resolvedLocale,
  onSwitchCanvas,
  onCenterOnBox,
  onFitBoxesToView,
}: UseAcpFocusNavigationParams) {
  const focusSelectSeqRef = useRef(0);
  const [focusSelectRequest, setFocusSelectRequest] = useState<FocusSelectRequest | null>(null);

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
    async (target: AcpSessionCardRecord, options?: { openFocus?: boolean }) => {
      if (focusSessionId && !options?.openFocus) {
        setFocusSessionId(null);
      }
      const targetCanvasId = target.canvasId || 'default';
      if (targetCanvasId !== activeCanvasId) {
        await onSwitchCanvas(targetCanvasId);
      }
      onCenterOnBox(computeAcpCardRenderedBox(target), undefined, targetCanvasId);
      focusSelectSeqRef.current += 1;
      setFocusSelectRequest({ cardId: target.sessionId, seq: focusSelectSeqRef.current });
      if (options?.openFocus) {
        setFocusSessionId(target.sessionId);
      }
    },
    [activeCanvasId, focusSessionId, onCenterOnBox, onSwitchCanvas, setFocusSessionId],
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
      if (session.visible && session.archivedAt == null && !validIds.has(session.canvasId)) {
        removeSessionsForCanvas(session.canvasId);
      }
    }
  }, [canvases, sessions, removeSessionsForCanvas]);

  return {
    focusSelectRequest,
    focusAcpSession,
    focusAcpParentInfo,
    focusAcpChildCount,
    handleLocateAcpSession,
    handleFocusParentAcpSession,
    handleFocusAcpFamily,
  };
}
