import type {
  RichBlock,
  RichCalloutBlock,
  RichChecklistBlock,
  RichKpiBlock,
  RichKpiItem,
  RichTableBlock,
} from '@contracts';
import type { BlockPath } from './schemaBlocks';
import { resolveTableCellValue, unescapeDoubleEscapedNewlines } from './schemaBlocks';

export type SchemaBlockCommentKind =
  | 'table_row'
  | 'checklist_item'
  | 'callout'
  | 'kpi'
  | 'block';

export interface SchemaBlockCommentTarget {
  kind: SchemaBlockCommentKind;
  anchorId: string;
  blockType: string;
  path: string;
  rowIndex?: number;
  itemIndex?: number;
  label?: string;
  excerpt: string;
  context?: string;
}

function pathKey(path: BlockPath): string {
  return path.map((seg) => String(seg)).join('.');
}

function compactText(raw: unknown, maxLen = 280): string {
  if (typeof raw !== 'string') return '';
  const clean = raw.replace(/\s+/g, ' ').trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, Math.max(0, maxLen - 1))}…`;
}

function tableCellText(cell: unknown): string {
  if (cell === null || cell === undefined) return '—';
  if (typeof cell === 'object' && !Array.isArray(cell) && 'text' in cell) {
    return unescapeDoubleEscapedNewlines(String((cell as { text?: unknown }).text ?? '—')).trim();
  }
  return unescapeDoubleEscapedNewlines(String(cell)).trim();
}

export function buildTableRowCommentTarget(
  block: RichTableBlock,
  blockPath: BlockPath,
  rowIndex: number,
): SchemaBlockCommentTarget {
  const columns = Array.isArray(block.columns) ? block.columns : [];
  const rows = Array.isArray(block.rows) ? block.rows : [];
  const row = rows[rowIndex];
  const pairs: string[] = [];
  const headerNames: string[] = [];
  for (let cIdx = 0; cIdx < columns.length; cIdx += 1) {
    const col = columns[cIdx];
    const colLabel = col.label || col.key;
    headerNames.push(colLabel);
    const val = row !== undefined ? tableCellText(resolveTableCellValue(row, col, cIdx)) : '—';
    pairs.push(`${colLabel}: ${val}`);
  }
  const p = pathKey(blockPath);
  const blockLabel = typeof block.label === 'string' && block.label.trim() ? block.label.trim() : undefined;
  return {
    kind: 'table_row',
    anchorId: `table:${p}:row:${rowIndex}`,
    blockType: 'table',
    path: p,
    rowIndex,
    label: blockLabel,
    excerpt: compactText(pairs.join(' | '), 520),
    context: compactText(
      [
        blockLabel ? `Table: ${blockLabel}` : null,
        headerNames.length > 0 ? `Columns: ${headerNames.join(', ')}` : null,
        `Row ${rowIndex + 1} of ${rows.length}`,
      ]
        .filter(Boolean)
        .join(' · '),
      400,
    ),
  };
}

export function buildChecklistItemCommentTarget(
  block: RichChecklistBlock,
  blockPath: BlockPath,
  itemIndex: number,
): SchemaBlockCommentTarget {
  const items = Array.isArray(block.items) ? block.items : [];
  const item = items[itemIndex];
  const p = pathKey(blockPath);
  const blockLabel = typeof block.label === 'string' && block.label.trim() ? block.label.trim() : undefined;
  const checkedMark = item?.checked ? '[x]' : '[ ]';
  const metaPart = item?.meta ? ` (${item.meta})` : '';
  return {
    kind: 'checklist_item',
    anchorId: `checklist:${p}:item:${itemIndex}`,
    blockType: 'checklist',
    path: p,
    itemIndex,
    label: blockLabel,
    excerpt: compactText(`${checkedMark} ${item?.label ?? ''}${metaPart}`, 400),
    context: compactText(
      [
        blockLabel ? `Checklist: ${blockLabel}` : null,
        `Item ${itemIndex + 1} of ${items.length}`,
        `Checked: ${item?.checked ? 'yes' : 'no'}`,
      ]
        .filter(Boolean)
        .join(' · '),
      360,
    ),
  };
}

export function buildCalloutCommentTarget(
  block: RichCalloutBlock,
  blockPath: BlockPath,
): SchemaBlockCommentTarget {
  const p = pathKey(blockPath);
  const title = typeof block.title === 'string' ? block.title.trim() : '';
  const detail = typeof block.detail === 'string' ? block.detail.trim() : '';
  const excerpt = [title, detail].filter(Boolean).join(' — ');
  return {
    kind: 'callout',
    anchorId: `callout:${p}`,
    blockType: 'callout',
    path: p,
    label: title || undefined,
    excerpt: compactText(excerpt, 520),
    context: compactText(
      [
        block.tone ? `Tone: ${block.tone}` : null,
        block.badge ? `Badge: ${block.badge}` : null,
      ]
        .filter(Boolean)
        .join(' · '),
      240,
    ),
  };
}

export function buildKpiItemCommentTarget(
  item: RichKpiItem,
  blockPath: BlockPath,
  itemIndex?: number,
  groupLabel?: string,
): SchemaBlockCommentTarget {
  const p = pathKey(blockPath);
  const anchorId = itemIndex !== undefined ? `kpi:${p}:item:${itemIndex}` : `kpi:${p}`;
  const valuePart = `${String(item.value)}${item.unit ? ` ${item.unit}` : ''}`;
  const deltaPart = item.delta ? ` (${item.delta})` : '';
  const hintPart = item.hint ? ` — ${item.hint}` : '';
  return {
    kind: 'kpi',
    anchorId,
    blockType: 'kpi',
    path: p,
    itemIndex,
    label: item.label || groupLabel,
    excerpt: compactText(`${item.label}: ${valuePart}${deltaPart}${hintPart}`, 400),
    context: compactText(groupLabel ? `KPI group: ${groupLabel}` : '', 240) || undefined,
  };
}

export function buildGenericBlockCommentTarget(
  block: RichBlock,
  blockPath: BlockPath,
): SchemaBlockCommentTarget {
  const rec = block as unknown as Record<string, unknown>;
  const blockType = typeof rec.type === 'string' ? rec.type : 'block';
  const p = pathKey(blockPath);

  if (blockType === 'callout') {
    return buildCalloutCommentTarget(block as unknown as RichCalloutBlock, blockPath);
  }
  if (blockType === 'kpi') {
    const kpi = block as unknown as RichKpiBlock;
    if (Array.isArray(kpi.items) && kpi.items.length > 0) {
      const summary = kpi.items
        .slice(0, 4)
        .map((it) => `${it.label}: ${String(it.value)}${it.unit ? ` ${it.unit}` : ''}`)
        .join(' | ');
      return {
        kind: 'kpi',
        anchorId: `kpi:${p}`,
        blockType: 'kpi',
        path: p,
        label: typeof kpi.label === 'string' ? kpi.label.trim() || undefined : undefined,
        excerpt: compactText(summary, 520),
        context: `${kpi.items.length} KPI metrics`,
      };
    }
    if (typeof kpi.label === 'string' && (typeof kpi.value === 'string' || typeof kpi.value === 'number')) {
      return buildKpiItemCommentTarget(
        {
          id: kpi.id,
          label: kpi.label,
          value: kpi.value,
          unit: kpi.unit,
          delta: kpi.delta,
          hint: kpi.hint,
        },
        blockPath,
      );
    }
  }

  const label =
    (typeof rec.label === 'string' && rec.label.trim()) ||
    (typeof rec.title === 'string' && rec.title.trim()) ||
    undefined;

  let excerpt = '';
  if (typeof rec.content === 'string' && rec.content.trim()) {
    excerpt = compactText(rec.content, 520);
  } else if (typeof rec.detail === 'string' && rec.detail.trim()) {
    excerpt = compactText(`${label ? `${label}: ` : ''}${rec.detail}`, 520);
  } else if (Array.isArray(rec.items) && rec.items.length > 0) {
    excerpt = compactText(
      rec.items
        .slice(0, 5)
        .map((it) => {
          if (typeof it === 'string') return it;
          if (it && typeof it === 'object') {
            const obj = it as Record<string, unknown>;
            const name = obj.label ?? obj.title ?? obj.message ?? '';
            const val = obj.value ?? obj.status ?? obj.detail ?? '';
            return [String(name), String(val)].filter(Boolean).join(': ');
          }
          return '';
        })
        .filter(Boolean)
        .join(' | '),
      520,
    );
  } else if (Array.isArray(rec.entries) && rec.entries.length > 0) {
    excerpt = compactText(
      rec.entries
        .slice(-5)
        .map((en) =>
          typeof en === 'string'
            ? en
            : en && typeof en === 'object'
              ? String((en as Record<string, unknown>).message ?? '')
              : '',
        )
        .filter(Boolean)
        .join(' | '),
      520,
    );
  } else if (typeof rec.value === 'number' || typeof rec.value === 'string') {
    const suffix = typeof rec.max === 'number' ? ` / ${rec.max}` : '';
    excerpt = compactText(`${label ?? blockType}: ${String(rec.value)}${suffix}`, 400);
  } else if (label) {
    excerpt = compactText(label, 400);
  } else {
    excerpt = blockType;
  }

  return {
    kind: 'block',
    anchorId: `${blockType}:${p}`,
    blockType,
    path: p,
    label,
    excerpt,
  };
}
