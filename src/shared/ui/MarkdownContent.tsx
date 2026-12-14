import React, { useEffect, useMemo, useRef, useState } from 'react';
import { copyTextToClipboard } from '../lib/clipboard';
import {
  isSafeExternalUrl,
  isTauriDesktopRuntimeFromBridge as isTauriDesktopRuntime,
  openExternalUrlFromBridge as openExternalUrl,
} from '../lib/externalUrl';
import { useI18n, type LocaleDictionary } from '../i18n';
import {
  parseSafeMarkdown,
  tokenizeMarkdownInline,
  type MarkdownBlockNode,
  type MarkdownInlineNode,
  type MarkdownListBlock,
} from './safeMarkdown';
import './markdown.css';

export type SafeMarkdownVariant = 'acp' | 'schema';

export interface SafeMarkdownViewProps {
  content: string;
  variant?: SafeMarkdownVariant;
  className?: string;
  breaks?: boolean;
}

const CODE_COPY_FEEDBACK_MS = 1800;

interface VariantClasses {
  root: string;
  headingPrefix: string;
  paragraph: string;
  blockquote: string;
  hr: string;
  list: string;
  ol: string;
  ul: string;
  listItem: string;
  inlineCode: string;
  del: string;
  link: string;
  blockedLink: string;
  codeblock: string;
  pre: string;
}

const ACP_CLASSES: VariantClasses = {
  root: 'ph-md-root',
  headingPrefix: 'ph-md-h',
  paragraph: 'ph-md-p',
  blockquote: 'ph-md-quote',
  hr: 'ph-md-hr',
  list: 'ph-md-list',
  ol: 'ph-md-ol',
  ul: 'ph-md-ul',
  listItem: 'ph-md-li',
  inlineCode: 'ph-md-code',
  del: 'ph-md-del',
  link: 'ph-md-link',
  blockedLink: 'ph-md-blocked-link',
  codeblock: 'ph-md-codeblock',
  pre: 'ph-md-pre',
};

const SCHEMA_CLASSES: VariantClasses = {
  root: 'schema-markdown-block',
  headingPrefix: 'schema-md-h',
  paragraph: 'schema-md-p',
  blockquote: 'schema-md-quote',
  hr: 'schema-md-hr',
  list: 'schema-md-list',
  ol: 'schema-md-ol',
  ul: 'schema-md-ul',
  listItem: 'schema-md-li',
  inlineCode: 'schema-md-code',
  del: 'schema-md-del',
  link: 'schema-md-link',
  blockedLink: 'schema-md-blocked-link',
  codeblock: 'schema-md-codeblock',
  pre: 'schema-md-pre',
};

type MarkdownLabels = LocaleDictionary['markdown'];

const MarkdownCodeBlock = React.memo<{
  language?: string;
  text: string;
  unclosed?: boolean;
  cls: VariantClasses;
  labels: MarkdownLabels;
}>(function MarkdownCodeBlock({ language, text, unclosed, cls, labels }) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    setCopied(false);
  }, [text]);

  const handleCopy = async (e: React.MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    const ok = await copyTextToClipboard(text);
    if (!ok) return;
    setCopied(true);
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
    }
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      setCopied(false);
    }, CODE_COPY_FEEDBACK_MS);
  };

  return (
    <div
      className={cls.codeblock}
      data-lang={language || undefined}
      data-streaming={unclosed ? 'true' : undefined}
    >
      <div className="ph-md-code-header">
        <span className="ph-md-code-lang">{language || labels.codeBlockFallbackLang}</span>
        <button
          type="button"
          className={`ph-md-code-copy-btn ${copied ? 'is-copied' : ''}`}
          data-testid="md-code-copy-btn"
          data-copied={copied ? 'true' : 'false'}
          title={copied ? labels.codeCopiedTitle : labels.codeCopyTitle}
          aria-label={copied ? labels.codeCopiedAria(language) : labels.codeCopyAria(language)}
          disabled={text.length === 0}
          onPointerDown={(e) => e.stopPropagation()}
          onDoubleClick={(e) => e.stopPropagation()}
          onClick={(e) => void handleCopy(e)}
        >
          {copied ? (
            <svg className="ph-md-code-copy-icon" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path
                d="M3.25 8.5 6.5 11.75 12.75 4.5"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          ) : (
            <svg className="ph-md-code-copy-icon" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <rect
                x="5.5"
                y="5.5"
                width="8"
                height="8"
                rx="1.25"
                stroke="currentColor"
                strokeWidth="1.25"
              />
              <path
                d="M3.5 10.5H3A1.25 1.25 0 0 1 1.75 9.25v-6A1.25 1.25 0 0 1 3 2h6A1.25 1.25 0 0 1 10.25 3.25v.5"
                stroke="currentColor"
                strokeWidth="1.25"
                strokeLinecap="round"
              />
            </svg>
          )}
          <span>{copied ? labels.codeCopiedBtn : labels.codeCopyBtn}</span>
        </button>
      </div>
      <pre className={cls.pre}>
        <code>{text}</code>
      </pre>
    </div>
  );
});

function renderInlineNodes(
  nodes: MarkdownInlineNode[],
  keyPrefix: string,
  variant: SafeMarkdownVariant,
  cls: VariantClasses,
  labels: MarkdownLabels,
): React.ReactNode[] {
  return nodes.map((node, nodeIdx) => {
    const key = `${keyPrefix}-n${nodeIdx}`;
    switch (node.kind) {
      case 'text':
        return <React.Fragment key={key}>{node.text}</React.Fragment>;
      case 'linebreak':
        return <br key={key} />;
      case 'bold':
        return (
          <strong key={key}>
            {renderInlineNodes(node.children, key, variant, cls, labels)}
          </strong>
        );
      case 'italic':
        return (
          <em key={key}>
            {renderInlineNodes(node.children, key, variant, cls, labels)}
          </em>
        );
      case 'strike':
        return (
          <del key={key} className={cls.del}>
            {renderInlineNodes(node.children, key, variant, cls, labels)}
          </del>
        );
      case 'code':
        return (
          <code key={key} className={cls.inlineCode}>
            {node.text}
          </code>
        );
      case 'link': {
        const labelNodes = tokenizeMarkdownInline(node.label, 0, { insideLink: true });
        return (
          <a
            key={key}
            className={cls.link}
            data-testid="md-external-link"
            href={node.href}
            target="_blank"
            rel="noopener noreferrer"
            title={variant === 'acp' ? labels.externalLinkTitle(node.href) : undefined}
            onPointerDown={(e) => e.stopPropagation()}
            onDoubleClick={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              if (!isSafeExternalUrl(node.href)) {
                e.preventDefault();
                return;
              }
              if (isTauriDesktopRuntime()) {
                e.preventDefault();
                void openExternalUrl(node.href);
              }
            }}
          >
            {renderInlineNodes(labelNodes, `${key}-lbl`, variant, cls, labels)}
          </a>
        );
      }
      case 'blocked-link':
        return (
          <span
            key={key}
            className={cls.blockedLink}
            title={variant === 'schema' ? 'Unsafe URL blocked' : labels.blockedLinkTitle}
          >
            {node.label}
          </span>
        );
    }
  });
}

function renderListBlock(
  listNode: MarkdownListBlock,
  keyPrefix: string,
  nested: boolean,
  variant: SafeMarkdownVariant,
  cls: VariantClasses,
  labels: MarkdownLabels,
): React.ReactNode {
  const listClass = [
    cls.list,
    listNode.ordered ? cls.ol : cls.ul,
    nested ? 'is-nested' : '',
  ]
    .filter(Boolean)
    .join(' ');

  const children = listNode.items.map((item, itemIdx) => {
    const itemKey = `${keyPrefix}-li${itemIdx}`;
    const isTask = typeof item.checked === 'boolean';
    const itemClass = [cls.listItem, isTask ? 'is-task' : ''].filter(Boolean).join(' ');
    const inlineContent = renderInlineNodes(item.children, itemKey, variant, cls, labels);

    return (
      <li key={itemKey} className={itemClass}>
        {isTask ? (
          <span className="ph-md-task-row">
            <input
              type="checkbox"
              className="ph-md-task-checkbox"
              checked={item.checked}
              readOnly
              tabIndex={-1}
              aria-hidden="true"
            />
            <span className={`ph-md-task-text ${item.checked ? 'is-checked' : ''}`}>
              {inlineContent}
            </span>
          </span>
        ) : (
          inlineContent
        )}
        {item.sublists?.map((sublist, subIdx) =>
          renderListBlock(sublist, `${itemKey}-sub${subIdx}`, true, variant, cls, labels),
        )}
      </li>
    );
  });

  if (listNode.ordered) {
    return (
      <ol
        key={keyPrefix}
        className={listClass}
        start={listNode.start && listNode.start !== 1 ? listNode.start : undefined}
      >
        {children}
      </ol>
    );
  }
  return (
    <ul key={keyPrefix} className={listClass}>
      {children}
    </ul>
  );
}

function renderBlockNodes(
  nodes: MarkdownBlockNode[],
  keyPrefix: string,
  variant: SafeMarkdownVariant,
  cls: VariantClasses,
  labels: MarkdownLabels,
): React.ReactNode[] {
  return nodes.map((node, nodeIdx) => {
    const key = `${keyPrefix}-b${nodeIdx}`;
    switch (node.kind) {
      case 'heading': {
        const headingClass = `${cls.headingPrefix}${node.level}`;
        const content = renderInlineNodes(node.children, key, variant, cls, labels);
        if (node.level === 1) return <h1 key={key} className={headingClass}>{content}</h1>;
        if (node.level === 2) return <h2 key={key} className={headingClass}>{content}</h2>;
        if (node.level === 3) return <h3 key={key} className={headingClass}>{content}</h3>;
        return <h4 key={key} className={headingClass}>{content}</h4>;
      }
      case 'paragraph':
        return (
          <p key={key} className={cls.paragraph}>
            {renderInlineNodes(node.children, key, variant, cls, labels)}
          </p>
        );
      case 'blockquote':
        return (
          <blockquote key={key} className={cls.blockquote}>
            {renderBlockNodes(node.blocks, `${key}-q`, variant, cls, labels)}
          </blockquote>
        );
      case 'hr':
        return <hr key={key} className={cls.hr} />;
      case 'codeblock':
        return (
          <MarkdownCodeBlock
            key={key}
            language={node.language}
            text={node.text}
            unclosed={node.unclosed}
            cls={cls}
            labels={labels}
          />
        );
      case 'list':
        return renderListBlock(node, key, false, variant, cls, labels);
      case 'table':
        return (
          <div key={key} className="ph-md-table-wrap">
            <table className="ph-md-table">
              <thead>
                <tr>
                  {node.headers.map((cell, colIdx) => (
                    <th
                      key={`${key}-th${colIdx}`}
                      style={{ textAlign: node.alignments[colIdx] ?? 'left' }}
                    >
                      {renderInlineNodes(cell, `${key}-th${colIdx}`, variant, cls, labels)}
                    </th>
                  ))}
                </tr>
              </thead>
              {node.rows.length > 0 && (
                <tbody>
                  {node.rows.map((row, rowIdx) => (
                    <tr key={`${key}-tr${rowIdx}`}>
                      {row.map((cell, colIdx) => (
                        <td
                          key={`${key}-td${rowIdx}-${colIdx}`}
                          style={{ textAlign: node.alignments[colIdx] ?? 'left' }}
                        >
                          {renderInlineNodes(
                            cell,
                            `${key}-td${rowIdx}-${colIdx}`,
                            variant,
                            cls,
                            labels,
                          )}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              )}
            </table>
          </div>
        );
    }
  });
}

export interface SafeInlineTextProps {
  text: string;
  variant?: SafeMarkdownVariant;
  breaks?: boolean;
}

export const SafeInlineText: React.FC<SafeInlineTextProps> = React.memo(
  function SafeInlineText({ text, variant = 'schema', breaks = false }) {
    const { t } = useI18n();
    const cls = variant === 'schema' ? SCHEMA_CLASSES : ACP_CLASSES;
    const inlineNodes = useMemo(
      () => tokenizeMarkdownInline(text, 0, { breaks }),
      [text, breaks],
    );
    return <>{renderInlineNodes(inlineNodes, 'inl', variant, cls, t.markdown)}</>;
  },
);

export const SafeMarkdownView: React.FC<SafeMarkdownViewProps> = React.memo(
  function SafeMarkdownView({ content, variant = 'acp', className, breaks }) {
    const { t } = useI18n();
    const effectiveBreaks = breaks ?? (variant === 'acp');
    const cls = variant === 'schema' ? SCHEMA_CLASSES : ACP_CLASSES;
    const nodes = useMemo(
      () => parseSafeMarkdown(content, { breaks: effectiveBreaks }),
      [content, effectiveBreaks],
    );

    const rootClass = [cls.root, className].filter(Boolean).join(' ');
    return (
      <div className={rootClass}>
        {renderBlockNodes(nodes, 'md', variant, cls, t.markdown)}
      </div>
    );
  },
);
