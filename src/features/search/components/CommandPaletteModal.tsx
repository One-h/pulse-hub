import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  getSecondaryActionShortcutHint,
  searchCommandPalette,
  type CommandPaletteGroupId,
  type CommandPaletteItem,
} from '../model/commandPalette';
import { isMacPlatform } from '@shared/lib/platformInfo';
import {
  createWorkspaceContentSearchController,
  mergeCommandPaletteContentMatches,
  type WorkspaceContentSearchController,
} from '../model/workspaceContentSearch';
import type { WorkspaceSearchMatchRange } from '@contracts';
import { useI18n } from '@shared/i18n';
import './command-palette.css';

export interface CommandPaletteModalProps {
  open: boolean;
  items: readonly CommandPaletteItem[];
  developerMode: boolean;
  onSearchContent?: (query: string) => Promise<CommandPaletteItem[]>;
  contentItems?: readonly CommandPaletteItem[];
  initialQuery?: string;
  onExecute: (item: CommandPaletteItem, options?: { secondary?: boolean }) => void | Promise<void>;
  onClose: (options?: { restoreFocus?: boolean }) => void;
}

const SearchIcon: React.FC<{ className?: string }> = ({ className }) => (
  <svg
    className={className}
    width="16"
    height="16"
    viewBox="0 0 16 16"
    fill="none"
    aria-hidden="true"
  >
    <circle cx="7.2" cy="7.2" r="4.8" stroke="currentColor" strokeWidth="1.5" />
    <path
      d="M11 11L13.8 13.8"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
    />
  </svg>
);

const GroupIcon: React.FC<{
  group: CommandPaletteGroupId;
  payload?: CommandPaletteItem['payload'];
}> = ({ group, payload }) => {
  const effectiveGroup: CommandPaletteGroupId =
    group === 'contentMatches' && payload?.kind === 'contentMatch'
      ? payload.hit.kind === 'session'
        ? 'sessions'
        : 'artifacts'
      : group;
  switch (effectiveGroup) {
    case 'canvases':
      return (
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <rect x="2" y="2.5" width="5" height="5" rx="1.2" stroke="currentColor" strokeWidth="1.35" />
          <rect x="9" y="2.5" width="5" height="5" rx="1.2" stroke="currentColor" strokeWidth="1.35" />
          <rect x="2" y="9" width="12" height="4.5" rx="1.2" stroke="currentColor" strokeWidth="1.35" />
        </svg>
      );
    case 'sessions':
      return (
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path
            d="M3 3.5C3 2.95 3.45 2.5 4 2.5H12C12.55 2.5 13 2.95 13 3.5V9.5C13 10.05 12.55 10.5 12 10.5H6.6L3.8 13.1C3.48 13.4 3 13.17 3 12.73V3.5Z"
            stroke="currentColor"
            strokeWidth="1.35"
            strokeLinejoin="round"
          />
        </svg>
      );
    case 'artifacts':
      return (
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <circle cx="4" cy="4.2" r="1.7" stroke="currentColor" strokeWidth="1.35" />
          <circle cx="12" cy="4.2" r="1.7" stroke="currentColor" strokeWidth="1.35" />
          <circle cx="8" cy="11.8" r="1.7" stroke="currentColor" strokeWidth="1.35" />
          <path
            d="M5.4 5.2L7.1 10.2M10.6 5.2L8.9 10.2"
            stroke="currentColor"
            strokeWidth="1.25"
            strokeLinecap="round"
          />
        </svg>
      );
    case 'widgets':
      return (
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <rect x="2.2" y="2.5" width="11.6" height="11" rx="2" stroke="currentColor" strokeWidth="1.35" />
          <path d="M2.2 6.2H13.8" stroke="currentColor" strokeWidth="1.25" />
          <circle cx="4.6" cy="4.35" r="0.7" fill="currentColor" />
          <circle cx="6.8" cy="4.35" r="0.7" fill="currentColor" />
        </svg>
      );
    case 'actions':
    case 'contentMatches':
      return (
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path
            d="M8.8 2L4.2 8.7H8L7.2 14L11.8 7.3H8L8.8 2Z"
            stroke="currentColor"
            strokeWidth="1.35"
            strokeLinejoin="round"
          />
        </svg>
      );
  }
};

function renderHighlightedSnippet(
  snippet: string,
  ranges?: readonly WorkspaceSearchMatchRange[],
): React.ReactNode {
  if (!ranges || ranges.length === 0) {
    return snippet;
  }
  const parts: React.ReactNode[] = [];
  let cursor = 0;
  ranges.forEach((range, idx) => {
    const start = Math.max(cursor, Math.min(range.start, snippet.length));
    const end = Math.max(start, Math.min(range.end, snippet.length));
    if (start > cursor) {
      parts.push(snippet.slice(cursor, start));
    }
    if (end > start) {
      parts.push(
        <mark key={`${start}-${end}-${idx}`} className="command-palette-mark">
          {snippet.slice(start, end)}
        </mark>,
      );
    }
    cursor = end;
  });
  if (cursor < snippet.length) {
    parts.push(snippet.slice(cursor));
  }
  return parts;
}

export const CommandPaletteModal: React.FC<CommandPaletteModalProps> = ({
  open,
  items,
  developerMode,
  onSearchContent,
  contentItems,
  initialQuery = '',
  onExecute,
  onClose,
}) => {
  const { t } = useI18n();
  const cp = t.commandPalette;
  const [query, setQuery] = useState(initialQuery);
  const [activeIndex, setActiveIndex] = useState(0);
  const [asyncContentResult, setAsyncContentResult] = useState<{
    query: string;
    items: CommandPaletteItem[];
  }>({ query: '', items: [] });
  const inputRef = useRef<HTMLInputElement | null>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const searchControllerRef = useRef<WorkspaceContentSearchController | null>(null);
  const onSearchContentRef = useRef(onSearchContent);
  onSearchContentRef.current = onSearchContent;
  const secondaryShortcutHint = useMemo(() => getSecondaryActionShortcutHint(isMacPlatform()), []);

  const effectiveContentItems =
    contentItems ?? (asyncContentResult.query === query.trim() ? asyncContentResult.items : []);
  const localSearchResult = useMemo(() => searchCommandPalette(items, query), [items, query]);
  const searchResult = useMemo(
    () => mergeCommandPaletteContentMatches(localSearchResult, effectiveContentItems),
    [effectiveContentItems, localSearchResult],
  );
  const { sections, flatItems } = searchResult;

  useEffect(() => {
    if (!open || contentItems !== undefined) {
      searchControllerRef.current?.dispose();
      searchControllerRef.current = null;
      setAsyncContentResult({ query: '', items: [] });
      return;
    }

    const controller = createWorkspaceContentSearchController<CommandPaletteItem>({
      searcher: async (trimmedQuery) => {
        const fn = onSearchContentRef.current;
        return fn ? fn(trimmedQuery) : [];
      },
      onResult: (hits, resolvedQuery) => {
        setAsyncContentResult({ query: resolvedQuery, items: hits });
      },
    });
    searchControllerRef.current = controller;

    return () => {
      controller.dispose();
      if (searchControllerRef.current === controller) {
        searchControllerRef.current = null;
      }
    };
  }, [contentItems, open]);

  // Reset search query & highlight when opening and focus search input immediately
  useEffect(() => {
    if (!open) return;
    setQuery(initialQuery);
    setActiveIndex(0);
    setAsyncContentResult({ query: '', items: [] });
    searchControllerRef.current?.reset();
    const frameId =
      typeof window !== 'undefined'
        ? window.requestAnimationFrame(() => {
            inputRef.current?.focus();
            inputRef.current?.select();
          })
        : null;
    inputRef.current?.focus();
    return () => {
      if (frameId !== null && typeof window !== 'undefined') {
        window.cancelAnimationFrame(frameId);
      }
    };
  }, [initialQuery, open]);

  // Clamp activeIndex whenever result list length changes
  useEffect(() => {
    if (flatItems.length === 0) {
      setActiveIndex(0);
      return;
    }
    setActiveIndex((prev) => (prev >= flatItems.length ? 0 : prev));
  }, [flatItems.length]);

  // Keep highlighted row visible in scrollable viewport when navigating with keyboard
  useEffect(() => {
    if (!open || flatItems.length === 0) return;
    const activeEl = itemRefs.current[activeIndex];
    if (activeEl && typeof activeEl.scrollIntoView === 'function') {
      activeEl.scrollIntoView({ block: 'nearest' });
    }
  }, [activeIndex, flatItems.length, open]);

  if (!open) {
    return null;
  }

  const activeItem = flatItems[activeIndex] ?? null;
  const hasSecondaryActive = Boolean(activeItem?.supportsSecondaryAction);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.nativeEvent.isComposing) return;

    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onClose({ restoreFocus: true });
      return;
    }

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (flatItems.length > 0) {
        setActiveIndex((prev) => (prev + 1) % flatItems.length);
      }
      return;
    }

    if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (flatItems.length > 0) {
        setActiveIndex((prev) => (prev - 1 + flatItems.length) % flatItems.length);
      }
      return;
    }

    if (e.key === 'Home') {
      if (flatItems.length > 0 && document.activeElement !== inputRef.current) {
        e.preventDefault();
        setActiveIndex(0);
      }
      return;
    }

    if (e.key === 'End') {
      if (flatItems.length > 0 && document.activeElement !== inputRef.current) {
        e.preventDefault();
        setActiveIndex(flatItems.length - 1);
      }
      return;
    }

    if (e.key === 'Enter' && activeItem) {
      e.preventDefault();
      e.stopPropagation();
      const secondary = Boolean((e.metaKey || e.ctrlKey) && activeItem.supportsSecondaryAction);
      void onExecute(activeItem, { secondary });
    }
  };

  let runningFlatIdx = 0;

  return (
    <div
      className="modal-backdrop command-palette-backdrop"
      data-testid="command-palette-backdrop"
      onClick={() => onClose({ restoreFocus: true })}
      onKeyDown={handleKeyDown}
    >
      <div
        className="command-palette-modal"
        role="dialog"
        aria-modal="true"
        aria-label={cp.dialogAria}
        data-testid="command-palette-modal"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="command-palette-search-bar">
          <SearchIcon className="command-palette-search-icon" />
          <input
            ref={inputRef}
            type="text"
            className="command-palette-input"
            data-testid="command-palette-input"
            role="combobox"
            aria-expanded="true"
            aria-autocomplete="list"
            aria-controls="command-palette-listbox"
            aria-activedescendant={activeItem ? `cmd-opt-${activeItem.id}` : undefined}
            aria-label={cp.inputAria}
            placeholder={cp.inputPlaceholder}
            value={query}
            onChange={(e) => {
              const nextValue = e.target.value;
              setQuery(nextValue);
              setActiveIndex(0);
              searchControllerRef.current?.schedule(nextValue);
            }}
            spellCheck={false}
            autoComplete="off"
          />
          {query.length > 0 && (
            <button
              type="button"
              className="command-palette-clear-btn"
              data-testid="command-palette-clear"
              aria-label={cp.clearQueryAria}
              onClick={() => {
                setQuery('');
                setActiveIndex(0);
                searchControllerRef.current?.reset();
                inputRef.current?.focus();
              }}
            >
              ✕
            </button>
          )}
          <kbd className="command-palette-esc-kbd">Esc</kbd>
        </div>

        <div
          id="command-palette-listbox"
          className="command-palette-results"
          role="listbox"
          aria-label={cp.resultsAria}
          data-testid="command-palette-results"
        >
          {sections.length === 0 ? (
            <div className="command-palette-empty" data-testid="command-palette-empty">
              <div className="command-palette-empty-title">{cp.emptyTitle}</div>
              <div className="command-palette-empty-hint">{cp.emptyHint}</div>
            </div>
          ) : (
            sections.map((section) => (
              <div
                key={section.group}
                className="command-palette-group"
                role="group"
                aria-label={cp.groupLabels[section.group]}
                data-testid={`command-palette-group-${section.group}`}
              >
                <div className="command-palette-group-header">
                  <span>{cp.groupLabels[section.group]}</span>
                  <span className="command-palette-group-count">{section.items.length}</span>
                </div>

                {section.items.map((item) => {
                  const idx = runningFlatIdx;
                  runningFlatIdx += 1;
                  const isActive = idx === activeIndex;

                  return (
                    <button
                      key={item.id}
                      id={`cmd-opt-${item.id}`}
                      ref={(el) => {
                        itemRefs.current[idx] = el;
                      }}
                      type="button"
                      role="option"
                      aria-selected={isActive}
                      data-testid="command-palette-item"
                      data-item-id={item.id}
                      data-item-group={item.group}
                      data-active={isActive ? 'true' : 'false'}
                      className={`command-palette-item ${isActive ? 'is-active' : ''}`}
                      onMouseEnter={() => setActiveIndex(idx)}
                      onClick={() => void onExecute(item, { secondary: false })}
                    >
                      <span className="command-palette-item-main">
                        <span className="command-palette-item-icon">
                          <GroupIcon group={item.group} payload={item.payload} />
                        </span>
                        <span className="command-palette-item-text">
                          <span className="command-palette-item-title-row">
                            <span className="command-palette-item-title">{item.title}</span>
                            {item.group === 'contentMatches' && item.secondaryBadge && (
                              <span className="command-palette-kind-pill">
                                {item.secondaryBadge}
                              </span>
                            )}
                          </span>
                          {item.snippet ? (
                            <span
                              className="command-palette-item-snippet"
                              data-testid="command-palette-item-snippet"
                            >
                              {renderHighlightedSnippet(item.snippet, item.matchRanges)}
                            </span>
                          ) : (
                            item.subtitle && (
                              <span className="command-palette-item-sub">{item.subtitle}</span>
                            )
                          )}
                          {developerMode && item.devMeta && (
                            <span
                              className="command-palette-item-dev"
                              data-testid="command-palette-item-dev-meta"
                            >
                              {item.devMeta}
                            </span>
                          )}
                        </span>
                      </span>

                      <span className="command-palette-item-right">
                        {item.supportsSecondaryAction && item.secondaryActionLabel && (
                          <span
                            role="button"
                            tabIndex={-1}
                            className="command-palette-secondary-btn"
                            data-testid="command-palette-secondary-btn"
                            title={`${item.secondaryActionLabel} (${secondaryShortcutHint})`}
                            onClick={(e) => {
                              e.stopPropagation();
                              void onExecute(item, { secondary: true });
                            }}
                          >
                            <span>⤢ {item.secondaryActionLabel}</span>
                          </span>
                        )}
                        {item.badge && (
                          <span
                            className={`command-palette-badge ${
                              item.badgeTone ? `tone-${item.badgeTone}` : ''
                            }`}
                          >
                            {item.badge}
                          </span>
                        )}
                        {item.shortcutHint && (
                          <kbd className="command-palette-kbd">{item.shortcutHint}</kbd>
                        )}
                      </span>
                    </button>
                  );
                })}
              </div>
            ))
          )}
        </div>

        <div className="command-palette-footer">
          <div className="command-palette-footer-hints">
            <span className="command-palette-footer-hint">
              <kbd className="command-palette-kbd">↑↓</kbd>
              <span>{cp.footerNavigate}</span>
            </span>
            <span className="command-palette-footer-hint">
              <kbd className="command-palette-kbd">↵</kbd>
              <span>{cp.footerExecute}</span>
            </span>
            {hasSecondaryActive && (
              <span className="command-palette-footer-hint">
                <kbd className="command-palette-kbd">{secondaryShortcutHint}</kbd>
                <span>{cp.footerSecondaryFocus}</span>
              </span>
            )}
            <span className="command-palette-footer-hint">
              <kbd className="command-palette-kbd">Esc</kbd>
              <span>{cp.footerClose}</span>
            </span>
          </div>
        </div>
      </div>
    </div>
  );
};
