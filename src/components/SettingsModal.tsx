import React, { useEffect, useRef, useState } from 'react';
import type { DesktopSettings, EdgeDirection, EdgeSummonSlot } from '../generated/protocol';
import { useI18n } from '../i18n';
import { getSettingsTabs } from './settings/tabRegistry';
import type { SettingsModalProps, SettingsTabContext } from './settings/types';

export type { SettingsModalProps, SettingsTab } from './settings/types';

const EMPTY_EDGE_ERRORS: Partial<Record<EdgeDirection, string>> = {};

export const SettingsModal: React.FC<SettingsModalProps> = (props) => {
  const {
    open,
    tab,
    edgeErrors = EMPTY_EDGE_ERRORS,
    onSelectTab,
    onUpdateDesktopSettings,
    onClose,
  } = props;
  const { resolvedLocale, t } = useI18n();
  const sm = t.settingsModal;
  const [savingDesktop, setSavingDesktop] = useState(false);
  const bodyRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (open && bodyRef.current) {
      bodyRef.current.scrollTop = 0;
    }
  }, [open, tab]);

  if (!open) return null;

  const applyDesktopPatch = async (
    patch: Partial<DesktopSettings>,
    targetEdge: EdgeDirection | null = null,
  ): Promise<boolean> => {
    setSavingDesktop(true);
    try {
      return await onUpdateDesktopSettings((prev) => ({ ...prev, ...patch }), targetEdge);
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
              ...prev.edgeSummon[dir],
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

  const tabRegistry = getSettingsTabs(resolvedLocale);
  const activeDescriptor =
    tabRegistry.find((entry) => entry.id === tab) ?? tabRegistry[0];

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

        <div className="settings-tabs" role="tablist" aria-label={sm.tabsAria}>
          {tabRegistry.map((entry) => {
            const badge = entry.getBadge?.(props, resolvedLocale) ?? null;
            return (
              <button
                key={entry.id}
                type="button"
                data-testid={`settings-tab-${entry.id}`}
                role="tab"
                aria-selected={tab === entry.id}
                className={`settings-tab-btn ${tab === entry.id ? 'active' : ''}`}
                onClick={() => onSelectTab(entry.id)}
              >
                {entry.label}
                {badge && (
                  <span className="settings-tab-badge" aria-label={badge.ariaLabel}>
                    {badge.count}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        <div ref={bodyRef} className="settings-body" role="tabpanel" aria-label={tab}>
          {activeDescriptor?.render(ctx)}
        </div>
      </div>
    </div>
  );
};
