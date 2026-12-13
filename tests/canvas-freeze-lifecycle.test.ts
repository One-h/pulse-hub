import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  shouldFreezeBeforeWorkerTeardown,
  transitionFreezeOnClick,
  transitionFreezeOnPoolEvict,
  transitionFreezeOnStateChange,
  transitionFreezeOnWindowVisibility,
} from '../src/features/widgets/sandbox/canvasWorkerLifecycle';
import {
  CanvasWorkerPool,
  MAX_ACTIVE_CANVAS_WORKERS,
} from '../src/features/widgets/sandbox/CanvasWorkerPool';
import { FrameBudgetController } from '../src/features/widgets/sandbox/FrameBudgetController';
import { CanvasCard } from '../src/features/widgets/renderers/CanvasCard';
import { THEMES } from '@shared/theme/tokens';
import { BUILTIN_WIDGET_CATALOG } from '../src/features/widgets/catalog/builtinCatalog';

describe('L1: CanvasCard Freeze/Unfreeze & Teardown Snapshot State Machine', () => {
  it('restores hidden-frozen cards on visibility restore while keeping LRU-frozen cards dormant', () => {
    expect(transitionFreezeOnWindowVisibility('none', true)).toBe('hidden');
    expect(transitionFreezeOnWindowVisibility('hidden', false)).toBe('none');

    // LRU-frozen card must not thrash or auto-thaw just because window is visible
    expect(transitionFreezeOnPoolEvict('none', false)).toBe('lru');
    expect(transitionFreezeOnWindowVisibility('lru', true)).toBe('lru');
    expect(transitionFreezeOnWindowVisibility('lru', false)).toBe('lru');
  });

  it('allows click or state update to thaw only when window is visible', () => {
    expect(transitionFreezeOnClick('lru', false)).toBe('none');
    expect(transitionFreezeOnClick('hidden', false)).toBe('none');
    expect(transitionFreezeOnClick('hidden', true)).toBe('hidden');

    expect(transitionFreezeOnStateChange('lru', false)).toBe('none');
    expect(transitionFreezeOnStateChange('hidden', true)).toBe('hidden');
  });

  it('requests a snapshot before worker teardown when freezing active cards on hide', () => {
    expect(shouldFreezeBeforeWorkerTeardown(true, 'none', true)).toBe(true);
    expect(shouldFreezeBeforeWorkerTeardown(false, 'lru', true)).toBe(true);
    expect(shouldFreezeBeforeWorkerTeardown(false, 'none', true)).toBe(false);
    expect(shouldFreezeBeforeWorkerTeardown(true, 'hidden', false)).toBe(false);
  });

  it('renders CanvasCard frozen attribute strictly according to windowHidden and coordinates pool + budget', () => {
    const radar = BUILTIN_WIDGET_CATALOG.find((w) => w.id === 'com.pulsehub.pulse-radar')!;
    const visibleMarkup = renderToStaticMarkup(
      React.createElement(CanvasCard, {
        widgetId: radar.id,
        code: radar.package.viewJs ?? '',
        width: 340,
        height: 200,
        state: {},
        tokens: THEMES.obsidian,
        windowHidden: false,
        lowPower: false,
      }),
    );
    expect(visibleMarkup).toContain('data-worker-frozen="false"');

    const hiddenDefaultMarkup = renderToStaticMarkup(
      React.createElement(CanvasCard, {
        widgetId: radar.id,
        code: radar.package.viewJs ?? '',
        width: 340,
        height: 200,
        state: {},
        tokens: THEMES.obsidian,
        windowHidden: true,
        lowPower: true,
      }),
    );
    expect(hiddenDefaultMarkup).toContain('data-worker-frozen="true"');
    expect(hiddenDefaultMarkup).not.toContain('FROZEN · 0 FPS');

    const hiddenDevMarkup = renderToStaticMarkup(
      React.createElement(CanvasCard, {
        widgetId: radar.id,
        code: radar.package.viewJs ?? '',
        width: 340,
        height: 200,
        state: {},
        tokens: THEMES.obsidian,
        windowHidden: true,
        lowPower: true,
        developerMode: true,
      }),
    );
    expect(hiddenDevMarkup).toContain('data-worker-frozen="true"');
    expect(hiddenDevMarkup).toContain('FROZEN · 0 FPS');

    const pool = new CanvasWorkerPool(MAX_ACTIVE_CANVAS_WORKERS);
    const budget = new FrameBudgetController();
    const freezeSpy = vi.fn();
    pool.register('com.pulsehub.focus-clock', { requestFreeze: freezeSpy, terminate: vi.fn() }, vi.fn());
    budget.wake();
    expect(budget.getEffectiveFps()).toBe(60);

    pool.freezeAll();
    budget.setWindowHidden(true);
    expect(freezeSpy).toHaveBeenCalledTimes(1);
    expect(budget.getEffectiveFps()).toBe(0);

    budget.setWindowHidden(false);
    budget.wake();
    expect(budget.getEffectiveFps()).toBe(60);
  });
});
