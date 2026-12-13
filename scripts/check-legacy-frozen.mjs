import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const LEGACY_FROZEN_DIRS = Object.freeze([
  'src/canvas-runtime',
  'src/components',
  'src/hooks',
  'src/state',
  'src/styles',
  'src/widgets',
  'src/theme',
  'src/demo',
  'src/i18n',
]);

export const LEGACY_FROZEN_ROOT_FILES = Object.freeze([
  'src/App.tsx',
  'src/styles.css',
]);

export const DEFAULT_BASELINE_REL_PATH = 'scripts/legacy-baseline.json';

function toPosixPath(relPath) {
  return relPath.split(path.sep).join('/');
}

function walkFilesRecursively(absDir, repoRoot, out) {
  if (!fs.existsSync(absDir)) {
    return;
  }
  const entries = fs.readdirSync(absDir, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(absDir, entry.name);
    if (entry.isDirectory()) {
      walkFilesRecursively(full, repoRoot, out);
    } else if (entry.isFile()) {
      out.push(toPosixPath(path.relative(repoRoot, full)));
    }
  }
}

export function collectLegacyFiles(
  repoRoot,
  frozenDirs = LEGACY_FROZEN_DIRS,
  frozenRootFiles = LEGACY_FROZEN_ROOT_FILES,
) {
  const files = [];
  for (const relDir of frozenDirs) {
    walkFilesRecursively(path.join(repoRoot, relDir), repoRoot, files);
  }
  for (const relFile of frozenRootFiles) {
    const absFile = path.join(repoRoot, relFile);
    if (fs.existsSync(absFile) && fs.statSync(absFile).isFile()) {
      files.push(toPosixPath(relFile));
    }
  }
  return [...new Set(files)].sort();
}

export function buildLegacyBaseline(repoRoot) {
  return {
    version: 1,
    frozenDirs: [...LEGACY_FROZEN_DIRS],
    frozenRootFiles: [...LEGACY_FROZEN_ROOT_FILES],
    files: collectLegacyFiles(repoRoot),
  };
}

export function writeLegacyBaseline({
  repoRoot,
  baselinePath = path.join(repoRoot, DEFAULT_BASELINE_REL_PATH),
}) {
  const baseline = buildLegacyBaseline(repoRoot);
  fs.mkdirSync(path.dirname(baselinePath), { recursive: true });
  fs.writeFileSync(baselinePath, `${JSON.stringify(baseline, null, 2)}\n`, 'utf8');
  return baseline;
}

export function evaluateLegacyFreeze({
  repoRoot,
  baselinePath = path.join(repoRoot, DEFAULT_BASELINE_REL_PATH),
  currentFiles,
}) {
  if (!fs.existsSync(baselinePath)) {
    throw new Error(`Missing legacy baseline file: ${baselinePath}`);
  }
  const raw = JSON.parse(fs.readFileSync(baselinePath, 'utf8'));
  const baselineFiles = Array.isArray(raw.files) ? raw.files : [];
  const frozenDirs = Array.isArray(raw.frozenDirs) ? raw.frozenDirs : [...LEGACY_FROZEN_DIRS];
  const frozenRootFiles = Array.isArray(raw.frozenRootFiles)
    ? raw.frozenRootFiles
    : [...LEGACY_FROZEN_ROOT_FILES];

  const actual = currentFiles ?? collectLegacyFiles(repoRoot, frozenDirs, frozenRootFiles);
  const baselineSet = new Set(baselineFiles);
  const actualSet = new Set(actual);

  const added = actual.filter((file) => !baselineSet.has(file)).sort();
  const removed = baselineFiles.filter((file) => !actualSet.has(file)).sort();

  return {
    ok: added.length === 0,
    added,
    removed,
    baselineCount: baselineFiles.length,
    currentCount: actual.length,
    frozenDirs,
  };
}

export function parseCheckLegacyArgs(argv = []) {
  const opts = {
    write: false,
    json: false,
    help: false,
    root: '',
    baseline: '',
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--write' || arg === '--update') {
      opts.write = true;
    } else if (arg === '--json') {
      opts.json = true;
    } else if (arg === '-h' || arg === '--help') {
      opts.help = true;
    } else if (arg === '--root') {
      const value = argv[++i];
      if (!value) throw new Error('Missing value for --root.');
      opts.root = value;
    } else if (arg.startsWith('--root=')) {
      opts.root = arg.slice('--root='.length);
    } else if (arg === '--baseline') {
      const value = argv[++i];
      if (!value) throw new Error('Missing value for --baseline.');
      opts.baseline = value;
    } else if (arg.startsWith('--baseline=')) {
      opts.baseline = arg.slice('--baseline='.length);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return opts;
}

export function runCheckLegacyFrozenCli(argv = process.argv.slice(2), defaultRoot = process.cwd()) {
  const opts = parseCheckLegacyArgs(argv);
  if (opts.help) {
    console.log(
      'Usage: node scripts/check-legacy-frozen.mjs [--write] [--json] [--root <dir>] [--baseline <file>]',
    );
    return 0;
  }

  const repoRoot = opts.root ? path.resolve(defaultRoot, opts.root) : defaultRoot;
  const baselinePath = opts.baseline
    ? path.resolve(repoRoot, opts.baseline)
    : path.join(repoRoot, DEFAULT_BASELINE_REL_PATH);

  if (opts.write) {
    const baseline = writeLegacyBaseline({ repoRoot, baselinePath });
    if (opts.json) {
      console.log(JSON.stringify(baseline, null, 2));
    } else {
      console.log(`Wrote ${baseline.files.length} legacy files to ${path.relative(repoRoot, baselinePath)}.`);
    }
    return 0;
  }

  const result = evaluateLegacyFreeze({ repoRoot, baselinePath });
  if (opts.json) {
    console.log(JSON.stringify(result, null, 2));
  } else if (!result.ok) {
    console.error(
      `Legacy directory freeze check failed: ${result.added.length} new file(s) found in frozen legacy directories:`,
    );
    for (const file of result.added) {
      console.error(`  + ${file}`);
    }
    console.error(
      'Legacy directories are frozen (#372). Place new code under src/features/<domain>/ or src/shared/.',
    );
    console.error(
      'Only deletions or migrations out of legacy directories are permitted without updating the baseline.',
    );
  } else {
    console.log(
      `Legacy directory freeze check passed (${result.currentCount} legacy files remaining, ${result.removed.length} migrated/removed since baseline).`,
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
  const exitCode = runCheckLegacyFrozenCli();
  if (exitCode !== 0) {
    process.exit(exitCode);
  }
}
