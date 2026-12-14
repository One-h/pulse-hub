import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { SettingsModal } from '@features/settings';
import { DEFAULT_DESKTOP_SETTINGS } from '@shared/config/desktopSettings';
import type { SettingsTab } from '@shared/ui/settings-kit';
import { THEMES } from '@shared/theme/tokens';

const ALL_TABS: SettingsTab[] = [
  'appearance',
  'desktop',
  'agent',
  'notifications',
  'examples',
  'extensions',
  'updates',
  'debug',
];

function renderSettingsTab(tab: SettingsTab): string {
  return renderToStaticMarkup(
    React.createElement(SettingsModal, {
      open: true,
      tab,
      runtime: null,
      activeTheme: THEMES.obsidian,
      desktopSettings: DEFAULT_DESKTOP_SETTINGS,
      hotkeyRegistered: false,
      hotkeyError: null,
      canvases: [{ id: 'default', name: '默认画布', sortOrder: 0 }],
      agents: [],
      agentPref: { selectedId: '', customCommand: '', customArgs: '' },
      installedWidgetIds: new Set<string>(),
      galleryBusyId: null,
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
    }),
  );
}

describe('L1: SettingsModal Wide Split-Pane & Internal Scroll Contract', () => {
  it('renders a consistent modal shell, vertical grouped tablist, page header, and scrollable tabpanel across all 8 tabs', () => {
    for (const tab of ALL_TABS) {
      const html = renderSettingsTab(tab);
      expect(html).toContain('class="modal-card modal-card-settings"');
      expect(html).toContain('role="dialog"');
      expect(html).toContain('role="tablist" aria-orientation="vertical"');
      expect(html).toContain(`role="tabpanel" aria-label="${tab}"`);
      expect(html).toContain('data-testid="settings-page-header"');
      expect(html).toContain('class="settings-body"');
      expect(html).toContain('class="settings-stack"');

      const selectedPrimaryTabs =
        html.match(/data-testid="settings-tab-[a-z]+" role="tab" aria-selected="true"/g) ?? [];
      expect(selectedPrimaryTabs).toHaveLength(1);
    }
  });

  it('locks wide responsive modal dimensions, pins header/sidebar, keeps nav labels single-line, and configures internal body scroll in CSS', () => {
    const css = fs.readFileSync(
      path.join(process.cwd(), 'src/features/settings/components/settings.css'),
      'utf8',
    );

    const modalCardBlock = css.match(/\.modal-card-settings\s*\{[^}]*\}/)?.[0] ?? '';
    expect(modalCardBlock).toMatch(/width:\s*min\(1040px,\s*90vw\)/);
    expect(modalCardBlock).toMatch(/height:\s*min\(760px,\s*86vh\)/);
    expect(modalCardBlock).toMatch(/max-height:\s*86vh/);

    const headerPinnedBlock =
      css.match(/\.modal-card-settings\s+\.drawer-header\s*\{[^}]*\}/)?.[0] ?? '';
    expect(headerPinnedBlock).toMatch(/flex-shrink:\s*0/);

    const tabsBlock = css.match(/\.settings-tabs\s*\{[^}]*\}/)?.[0] ?? '';
    expect(tabsBlock).toMatch(/flex-shrink:\s*0/);
    expect(tabsBlock).toMatch(/overflow-y:\s*auto/);

    const tabBtnBlock = css.match(/\.settings-tab-btn\s*\{[^}]*\}/)?.[0] ?? '';
    expect(tabBtnBlock).toMatch(/white-space:\s*nowrap/);

    const bodyBlock = css.match(/\.settings-body\s*\{[^}]*\}/)?.[0] ?? '';
    expect(bodyBlock).toMatch(/flex:\s*1/);
    expect(bodyBlock).toMatch(/min-height:\s*0/);
    expect(bodyBlock).toMatch(/overflow-y:\s*auto/);

    const bodyChildrenBlock = css.match(/\.settings-body\s*>\s*\*\s*\{[^}]*\}/)?.[0] ?? '';
    expect(bodyChildrenBlock).toMatch(/flex-shrink:\s*0/);
  });
});
