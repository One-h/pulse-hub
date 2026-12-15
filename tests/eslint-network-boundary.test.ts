import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';

describe('L1: ESLint Direct Network Access Guard (Issue #442)', () => {
  const eslint = new ESLint({
    cwd: process.cwd(),
  });

  it('rejects direct fetch, WebSocket, and XMLHttpRequest usage in src/app and src/features', async () => {
    const forbiddenSamples = [
      {
        filePath: 'src/app/sampleNetworkCheck.ts',
        code: "export async function ping() { return fetch('http://127.0.0.1:4820/health'); }\n",
      },
      {
        filePath: 'src/app/sampleGlobalFetchCheck.ts',
        code: "export async function ping() { return globalThis.fetch('http://127.0.0.1:4820'); }\n",
      },
      {
        filePath: 'src/features/settings/sampleWsCheck.ts',
        code: "export function connect() { return new WebSocket('ws://127.0.0.1:4820/ws'); }\n",
      },
      {
        filePath: 'src/features/widgets/sampleXhrCheck.ts',
        code: 'export function createReq() { return new XMLHttpRequest(); }\n',
      },
      {
        filePath: 'src/features/sampleRootFetch.ts',
        code: "export const doFetch = () => fetch('http://127.0.0.1:4820');\n",
      },
    ];

    for (const sample of forbiddenSamples) {
      const [result] = await eslint.lintText(sample.code, { filePath: sample.filePath });
      expect(result.errorCount, `${sample.filePath} should fail ESLint`).toBeGreaterThan(0);
    }
  });

  it('allows network transport usage inside src/platform/**', async () => {
    const [result] = await eslint.lintText(
      [
        "export async function ping() { return fetch('http://127.0.0.1:4820/api/v1/health'); }",
        "export function openWs() { return new WebSocket('ws://127.0.0.1:4820/api/v1/ws'); }",
        '',
      ].join('\n'),
      { filePath: 'src/platform/api/sampleNetworkCheck.ts' },
    );
    expect(result.errorCount).toBe(0);
  });
});
