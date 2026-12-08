import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  getSettingsTabGroups,
  SETTINGS_TAB_REGISTRY,
} from '../src/components/settings/tabRegistry';
import { BUILTIN_WIDGET_CATALOG } from '../src/widgets/builtinCatalog';

describe('L1: Modular Auto-Discovery & Registry Contracts', () => {
  it('auto-discovers every bundled widget directory under widgets/ in deterministic order', () => {
    const widgetsRoot = path.join(process.cwd(), 'widgets');
    const diskDirs = fs
      .readdirSync(widgetsRoot, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && fs.existsSync(path.join(widgetsRoot, entry.name, 'manifest.json')))
      .map((entry) => entry.name)
      .sort();

    const catalogIds = BUILTIN_WIDGET_CATALOG.map((entry) => entry.id).sort();
    expect(catalogIds).toEqual(diskDirs);

    const starters = BUILTIN_WIDGET_CATALOG.filter((entry) => entry.starter).map((entry) => entry.id);
    expect(starters).toEqual(['com.pulsehub.pulse-radar', 'com.pulsehub.service-metrics']);
  });

  it('registers all settings tabs uniquely in SETTINGS_TAB_REGISTRY', () => {
    const ids = SETTINGS_TAB_REGISTRY.map((entry) => entry.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toEqual([
      'appearance',
      'desktop',
      'agent',
      'notifications',
      'examples',
      'extensions',
      'updates',
      'debug',
    ]);
    for (const entry of SETTINGS_TAB_REGISTRY) {
      expect(entry.label.trim().length).toBeGreaterThan(0);
      expect(entry.description.trim().length).toBeGreaterThan(0);
      expect(typeof entry.render).toBe('function');
    }
    const groups = getSettingsTabGroups('zh-CN');
    expect(groups.map((g) => g.id)).toEqual(['general', 'ai', 'cards', 'system']);
    expect(groups.flatMap((g) => g.tabs.map((t) => t.id))).toEqual(ids);
  });
});
