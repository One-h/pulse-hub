import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { TAURI_COMMANDS } from '@platform/api/commands';
import * as platformApi from '@platform/api';
import { isTauriRuntime } from '@platform/runtime';

function parseRustGenerateHandlerCommands(mainRsContent: string): string[] {
  const match = mainRsContent.match(/tauri::generate_handler!\s*\[([\s\S]*?)\]/);
  if (!match) {
    throw new Error('Could not locate tauri::generate_handler![...] in src-tauri/src/main.rs');
  }
  const body = match[1]
    .replace(/\/\/.*$/gm, '')
    .replace(/\/\*[\s\S]*?\*\//g, '');

  const commands: string[] = [];
  for (const rawLine of body.split(',')) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    const cmdMatch = trimmed.match(/commands::([a-zA-Z0-9_]+)/);
    if (!cmdMatch) {
      throw new Error(`Unexpected entry in generate_handler!: "${trimmed}"`);
    }
    commands.push(cmdMatch[1]);
  }
  return commands;
}

function collectSourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectSourceFiles(full));
    } else if (entry.isFile() && /\.(ts|tsx)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

describe('L1: Platform Layer Command & Boundary Parity (Issue #371)', () => {
  const root = process.cwd();

  it('maintains 100% bidirectional parity between src-tauri generate_handler! and TAURI_COMMANDS', () => {
    const mainRs = fs.readFileSync(path.join(root, 'src-tauri', 'src', 'main.rs'), 'utf8');
    const rustCommands = parseRustGenerateHandlerCommands(mainRs);
    const tsCommandEntries = Object.entries(TAURI_COMMANDS);
    const tsCommandValues = tsCommandEntries.map(([, v]) => v);

    expect(new Set(rustCommands).size).toBe(rustCommands.length);
    expect(new Set(tsCommandValues).size).toBe(tsCommandValues.length);

    const rustSet = new Set(rustCommands);
    const tsSet = new Set<string>(tsCommandValues);

    const missingInFrontend = rustCommands.filter((cmd) => !tsSet.has(cmd));
    const extraInFrontend = tsCommandValues.filter((cmd) => !rustSet.has(cmd));

    expect(missingInFrontend).toEqual([]);
    expect(extraInFrontend).toEqual([]);
    expect(tsCommandValues.length).toBe(rustCommands.length);
  });

  it('wraps every TAURI_COMMANDS key inside src/platform/api/*.ts and exports it from @platform/api', () => {
    const apiDir = path.join(root, 'src', 'platform', 'api');
    const apiSources = fs
      .readdirSync(apiDir)
      .filter((name) => name.endsWith('.ts') && name !== 'commands.ts' && name !== 'index.ts' && name !== 'types.ts')
      .map((name) => fs.readFileSync(path.join(apiDir, name), 'utf8'))
      .join('\n');

    for (const key of Object.keys(TAURI_COMMANDS)) {
      expect(apiSources, `TAURI_COMMANDS.${key} is not used in src/platform/api/*.ts`).toContain(
        `TAURI_COMMANDS.${key}`,
      );
    }

    expect(platformApi.TAURI_COMMANDS).toBe(TAURI_COMMANDS);
  });

  it('keeps @tauri-apps/api imports and isTauriRuntime definition isolated inside src/platform/', () => {
    expect(typeof isTauriRuntime).toBe('function');

    const srcRoot = path.join(root, 'src');
    const platformRoot = path.join(srcRoot, 'platform');
    const nonPlatformFiles = collectSourceFiles(srcRoot).filter(
      (file) => !file.startsWith(platformRoot + path.sep),
    );

    for (const file of nonPlatformFiles) {
      const content = fs.readFileSync(file, 'utf8');
      const rel = path.relative(root, file);
      expect(content, `${rel} must not import @tauri-apps/api`).not.toMatch(/@tauri-apps\/api/);
      expect(content, `${rel} must not define isTauriRuntime`).not.toMatch(
        /\bfunction\s+(isTauriRuntime|isAcpTauriRuntime|hasTauriWindowRuntime)\b/,
      );
    }

    const desktopSettingsSrc = fs.readFileSync(
      path.join(srcRoot, 'features', 'settings', 'hooks', 'useDesktopSettings.ts'),
      'utf8',
    );
    expect(desktopSettingsSrc).not.toMatch(/export\s+function\s+isTauriRuntime\b/);
  });
});
