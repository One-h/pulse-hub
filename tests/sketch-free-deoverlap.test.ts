import { describe, expect, it } from 'vitest';
import {
  normalizeSketchBlock,
  resolveConnectorPoints,
  resolveShapeBox,
} from '@features/widgets/renderers/schema-blocks/sketchLayout';

function intersectionArea(
  a: { x: number; y: number; w: number; h: number },
  b: { x: number; y: number; w: number; h: number },
): number {
  const ix = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
  const iy = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  return ix * iy;
}

describe('L1: Issue #417 Sketch (layout: "free") Severe Overlap Hard Guard', () => {
  it('separates dirty fixture observer-acp-32a462b9 (4 boxes stacked at x=270) deterministically and updates viewBox & connectors', () => {
    const dirtyBlock = {
      type: 'sketch' as const,
      id: 'observer-acp-32a462b9-board',
      layout: 'free' as const,
      width: 640,
      height: 420,
      shapes: [
        { id: 'check', kind: 'rect' as const, x: 270, y: 110, w: 220, h: 88, label: 'check', text: '权限校验', color: 'blue' as const, fill: true },
        { id: 'codeHit', kind: 'rect' as const, x: 270, y: 122, w: 220, h: 88, label: 'codeHit', text: '代码命中', color: 'teal' as const, fill: true },
        { id: 'cliQuery', kind: 'rect' as const, x: 270, y: 136, w: 220, "h": 88, label: 'cliQuery', text: 'CLI 查询', color: 'orange' as const, fill: true },
        { id: 'v2Gap', kind: 'rect' as const, x: 270, y: 148, w: 220, h: 88, label: 'v2Gap', text: 'V2 缺口', color: 'red' as const, fill: true },
        { id: 'e1', kind: 'arrow' as const, from: 'check', to: 'codeHit' },
        { id: 'e2', kind: 'arrow' as const, from: 'codeHit', to: 'cliQuery' },
        { id: 'e3', kind: 'arrow' as const, from: 'cliQuery', to: 'v2Gap' },
      ],
    };

    const norm = normalizeSketchBlock(dirtyBlock);
    const rects = norm.shapes.filter((s) => s.kind === 'rect');
    expect(rects).toHaveLength(4);

    // Pairwise overlap ratio among the 4 sibling cards must be 0 with >= 16px vertical clearance
    for (let i = 0; i < rects.length; i += 1) {
      for (let j = i + 1; j < rects.length; j += 1) {
        expect(intersectionArea(rects[i], rects[j])).toBe(0);
      }
      if (i > 0) {
        expect(rects[i].y).toBeGreaterThanOrEqual(rects[i - 1].y + rects[i - 1].h + 15);
      }
    }

    // ViewBox height automatically expanded cleanly to contain shifted bottom box + padding
    const maxBottom = Math.max(...rects.map((r) => r.y + r.h));
    expect(norm.height).toBeGreaterThanOrEqual(Math.ceil(maxBottom + 16));

    // Bound arrows track de-overlapped endpoint boxes
    const boxMap = new Map(rects.map((r) => [r.id, resolveShapeBox(r, norm.width)]));
    const arrowE1 = norm.shapes.find((s) => s.id === 'e1')!;
    const pts = resolveConnectorPoints(arrowE1, boxMap);
    expect(pts[0][1]).toBeGreaterThanOrEqual(rects[0].y + rects[0].h - 2);
    expect(pts[1][1]).toBeLessThanOrEqual(rects[1].y + 2);
  });

  it('shifts horizontal overlapping sibling right by +20px when wide column fits, while preserving valid parent containment', () => {
    const norm = normalizeSketchBlock({
      type: 'sketch',
      layout: 'free',
      width: 640,
      height: 260,
      shapes: [
        { id: 'zone', kind: 'rect', x: 20, y: 20, w: 460, h: 180, label: 'Containment Zone' },
        { id: 'left', kind: 'rect', x: 36, y: 64, w: 180, h: 80, text: 'Left', group: 'zone' },
        { id: 'right', kind: 'rect', x: 140, y: 66, w: 180, h: 80, text: 'Right overlaps Left', group: 'zone' },
      ],
    });

    const zone = norm.shapes.find((s) => s.id === 'zone')!;
    const left = norm.shapes.find((s) => s.id === 'left')!;
    const right = norm.shapes.find((s) => s.id === 'right')!;

    // Containment preserved: left & right remain strictly inside parent zone
    expect(left.x).toBeGreaterThanOrEqual(zone.x);
    expect(right.y).toBe(66);
    // Horizontal de-overlap pushed right card to left.x + left.w + 20
    expect(right.x).toBe(left.x + left.w + 20);
    expect(intersectionArea(left, right)).toBe(0);
    expect(zone.x + zone.w).toBeGreaterThanOrEqual(right.x + right.w);
  });
});
