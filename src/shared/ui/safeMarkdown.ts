export type MarkdownInlineNode =
  | { kind: 'text'; text: string }
  | { kind: 'bold'; children: MarkdownInlineNode[] }
  | { kind: 'italic'; children: MarkdownInlineNode[] }
  | { kind: 'strike'; children: MarkdownInlineNode[] }
  | { kind: 'code'; text: string }
  | { kind: 'linebreak' }
  | { kind: 'link'; label: string; href: string }
  | { kind: 'blocked-link'; label: string };

export interface MarkdownListItem {
  children: MarkdownInlineNode[];
  checked?: boolean;
  sublists?: MarkdownListBlock[];
}

export interface MarkdownListBlock {
  kind: 'list';
  ordered: boolean;
  start?: number;
  items: MarkdownListItem[];
}

export type MarkdownTableAlign = 'left' | 'center' | 'right';

export interface MarkdownTableBlock {
  kind: 'table';
  headers: MarkdownInlineNode[][];
  alignments: MarkdownTableAlign[];
  rows: MarkdownInlineNode[][][];
}

export type MarkdownBlockNode =
  | { kind: 'heading'; level: 1 | 2 | 3 | 4; children: MarkdownInlineNode[] }
  | { kind: 'paragraph'; children: MarkdownInlineNode[] }
  | MarkdownListBlock
  | { kind: 'blockquote'; blocks: MarkdownBlockNode[] }
  | { kind: 'hr' }
  | { kind: 'codeblock'; language?: string; text: string; unclosed?: boolean }
  | MarkdownTableBlock;

export interface ParseSafeMarkdownOptions {
  /** Preserve single newlines inside paragraphs as line breaks (used for ACP chat messages). */
  breaks?: boolean;
}

interface InlineTokenizeOptions {
  breaks?: boolean;
  insideLink?: boolean;
}

const MAX_INLINE_DEPTH = 4;
const MAX_BLOCK_DEPTH = 4;
const ESCAPABLE_PUNCTUATION_RE = /^[\\`*_{}[\]()#+\-.!~|>]$/;
const WORD_CHAR_RE = /^[a-zA-Z0-9_]$/;
const HR_RE = /^([-*_])(?:\s*\1){2,}$/;
const FENCE_OPEN_RE = /^\s*(`{3,}|~{3,})(.*)$/;
const HEADING_RE = /^(#{1,6})\s+(.+)$/;
const UNORDERED_LIST_RE = /^(\s*)([-*+])\s+(.*)$/;
const ORDERED_LIST_RE = /^(\s*)(\d{1,9})[.)]\s+(.*)$/;
const TASK_PREFIX_RE = /^\[([ xX])\](?:\s+(.*)|$)$/;
const TABLE_DELIMITER_CELL_RE = /^:?-{1,}:?$/;
const STREAMING_TABLE_DELIMITER_RE = /^\|[\s:-]*-[\s|:-]*$/;

function hasControlChars(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

/**
 * Allow strictly `http:` and `https:` external links in Markdown.
 * Rejects `javascript:`, `vbscript:`, `data:`, `file:`, and control-character bypasses.
 */
export function sanitizeMarkdownUrl(rawUrl: string): string | null {
  let trimmed = rawUrl.trim();
  if (trimmed.startsWith('<') && trimmed.endsWith('>') && trimmed.length > 2) {
    trimmed = trimmed.slice(1, -1).trim();
  }
  if (!trimmed || hasControlChars(trimmed)) {
    return null;
  }
  // Reject schemes with embedded whitespace tricks before URL parsing
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*\s*:/.test(trimmed) && !/^https?:/i.test(trimmed)) {
    return null;
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return null;
  }
  if (!parsed.hostname) {
    return null;
  }
  return parsed.toString();
}

function findClosingBackticks(input: string, searchFrom: number, tickLen: number): number {
  let idx = searchFrom;
  while (idx < input.length) {
    const pos = input.indexOf('`', idx);
    if (pos === -1) return -1;
    let run = 0;
    while (pos + run < input.length && input[pos + run] === '`') {
      run += 1;
    }
    if (run === tickLen) {
      return pos;
    }
    idx = pos + run;
  }
  return -1;
}

function findClosingDelimiter(
  input: string,
  searchFrom: number,
  delim: string,
  options: { singleChar?: boolean; wordBoundaryAfter?: boolean } = {},
): number {
  let i = searchFrom;
  const len = delim.length;
  while (i <= input.length - len) {
    const ch = input[i];
    if (ch === '\\' && i + 1 < input.length) {
      i += 2;
      continue;
    }
    if (ch === '`') {
      let tickLen = 0;
      while (i + tickLen < input.length && input[i + tickLen] === '`') {
        tickLen += 1;
      }
      const closeTick = findClosingBackticks(input, i + tickLen, tickLen);
      if (closeTick !== -1) {
        i = closeTick + tickLen;
        continue;
      }
      i += tickLen;
      continue;
    }
    if (input.startsWith(delim, i)) {
      if (options.singleChar && input[i + 1] === delim[0]) {
        // Skip longer runs like `**` when looking for single `*`
        while (i < input.length && input[i] === delim[0]) {
          i += 1;
        }
        continue;
      }
      if (i > searchFrom && input[i - 1] !== ' ') {
        if (options.wordBoundaryAfter) {
          const after = input[i + len];
          if (after && WORD_CHAR_RE.test(after)) {
            i += len;
            continue;
          }
        }
        return i;
      }
    }
    i += 1;
  }
  return -1;
}

function parseBracketParenTarget(
  input: string,
  openBracketIndex: number,
): { label: string; rawUrl: string; endIndex: number } | null {
  let closeBracket = -1;
  for (let i = openBracketIndex + 1; i < input.length; i += 1) {
    const c = input[i];
    if (c === '\n') return null;
    if (c === '\\' && i + 1 < input.length) {
      i += 1;
      continue;
    }
    if (c === '`') {
      let tickLen = 0;
      while (i + tickLen < input.length && input[i + tickLen] === '`') tickLen += 1;
      const closeTick = findClosingBackticks(input, i + tickLen, tickLen);
      if (closeTick !== -1) {
        i = closeTick + tickLen - 1;
        continue;
      }
    }
    if (c === ']') {
      closeBracket = i;
      break;
    }
  }
  if (closeBracket <= openBracketIndex + 1 || input[closeBracket + 1] !== '(') {
    return null;
  }

  let depthParen = 1;
  let closeParen = -1;
  for (let k = closeBracket + 2; k < input.length; k += 1) {
    const c = input[k];
    if (c === '\n') break;
    if (c === '\\' && k + 1 < input.length) {
      k += 1;
      continue;
    }
    if (c === '(') depthParen += 1;
    else if (c === ')') {
      depthParen -= 1;
      if (depthParen === 0) {
        closeParen = k;
        break;
      }
    }
  }
  if (closeParen <= closeBracket + 2) {
    return null;
  }
  return {
    label: input.slice(openBracketIndex + 1, closeBracket),
    rawUrl: input.slice(closeBracket + 2, closeParen),
    endIndex: closeParen + 1,
  };
}

function extractBareUrlLength(input: string, start: number): number {
  let end = start;
  let parenDepth = 0;
  while (end < input.length) {
    const c = input[end];
    if (/[\s<>[\]{}"'`\u3000-\u303f\uff00-\uffef\u4e00-\u9fff]/.test(c)) {
      break;
    }
    if (c === '(') {
      parenDepth += 1;
    } else if (c === ')') {
      if (parenDepth === 0) break;
      parenDepth -= 1;
    }
    end += 1;
  }
  while (end > start && /[.,;:!?]/.test(input[end - 1])) {
    end -= 1;
  }
  return end - start;
}

export function tokenizeMarkdownInline(
  input: string,
  depth = 0,
  options: InlineTokenizeOptions = {},
): MarkdownInlineNode[] {
  if (depth >= MAX_INLINE_DEPTH) {
    return input.length > 0 ? [{ kind: 'text', text: input }] : [];
  }

  const nodes: MarkdownInlineNode[] = [];
  let plain = '';
  let i = 0;

  const flushPlain = () => {
    if (plain.length > 0) {
      nodes.push({ kind: 'text', text: plain });
      plain = '';
    }
  };

  while (i < input.length) {
    const ch = input[i];

    // Escaped punctuation or hard line break (`\\\n`)
    if (ch === '\\' && i + 1 < input.length) {
      const next = input[i + 1];
      if (next === '\n') {
        flushPlain();
        nodes.push({ kind: 'linebreak' });
        i += 2;
        continue;
      }
      if (ESCAPABLE_PUNCTUATION_RE.test(next)) {
        plain += next;
        i += 2;
        continue;
      }
    }

    // Two+ spaces before newline => hard break
    if (ch === ' ' && input[i + 1] === ' ') {
      let spaceEnd = i;
      while (spaceEnd < input.length && input[spaceEnd] === ' ') {
        spaceEnd += 1;
      }
      if (input[spaceEnd] === '\n') {
        flushPlain();
        nodes.push({ kind: 'linebreak' });
        i = spaceEnd + 1;
        continue;
      }
    }

    // Single newline inside paragraph
    if (ch === '\n') {
      plain += options.breaks ? '\n' : ' ';
      i += 1;
      continue;
    }

    // Inline code `...` or ``...``
    if (ch === '`') {
      let tickLen = 0;
      while (i + tickLen < input.length && input[i + tickLen] === '`') {
        tickLen += 1;
      }
      const end = findClosingBackticks(input, i + tickLen, tickLen);
      if (end !== -1) {
        let codeText = input.slice(i + tickLen, end);
        if (
          codeText.length >= 2 &&
          codeText.startsWith(' ') &&
          codeText.endsWith(' ') &&
          codeText.trim().length > 0
        ) {
          codeText = codeText.slice(1, -1);
        }
        flushPlain();
        nodes.push({ kind: 'code', text: codeText });
        i = end + tickLen;
        continue;
      }
      // Unclosed streaming backticks degrade safely to plain text
      plain += input.slice(i, i + tickLen);
      i += tickLen;
      continue;
    }

    // Autolink `<https://...>` (non-URL tags like `<script>` fall through as escaped plain text)
    if (!options.insideLink && ch === '<') {
      const autoMatch = /^<(https?:\/\/[^\s<>]+)>/i.exec(input.slice(i));
      if (autoMatch) {
        const safeHref = sanitizeMarkdownUrl(autoMatch[1]);
        if (safeHref) {
          flushPlain();
          nodes.push({ kind: 'link', label: autoMatch[1], href: safeHref });
          i += autoMatch[0].length;
          continue;
        }
      }
    }

    // Image `![alt](url)` -> render as safe external link or blocked text (never uncontrolled <img>)
    if (ch === '!' && input[i + 1] === '[') {
      const parsed = parseBracketParenTarget(input, i + 1);
      if (parsed) {
        const safeHref = sanitizeMarkdownUrl(parsed.rawUrl);
        flushPlain();
        if (safeHref && !options.insideLink) {
          nodes.push({ kind: 'link', label: parsed.label || parsed.rawUrl, href: safeHref });
        } else if (safeHref) {
          plain += parsed.label || parsed.rawUrl;
        } else {
          nodes.push({ kind: 'blocked-link', label: parsed.label || 'image' });
        }
        i = parsed.endIndex;
        continue;
      }
    }

    // Markdown link `[label](url)`
    if (ch === '[') {
      const parsed = parseBracketParenTarget(input, i);
      if (parsed) {
        const safeHref = sanitizeMarkdownUrl(parsed.rawUrl);
        flushPlain();
        if (safeHref && !options.insideLink) {
          nodes.push({ kind: 'link', label: parsed.label, href: safeHref });
        } else if (safeHref) {
          plain += parsed.label;
        } else {
          nodes.push({ kind: 'blocked-link', label: parsed.label });
        }
        i = parsed.endIndex;
        continue;
      }
    }

    // Bare `https://` / `http://` URLs outside links
    if (
      !options.insideLink &&
      (ch === 'h' || ch === 'H') &&
      (i === 0 || /[\s([:"'：。（【]/.test(input[i - 1])) &&
      /^https?:\/\//i.test(input.slice(i, i + 8))
    ) {
      const urlLen = extractBareUrlLength(input, i);
      if (urlLen > 8) {
        const rawCandidate = input.slice(i, i + urlLen);
        const safeHref = sanitizeMarkdownUrl(rawCandidate);
        if (safeHref) {
          flushPlain();
          nodes.push({ kind: 'link', label: rawCandidate, href: safeHref });
          i += urlLen;
          continue;
        }
      }
    }

    // Strikethrough `~~...~~`
    if (depth < 3 && ch === '~' && input[i + 1] === '~' && input[i + 2] !== '~' && input[i + 2] !== ' ') {
      const end = findClosingDelimiter(input, i + 2, '~~');
      if (end > i + 2) {
        flushPlain();
        nodes.push({
          kind: 'strike',
          children: tokenizeMarkdownInline(input.slice(i + 2, end), depth + 1, options),
        });
        i = end + 2;
        continue;
      }
    }

    // Bold + Italic `***...***`
    if (depth < 3 && ch === '*' && input.startsWith('***', i) && input[i + 3] !== '*' && input[i + 3] !== ' ') {
      const end = findClosingDelimiter(input, i + 3, '***');
      if (end > i + 3) {
        flushPlain();
        nodes.push({
          kind: 'bold',
          children: [
            {
              kind: 'italic',
              children: tokenizeMarkdownInline(input.slice(i + 3, end), depth + 1, options),
            },
          ],
        });
        i = end + 3;
        continue;
      }
    }

    // Bold `**...**` or `__...__`
    if (
      depth < 3 &&
      ((ch === '*' && input[i + 1] === '*') ||
        (ch === '_' &&
          input[i + 1] === '_' &&
          (i === 0 || !WORD_CHAR_RE.test(input[i - 1])))) &&
      input[i + 2] !== ' '
    ) {
      const delim = input.slice(i, i + 2);
      const end = findClosingDelimiter(input, i + 2, delim, {
        wordBoundaryAfter: ch === '_',
      });
      if (end > i + 2) {
        flushPlain();
        nodes.push({
          kind: 'bold',
          children: tokenizeMarkdownInline(input.slice(i + 2, end), depth + 1, options),
        });
        i = end + 2;
        continue;
      }
    }

    // Italic `*...*` or `_..._`
    if (
      depth < 3 &&
      ((ch === '*' && input[i + 1] !== '*') ||
        (ch === '_' &&
          input[i + 1] !== '_' &&
          (i === 0 || !WORD_CHAR_RE.test(input[i - 1])))) &&
      input[i + 1] !== ' ' &&
      input[i + 1] !== undefined
    ) {
      const end = findClosingDelimiter(input, i + 1, ch, {
        singleChar: true,
        wordBoundaryAfter: ch === '_',
      });
      if (end > i + 1) {
        flushPlain();
        nodes.push({
          kind: 'italic',
          children: tokenizeMarkdownInline(input.slice(i + 1, end), depth + 1, options),
        });
        i = end + 1;
        continue;
      }
    }

    plain += ch;
    i += 1;
  }

  flushPlain();
  return nodes;
}

function countIndent(line: string): number {
  let count = 0;
  for (let i = 0; i < line.length; i += 1) {
    if (line[i] === ' ') count += 1;
    else if (line[i] === '\t') count += 2;
    else break;
  }
  return count;
}

function sanitizeCodeLanguage(rawInfo: string): string | undefined {
  const token = rawInfo.trim().split(/\s+/)[0] ?? '';
  if (!token) return undefined;
  const safe = token.replace(/[^a-zA-Z0-9_+#.-]/g, '').slice(0, 32);
  return safe || undefined;
}

function matchFenceOpen(line: string): { fenceChar: '`' | '~'; fenceLen: number; language?: string } | null {
  const match = FENCE_OPEN_RE.exec(line);
  if (!match) return null;
  const fence = match[1];
  const fenceChar = fence[0] as '`' | '~';
  const infoRaw = match[2] ?? '';
  // Single-line ```inline``` code is not a fenced block
  if (fenceChar === '`' && infoRaw.includes('`')) {
    return null;
  }
  return {
    fenceChar,
    fenceLen: fence.length,
    language: sanitizeCodeLanguage(infoRaw),
  };
}

interface ListMarkerMatch {
  indent: number;
  ordered: boolean;
  start: number;
  content: string;
}

function matchListMarker(line: string): ListMarkerMatch | null {
  const trimmed = line.trim();
  if (!trimmed || HR_RE.test(trimmed)) return null;

  const ulMatch = UNORDERED_LIST_RE.exec(line);
  if (ulMatch) {
    return {
      indent: countIndent(ulMatch[1]),
      ordered: false,
      start: 1,
      content: ulMatch[3],
    };
  }

  const olMatch = ORDERED_LIST_RE.exec(line);
  if (olMatch) {
    const start = Number.parseInt(olMatch[2], 10);
    return {
      indent: countIndent(olMatch[1]),
      ordered: true,
      start: Number.isFinite(start) && start > 0 ? start : 1,
      content: olMatch[3],
    };
  }

  return null;
}

function splitTableCells(rawLine: string): string[] {
  const trimmed = rawLine.trim();
  if (!trimmed.includes('|')) return [];

  const cells: string[] = [];
  let current = '';
  let inCode = false;

  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i];
    if (ch === '\\' && trimmed[i + 1] === '|') {
      current += '|';
      i += 1;
      continue;
    }
    if (ch === '`') {
      inCode = !inCode;
      current += ch;
      continue;
    }
    if (ch === '|' && !inCode) {
      cells.push(current);
      current = '';
      continue;
    }
    current += ch;
  }
  cells.push(current);

  if (trimmed.startsWith('|')) {
    cells.shift();
  }
  if (trimmed.endsWith('|') && !trimmed.endsWith('\\|')) {
    cells.pop();
  }

  return cells.map((cell) => cell.trim());
}

function parseTableAlignment(cell: string): MarkdownTableAlign {
  const trimmed = cell.trim();
  const startsColon = trimmed.startsWith(':');
  const endsColon = trimmed.endsWith(':');
  if (startsColon && endsColon) return 'center';
  if (endsColon) return 'right';
  return 'left';
}

function matchTableHeader(
  lines: string[],
  index: number,
): { headerCells: string[]; alignments: MarkdownTableAlign[]; bodyStartIndex: number } | null {
  if (index + 1 >= lines.length) return null;
  const headerLine = lines[index];
  const sepLine = lines[index + 1];
  if (!headerLine.includes('|') || !sepLine.includes('|')) return null;

  const headerTrim = headerLine.trim();
  const sepTrim = sepLine.trim();
  if (
    !headerTrim ||
    !sepTrim ||
    HEADING_RE.test(headerTrim) ||
    HR_RE.test(headerTrim) ||
    headerTrim.startsWith('>') ||
    Boolean(matchFenceOpen(headerLine)) ||
    Boolean(matchListMarker(headerLine))
  ) {
    return null;
  }

  const headerCells = splitTableCells(headerLine);
  if (headerCells.length === 0) return null;
  if (headerCells.length === 1 && !(headerTrim.startsWith('|') && headerTrim.endsWith('|'))) {
    return null;
  }

  const sepCells = splitTableCells(sepLine);
  const isAtEof = index + 1 === lines.length - 1;
  const allDelimiterCellsValid =
    sepCells.length > 0 && sepCells.every((cell) => TABLE_DELIMITER_CELL_RE.test(cell));

  if (allDelimiterCellsValid && (sepCells.length === headerCells.length || (isAtEof && sepCells.length < headerCells.length))) {
    const alignments = headerCells.map((_, cIdx) =>
      cIdx < sepCells.length ? parseTableAlignment(sepCells[cIdx]) : 'left',
    );
    return { headerCells, alignments, bodyStartIndex: index + 2 };
  }

  // Streaming tolerance: partial separator line at EOF (`| ---` / `| :--- | -`)
  if (isAtEof && STREAMING_TABLE_DELIMITER_RE.test(sepTrim)) {
    const alignments: MarkdownTableAlign[] = headerCells.map((_, cIdx) =>
      cIdx < sepCells.length && TABLE_DELIMITER_CELL_RE.test(sepCells[cIdx])
        ? parseTableAlignment(sepCells[cIdx])
        : 'left',
    );
    return { headerCells, alignments, bodyStartIndex: index + 2 };
  }

  return null;
}

function isBlockStarter(lines: string[], index: number): boolean {
  const line = lines[index];
  const trimmed = line.trim();
  if (!trimmed) return true;
  if (matchFenceOpen(line)) return true;
  if (HR_RE.test(trimmed)) return true;
  if (HEADING_RE.test(trimmed)) return true;
  if (trimmed.startsWith('>')) return true;
  if (matchListMarker(line)) return true;
  if (matchTableHeader(lines, index)) return true;
  return false;
}

function parseListBlock(
  lines: string[],
  startIndex: number,
  baseIndent: number,
  options: InlineTokenizeOptions,
  depth: number,
): { block: MarkdownListBlock; nextIndex: number } {
  const first = matchListMarker(lines[startIndex])!;
  const ordered = first.ordered;
  const start = first.start;
  const items: MarkdownListItem[] = [];
  let i = startIndex;

  while (i < lines.length) {
    const rawLine = lines[i];
    const trimmed = rawLine.trim();

    if (!trimmed) {
      let look = i + 1;
      while (look < lines.length && !lines[look].trim()) {
        look += 1;
      }
      if (look >= lines.length) {
        i = look;
        break;
      }
      const nextMarker = matchListMarker(lines[look]);
      if (
        nextMarker &&
        ((nextMarker.indent === baseIndent && nextMarker.ordered === ordered) ||
          nextMarker.indent > baseIndent)
      ) {
        i = look;
        continue;
      }
      break;
    }

    const marker = matchListMarker(rawLine);
    if (marker) {
      if (marker.indent < baseIndent) {
        break;
      }
      if (marker.indent > baseIndent) {
        if (items.length > 0 && depth < MAX_BLOCK_DEPTH) {
          const nested = parseListBlock(lines, i, marker.indent, options, depth + 1);
          const lastItem = items[items.length - 1];
          if (!lastItem.sublists) {
            lastItem.sublists = [];
          }
          lastItem.sublists.push(nested.block);
          i = nested.nextIndex;
          continue;
        }
        // Depth limit fallback: include item at current level instead of dropping content
      } else if (marker.ordered !== ordered) {
        break;
      }

      const taskMatch = TASK_PREFIX_RE.exec(marker.content);
      const checked = taskMatch ? taskMatch[1].toLowerCase() === 'x' : undefined;
      const itemTextLines = [taskMatch ? (taskMatch[2] ?? '') : marker.content];
      i += 1;

      while (i < lines.length) {
        const contLine = lines[i];
        const contTrimmed = contLine.trim();
        if (!contTrimmed) break;
        if (countIndent(contLine) <= baseIndent) break;
        if (isBlockStarter(lines, i)) break;
        itemTextLines.push(contTrimmed);
        i += 1;
      }

      const joined = itemTextLines.join(options.breaks ? '\n' : ' ');
      items.push({
        children: tokenizeMarkdownInline(joined, 0, options),
        ...(checked !== undefined ? { checked } : {}),
      });
      continue;
    }

    break;
  }

  return {
    block: {
      kind: 'list',
      ordered,
      ...(ordered && start !== 1 ? { start } : {}),
      items,
    },
    nextIndex: i,
  };
}

function parseSafeMarkdownLines(
  lines: string[],
  options: InlineTokenizeOptions,
  depth: number,
): MarkdownBlockNode[] {
  const blocks: MarkdownBlockNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    // Fenced code block (with streaming tolerance for unclosed fences)
    const fenceOpen = matchFenceOpen(line);
    if (fenceOpen) {
      const codeLines: string[] = [];
      const closeRe = new RegExp(`^\\s*${fenceOpen.fenceChar}{${fenceOpen.fenceLen},}\\s*$`);
      i += 1;
      let closed = false;
      while (i < lines.length) {
        if (closeRe.test(lines[i])) {
          closed = true;
          i += 1;
          break;
        }
        codeLines.push(lines[i]);
        i += 1;
      }
      blocks.push({
        kind: 'codeblock',
        ...(fenceOpen.language ? { language: fenceOpen.language } : {}),
        text: codeLines.join('\n'),
        ...(!closed ? { unclosed: true } : {}),
      });
      continue;
    }

    // Horizontal rule (---, ***, ___)
    if (HR_RE.test(trimmed)) {
      blocks.push({ kind: 'hr' });
      i += 1;
      continue;
    }

    // Heading (#, ##, ###, ####; clamp h5/h6 to h4)
    const headingMatch = HEADING_RE.exec(trimmed);
    if (headingMatch) {
      const level = Math.min(4, headingMatch[1].length) as 1 | 2 | 3 | 4;
      blocks.push({
        kind: 'heading',
        level,
        children: tokenizeMarkdownInline(headingMatch[2].trim(), 0, options),
      });
      i += 1;
      continue;
    }

    // Blockquote (`> ...`)
    if (trimmed.startsWith('>')) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        const stripped = lines[i].trim().replace(/^>\s?/, '');
        quoteLines.push(stripped);
        i += 1;
      }
      const innerBlocks =
        depth < MAX_BLOCK_DEPTH
          ? parseSafeMarkdownLines(quoteLines, options, depth + 1)
          : [
              {
                kind: 'paragraph' as const,
                children: tokenizeMarkdownInline(
                  quoteLines.join(options.breaks ? '\n' : ' '),
                  0,
                  options,
                ),
              },
            ];
      blocks.push({
        kind: 'blockquote',
        blocks: innerBlocks,
      });
      continue;
    }

    // GFM Table
    const tableMatch = matchTableHeader(lines, i);
    if (tableMatch) {
      const { headerCells, alignments, bodyStartIndex } = tableMatch;
      const colCount = headerCells.length;
      const headers = headerCells.map((cell) => tokenizeMarkdownInline(cell, 0, options));
      const rows: MarkdownInlineNode[][][] = [];
      i = bodyStartIndex;
      while (i < lines.length) {
        const rowLine = lines[i];
        const rowTrim = rowLine.trim();
        if (
          !rowTrim ||
          !rowLine.includes('|') ||
          HR_RE.test(rowTrim) ||
          HEADING_RE.test(rowTrim) ||
          rowTrim.startsWith('>') ||
          Boolean(matchFenceOpen(rowLine))
        ) {
          break;
        }
        const rawCells = splitTableCells(rowLine);
        const normalizedRow = Array.from({ length: colCount }, (_, cIdx) =>
          tokenizeMarkdownInline(rawCells[cIdx] ?? '', 0, options),
        );
        rows.push(normalizedRow);
        i += 1;
      }
      blocks.push({
        kind: 'table',
        headers,
        alignments,
        rows,
      });
      continue;
    }

    // Ordered / Unordered / Task List (supports nesting)
    const listMarker = matchListMarker(line);
    if (listMarker) {
      const parsedList = parseListBlock(lines, i, listMarker.indent, options, depth);
      blocks.push(parsedList.block);
      i = parsedList.nextIndex;
      continue;
    }

    // Paragraph
    const paraLines: string[] = [];
    while (i < lines.length && !isBlockStarter(lines, i)) {
      paraLines.push(lines[i].trim());
      i += 1;
    }
    if (paraLines.length > 0) {
      blocks.push({
        kind: 'paragraph',
        children: tokenizeMarkdownInline(
          paraLines.join(options.breaks ? '\n' : ' '),
          0,
          options,
        ),
      });
    } else {
      // Safety progress guard in case an unexpected line falls through
      i += 1;
    }
  }

  return blocks;
}

/**
 * Parse a safe subset of Markdown into AST nodes (headings h1–h4, bold/italic/strikethrough,
 * nested lists & task lists, blockquotes, horizontal rules, GFM tables, inline/fenced code,
 * and strictly http/https links). Never produces raw HTML strings.
 */
export function parseSafeMarkdown(
  content: string,
  options: ParseSafeMarkdownOptions = {},
): MarkdownBlockNode[] {
  if (typeof content !== 'string' || content.length === 0) {
    return [];
  }
  const lines = content.split(/\r?\n/);
  return parseSafeMarkdownLines(
    lines,
    { breaks: Boolean(options.breaks), insideLink: false },
    0,
  );
}
