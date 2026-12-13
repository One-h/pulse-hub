export const WHEEL_GESTURE_IDLE_MS = 220;
export const WHEEL_GESTURE_MOVE_THRESHOLD_PX = 12;
export const CANVAS_ZOOM_PASS_THROUGH_SCALE = 0.75;

export type WheelGestureOwner = 'canvas' | 'card';

export interface WheelGestureLockState {
  owner: WheelGestureOwner | null;
  ownerCardId: string | null;
  lastTs: number;
  lastClientX: number;
  lastClientY: number;
}

export interface WheelGestureDecisionInput {
  nowMs: number;
  clientX: number;
  clientY: number;
  isZoomGesture: boolean;
  spaceHeld: boolean;
  canvasScale: number;
  targetCardId: string | null;
  isActiveGraphZoomTarget?: boolean;
  idleWindowMs?: number;
  moveThresholdPx?: number;
  zoomPassThroughScale?: number;
}

export interface WheelGestureDecision {
  isNewRound: boolean;
  owner: WheelGestureOwner;
  ownerCardId: string | null;
  nextState: WheelGestureLockState;
}

export function createWheelGestureLockState(): WheelGestureLockState {
  return {
    owner: null,
    ownerCardId: null,
    lastTs: Number.NaN,
    lastClientX: Number.NaN,
    lastClientY: Number.NaN,
  };
}

/**
 * Determine whether an incoming `wheel` event starts a new ownership round
 * because the previous stream went idle (> 220ms) or the pointer actively
 * moved beyond the jitter threshold (> 12px).
 */
export function isNewWheelGestureRound(
  state: WheelGestureLockState,
  nowMs: number,
  clientX: number,
  clientY: number,
  idleWindowMs = WHEEL_GESTURE_IDLE_MS,
  moveThresholdPx = WHEEL_GESTURE_MOVE_THRESHOLD_PX,
): boolean {
  if (state.owner === null) {
    return true;
  }
  if (!Number.isFinite(state.lastTs) || !Number.isFinite(nowMs)) {
    return true;
  }
  const elapsed = nowMs - state.lastTs;
  if (elapsed < 0 || elapsed > idleWindowMs) {
    return true;
  }
  if (
    Number.isFinite(clientX) &&
    Number.isFinite(clientY) &&
    Number.isFinite(state.lastClientX) &&
    Number.isFinite(state.lastClientY)
  ) {
    const moved = Math.hypot(clientX - state.lastClientX, clientY - state.lastClientY);
    if (moved > moveThresholdPx) {
      return true;
    }
  }
  return false;
}

/**
 * Resolve ownership (`'canvas'` vs `'card'`) for a `wheel` event while preserving
 * same-round lock across trackpad inertia streams, zoom-out pass-through
 * (`scale < 0.75`), Space-pan override, and Cmd/Ctrl zoom priority.
 */
export function resolveWheelGestureLock(
  state: WheelGestureLockState,
  input: WheelGestureDecisionInput,
): WheelGestureDecision {
  const idleWindowMs = input.idleWindowMs ?? WHEEL_GESTURE_IDLE_MS;
  const moveThresholdPx = input.moveThresholdPx ?? WHEEL_GESTURE_MOVE_THRESHOLD_PX;
  const passThroughScale = input.zoomPassThroughScale ?? CANVAS_ZOOM_PASS_THROUGH_SCALE;
  const isNewRound = isNewWheelGestureRound(
    state,
    input.nowMs,
    input.clientX,
    input.clientY,
    idleWindowMs,
    moveThresholdPx,
  );

  const nextClientX = Number.isFinite(input.clientX) ? input.clientX : state.lastClientX;
  const nextClientY = Number.isFinite(input.clientY) ? input.clientY : state.lastClientY;
  const nextTs = Number.isFinite(input.nowMs) ? input.nowMs : state.lastTs;

  const commit = (
    owner: WheelGestureOwner,
    ownerCardId: string | null,
  ): WheelGestureDecision => ({
    isNewRound,
    owner,
    ownerCardId,
    nextState: {
      owner,
      ownerCardId,
      lastTs: nextTs,
      lastClientX: nextClientX,
      lastClientY: nextClientY,
    },
  });

  if (input.spaceHeld) {
    return commit('canvas', null);
  }

  if (input.canvasScale < passThroughScale) {
    return commit('canvas', null);
  }

  if (input.isZoomGesture) {
    if (input.isActiveGraphZoomTarget && input.targetCardId !== null) {
      if (!isNewRound && state.owner === 'canvas') {
        return commit('canvas', null);
      }
      return commit('card', input.targetCardId);
    }
    return commit('canvas', null);
  }

  if (!isNewRound && state.owner !== null) {
    return commit(state.owner, state.owner === 'card' ? state.ownerCardId : null);
  }

  if (input.targetCardId !== null) {
    return commit('card', input.targetCardId);
  }

  return commit('canvas', null);
}
