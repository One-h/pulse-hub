import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { canElementConsumeWheel } from '../src/features/canvas/engine/canvasInteraction';
import {
  CANVAS_ZOOM_PASS_THROUGH_SCALE,
  createWheelGestureLockState,
  isNewWheelGestureRound,
  resolveWheelGestureLock,
  WHEEL_GESTURE_IDLE_MS,
  WHEEL_GESTURE_MOVE_THRESHOLD_PX,
} from '../src/features/canvas/engine/wheelGestureLock';

describe('L1: Wheel Gesture Ownership Lock & Two-Stage Boundary Release (Issue #309)', () => {
  it('starts a new gesture round only after > 220ms idle or > 12px pointer displacement', () => {
    const baseState = {
      owner: 'canvas' as const,
      ownerCardId: null,
      lastTs: 10_000,
      lastClientX: 400,
      lastClientY: 300,
    };

    expect(
      isNewWheelGestureRound(createWheelGestureLockState(), 10_000, 400, 300),
    ).toBe(true);

    // Same inertia stream within <= 220ms and <= 12px jitter
    expect(
      isNewWheelGestureRound(baseState, 10_000 + 16, 400, 300),
    ).toBe(false);
    expect(
      isNewWheelGestureRound(baseState, 10_000 + WHEEL_GESTURE_IDLE_MS, 406, 308), // hypot(6, 8) = 10 <= 12
    ).toBe(false);

    // Idle timeout > 220ms starts a new round
    expect(
      isNewWheelGestureRound(baseState, 10_000 + WHEEL_GESTURE_IDLE_MS + 1, 400, 300),
    ).toBe(true);

    // Active pointer displacement > 12px starts a new round even within 220ms
    expect(
      isNewWheelGestureRound(
        baseState,
        10_050,
        400 + WHEEL_GESTURE_MOVE_THRESHOLD_PX + 1,
        300,
      ),
    ).toBe(true);
    expect(
      isNewWheelGestureRound(baseState, 10_050, 409, 309), // hypot(9, 9) ≈ 12.73 > 12
    ).toBe(true);

    // Non-finite client coordinates fall back to timestamp check without false reset
    expect(
      isNewWheelGestureRound(baseState, 10_050, Number.NaN, Number.NaN),
    ).toBe(false);
  });

  it('locks canvas ownership across < 220ms inertia streams even when gliding over scrollable or graph cards', () => {
    let lock = createWheelGestureLockState();

    // Start on empty canvas -> locked to 'canvas'
    const start = resolveWheelGestureLock(lock, {
      nowMs: 1_000,
      clientX: 250,
      clientY: 220,
      isZoomGesture: false,
      spaceHeld: false,
      canvasScale: 1,
      targetCardId: null,
    });
    expect(start.isNewRound).toBe(true);
    expect(start.owner).toBe('canvas');
    expect(start.ownerCardId).toBeNull();
    lock = start.nextState;

    // Inertia frames (< 220ms, stationary pointer) glide over an ACP card and an active graph card
    const overAcp = resolveWheelGestureLock(lock, {
      nowMs: 1_120,
      clientX: 252,
      clientY: 221,
      isZoomGesture: false,
      spaceHeld: false,
      canvasScale: 1,
      targetCardId: 'acp-session-1',
    });
    expect(overAcp.isNewRound).toBe(false);
    expect(overAcp.owner).toBe('canvas');
    expect(overAcp.ownerCardId).toBeNull();
    lock = overAcp.nextState;

    const overGraph = resolveWheelGestureLock(lock, {
      nowMs: 1_280,
      clientX: 252,
      clientY: 221,
      isZoomGesture: false,
      spaceHeld: false,
      canvasScale: 1,
      targetCardId: 'graph-widget-1',
      isActiveGraphZoomTarget: true,
    });
    expect(overGraph.isNewRound).toBe(false);
    expect(overGraph.owner).toBe('canvas');
    lock = overGraph.nextState;

    // Pause > 220ms over the scrollable card -> new round yields to 'card'
    const afterPause = resolveWheelGestureLock(lock, {
      nowMs: 1_280 + WHEEL_GESTURE_IDLE_MS + 30,
      clientX: 252,
      clientY: 221,
      isZoomGesture: false,
      spaceHeld: false,
      canvasScale: 1,
      targetCardId: 'acp-session-1',
    });
    expect(afterPause.isNewRound).toBe(true);
    expect(afterPause.owner).toBe('card');
    expect(afterPause.ownerCardId).toBe('acp-session-1');
  });

  it('implements two-stage boundary release: absorbs same-round tail on card, releases after > 220ms pause', () => {
    let lock = createWheelGestureLockState();

    // Round 1 begins inside a scrollable card that has room
    const startCard = resolveWheelGestureLock(lock, {
      nowMs: 2_000,
      clientX: 500,
      clientY: 400,
      isZoomGesture: false,
      spaceHeld: false,
      canvasScale: 1,
      targetCardId: 'md-card-1',
    });
    expect(startCard.owner).toBe('card');
    expect(startCard.ownerCardId).toBe('md-card-1');
    lock = startCard.nextState;

    // Hits bottom during inertia (< 220ms): targetCardId becomes null, yet same round stays 'card'
    const hitBottomInertia = resolveWheelGestureLock(lock, {
      nowMs: 2_080,
      clientX: 500,
      clientY: 400,
      isZoomGesture: false,
      spaceHeld: false,
      canvasScale: 1,
      targetCardId: null,
    });
    expect(hitBottomInertia.isNewRound).toBe(false);
    expect(hitBottomInertia.owner).toBe('card');
    expect(hitBottomInertia.ownerCardId).toBe('md-card-1');
    lock = hitBottomInertia.nextState;

    // After > 220ms pause at bottom (or horizontal swipe on vertical-only card), targetCardId is null -> releases to 'canvas'
    const nextRoundAtBoundary = resolveWheelGestureLock(lock, {
      nowMs: 2_080 + WHEEL_GESTURE_IDLE_MS + 20,
      clientX: 500,
      clientY: 400,
      isZoomGesture: false,
      spaceHeld: false,
      canvasScale: 1,
      targetCardId: null,
    });
    expect(nextRoundAtBoundary.isNewRound).toBe(true);
    expect(nextRoundAtBoundary.owner).toBe('canvas');
    expect(nextRoundAtBoundary.ownerCardId).toBeNull();
  });

  it('checks dominant axis scroll room when requireRoomInDirection=true', () => {
    const verticalOnlyCard = {
      overflowY: 'auto',
      overflowX: 'hidden',
      scrollHeight: 600,
      clientHeight: 240,
      scrollTop: 120,
      scrollWidth: 320,
      clientWidth: 320,
      scrollLeft: 0,
    };

    // Vertical scroll with room succeeds even with slight horizontal jitter
    expect(canElementConsumeWheel(verticalOnlyCard, 3, 45, true)).toBe(true);
    expect(canElementConsumeWheel(verticalOnlyCard, -2, -45, true)).toBe(true);

    // Horizontal-dominant swipe (with tiny trackpad vertical jitter) releases immediately
    expect(canElementConsumeWheel(verticalOnlyCard, 40, 2, true)).toBe(false);
    expect(canElementConsumeWheel(verticalOnlyCard, -35, -3, true)).toBe(false);

    // At bottom / top boundaries
    expect(
      canElementConsumeWheel({ ...verticalOnlyCard, scrollTop: 360 }, 0, 20, true),
    ).toBe(false);
    expect(
      canElementConsumeWheel({ ...verticalOnlyCard, scrollTop: 360 }, 0, -20, true),
    ).toBe(true);
    expect(
      canElementConsumeWheel({ ...verticalOnlyCard, scrollTop: 0 }, 0, -20, true),
    ).toBe(false);

    // Horizontal-only scrollable element
    const horizontalOnlyCard = {
      overflowY: 'hidden',
      overflowX: 'auto',
      scrollHeight: 240,
      clientHeight: 240,
      scrollTop: 0,
      scrollWidth: 640,
      clientWidth: 320,
      scrollLeft: 100,
    };
    expect(canElementConsumeWheel(horizontalOnlyCard, 30, 2, true)).toBe(true);
    expect(canElementConsumeWheel(horizontalOnlyCard, 2, 30, true)).toBe(false);
  });

  it('passes all wheel gestures through to canvas when canvasScale < 0.75', () => {
    const cardState = resolveWheelGestureLock(createWheelGestureLockState(), {
      nowMs: 3_000,
      clientX: 300,
      clientY: 300,
      isZoomGesture: false,
      spaceHeld: false,
      canvasScale: CANVAS_ZOOM_PASS_THROUGH_SCALE,
      targetCardId: 'acp-1',
    }).nextState;
    expect(cardState.owner).toBe('card');

    // Zoomed out below 0.75x immediately passes through to canvas even within 220ms
    const zoomedOutPlain = resolveWheelGestureLock(cardState, {
      nowMs: 3_050,
      clientX: 300,
      clientY: 300,
      isZoomGesture: false,
      spaceHeld: false,
      canvasScale: 0.74,
      targetCardId: 'acp-1',
    });
    expect(zoomedOutPlain.owner).toBe('canvas');

    const zoomedOutGraphZoom = resolveWheelGestureLock(createWheelGestureLockState(), {
      nowMs: 3_500,
      clientX: 300,
      clientY: 300,
      isZoomGesture: true,
      spaceHeld: false,
      canvasScale: 0.6,
      targetCardId: 'graph-1',
      isActiveGraphZoomTarget: true,
    });
    expect(zoomedOutGraphZoom.owner).toBe('canvas');
  });

  it('preserves Space force-pan and Cmd/Ctrl zoom priorities over card locks', () => {
    const cardLocked = resolveWheelGestureLock(createWheelGestureLockState(), {
      nowMs: 4_000,
      clientX: 300,
      clientY: 300,
      isZoomGesture: false,
      spaceHeld: false,
      canvasScale: 1,
      targetCardId: 'acp-1',
    }).nextState;

    // Space + wheel always forces canvas
    const spaceOverride = resolveWheelGestureLock(cardLocked, {
      nowMs: 4_040,
      clientX: 300,
      clientY: 300,
      isZoomGesture: false,
      spaceHeld: true,
      canvasScale: 1,
      targetCardId: 'acp-1',
    });
    expect(spaceOverride.owner).toBe('canvas');

    // Cmd/Ctrl + wheel over normal card zooms main canvas instead of being swallowed by card
    const normalCardZoom = resolveWheelGestureLock(cardLocked, {
      nowMs: 4_040,
      clientX: 300,
      clientY: 300,
      isZoomGesture: true,
      spaceHeld: false,
      canvasScale: 1,
      targetCardId: 'acp-1',
      isActiveGraphZoomTarget: false,
    });
    expect(normalCardZoom.owner).toBe('canvas');

    // Cmd/Ctrl + wheel over an active Living Graph card zooms the graph if not locked to canvas
    const activeGraphZoom = resolveWheelGestureLock(createWheelGestureLockState(), {
      nowMs: 5_000,
      clientX: 300,
      clientY: 300,
      isZoomGesture: true,
      spaceHeld: false,
      canvasScale: 1,
      targetCardId: 'graph-1',
      isActiveGraphZoomTarget: true,
    });
    expect(activeGraphZoom.owner).toBe('card');
    expect(activeGraphZoom.ownerCardId).toBe('graph-1');

    // But if current round is locked to 'canvas', active graph does NOT hijack Cmd/Ctrl zoom mid-stream
    const canvasLocked = resolveWheelGestureLock(createWheelGestureLockState(), {
      nowMs: 6_000,
      clientX: 100,
      clientY: 100,
      isZoomGesture: false,
      spaceHeld: false,
      canvasScale: 1,
      targetCardId: null,
    }).nextState;
    const canvasLockedGraphZoom = resolveWheelGestureLock(canvasLocked, {
      nowMs: 6_060,
      clientX: 100,
      clientY: 100,
      isZoomGesture: true,
      spaceHeld: false,
      canvasScale: 1,
      targetCardId: 'graph-1',
      isActiveGraphZoomTarget: true,
    });
    expect(canvasLockedGraphZoom.owner).toBe('canvas');
  });

  it('maintains strict 0-FPS idle compliance with zero timers or rAF loops in lock & panZoom modules', () => {
    const lockSrc = fs.readFileSync(
      path.join(process.cwd(), 'src/features/canvas/engine/wheelGestureLock.ts'),
      'utf8',
    );
    const panZoomSrc = fs.readFileSync(
      path.join(process.cwd(), 'src/features/canvas/gestures/panZoom.ts'),
      'utf8',
    );

    expect(lockSrc).not.toContain('requestAnimationFrame');
    expect(lockSrc).not.toContain('setInterval');
    expect(lockSrc).not.toContain('setTimeout');
    expect(panZoomSrc).not.toContain('requestAnimationFrame');
    expect(panZoomSrc).not.toContain('setInterval');
  });
});
