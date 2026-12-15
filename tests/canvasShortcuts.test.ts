import { describe, expect, it } from 'vitest';
import {
  isEditableTarget,
  parseCanvasShortcut,
  resolveCanvasFromShortcut,
} from '../src/features/canvas/engine/canvasShortcuts';
import type { CanvasInfo, WidgetBundle } from '@contracts';
import { BUILTIN_WIDGET_CATALOG } from '../src/features/widgets/catalog/builtinCatalog';
import { placeCardInPreviewSnapshot } from '@platform/preview/previewPlacement';

const SAMPLE_CANVASES: CanvasInfo[] = Array.from({ length: 10 }, (_, idx) => ({
  id: idx === 0 ? 'default' : `canvas-${idx + 1}`,
  name: idx === 0 ? '默认画布' : `工作区 ${idx + 1}`,
  sortOrder: idx,
}));

describe('L1: Canvas Switching Shortcuts & Input Guard', () => {
  it('parses Cmd/Ctrl+1..9 and Cmd/Ctrl+[ or ] while ignoring non-matching or modified combos', () => {
    expect(
      parseCanvasShortcut({
        key: '1',
        code: 'Digit1',
        metaKey: true,
        ctrlKey: false,
        altKey: false,
        shiftKey: false,
      }),
    ).toEqual({ type: 'index', index: 0 });

    expect(
      parseCanvasShortcut({
        key: '9',
        code: 'Digit9',
        metaKey: false,
        ctrlKey: true,
        altKey: false,
        shiftKey: false,
      }),
    ).toEqual({ type: 'index', index: 8 });

    expect(
      parseCanvasShortcut({
        key: 'Dead',
        code: 'Digit4',
        metaKey: true,
        ctrlKey: false,
        altKey: false,
        shiftKey: false,
      }),
    ).toEqual({ type: 'index', index: 3 });

    expect(
      parseCanvasShortcut({
        key: '[',
        code: 'BracketLeft',
        metaKey: true,
        ctrlKey: false,
        altKey: false,
        shiftKey: false,
      }),
    ).toEqual({ type: 'step', delta: -1 });

    expect(
      parseCanvasShortcut({
        key: ']',
        code: 'BracketRight',
        metaKey: false,
        ctrlKey: true,
        altKey: false,
        shiftKey: false,
      }),
    ).toEqual({ type: 'step', delta: 1 });

    // Unsupported / guarded keystrokes
    expect(
      parseCanvasShortcut({
        key: '0',
        code: 'Digit0',
        metaKey: true,
        ctrlKey: false,
        altKey: false,
        shiftKey: false,
      }),
    ).toBeNull();

    expect(
      parseCanvasShortcut({
        key: '1',
        code: 'Digit1',
        metaKey: false,
        ctrlKey: false,
        altKey: false,
        shiftKey: false,
      }),
    ).toBeNull();

    expect(
      parseCanvasShortcut({
        key: '[',
        code: 'BracketLeft',
        metaKey: true,
        ctrlKey: false,
        altKey: false,
        shiftKey: true,
      }),
    ).toBeNull();

    expect(
      parseCanvasShortcut({
        key: '2',
        code: 'Digit2',
        metaKey: true,
        ctrlKey: false,
        altKey: true,
        shiftKey: false,
      }),
    ).toBeNull();

    expect(
      parseCanvasShortcut({
        key: '1',
        code: 'Digit1',
        metaKey: true,
        ctrlKey: false,
        altKey: false,
        shiftKey: false,
        isComposing: true,
      }),
    ).toBeNull();
  });

  it('blocks shortcuts when focus is inside input, textarea, select, or contenteditable', () => {
    expect(isEditableTarget({ tagName: 'INPUT' })).toBe(true);
    expect(isEditableTarget({ tagName: 'textarea' })).toBe(true);
    expect(isEditableTarget({ tagName: 'SELECT' })).toBe(true);
    expect(isEditableTarget({ tagName: 'DIV', isContentEditable: true })).toBe(true);
    expect(
      isEditableTarget({
        tagName: 'DIV',
        getAttribute: (name: string) => (name === 'contenteditable' ? '' : null),
      }),
    ).toBe(true);
    expect(
      isEditableTarget({
        tagName: 'SPAN',
        closest: () => ({ tagName: 'DIV' }),
      }),
    ).toBe(true);

    expect(
      isEditableTarget({
        tagName: 'DIV',
        isContentEditable: false,
        getAttribute: () => 'false',
        closest: () => null,
      }),
    ).toBe(false);
    expect(isEditableTarget({ tagName: 'BUTTON' })).toBe(false);
    expect(isEditableTarget(null)).toBe(false);
  });

  it('resolves direct 1-9 canvas jumps and cyclic prev/next canvas switching', () => {
    const threeCanvases = SAMPLE_CANVASES.slice(0, 3);

    expect(resolveCanvasFromShortcut(threeCanvases, 'default', { type: 'index', index: 0 })?.id).toBe(
      'default',
    );
    expect(resolveCanvasFromShortcut(threeCanvases, 'default', { type: 'index', index: 2 })?.id).toBe(
      'canvas-3',
    );
    // Out-of-range numeric jump returns null
    expect(resolveCanvasFromShortcut(threeCanvases, 'default', { type: 'index', index: 4 })).toBeNull();

    // Cyclic wrap backward from first canvas -> last canvas
    expect(resolveCanvasFromShortcut(threeCanvases, 'default', { type: 'step', delta: -1 })?.id).toBe(
      'canvas-3',
    );
    // Cyclic wrap forward from last canvas -> first canvas
    expect(resolveCanvasFromShortcut(threeCanvases, 'canvas-3', { type: 'step', delta: 1 })?.id).toBe(
      'default',
    );
    // Middle navigation
    expect(resolveCanvasFromShortcut(threeCanvases, 'canvas-2', { type: 'step', delta: -1 })?.id).toBe(
      'default',
    );
    expect(resolveCanvasFromShortcut(threeCanvases, 'canvas-2', { type: 'step', delta: 1 })?.id).toBe(
      'canvas-3',
    );

    // 10 canvases: Cmd+9 targets 9th, Cmd+] from 9th goes to 10th, then wraps to 1st
    expect(
      resolveCanvasFromShortcut(SAMPLE_CANVASES, 'default', { type: 'index', index: 8 })?.id,
    ).toBe('canvas-9');
    expect(
      resolveCanvasFromShortcut(SAMPLE_CANVASES, 'canvas-9', { type: 'step', delta: 1 })?.id,
    ).toBe('canvas-10');
    expect(
      resolveCanvasFromShortcut(SAMPLE_CANVASES, 'canvas-10', { type: 'step', delta: 1 })?.id,
    ).toBe('default');

    // Single canvas and empty canvas edge cases
    expect(
      resolveCanvasFromShortcut([SAMPLE_CANVASES[0]], 'default', { type: 'step', delta: 1 })?.id,
    ).toBe('default');
    expect(resolveCanvasFromShortcut([], 'default', { type: 'step', delta: 1 })).toBeNull();
    expect(
      resolveCanvasFromShortcut(threeCanvases, 'missing-id', { type: 'step', delta: 1 })?.id,
    ).toBe('default');
    expect(
      resolveCanvasFromShortcut(threeCanvases, 'missing-id', { type: 'step', delta: -1 })?.id,
    ).toBe('canvas-3');
  });

  it('ignores widgets not placed on the active canvas when computing next widget slot', () => {
    const bundlesWithUnplaced: WidgetBundle[] = BUILTIN_WIDGET_CATALOG.slice(0, 2).map(
      (entry) => ({
        package: entry.package,
        state: null,
        layout: null,
        allowAiRead: true,
      }),
    );

    const target = BUILTIN_WIDGET_CATALOG[2];
    const next = placeCardInPreviewSnapshot({
      args: {
        canvasId: 'canvas-2',
        kind: 'widget',
        size: target.package.manifest.defaultSize,
        pinned: false,
        excludeWidgetId: target.id,
      },
      widgets: bundlesWithUnplaced.map((b) => b.package),
      layouts: bundlesWithUnplaced.flatMap((b) => (b.layout ? [b.layout] : [])),
      acpSessions: [],
    });
    expect(next).toMatchObject({
      canvasId: 'canvas-2',
      x: 60,
      y: 80,
      w: target.package.manifest.defaultSize.w,
      h: target.package.manifest.defaultSize.h,
    });
  });
});
