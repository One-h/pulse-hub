import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { coerceRichBlocks } from '../src/features/widgets/renderers/coerceRichBlocks';

interface RichBlockFixtureCase {
  name: string;
  input: unknown;
  expected: Record<string, unknown>;
}

interface RichBlocksFixtureFile {
  description?: string;
  cases: RichBlockFixtureCase[];
}

function loadAllFixtures(): Array<{ fileName: string; cases: RichBlockFixtureCase[] }> {
  const dir = path.resolve(process.cwd(), 'fixtures/rich-blocks');
  const entries = fs
    .readdirSync(dir)
    .filter((name) => name.endsWith('.json'))
    .sort();
  expect(entries.length).toBeGreaterThan(0);

  return entries.map((fileName) => {
    const raw = fs.readFileSync(path.join(dir, fileName), 'utf8');
    const parsed = JSON.parse(raw) as RichBlocksFixtureFile;
    expect(Array.isArray(parsed.cases)).toBe(true);
    expect(parsed.cases.length).toBeGreaterThan(0);
    return { fileName, cases: parsed.cases };
  });
}

describe('Cross-Boundary RichBlock Conformance (Issue #441)', () => {
  const files = loadAllFixtures();

  it('has unique fixture case names across all files', () => {
    const seen = new Set<string>();
    for (const { fileName, cases } of files) {
      for (const testCase of cases) {
        expect(seen.has(testCase.name), `duplicate case ${testCase.name} in ${fileName}`).toBe(
          false,
        );
        seen.add(testCase.name);
      }
    }
  });

  for (const { fileName, cases } of files) {
    describe(fileName, () => {
      it.each(cases)('$name', (testCase) => {
        const coerced = coerceRichBlocks([testCase.input]);
        expect(coerced, `case ${testCase.name} (${fileName}) produced empty array`).toHaveLength(1);
        expect(coerced[0], `TS coerceRichBlocks mismatch: ${testCase.name} (${fileName})`).toEqual(
          testCase.expected,
        );
      });
    });
  }
});
