import { describe, expect, it } from 'vitest';
import type { RichSketchBlock, RichSketchColor } from '@contracts';
import {
  buildSketchRenderScene,
  layoutSketchBlock,
  SKETCH_COLORS,
} from '../src/features/widgets/renderers/schema-blocks/sketchLayout';
import { coerceRichBlocks } from '../src/features/widgets/renderers/schemaBlocks';

describe('L1: Issue #346 Sketch Color Aliases, Hex Mapping, Micro-Tint & Label+Text Alignment', () => {
  it('maps all semantic aliases and 3/6-digit hex codes consistently with Rust widget-pkg', () => {
    const coerceColor = (rawColor: unknown): RichSketchColor | undefined => {
      const [coerced] = coerceRichBlocks([
        { type: 'sketch', shapes: [{ id: 's1', kind: 'rect', color: rawColor }] },
      ]);
      return (coerced as RichSketchBlock).shapes[0].color;
    };

    for (const c of SKETCH_COLORS) {
      expect(coerceColor(c)).toBe(c);
      expect(coerceColor(`  ${c.toUpperCase()}  `)).toBe(c);
    }

    const expectedAliases: Array<[string, RichSketchColor]> = [
      ['info', 'blue'],
      ['primary', 'blue'],
      ['active', 'blue'],
      ['sky', 'blue'],
      ['azure', 'blue'],
      ['success', 'green'],
      ['ok', 'green'],
      ['done', 'green'],
      ['emerald', 'green'],
      ['mint', 'green'],
      ['warning', 'orange'],
      ['warn', 'orange'],
      ['pending', 'orange'],
      ['amber', 'orange'],
      ['gold', 'orange'],
      ['danger', 'red'],
      ['error', 'red'],
      ['failed', 'red'],
      ['critical', 'red'],
      ['rose', 'red'],
      ['crimson', 'red'],
      ['accent', 'violet'],
      ['purple', 'violet'],
      ['indigo', 'violet'],
      ['lavender', 'violet'],
      ['cyan', 'teal'],
      ['aqua', 'teal'],
      ['turquoise', 'teal'],
      ['magenta', 'pink'],
      ['fuchsia', 'pink'],
      ['muted', 'gray'],
      ['secondary', 'gray'],
      ['neutral', 'gray'],
      ['slate', 'gray'],
      ['zinc', 'gray'],
    ];
    for (const [alias, expected] of expectedAliases) {
      expect(coerceColor(alias), `alias ${alias}`).toBe(expected);
      expect(coerceColor(` ${alias.toUpperCase()} `), `upper ${alias}`).toBe(expected);
    }

    const expectedHex: Array<[string, RichSketchColor]> = [
      ['#3b82f6', 'blue'],
      ['#60a5fa', 'blue'],
      ['#00f', 'blue'],
      ['#10b981', 'green'],
      ['#22c55e', 'green'],
      ['#0f0', 'green'],
      ['#ef4444', 'red'],
      ['#fb7185', 'red'],
      ['#f00', 'red'],
      ['#f59e0b', 'orange'],
      ['#fb923c', 'orange'],
      ['#eab308', 'yellow'],
      ['#facc15', 'yellow'],
      ['#ff0', 'yellow'],
      ['#14b8a6', 'teal'],
      ['#06b6d4', 'teal'],
      ['#0ff', 'teal'],
      ['#8b5cf6', 'violet'],
      ['#a78bfa', 'violet'],
      ['#ec4899', 'pink'],
      ['#d946ef', 'pink'],
      ['#f0f', 'pink'],
      ['#6b7280', 'gray'],
      ['#64748b', 'gray'],
      ['#9ca3af', 'gray'],
      ['#888', 'gray'],
      ['#ffffff', 'default'],
      ['#fff', 'default'],
      ['#000000', 'default'],
      ['#000', 'default'],
    ];
    for (const [hex, expected] of expectedHex) {
      expect(coerceColor(hex), `hex ${hex}`).toBe(expected);
      expect(coerceColor(hex.toUpperCase()), `upper hex ${hex}`).toBe(expected);
    }

    for (const invalid of ['', '  ', '#12', '#1234', '#12345678', '#gggggg', 'rgb(1,2,3)', null, undefined]) {
      expect(coerceColor(invalid)).toBe('default');
    }
  });

  it('left-aligns rect body text compactly under label by default while keeping single-text rect and ellipse centered', () => {
    const [coerced] = coerceRichBlocks([
      {
        type: 'sketch',
        width: 600,
        height: 360,
        shapes: [
          {
            id: 'combo-rect',
            kind: 'rect',
            x: 20,
            y: 20,
            w: 240,
            h: 130,
            label: '阶段结论',
            text: '已修复颜色映射与紧凑左对齐排版',
            color: 'info',
          },
          {
            id: 'combo-rect-explicit-center',
            kind: 'rect',
            x: 280,
            y: 20,
            w: 240,
            h: 130,
            label: '显式居中',
            text: '保留显式 align: center',
            align: 'center',
            color: 'success',
            fill: true,
          },
          {
            id: 'text-only-rect',
            kind: 'rect',
            x: 20,
            y: 170,
            w: 240,
            h: 90,
            text: '仅正文居中显示',
            color: 'default',
          },
          {
            id: 'combo-ellipse',
            kind: 'ellipse',
            x: 280,
            y: 170,
            w: 240,
            h: 100,
            label: '焦点结论',
            text: '椭圆保持居中',
            color: '#8b5cf6',
            fill: true,
          },
        ],
      },
    ]);
    const normalized = layoutSketchBlock(coerced as RichSketchBlock);

    const scene = buildSketchRenderScene(normalized);

    const comboRect = scene.shapes.find((s) => s.shape.id === 'combo-rect')!;
    expect(comboRect.shape.color).toBe('blue');
    expect(comboRect.shape.align).toBe('left');
    expect(comboRect.labelLayout?.anchor).toBe('start');
    expect(comboRect.textLayout?.anchor).toBe('start');
    expect(comboRect.textLayout?.x).toBe(comboRect.labelLayout?.x);
    // Compact spacing directly under label (not floating down near middle of 130px tall box)
    const labelBottom =
      comboRect.labelLayout!.y +
      (comboRect.labelLayout!.lines.length - 1) * comboRect.labelLayout!.lineHeight;
    expect(comboRect.textLayout!.startY - labelBottom).toBeGreaterThanOrEqual(16);
    expect(comboRect.textLayout!.startY - labelBottom).toBeLessThanOrEqual(28);

    const explicitCenter = scene.shapes.find((s) => s.shape.id === 'combo-rect-explicit-center')!;
    expect(explicitCenter.shape.color).toBe('green');
    expect(explicitCenter.shape.align).toBe('center');
    expect(explicitCenter.textLayout?.anchor).toBe('middle');

    const textOnlyRect = scene.shapes.find((s) => s.shape.id === 'text-only-rect')!;
    expect(textOnlyRect.shape.align).toBe('center');
    expect(textOnlyRect.textLayout?.anchor).toBe('middle');

    const comboEllipse = scene.shapes.find((s) => s.shape.id === 'combo-ellipse')!;
    expect(comboEllipse.shape.color).toBe('violet');
    expect(comboEllipse.shape.align).toBe('center');
    expect(comboEllipse.labelLayout?.anchor).toBe('middle');
    expect(comboEllipse.textLayout?.anchor).toBe('middle');
  });

  it('assigns card micro-tint fillMode to non-group leaf rect/ellipse without explicit fill while keeping group containers transparent', () => {
    const [coerced] = coerceRichBlocks([
      {
        type: 'sketch',
        layout: 'stack',
        width: 580,
        shapes: [
          { id: 'grp-1', kind: 'rect', label: '分组外框', color: 'muted', dashed: true },
          { id: 'leaf-default', kind: 'rect', group: 'grp-1', label: '默认卡片', text: '微底色卡片', color: 'default' },
          { id: 'leaf-solid', kind: 'rect', group: 'grp-1', label: '高亮卡片', text: '语义实底色', color: 'warning', fill: true },
          { id: 'leaf-ellipse', kind: 'ellipse', text: '未传 fill 的椭圆', color: 'cyan' },
        ],
      },
    ]);
    const normalized = layoutSketchBlock(coerced as RichSketchBlock);

    const scene = buildSketchRenderScene(normalized);
    const grp = scene.shapes.find((s) => s.shape.id === 'grp-1')!;
    const leafDefault = scene.shapes.find((s) => s.shape.id === 'leaf-default')!;
    const leafSolid = scene.shapes.find((s) => s.shape.id === 'leaf-solid')!;
    const leafEllipse = scene.shapes.find((s) => s.shape.id === 'leaf-ellipse')!;

    expect(grp.fillMode).toBe('none');
    expect(grp.fillPaths).toHaveLength(0);

    expect(leafDefault.fillMode).toBe('tint');
    expect(leafDefault.fillPaths.length).toBeGreaterThan(0);

    expect(leafSolid.shape.color).toBe('orange');
    expect(leafSolid.fillMode).toBe('solid');
    expect(leafSolid.fillPaths.length).toBeGreaterThan(0);

    expect(leafEllipse.shape.color).toBe('teal');
    expect(leafEllipse.fillMode).toBe('tint');
    expect(leafEllipse.fillPaths.length).toBeGreaterThan(0);
  });
});
