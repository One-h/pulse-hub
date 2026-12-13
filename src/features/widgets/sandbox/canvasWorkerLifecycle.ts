export type CanvasFreezeReason = 'none' | 'hidden' | 'lru';

export function transitionFreezeOnWindowVisibility(
  prevReason: CanvasFreezeReason,
  windowHidden: boolean,
): CanvasFreezeReason {
  if (windowHidden) {
    return prevReason === 'lru' ? 'lru' : 'hidden';
  }
  return prevReason === 'hidden' ? 'none' : prevReason;
}

export function transitionFreezeOnPoolEvict(
  prevReason: CanvasFreezeReason,
  windowHidden: boolean,
): CanvasFreezeReason {
  if (windowHidden) {
    return prevReason === 'lru' ? 'lru' : 'hidden';
  }
  return 'lru';
}

export function transitionFreezeOnStateChange(
  prevReason: CanvasFreezeReason,
  windowHidden: boolean,
): CanvasFreezeReason {
  return windowHidden ? prevReason : 'none';
}

export function transitionFreezeOnClick(
  prevReason: CanvasFreezeReason,
  windowHidden: boolean,
): CanvasFreezeReason {
  return windowHidden ? prevReason : 'none';
}

export function shouldFreezeBeforeWorkerTeardown(
  windowHidden: boolean,
  freezeReason: CanvasFreezeReason,
  isPoolActive: boolean,
): boolean {
  return isPoolActive && (windowHidden || freezeReason !== 'none');
}
