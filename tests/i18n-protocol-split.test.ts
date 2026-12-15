import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { enUS, getDictionary, zhCN } from '@shared/i18n';

function listTsStems(dirPath: string): string[] {
  return fs
    .readdirSync(dirPath, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.ts'))
    .map((entry) => entry.name.replace(/\.ts$/, ''))
    .sort();
}

function collectShapeSignature(value: unknown, prefix = ''): Map<string, string> {
  const result = new Map<string, string>();
  if (Array.isArray(value)) {
    result.set(prefix, `array(${value.length})`);
    return result;
  }
  if (value !== null && typeof value === 'object') {
    for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
      const nextKey = prefix ? `${prefix}.${key}` : key;
      for (const [k, v] of collectShapeSignature(nested, nextKey)) {
        result.set(k, v);
      }
    }
    return result;
  }
  result.set(prefix, typeof value);
  return result;
}

describe('L1: Modular i18n & Protocol Split Contracts (Issue #140)', () => {
  const root = process.cwd();

  it('keeps identical domain files across src/shared/i18n/types, locales/zh-CN, and locales/en-US', () => {
    const typeDomains = listTsStems(path.join(root, 'src', 'shared', 'i18n', 'types'));
    const zhDomains = listTsStems(path.join(root, 'src', 'shared', 'i18n', 'locales', 'zh-CN'));
    const enDomains = listTsStems(path.join(root, 'src', 'shared', 'i18n', 'locales', 'en-US'));

    expect(typeDomains.length).toBeGreaterThanOrEqual(6);
    expect(zhDomains).toEqual(typeDomains);
    expect(enDomains).toEqual(typeDomains);
  });

  it('preserves 100% key and value-type parity between aggregated zhCN and enUS dictionaries', () => {
    expect(getDictionary('zh-CN')).toBe(zhCN);
    expect(getDictionary('en-US')).toBe(enUS);

    const zhShape = collectShapeSignature(zhCN);
    const enShape = collectShapeSignature(enUS);

    expect([...zhShape.keys()].sort()).toEqual([...enShape.keys()].sort());
    for (const [key, zhKind] of zhShape.entries()) {
      expect(enShape.get(key), `mismatched type for i18n key "${key}"`).toBe(zhKind);
    }
  });

  it('re-exports every domain file in src/contracts/ from src/contracts/index.ts', () => {
    const contractDomains = listTsStems(path.join(root, 'src', 'contracts')).filter(
      (stem) => stem !== 'index',
    );
    expect(contractDomains).toEqual([
      'acp',
      'bus',
      'canvas',
      'constants',
      'desktop',
      'events',
      'graph',
      'hitl',
      'notifications',
      'rich',
      'search',
      'sketch',
      'widget',
    ]);

    const barrel = fs.readFileSync(path.join(root, 'src', 'contracts', 'index.ts'), 'utf8');
    for (const domain of contractDomains) {
      expect(barrel).toMatch(new RegExp(`export\\s+\\*\\s+from\\s+['"]\\.\\/${domain}['"]`));
    }
  });
});
