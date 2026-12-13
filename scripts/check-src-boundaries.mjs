import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const ALLOWED_SRC_TOP_LEVEL_DIRS = Object.freeze([
  'app',
  'platform',
  'contracts',
  'shared',
  'features',
]);

export const ALLOWED_SRC_TOP_LEVEL_FILES = Object.freeze([
  'main.tsx',
  'vite-env.d.ts',
]);

export const FEATURE_DOMAINS = Object.freeze([
  'canvas',
  'widgets',
  'agent',
  'artifacts',
  'notifications',
  'hitl',
  'search',
  'settings',
  'desktop',
]);

export function evaluateSrcTopLevel(repoRoot) {
  const srcDir = path.join(repoRoot, 'src');
  if (!fs.existsSync(srcDir) || !fs.statSync(srcDir).isDirectory()) {
    return {
      ok: false,
      unexpectedEntries: [],
      missingRequiredDirs: [...ALLOWED_SRC_TOP_LEVEL_DIRS],
      missingRequiredFiles: [...ALLOWED_SRC_TOP_LEVEL_FILES],
      missingFeatureIndexes: [...FEATURE_DOMAINS],
      srcExists: false,
    };
  }

  const allowedDirs = new Set(ALLOWED_SRC_TOP_LEVEL_DIRS);
  const allowedFiles = new Set(ALLOWED_SRC_TOP_LEVEL_FILES);
  const entries = fs.readdirSync(srcDir, { withFileTypes: true });

  const unexpectedEntries = [];
  const presentDirs = new Set();
  const presentFiles = new Set();

  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (allowedDirs.has(entry.name)) {
        presentDirs.add(entry.name);
      } else {
        unexpectedEntries.push(`src/${entry.name}/`);
      }
    } else if (entry.isFile()) {
      if (allowedFiles.has(entry.name)) {
        presentFiles.add(entry.name);
      } else {
        unexpectedEntries.push(`src/${entry.name}`);
      }
    } else {
      unexpectedEntries.push(`src/${entry.name}`);
    }
  }

  const missingRequiredDirs = ALLOWED_SRC_TOP_LEVEL_DIRS.filter((name) => !presentDirs.has(name));
  const missingRequiredFiles = ALLOWED_SRC_TOP_LEVEL_FILES.filter((name) => !presentFiles.has(name));

  const featuresDir = path.join(srcDir, 'features');
  const missingFeatureIndexes = [];
  if (fs.existsSync(featuresDir) && fs.statSync(featuresDir).isDirectory()) {
    for (const domain of FEATURE_DOMAINS) {
      const indexFile = path.join(featuresDir, domain, 'index.ts');
      if (!fs.existsSync(indexFile) || !fs.statSync(indexFile).isFile()) {
        missingFeatureIndexes.push(`src/features/${domain}/index.ts`);
      }
    }
  }

  unexpectedEntries.sort();

  const ok =
    unexpectedEntries.length === 0 &&
    missingRequiredDirs.length === 0 &&
    missingRequiredFiles.length === 0 &&
    missingFeatureIndexes.length === 0;

  return {
    ok,
    srcExists: true,
    unexpectedEntries,
    missingRequiredDirs,
    missingRequiredFiles,
    missingFeatureIndexes,
  };
}

export function runCheckSrcBoundariesCli(
  argv = process.argv.slice(2),
  defaultRoot = process.cwd(),
) {
  let rootArg = '';
  let json = false;
  let help = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--json') {
      json = true;
    } else if (arg === '-h' || arg === '--help') {
      help = true;
    } else if (arg === '--root') {
      const value = argv[++i];
      if (!value) throw new Error('Missing value for --root.');
      rootArg = value;
    } else if (arg.startsWith('--root=')) {
      rootArg = arg.slice('--root='.length);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  if (help) {
    console.log('Usage: node scripts/check-src-boundaries.mjs [--json] [--root <dir>]');
    return 0;
  }

  const repoRoot = rootArg ? path.resolve(defaultRoot, rootArg) : defaultRoot;
  const result = evaluateSrcTopLevel(repoRoot);

  if (json) {
    console.log(JSON.stringify(result, null, 2));
  } else if (!result.ok) {
    console.error('Frontend src/ top-level boundary check failed:');
    for (const item of result.unexpectedEntries) {
      console.error(`  - Unexpected top-level entry: ${item}`);
    }
    for (const dir of result.missingRequiredDirs) {
      console.error(`  - Missing required top-level directory: src/${dir}/`);
    }
    for (const file of result.missingRequiredFiles) {
      console.error(`  - Missing required top-level file: src/${file}`);
    }
    for (const idx of result.missingFeatureIndexes) {
      console.error(`  - Missing feature entrypoint: ${idx}`);
    }
  } else {
    console.log(
      'Frontend src/ top-level boundary check passed (allowed: app, platform, contracts, shared, features, main.tsx, vite-env.d.ts).',
    );
  }

  return result.ok ? 0 : 1;
}

const isDirectExecution =
  typeof process !== 'undefined' &&
  Array.isArray(process.argv) &&
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isDirectExecution) {
  const exitCode = runCheckSrcBoundariesCli();
  if (exitCode !== 0) {
    process.exit(exitCode);
  }
}
