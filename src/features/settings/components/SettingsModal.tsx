import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { DesktopSettings, EdgeDirection, EdgeSummonSlot } from '@contracts';
import { useI18n } from '@shared/i18n';
import { useDeveloperMode } from '@shared/lib/developerMode';
import { getSettingsTabGroups } from './tabRegistry';
import type { SettingsModalProps, SettingsTab, SettingsTabContext } from '@shared/ui/settings-kit';
import './settings.css';

const EMPTY_EDGE_ERRORS: Partial<Record<EdgeDirection, string>> = {};

export const SettingsModal: React.FC<SettingsModalProps> = (props) => {
  const {
    open,
    tab,
    edgeErrors = EMPTY_EDGE_ERRORS,
    developerMode,
    onSelectTab,
    onUpdateDesktopSettings,
    onClose,
  } = props;
  const { resolvedLocale, t } = useI18n();
  const isDevMode = useDeveloperMode(developerMode);
  const sm = t.settingsModal;
  const [savingDesktop, setSavingDesktop] = useState(false);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const tabButtonRefs = useRef<Partial<Record<SettingsTab, HTMLButtonElement | null>>>({});

  const tabGroups = useMemo(
    () => getSettingsTabGroups(resolvedLocale, isDevMode),
    [resolvedLocale, isDevMode],
  );
  const orderedTabs = useMemo(
    () => tabGroups.flatMap((group) => group.tabs),
    [tabGroups],
  );
  const flatIndexById = useMemo(
    () => new Map(orderedTabs.map((entry, index) => [entry.id, index])),
    [orderedTabs],
  );

  useEffect(() => {
    if (open && bodyRef.current) {
      bodyRef.current.scrollTop = 0;
    }
  }, [open, tab]);

  if (!open) return null;

  const applyDesktopPatch = async (
    patch: Partial<DesktopSettings>,
    targetEdge: EdgeDirection | null = null,
    targetSlot?: 'quickCapture',
  ): Promise<boolean> => {
    setSavingDesktop(true);
    try {
      return await onUpdateDesktopSettings(
        (prev) => ({ ...prev, ...patch }),
        targetEdge,
        targetSlot,
      );
    } finally {
      setSavingDesktop(false);
    }
  };

  const applyEdgeSlotPatch = async (dir: EdgeDirection, patch: Partial<EdgeSummonSlot>) => {
    setSavingDesktop(true);
    try {
      await onUpdateDesktopSettings(
        (prev) => ({
          ...prev,
          edgeSummon: {
            ...prev.edgeSummon,
            [dir]: {
              ...prev.edgeSummon?.[dir],
              ...patch,
            },
          },
        }),
        dir,
      );
    } finally {
      setSavingDesktop(false);
    }
  };

  const ctx: SettingsTabContext = {
    ...props,
    edgeErrors,
    savingDesktop,
    applyDesktopPatch,
    applyEdgeSlotPatch,
  };

  const activeDescriptor =
    orderedTabs.find((entry) => entry.id === tab) ?? orderedTabs[0];

  const handleTabKeyDown = (
    e: React.KeyboardEvent<HTMLButtonElement>,
    currentIndex: number,
  ) => {
    if (orderedTabs.length === 0) return;
    let nextIndex: number | null = null;
    if (e.key === 'ArrowDown' || e.key === 'ArrowRight') {
      nextIndex = (currentIndex + 1) % orderedTabs.length;
    } else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') {
      nextIndex = (currentIndex - 1 + orderedTabs.length) % orderedTabs.length;
    } else if (e.key === 'Home') {
      nextIndex = 0;
    } else if (e.key === 'End') {
      nextIndex = orderedTabs.length - 1;
    }
    if (nextIndex === null) return;
    e.preventDefault();
    const target = orderedTabs[nextIndex];
    if (!target) return;
    onSelectTab(target.id);
    tabButtonRefs.current[target.id]?.focus();
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-card modal-card-settings"
        role="dialog"
        aria-modal="true"
        aria-label={sm.dialogAria}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="drawer-header">
          <div>
            <strong>{sm.title}</strong>
            <div className="modal-subtitle">{sm.subtitle}</div>
          </div>
          <button
            type="button"
            data-testid="settings-close-btn"
            className="icon-btn"
            onClick={onClose}
            aria-label={sm.closeAria}
          >
            ✕
          </button>
        </div>

        <div className="settings-shell">
          <div
            className="settings-tabs"
            role="tablist"
            aria-orientation="vertical"
            aria-label={sm.tabsAria}
          >
            {tabGroups.map((group) => (
              <div
                key={group.id}
                className="settings-nav-group"
                data-testid={`settings-nav-group-${group.id}`}
                role="presentation"
              >
                <div className="settings-nav-group-label" aria-hidden="true">
                  {group.label}
                </div>
                {group.tabs.map((entry) => {
                  const flatIndex = flatIndexById.get(entry.id) ?? 0;
                  const isSelected = tab === entry.id;
                  const badge = entry.getBadge?.(props, resolvedLocale) ?? null;
                  return (
                    <button
                      key={entry.id}
                      ref={(el) => {
                        tabButtonRefs.current[entry.id] = el;
                      }}
                      type="button"
                      id={`settings-tab-${entry.id}`}
                      data-testid={`settings-tab-${entry.id}`}
                      role="tab"
                      aria-selected={isSelected}
                      tabIndex={isSelected ? 0 : -1}
                      className={`settings-tab-btn ${isSelected ? 'active' : ''}`}
                      onClick={() => onSelectTab(entry.id)}
                      onKeyDown={(e) => handleTabKeyDown(e, flatIndex)}
                    >
                      <span className="settings-tab-label">{entry.label}</span>
                      {badge && (
                        <span className="settings-tab-badge" aria-label={badge.ariaLabel}>
                          {badge.count}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            ))}
          </div>

          <div
            ref={bodyRef}
            className="settings-body"
            role="tabpanel"
            aria-label={tab}
            aria-labelledby={activeDescriptor ? `settings-tab-${activeDescriptor.id}` : undefined}
          >
            {activeDescriptor && (
              <div className="settings-page-header" data-testid="settings-page-header">
                <h3 className="settings-page-title">{activeDescriptor.label}</h3>
                <p className="settings-page-desc">{activeDescriptor.description}</p>
              </div>
            )}
            {activeDescriptor?.render(ctx)}
          </div>
        </div>
      </div>
    </div>
  );
};
