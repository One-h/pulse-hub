import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { createInitialAcpRuntimeState } from '../src/canvas-runtime/acpSessionTimeline';
import { AcpDrawer } from '../src/components/AcpDrawer';
import { AcpFocusModal } from '../src/components/AcpFocusModal';
import { AcpAssistantMessageBlock } from '../src/components/AcpTimelineBlock';
import { SafeMarkdownView } from '../src/components/MarkdownContent';
import {
  parseSafeMarkdown,
  sanitizeMarkdownUrl,
  tokenizeMarkdownInline,
} from '../src/components/safeMarkdown';
import { I18nProvider, getDictionary } from '../src/i18n';

const CJK_RE = /[\u4e00-\u9fff]/;

const FULL_MARKDOWN_SAMPLE = [
  '# Release Summary',
  '## Architecture Overview',
  '### Module Status',
  '#### Verification Notes',
  '',
  'Implemented **AST rendering**, *italic emphasis*, ***bold italic***, ~~deprecated API~~, and `inline_code_token` with snake_case my_var_name.',
  '',
  '- [x] Support nested & task lists',
  '  - Nested unordered bullet with [Pulse Hub](https://github.com/One-h/pulse-hub)',
  '  - [ ] Pending sub-task verification',
  '- Normal bullet item',
  '  1. First ordered sub-step',
  '  2. Second ordered sub-step',
  '',
  '1. Step alpha',
  '2. Step beta',
  '',
  '> Quote line one',
  '> - Quoted checklist insight',
  '',
  '---',
  '',
  '```typescript',
  'export function greet(name: string): string {',
  '  return `Hello, ${name}`;',
  '}',
  '```',
  '',
  '| Module | Status | Type | Notes |',
  '| :--- | :---: | ---: | --- |',
  '| parser | **Ready** | `AST` | Zero HTML \\| Safe |',
  '| table | `Done` | `string | number` | [Docs](https://example.com/docs_(v2)) |',
].join('\n');

describe('L1: Safe Markdown AST Parser (GFM Tables, Code Blocks, Nested/Task Lists, HR)', () => {
  it('parses h1-h4, inline emphasis/strike/code, nested & task lists, blockquotes, hr, code blocks, and GFM tables', () => {
    const blocks = parseSafeMarkdown(FULL_MARKDOWN_SAMPLE, { breaks: true });

    const headings = blocks.filter((b) => b.kind === 'heading');
    expect(headings.map((h) => h.level)).toEqual([1, 2, 3, 4]);

    // Ensure snake_case stays plain text rather than italic
    const para = blocks.find((b) => b.kind === 'paragraph');
    expect(para?.kind).toBe('paragraph');
    if (para?.kind === 'paragraph') {
      expect(para.children.some((n) => n.kind === 'strike')).toBe(true);
      expect(para.children.some((n) => n.kind === 'bold')).toBe(true);
      expect(para.children.some((n) => n.kind === 'italic')).toBe(true);
      expect(para.children.some((n) => n.kind === 'text' && n.text.includes('my_var_name'))).toBe(
        true,
      );
    }

    const lists = blocks.filter((b) => b.kind === 'list');
    expect(lists).toHaveLength(2);
    const taskList = lists[0]!;
    expect(taskList.ordered).toBe(false);
    expect(taskList.items[0]?.checked).toBe(true);
    expect(taskList.items[0]?.sublists).toHaveLength(1);
    expect(taskList.items[0]?.sublists?.[0]?.items[1]?.checked).toBe(false);
    expect(taskList.items[1]?.checked).toBeUndefined();
    expect(taskList.items[1]?.sublists?.[0]?.ordered).toBe(true);

    const quote = blocks.find((b) => b.kind === 'blockquote');
    expect(quote?.kind).toBe('blockquote');
    if (quote?.kind === 'blockquote') {
      expect(quote.blocks.some((b) => b.kind === 'paragraph')).toBe(true);
      expect(quote.blocks.some((b) => b.kind === 'list')).toBe(true);
    }

    expect(blocks.some((b) => b.kind === 'hr')).toBe(true);

    const codeblock = blocks.find((b) => b.kind === 'codeblock');
    expect(codeblock).toEqual({
      kind: 'codeblock',
      language: 'typescript',
      text: 'export function greet(name: string): string {\n  return `Hello, ${name}`;\n}',
    });

    const table = blocks.find((b) => b.kind === 'table');
    expect(table?.kind).toBe('table');
    if (table?.kind === 'table') {
      expect(table.alignments).toEqual(['left', 'center', 'right', 'left']);
      expect(table.headers).toHaveLength(4);
      expect(table.rows).toHaveLength(2);
      // Verify pipe inside inline code (`string | number`) did not split into an extra cell
      expect(table.rows[1]?.[2]?.[0]).toEqual({ kind: 'code', text: 'string | number' });
      expect(table.rows[1]?.[3]?.[0]).toEqual({
        kind: 'link',
        label: 'Docs',
        href: 'https://example.com/docs_(v2)',
      });
    }
  });

  it('degrades unclosed streaming Markdown chunks gracefully without throwing or corrupting subsequent blocks', () => {
    const unclosedCode = parseSafeMarkdown('Intro text\n\n```rust\nfn main() {\n  println!("hi");');
    expect(unclosedCode).toHaveLength(2);
    expect(unclosedCode[1]).toEqual({
      kind: 'codeblock',
      language: 'rust',
      text: 'fn main() {\n  println!("hi");',
      unclosed: true,
    });

    const unclosedInline = parseSafeMarkdown(
      'Checking **bold_half and `code_half and ~~strike_half and [link](https://ex',
    );
    expect(unclosedInline).toHaveLength(1);
    expect(unclosedInline[0]?.kind).toBe('paragraph');

    const partialSepTable = parseSafeMarkdown('| Col A | Col B |\n| ---');
    expect(partialSepTable).toHaveLength(1);
    expect(partialSepTable[0]?.kind).toBe('table');
    if (partialSepTable[0]?.kind === 'table') {
      expect(partialSepTable[0].headers).toHaveLength(2);
      expect(partialSepTable[0].rows).toEqual([]);
    }

    const partialRowTable = parseSafeMarkdown('| Col A | Col B |\n| --- | --- |\n| val1 | ');
    expect(partialRowTable).toHaveLength(1);
    if (partialRowTable[0]?.kind === 'table') {
      expect(partialRowTable[0].rows).toHaveLength(1);
      expect(partialRowTable[0].rows[0]).toHaveLength(2);
    }

    // Streaming fuzz across every prefix length of FULL_MARKDOWN_SAMPLE must never throw
    for (let len = 0; len <= FULL_MARKDOWN_SAMPLE.length; len += 3) {
      const prefix = FULL_MARKDOWN_SAMPLE.slice(0, len);
      expect(() => parseSafeMarkdown(prefix, { breaks: true })).not.toThrow();
    }
  });

  it('handles inline code inside bold/italic and bare https autolinks safely', () => {
    const nodes = tokenizeMarkdownInline(
      '**Use `a * b` safely** and see https://github.com/One-h/pulse-hub.',
    );
    expect(nodes.some((n) => n.kind === 'bold')).toBe(true);
    const linkNode = nodes.find((n) => n.kind === 'link');
    expect(linkNode).toEqual({
      kind: 'link',
      label: 'https://github.com/One-h/pulse-hub',
      href: 'https://github.com/One-h/pulse-hub',
    });
  });
});

describe('L2: ACP Markdown XSS, Protocol Sanitization & 0 FPS Contract', () => {
  it('escapes raw HTML tags and downgrades javascript:/data:/vbscript:/file: links to plain text', () => {
    expect(sanitizeMarkdownUrl('javascript:alert(1)')).toBeNull();
    expect(sanitizeMarkdownUrl('java\tscript:alert(1)')).toBeNull();
    expect(sanitizeMarkdownUrl('data:text/html,<script>alert(1)</script>')).toBeNull();
    expect(sanitizeMarkdownUrl('vbscript:msgbox(1)')).toBeNull();
    expect(sanitizeMarkdownUrl('file:///etc/passwd')).toBeNull();
    expect(sanitizeMarkdownUrl('<https://pulse.example.com/path>')).toBe(
      'https://pulse.example.com/path',
    );

    const malicious = [
      '<script>alert("xss")</script>',
      '<img src=x onerror=alert(1)>',
      '<svg onload=alert(2)>',
      '[evil js](javascript:alert(3))',
      '[evil tab](java\tscript:alert(4))',
      '![evil svg](data:image/svg+xml,<svg onload=alert(5)>)',
      '[safe](https://github.com/One-h/pulse-hub)',
    ].join('\n');

    const enHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'en-US' },
        React.createElement(AcpAssistantMessageBlock, { text: malicious }),
      ),
    );

    expect(enHtml).not.toContain('<script');
    expect(enHtml).not.toContain('<img');
    expect(enHtml).not.toContain('<svg');
    expect(enHtml).not.toContain('javascript:');
    expect(enHtml).not.toContain('data:image/svg+xml');
    expect(enHtml).toContain('&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;');
    expect(enHtml).toContain('class="ph-md-blocked-link"');
    expect(enHtml).toContain('Unsafe link blocked');
    expect(enHtml).toContain('href="https://github.com/One-h/pulse-hub"');
    expect(enHtml).toContain('target="_blank"');
    expect(enHtml).toContain('rel="noopener noreferrer"');
    expect(enHtml).not.toMatch(CJK_RE);
  });

  it('enforces 0 FPS idle safety and zero unsafe DOM injection across Markdown modules', () => {
    const files = [
      'src/components/safeMarkdown.ts',
      'src/components/MarkdownContent.tsx',
      'src/components/AcpTimelineBlock.tsx',
    ];
    for (const rel of files) {
      const src = fs.readFileSync(path.join(process.cwd(), rel), 'utf8');
      expect(src).not.toContain('dangerouslySetInnerHTML');
      expect(src).not.toContain('requestAnimationFrame');
      expect(src).not.toContain('setInterval');
      expect(src).not.toMatch(/\beval\s*\(/);
      expect(src).not.toContain('new Function');
    }

    const mdCss = fs.readFileSync(path.join(process.cwd(), 'src/styles/markdown.css'), 'utf8');
    expect(mdCss).not.toMatch(/\banimation\s*:/);
    expect(mdCss).toContain('--ph-surface');
    expect(mdCss).toContain('--ph-text-primary');
    expect(mdCss).toContain('--ph-accent');
  });
});

describe('L1: AcpAssistantMessageBlock, Focus Modal & AcpDrawer Bilingual Rendering', () => {
  it('renders rich Markdown consistently in AcpAssistantMessageBlock, AcpFocusModal, and AcpDrawer with React.memo intact', () => {
    const memoType = Symbol.for('react.memo');
    expect((AcpAssistantMessageBlock as unknown as { $$typeof?: symbol }).$$typeof).toBe(memoType);
    expect((SafeMarkdownView as unknown as { $$typeof?: symbol }).$$typeof).toBe(memoType);

    const zhHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'zh-CN' },
        React.createElement(AcpAssistantMessageBlock, { text: FULL_MARKDOWN_SAMPLE }),
      ),
    );
    expect(zhHtml).toContain('<h1 class="ph-md-h1">Release Summary</h1>');
    expect(zhHtml).toContain('<h4 class="ph-md-h4">Verification Notes</h4>');
    expect(zhHtml).toContain('<del class="ph-md-del">deprecated API</del>');
    expect(zhHtml).toContain('<hr class="ph-md-hr"/>');
    expect(zhHtml).toContain('class="ph-md-table"');
    expect(zhHtml).toContain('data-lang="typescript"');
    expect(zhHtml).toContain('data-testid="md-code-copy-btn"');
    expect(zhHtml).toContain('复制');
    expect(zhHtml).toContain('type="checkbox"');

    const enHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'en-US' },
        React.createElement(AcpAssistantMessageBlock, { text: FULL_MARKDOWN_SAMPLE }),
      ),
    );
    expect(enHtml).toContain('Copy');
    expect(enHtml).not.toMatch(CJK_RE);

    // Verify Focus Modal and AcpDrawer also render Markdown assistant blocks cleanly in en-US
    const runtime = {
      ...createInitialAcpRuntimeState('done'),
      items: [
        { id: 'u1', kind: 'user' as const, text: 'Show summary', ts: 1000 },
        { id: 'a1', kind: 'assistant' as const, text: FULL_MARKDOWN_SAMPLE, ts: 1001 },
      ],
    };

    const focusEnHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'en-US' },
        React.createElement(AcpFocusModal, {
          session: {
            sessionId: 'sess-md-1',
            canvasId: 'default',
            title: 'Markdown Focus',
            engine: 'claude',
            cwd: '/tmp/repo',
            status: 'done',
            x: 80,
            y: 80,
            w: 360,
            h: 280,
            zIndex: 1,
            visible: true,
            createdAt: 1000,
            updatedAt: 1001,
          },
          runtime,
          onClose: vi.fn(),
          onSendPrompt: vi.fn(),
          onCancelTurn: vi.fn(),
          onRespondPermission: vi.fn(),
          onRemoveQueuedPrompt: vi.fn(),
        }),
      ),
    );
    expect(focusEnHtml).toContain('class="ph-md-table"');
    expect(focusEnHtml).toContain('data-testid="md-code-copy-btn"');
    expect(focusEnHtml).not.toMatch(CJK_RE);

    const drawerEnHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'en-US' },
        React.createElement(AcpDrawer, {
          open: true,
          runtime: null,
          agents: [],
          agentPref: { selectedId: 'claude', customCommand: '', customArgs: '' },
          targetWidget: null,
          activeCanvasId: 'default',
          activeCanvasName: 'Default Canvas',
          acpSessions: [],
          onClearTarget: vi.fn(),
          onChangeAgentPref: vi.fn(),
          onOpenSettings: vi.fn(),
          onClose: vi.fn(),
        }),
      ),
    );
    expect(drawerEnHtml).not.toMatch(CJK_RE);

    const zhMd = getDictionary('zh-CN').markdown;
    const enMd = getDictionary('en-US').markdown;
    expect(zhMd.codeCopyBtn).toBe('复制');
    expect(zhMd.codeCopiedBtn).toBe('已复制');
    expect(enMd.codeCopyBtn).toBe('Copy');
    expect(enMd.codeCopiedBtn).toBe('Copied');
    expect(enMd.codeCopyAria('rust')).not.toMatch(CJK_RE);
    expect(enMd.codeCopiedAria('rust')).not.toMatch(CJK_RE);
    expect(enMd.externalLinkTitle('https://example.com')).not.toMatch(CJK_RE);
  });
});
