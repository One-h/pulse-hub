import React, { useEffect, useRef, useState } from 'react';
import type { DesktopSettings, EdgeDirection, EdgeSummonSlot } from '../generated/protocol';
import { SETTINGS_TAB_REGISTRY } from './settings/tabRegistry';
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

  const activeDescriptor =
    SETTINGS_TAB_REGISTRY.find((entry) => entry.id === tab) ?? SETTINGS_TAB_REGISTRY[0];

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-card modal-card-settings"
        role="dialog"
        aria-modal="true"
        aria-label="设置"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="drawer-header">
          <div>
            <strong>设置</strong>
            <div className="modal-subtitle">
              主题与窗口 · 托盘与快捷键 · 通知规则 · 示例卡片库 · Agent · 插件与密钥
            </div>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="关闭设置">
            ✕
          </button>
        </div>

        <div className="settings-tabs" role="tablist" aria-label="设置分类">
          {SETTINGS_TAB_REGISTRY.map((entry) => {
            const badge = entry.getBadge?.(props) ?? null;
            return (
              <button
                key={entry.id}
                type="button"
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
