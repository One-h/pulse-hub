import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { createInitialUpdateState } from '@features/desktop';
import { SettingsModal } from '@features/settings';
import { DEFAULT_DESKTOP_SETTINGS } from '@shared/config/desktopSettings';
import { getDictionary, I18nProvider, type ResolvedLocale } from '@shared/i18n';
import { THEMES } from '@shared/theme/tokens';
import type { SettingsModalProps } from '@shared/ui/settings-kit';
import { formatStorageBytes } from '../src/features/settings/model/storageFormat';
import {
  previewCompactToolHistory,
  previewGetStorageStats,
} from '../src/platform/preview/previewStorageHandlers';

const FORBIDDEN_DEFAULT_JARGON = [
  /\bSQLite\b/i,
  /\bVACUUM\b/i,
  /\bWAL\b/i,
  /\bBLOB\b/i,
  /acp_timeline_items/i,
  /item_json/i,
  /\bcheckpoint\b/i,
];

function createProps(overrides: Partial<SettingsModalProps> = {}): SettingsModalProps {
  return {
    open: true,
    tab: 'appearance',
    runtime: null,
    activeTheme: THEMES.obsidian,
    desktopSettings: { ...DEFAULT_DESKTOP_SETTINGS },
    hotkeyRegistered: false,
    hotkeyError: null,
    canvases: [{ id: 'default', name: '默认画布', sortOrder: 0 }],
    agents: [],
    agentPref: { selectedId: 'claude', customCommand: '', customArgs: '' },
    installedWidgetIds: new Set<string>(),
    galleryBusyId: null,
    bundles: [],
    acpSessions: [],
    notificationRules: [],
    developerMode: false,
    appUpdateState: createInitialUpdateState('0.1.25'),
    onSelectTab: vi.fn(),
    onSelectTheme: vi.fn(),
    onUpdateDesktopSettings: vi.fn().mockResolvedValue(true),
    onSwitchCanvas: vi.fn(),
    onCreateCanvas: vi.fn(),
    onDeleteCanvas: vi.fn(),
    onToggleWindowVisibility: vi.fn(),
    onChangeAgentPref: vi.fn(),
    onDisconnectAgent: vi.fn(),
    onInstallBuiltinWidget: vi.fn().mockResolvedValue(undefined),
    onInstallAllBuiltinWidgets: vi.fn().mockResolvedValue(undefined),
    onRemoveBuiltinWidget: vi.fn().mockResolvedValue(undefined),
    onWidgetInstalled: vi.fn(),
    onSimulatePush: vi.fn(),
    onNotify: vi.fn(),
    onClose: vi.fn(),
    ...overrides,
  };
}

function renderSettings(locale: ResolvedLocale, developerMode = false): string {
  return renderToStaticMarkup(
    React.createElement(
      I18nProvider,
      { locale },
      React.createElement(SettingsModal, createProps({ developerMode })),
    ),
  );
}

describe('L1: Settings Data & Storage Compact Section (Issue #462)', () => {
  it('formats byte counts cleanly across B, KB, MB, and GB boundaries', () => {
    expect(formatStorageBytes(0)).toBe('0 B');
    expect(formatStorageBytes(-12)).toBe('0 B');
    expect(formatStorageBytes(512)).toBe('512 B');
    expect(formatStorageBytes(1536)).toBe('1.5 KB');
    expect(formatStorageBytes(120 * 1024)).toBe('120 KB');
    expect(formatStorageBytes(12.4 * 1024 * 1024)).toBe('12.4 MB');
    expect(formatStorageBytes(136 * 1024 * 1024)).toBe('136 MB');
    expect(formatStorageBytes(1.25 * 1024 * 1024 * 1024)).toBe('1.25 GB');
  });

  it('keeps default zh-CN and en-US copy free of internal database jargon', () => {
    for (const locale of ['zh-CN', 'en-US'] as const) {
      const st = getDictionary(locale).storageSection;
      const defaultCopy = [
        st.sectionTitle,
        st.description,
        st.usageLabel,
        st.loadingText,
        st.loadErrorSummary,
        st.compactErrorSummary,
        st.reclaimableHint('95 MB'),
        st.allCleanHint,
        st.oversizedCountHint(128),
        st.cleanBtn,
        st.cleaningBtn,
        st.refreshBtn,
        st.confirmTitle,
        st.confirmMessage,
        st.confirmDetail(128, '95 MB'),
        st.confirmAction,
        st.confirmBusy,
        st.toastReclaimed('95 MB', 128),
        st.toastCleanNoChange(0),
      ].join('\n');

      for (const pattern of FORBIDDEN_DEFAULT_JARGON) {
        expect(defaultCopy, `${locale} default copy leaked ${pattern}`).not.toMatch(pattern);
      }

      const html = renderSettings(locale, false);
      expect(html).toContain('data-testid="settings-storage-section"');
      expect(html).toContain(st.sectionTitle.replace(/&/g, '&amp;'));
      expect(html).toContain(st.cleanBtn);
      expect(html).not.toContain('data-testid="storage-dev-metrics"');
      for (const pattern of FORBIDDEN_DEFAULT_JARGON) {
        expect(html, `${locale} rendered HTML leaked ${pattern}`).not.toMatch(pattern);
      }
    }
  });

  it('updates preview mock stats cleanly and stays idempotent on second compact', () => {
    const before = previewGetStorageStats();
    expect(before.totalBytes).toBeGreaterThan(0);
    expect(before.oversizedToolItemCount).toBeGreaterThan(0);
    expect(before.estimatedReclaimableBytes).toBeGreaterThan(0);

    const first = previewCompactToolHistory();
    expect(first.trimmedToolItems).toBe(before.oversizedToolItemCount);
    expect(first.afterBytes).toBeLessThan(first.beforeBytes);
    expect(first.reclaimedBytes).toBe(first.beforeBytes - first.afterBytes);

    const after = previewGetStorageStats();
    expect(after.totalBytes).toBe(first.afterBytes);
    expect(after.walBytes).toBe(0);
    expect(after.oversizedToolItemCount).toBe(0);
    expect(after.estimatedReclaimableBytes).toBe(0);

    const second = previewCompactToolHistory();
    expect(second.trimmedToolItems).toBe(0);
    expect(second.reclaimedBytes).toBe(0);
    expect(second.afterBytes).toBe(second.beforeBytes);
  });
});
