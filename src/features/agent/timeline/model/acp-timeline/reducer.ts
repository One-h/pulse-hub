import type { AcpSessionStatus } from '@contracts';
import {
  formatFriendlyAcpError,
  isToolRunningStatus,
  summarizeRawInput,
} from './metadata';
import { appendUserPrompt, applyQueuedPromptUpdate } from './queue';
import type {
  AcpRuntimeTimelineItem,
  AcpSessionRuntimeState,
  AcpStreamEventPayload,
} from './types';

export function inferPreviewTurnFinishedStatus(
  stopReason: string,
  assistantText: string,
): AcpSessionStatus {
  const reason = stopReason.trim().toLowerCase();
  if (reason === 'cancelled' || reason === 'canceled') return 'idle';
  if (
    reason === 'waiting' ||
    reason === 'pause_turn' ||
    reason === 'requires_action' ||
    reason === 'input_required'
  ) {
    return 'waiting';
  }
  const trimmed = assistantText.trim();
  if (!trimmed) return 'done';
  const lines = trimmed
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  const lastLine = lines[lines.length - 1] ?? trimmed;
  if (lastLine.endsWith('?') || lastLine.endsWith('？')) {
    return 'waiting';
  }
  const tail = trimmed.slice(-240).toLowerCase();
  const cues = [
    '请确认',
    '请选择',
    '请告诉我',
    '请回复',
    '是否继续',
    '是否需要',
    '需要我',
    'would you like',
    'do you want',
    'should i',
    'please confirm',
    'let me know',
  ];
  return cues.some((c) => tail.includes(c)) ? 'waiting' : 'done';
}

export function reduceAcpEvent(
  prev: AcpSessionRuntimeState,
  ev: AcpStreamEventPayload,
): AcpSessionRuntimeState {
  if (
    typeof ev.seq === 'number' &&
    typeof prev.hydratedSeq === 'number' &&
    ev.seq <= prev.hydratedSeq
  ) {
    return prev;
  }
  const ts = typeof ev.ts === 'number' && ev.ts > 0 ? ev.ts : Date.now();
  const seq = prev.nextSeq;

  switch (ev.kind) {
    case 'userPrompt': {
      const sourceLabel = (ev.sourceLabel ?? ev.source_label ?? '').trim() || undefined;
      return appendUserPrompt(prev, ev.text, ts, {
        promptId: ev.promptId,
        source: ev.source ?? null,
        sourceLabel,
        attachments: ev.attachments,
      });
    }

    case 'queueUpdated':
      return applyQueuedPromptUpdate(prev, ev.queuedPrompts);

    case 'thoughtChunk': {
      if (!ev.text) return prev;
      const last = prev.items[prev.items.length - 1];
      if (last && last.kind === 'thought') {
        return {
          ...prev,
          items: [
            ...prev.items.slice(0, -1),
            { ...last, text: last.text + ev.text, ts },
          ],
        };
      }
      return {
        ...prev,
        nextSeq: seq + 1,
        items: [
          ...prev.items,
          { id: `th-${seq}`, kind: 'thought', text: ev.text, ts },
        ],
      };
    }

    case 'textChunk': {
      if (!ev.text) return prev;
      const last = prev.items[prev.items.length - 1];
      if (last && last.kind === 'assistant') {
        return {
          ...prev,
          items: [
            ...prev.items.slice(0, -1),
            { ...last, text: last.text + ev.text, ts },
          ],
        };
      }
      return {
        ...prev,
        nextSeq: seq + 1,
        items: [
          ...prev.items,
          { id: `a-${seq}`, kind: 'assistant', text: ev.text, ts },
        ],
      };
    }

    case 'toolCall': {
      const items = [...prev.items];
      let matchIdx = -1;
      for (let i = items.length - 1; i >= 0; i--) {
        const cur = items[i];
        if (cur.kind === 'user') break;
        if (cur.kind !== 'tool') continue;
        if (ev.toolCallId && cur.toolCallId === ev.toolCallId) {
          matchIdx = i;
          break;
        }
        if (
          !ev.toolCallId &&
          cur.title === ev.title &&
          isToolRunningStatus(cur.status) &&
          i === items.length - 1
        ) {
          matchIdx = i;
          break;
        }
      }

      if (matchIdx >= 0) {
        const existing = items[matchIdx] as Extract<AcpRuntimeTimelineItem, { kind: 'tool' }>;
        items[matchIdx] = {
          ...existing,
          title: ev.title || existing.title,
          status: ev.status || existing.status,
          toolKind: ev.toolKind ?? existing.toolKind,
          detail: ev.detail ?? existing.detail,
          rawInput: ev.rawInput ?? existing.rawInput,
          rawOutput: ev.rawOutput ?? existing.rawOutput,
          locations:
            ev.locations && ev.locations.length > 0 ? ev.locations : existing.locations,
          ts,
        };
        return { ...prev, items };
      }

      return {
        ...prev,
        nextSeq: seq + 1,
        items: [
          ...items,
          {
            id: `tc-${seq}`,
            kind: 'tool',
            toolCallId: ev.toolCallId,
            title: ev.title,
            status: ev.status,
            toolKind: ev.toolKind,
            detail: ev.detail,
            rawInput: ev.rawInput,
            rawOutput: ev.rawOutput,
            locations: ev.locations,
            ts,
          },
        ],
      };
    }

    case 'modelUpdated':
    case 'titleUpdated':
      return prev;

    case 'permissionRequest': {
      const alreadyExists = prev.items.some(
        (item) => item.kind === 'permission' && item.requestId === ev.requestId,
      );
      if (alreadyExists) {
        return { ...prev, status: 'waiting', hasUnreadReply: false };
      }
      return {
        ...prev,
        status: 'waiting',
        hasUnreadReply: false,
        nextSeq: seq + 1,
        items: [
          ...prev.items,
          {
            id: `perm-${seq}`,
            kind: 'permission',
            requestId: ev.requestId,
            toolCallId: ev.toolCallId,
            title: ev.title,
            toolKind: ev.toolKind,
            rawInput: ev.rawInput,
            rawInputSummary: summarizeRawInput(ev.rawInput),
            options: ev.options,
            ts,
          },
        ],
      };
    }

    case 'permissionResolved': {
      const nextItems = prev.items.map((item) =>
        item.kind === 'permission' && item.requestId === ev.requestId
          ? { ...item, resolution: ev.decision }
          : item,
      );
      const stillPending = nextItems.some(
        (item) => item.kind === 'permission' && !item.resolution,
      );
      return {
        ...prev,
        items: nextItems,
        status: !stillPending && prev.status === 'waiting' ? 'running' : prev.status,
      };
    }

    case 'permissionApproved':
      return prev;

    case 'turnFinished': {
      const lastUserIdx = prev.items.reduce(
        (acc, item, idx) => (item.kind === 'user' ? idx : acc),
        -1,
      );
      const stopReason = ev.stopReason ?? ev.stop_reason ?? 'end_turn';
      const isCancelledTurn = ['cancelled', 'canceled'].includes(stopReason.trim().toLowerCase());
      let nextItems = prev.items;
      if (isCancelledTurn) {
        let updatedAny = false;
        const settled = prev.items.map((item, idx) => {
          if (idx > lastUserIdx && item.kind === 'tool' && isToolRunningStatus(item.status)) {
            updatedAny = true;
            return { ...item, status: 'cancelled' };
          }
          return item;
        });
        if (updatedAny) {
          nextItems = settled;
        }
      }
      const turnText = nextItems
        .slice(lastUserIdx + 1)
        .filter(
          (item): item is Extract<AcpRuntimeTimelineItem, { kind: 'assistant' }> =>
            item.kind === 'assistant',
        )
        .map((item) => item.text)
        .join('');
      const inferred = inferPreviewTurnFinishedStatus(stopReason, turnText);
      const nextStatus =
        prev.status === 'error'
          ? 'error'
          : prev.status === 'running'
            ? inferred
            : prev.status;
      const becameUnreadDone =
        (prev.status === 'running' || prev.status === 'waiting') &&
        nextStatus === 'done';
      return {
        ...prev,
        items: nextItems,
        status: nextStatus,
        hasUnreadReply: becameUnreadDone
          ? true
          : nextStatus === 'done'
            ? Boolean(prev.hasUnreadReply)
            : false,
      };
    }

    case 'statusChanged': {
      const becameUnreadDone =
        (prev.status === 'running' || prev.status === 'waiting') && ev.status === 'done';
      const nextUnread = becameUnreadDone
        ? true
        : ev.status === 'done'
          ? Boolean(prev.hasUnreadReply)
          : false;
      return {
        ...prev,
        status: ev.status,
        hasUnreadReply: nextUnread,
        lastError:
          ev.message !== undefined
            ? ev.message ?? null
            : ev.status === 'error'
              ? prev.lastError
              : null,
      };
    }

    case 'observerStatusChanged': {
      return {
        ...prev,
        observerStatus: ev.status,
        ...(ev.updateCount !== undefined && ev.updateCount !== null
          ? { observerUpdateCount: ev.updateCount }
          : {}),
        ...(ev.lastObservedSeq !== undefined && ev.lastObservedSeq !== null
          ? { observerLastObservedSeq: ev.lastObservedSeq }
          : {}),
        ...(ev.engine !== undefined ? { observerEngine: ev.engine } : {}),
        ...(ev.model !== undefined ? { observerModel: ev.model } : {}),
        ...(ev.status === 'error'
          ? { observerLastError: ev.message ?? prev.observerLastError ?? null }
          : ev.status === 'idle' || ev.status === 'observing' || ev.status === 'paused'
            ? { observerLastError: null }
            : {}),
      };
    }

    case 'error': {
      const friendly = formatFriendlyAcpError(ev.message);
      return {
        ...prev,
        status: 'error',
        hasUnreadReply: false,
        lastError: ev.message,
        nextSeq: seq + 1,
        items: [
          ...prev.items,
          {
            id: `err-${seq}`,
            kind: 'error',
            summary: friendly.summary,
            hint: friendly.hint,
            detail: friendly.technicalDetail,
            ts,
          },
        ],
      };
    }

    default:
      return prev;
  }
}

export function markAcpSessionRead(state: AcpSessionRuntimeState): AcpSessionRuntimeState {
  if (!state.hasUnreadReply) {
    return state;
  }
  return {
    ...state,
    hasUnreadReply: false,
  };
}

export function getPendingPermissions(
  state: AcpSessionRuntimeState | undefined,
): Array<Extract<AcpRuntimeTimelineItem, { kind: 'permission' }>> {
  if (!state) return [];
  return state.items.filter(
    (item): item is Extract<AcpRuntimeTimelineItem, { kind: 'permission' }> =>
      item.kind === 'permission' && !item.resolution,
  );
}
