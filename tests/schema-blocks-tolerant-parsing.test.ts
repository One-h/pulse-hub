import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { RichTableBlock } from '@contracts';
import { SchemaCard } from '../src/features/widgets/renderers/SchemaCard';
import {
  coerceRichBlocks,
  resolveTableCellValue,
  toggleChecklistItemInState,
  unescapeDoubleEscapedNewlines,
} from '../src/features/widgets/renderers/schemaBlocks';
import { I18nProvider, type ResolvedLocale } from '@shared/i18n';

function renderLocalizedCard(
  state: Record<string, unknown>,
  options?: { locale?: ResolvedLocale; title?: string },
): string {
  return renderToStaticMarkup(
    React.createElement(
      I18nProvider,
      { locale: options?.locale ?? 'zh-CN' },
      React.createElement(SchemaCard, {
        title: options?.title ?? '需求开发状态核查',
        state,
      }),
    ),
  );
}

const OBSERVER_32A462B9_BLOCKS = [
  {
    type: 'kpi',
    columns: 2,
    items: [
      { label: 'REQ-000036', value: '未开发', tone: 'warning' },
      { label: 'REQ-000037', value: 'V1已上main', tone: 'info' },
    ],
  },
  {
    type: 'table',
    columns: ['需求', '当前阶段', '版本对齐', '待处理任务'],
    rows: [['REQ-000036', 'draft_plan: pending', '未进入开发', '待生成技术方案']],
  },
  {
    type: 'checklist',
    items: [
      { checked: true, text: 'REQ-000036 已确认处于 draft_plan: pending' },
      { done: false, text: 'REQ-000037 已对齐 V1 已上 main 状态' },
    ],
  },
  {
    type: 'callout',
    title: '关键约束提示',
    tone: 'warning',
    text: '1. 默认跨项目可见范围未放开：需按授权范围逐项确认。\\n2. 自动化测试仍为 V1 口径：需同步更新回归用例。',
  },
];

describe('L1: SchemaCard Tolerant Parsing & Normalization (Issue #418)', () => {
  it('regressions all 4 failure blocks from observer-acp-32a462b9 end-to-end', () => {
    const html = renderLocalizedCard({
      title: '需求开发状态核查',
      blocks: OBSERVER_32A462B9_BLOCKS,
    });

    // 1. KPI group renders 2 columns with normalized tone aliases (info -> accent)
    expect(html).toContain('data-testid="schema-kpi-group"');
    expect(html).toContain('grid-template-columns:repeat(2, minmax(0, 1fr))');
    expect(html).toContain('REQ-000036');
    expect(html).toContain('未开发');
    expect(html).toContain('schema-value-warning');
    expect(html).toContain('REQ-000037');
    expect(html).toContain('V1已上main');
    expect(html).toContain('schema-value-accent');

    // 2. Table renders string columns and array rows with zero Invalid table columns
    expect(html).not.toContain('Invalid table columns');
    expect(html).toContain('>需求</th>');
    expect(html).toContain('>当前阶段</th>');
    expect(html).toContain('>版本对齐</th>');
    expect(html).toContain('>待处理任务</th>');
    expect(html).toContain('draft_plan: pending');
    expect(html).toContain('待生成技术方案');

    // 3. Checklist renders text/done items with accurate count
    expect(html).toContain('1/2');
    expect(html).toContain('REQ-000036 已确认处于 draft_plan: pending');
    expect(html).toContain('REQ-000037 已对齐 V1 已上 main 状态');

    // 4. Callout restores literal \n2. into a real newline rather than printing \n2.
    expect(html).not.toContain('\\n2.');
    expect(html).toContain('1. 默认跨项目可见范围未放开：需按授权范围逐项确认。\n2. 自动化测试仍为 V1 口径：需同步更新回归用例。');
  });

  it('normalizes table columns (string[], missing-key objects, title fallback) and renders localized empty state', () => {
    const coerced = coerceRichBlocks([
      {
        type: 'table',
        columns: [
          '需求',
          '  ',
          { label: '当前阶段', align: 'center' },
          { title: '待处理任务', width: '120px' },
          { key: 'status', label: '状态' },
        ],
        rows: [],
      },
    ])[0] as RichTableBlock;

    expect(coerced.columns).toEqual([
      { key: '需求', label: '需求' },
      { key: '当前阶段', label: '当前阶段', align: 'center' },
      { key: '待处理任务', label: '待处理任务', width: '120px' },
      { key: 'status', label: '状态' },
    ]);

    const cols = (
      coerceRichBlocks([
        {
          type: 'table',
          columns: ['需求', { title: '状态' }, { key: 'owner', label: '负责人' }],
          rows: [],
        },
      ])[0] as RichTableBlock
    ).columns!;
    const objRow = { 需求: 'REQ-36', 状态: 'pending', owner: 'alice' };
    expect(resolveTableCellValue(objRow, cols[0], 0)).toBe('REQ-36');
    expect(resolveTableCellValue(objRow, cols[1], 1)).toBe('pending');
    expect(resolveTableCellValue(objRow, cols[2], 2)).toBe('alice');

    const arrRow = ['REQ-37', 'done', 'bob'];
    expect(resolveTableCellValue(arrRow, cols[0], 0)).toBe('REQ-37');
    expect(resolveTableCellValue(arrRow, cols[1], 1)).toBe('done');

    const zhEmpty = renderLocalizedCard({ blocks: [{ type: 'table', columns: [], rows: [] }] }, { locale: 'zh-CN' });
    const enEmpty = renderLocalizedCard({ blocks: [{ type: 'table', columns: ['   '], rows: [] }] }, { locale: 'en-US' });
    expect(zhEmpty).toContain('暂无表格列数据');
    expect(zhEmpty).not.toContain('Invalid table columns');
    expect(enEmpty).toContain('No table columns configured');
    expect(enEmpty).not.toContain('Invalid table columns');
  });

  it('normalizes checklist label/text/title and checked/done aliases and toggles done-only items', () => {
    const coercedChecklist = coerceRichBlocks([
      {
        type: 'checklist',
        items: [
          { label: '主标签', text: '备选', checked: true, done: false },
          { text: '文本别名', done: true },
          { title: '标题别名\\n第二行', done: 'false' },
          { text: '   ' },
        ],
      },
    ])[0] as { items: Array<{ label: string; checked: boolean }> };
    expect(coercedChecklist.items).toEqual([
      { label: '主标签', checked: true },
      { label: '文本别名', checked: true },
      { label: '标题别名\n第二行', checked: false },
    ]);

    const state = {
      blocks: [
        {
          type: 'checklist',
          items: [
            { done: true, text: '已完成条目' },
            { done: false, title: '待完成条目' },
          ],
        },
        {
          type: 'tabs',
          tabs: [
            {
              id: 't1',
              label: 'Details',
              blocks: [
                {
                  type: 'checklist',
                  items: [{ done: true, text: '嵌套条目' }],
                },
              ],
            },
          ],
        },
      ],
    };

    const next1 = toggleChecklistItemInState(state, [0], 0);
    const items1 = (next1.blocks as Array<{ items: Array<Record<string, unknown>> }>)[0].items;
    expect(items1[0].checked).toBe(false);
    expect(items1[0].done).toBe(false);

    const next2 = toggleChecklistItemInState(next1, [0], 1);
    const items2 = (next2.blocks as Array<{ items: Array<Record<string, unknown>> }>)[0].items;
    expect(items2[1].checked).toBe(true);
    expect(items2[1].done).toBe(true);

    const nextNested = toggleChecklistItemInState(next2, [1, 't1', 0], 0);
    const nestedItems = (
      nextNested.blocks as Array<{ tabs: Array<{ blocks: Array<{ items: Array<Record<string, unknown>> }> }> }>
    )[1].tabs[0].blocks[0].items;
    expect(nestedItems[0].checked).toBe(false);
    expect(nestedItems[0].done).toBe(false);
  });

  it('supports grouped kpi.items with columns clamping, group title, tone aliases, and single-KPI compat', () => {
    const grouped = coerceRichBlocks([
      {
        type: 'kpi',
        title: '核心指标',
        columns: 8,
        items: [
          { label: 'A', value: '1', tone: 'info' },
          { label: 'B', value: 2, tone: 'ok' },
        ],
      },
    ])[0];
    expect(grouped).toEqual({
      type: 'kpi',
      label: '核心指标',
      columns: 4,
      items: [
        { label: 'A', value: '1', tone: 'accent' },
        { label: 'B', value: 2, tone: 'success' },
      ],
    });

    const single = coerceRichBlocks([
      {
        type: 'kpi',
        label: 'Throughput',
        value: 608,
        unit: 'req/s',
        delta: '+12%',
        tone: 'ok',
      },
    ])[0] as { tone?: string; value?: unknown };
    expect(single.tone).toBe('success');
    expect(single.value).toBe(608);

    const html = renderLocalizedCard({
      blocks: [
        { type: 'kpi', label: '单一指标', value: '99.9%', tone: 'success' },
        {
          type: 'kpi',
          label: '分组指标',
          items: [
            { label: '延迟', value: '18ms', tone: 'ok' },
            { label: '排队', value: 3, tone: 'warn' },
          ],
        },
      ],
    });
    expect(html).toContain('单一指标');
    expect(html).toContain('分组指标');
    expect(html).toContain('schema-value-success');
    expect(html).toContain('schema-value-warning');
  });

  it('unescapes double-escaped newlines in natural prose while protecting backtick code and Windows paths', () => {
    expect(
      unescapeDoubleEscapedNewlines('第一点。\\n2. 第二点。\\n\\n- 第三点'),
    ).toBe('第一点。\n2. 第二点。\n\n- 第三点');

    expect(unescapeDoubleEscapedNewlines('Check. \\n2. Next')).toBe('Check. \n2. Next');
    expect(unescapeDoubleEscapedNewlines('结论：\\n- 项目 A\\n- 项目 B')).toBe(
      '结论：\n- 项目 A\n- 项目 B',
    );

    // Protect backtick code spans
    expect(unescapeDoubleEscapedNewlines('使用 `\\n` 换行。\\n2. 下一步')).toBe(
      '使用 `\\n` 换行。\n2. 下一步',
    );
    expect(unescapeDoubleEscapedNewlines('示例 ``1.\\n2.`` 不变')).toBe(
      '示例 ``1.\\n2.`` 不变',
    );

    // Protect Windows paths
    expect(unescapeDoubleEscapedNewlines('路径 C:\\new\\file\\readme.md 保留')).toBe(
      '路径 C:\\new\\file\\readme.md 保留',
    );
    expect(unescapeDoubleEscapedNewlines('目录 C:\\new 不被误改')).toBe(
      '目录 C:\\new 不被误改',
    );
    expect(unescapeDoubleEscapedNewlines('文件 src\\new.ts 不被误改')).toBe(
      '文件 src\\new.ts 不被误改',
    );

    // Callout, timeline, and table cell integration
    const callout = coerceRichBlocks([
      {
        type: 'callout',
        title: '约束',
        text: '1. 前置检查\\n2. `\\n` 与 C:\\new\\file 保持原样',
      },
    ])[0] as { detail?: string };
    expect(callout?.detail).toBe('1. 前置检查\n2. `\\n` 与 C:\\new\\file 保持原样');

    const timeline = coerceRichBlocks([
      {
        type: 'timeline',
        items: [{ title: '步骤 1', detail: '完成构建。\\n进入验证阶段' }],
      },
    ])[0] as { items: Array<{ detail?: string }> };
    expect(timeline.items[0].detail).toBe('完成构建。\n进入验证阶段');

    const tableHtml = renderLocalizedCard({
      blocks: [
        {
          type: 'table',
          columns: ['模块', '说明'],
          rows: [['解析器', '第一行说明。\\n2. 第二行说明']],
        },
      ],
    });
    expect(tableHtml).toContain('schema-table-cell-multiline');
    expect(tableHtml).toContain('第一行说明。\n2. 第二行说明');
  });
});
