import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { SettingsModal, type SettingsTab } from '../src/components/SettingsModal';
import { DEFAULT_DESKTOP_SETTINGS } from '../src/theme/desktopConfig';
import { THEMES } from '../src/theme/tokens';

const ALL_TABS: SettingsTab[] = [
  'appearance',
  'desktop',
  'notifications',
  'examples',
  'agent',
  'extensions',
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

describe('L1: SettingsModal Fixed Height & Internal Scroll Contract', () => {
  it('renders a consistent modal shell, tablist, and scrollable tabpanel across all 7 tabs', () => {
    for (const tab of ALL_TABS) {
      const html = renderSettingsTab(tab);
      expect(html).toContain('class="modal-card modal-card-settings"');
      expect(html).toContain('role="dialog"');
      expect(html).toContain('role="tablist"');
      expect(html).toContain(`role="tabpanel" aria-label="${tab}"`);
      expect(html).toContain('class="settings-body"');
      expect(html).toContain('class="settings-stack"');

      const selectedMatches = html.match(/aria-selected="true"/g) ?? [];
      expect(selectedMatches).toHaveLength(1);
    }
  });

  it('locks modal height, pins header/tabs, keeps tab buttons single-line, and configures internal body scroll in CSS', () => {
    const css = fs.readFileSync(path.join(process.cwd(), 'src/styles/settings.css'), 'utf8');

    const modalCardBlock = css.match(/\.modal-card-settings\s*\{[^}]*\}/)?.[0] ?? '';
    expect(modalCardBlock).toMatch(/height:\s*min\(600px,\s*82vh\)/);
    expect(modalCardBlock).toMatch(/max-height:\s*82vh/);

    const headerPinnedBlock = css.match(/\.modal-card-settings\s+\.drawer-header\s*\{[^}]*\}/)?.[0] ?? '';
    expect(headerPinnedBlock).toMatch(/flex-shrink:\s*0/);

    const tabsBlock = css.match(/\.settings-tabs\s*\{[^}]*\}/)?.[0] ?? '';
    expect(tabsBlock).toMatch(/flex-shrink:\s*0/);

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
