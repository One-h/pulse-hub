import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const DEFAULT_GITHUB_REPO = 'One-h/pulse-hub';

export function normalizeVersion(raw) {
  return String(raw ?? '')
    .trim()
    .replace(/^v/i, '')
    .trim();
}

export function resolvePlatformAssetNames(version) {
  const cleanVersion = normalizeVersion(version);
  if (!cleanVersion) {
    throw new Error('Version must be a non-empty semver string.');
  }
  return {
    'darwin-aarch64': {
      archive: `Pulse-Hub_${cleanVersion}_aarch64.app.tar.gz`,
      sig: `Pulse-Hub_${cleanVersion}_aarch64.app.tar.gz.sig`,
    },
    'darwin-x86_64': {
      archive: `Pulse-Hub_${cleanVersion}_x64.app.tar.gz`,
      sig: `Pulse-Hub_${cleanVersion}_x64.app.tar.gz.sig`,
    },
    'windows-x86_64': {
      archive: `Pulse-Hub_${cleanVersion}_x64-setup.exe`,
      sig: `Pulse-Hub_${cleanVersion}_x64-setup.exe.sig`,
    },
  };
}

export function buildReleaseDownloadUrl(repo, tag, fileName) {
  const cleanRepo = String(repo || DEFAULT_GITHUB_REPO).trim();
  const cleanTag = String(tag || '').trim();
  if (!cleanTag) {
    throw new Error('Release tag is required to build download URLs.');
  }
  return `https://github.com/${cleanRepo}/releases/download/${encodeURIComponent(cleanTag)}/${encodeURIComponent(fileName)}`;
}

/**
 * Assemble a standard Tauri v2 static updater `latest.json` payload from staged release assets.
 * Returns `{ manifest: null, foundPlatforms: [], missingPlatforms }` when no `.sig` files exist
 * (for unsigned builds without `TAURI_SIGNING_PRIVATE_KEY`).
 */
export function buildLatestManifest({
  assetsDir,
  version,
  tag,
  repo = DEFAULT_GITHUB_REPO,
  notes = '',
  pubDate = new Date().toISOString(),
}) {
  const cleanVersion = normalizeVersion(version);
  const expected = resolvePlatformAssetNames(cleanVersion);
  const platforms = {};
  const foundPlatforms = [];
  const missingPlatforms = [];

  for (const [target, files] of Object.entries(expected)) {
    const archivePath = path.join(assetsDir, files.archive);
    const sigPath = path.join(assetsDir, files.sig);
    const hasArchive = fs.existsSync(archivePath);
    const hasSig = fs.existsSync(sigPath);

    if (!hasSig) {
      missingPlatforms.push(target);
      continue;
    }
    if (!hasArchive) {
      throw new Error(
        `Found updater signature ${files.sig} for ${target}, but matching archive ${files.archive} is missing.`,
      );
    }

    const signature = fs.readFileSync(sigPath, 'utf8').trim();
    if (!signature) {
      throw new Error(`Updater signature file ${files.sig} for ${target} is empty.`);
    }

    platforms[target] = {
      signature,
      url: buildReleaseDownloadUrl(repo, tag, files.archive),
    };
    foundPlatforms.push(target);
  }

  if (foundPlatforms.length === 0) {
    return {
      manifest: null,
      foundPlatforms,
      missingPlatforms,
    };
  }

  return {
    manifest: {
      version: cleanVersion,
      notes: String(notes ?? '').trim(),
      pub_date: pubDate,
      platforms,
    },
    foundPlatforms,
    missingPlatforms,
  };
}

function parseCliArgs(argv) {
  const opts = {
    assetsDir: 'release-assets',
    version: '',
    tag: '',
    repo: DEFAULT_GITHUB_REPO,
    notes: '',
    notesFile: '',
    pubDate: new Date().toISOString(),
    out: 'release-assets/latest.json',
    strict: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--assets-dir') opts.assetsDir = argv[++i] ?? opts.assetsDir;
    else if (arg === '--version') opts.version = argv[++i] ?? '';
    else if (arg === '--tag') opts.tag = argv[++i] ?? '';
    else if (arg === '--repo') opts.repo = argv[++i] ?? opts.repo;
    else if (arg === '--notes') opts.notes = argv[++i] ?? '';
    else if (arg === '--notes-file') opts.notesFile = argv[++i] ?? '';
    else if (arg === '--pub-date') opts.pubDate = argv[++i] ?? opts.pubDate;
    else if (arg === '--out') opts.out = argv[++i] ?? opts.out;
    else if (arg === '--strict') opts.strict = true;
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return opts;
}

export function runGenerateLatestCli(argv = process.argv.slice(2), cwd = process.cwd()) {
  const opts = parseCliArgs(argv);
  const version =
    opts.version ||
    JSON.parse(fs.readFileSync(path.resolve(cwd, 'package.json'), 'utf8')).version;
  const tag = opts.tag || `v${normalizeVersion(version)}`;
  const notes = opts.notesFile
    ? fs.readFileSync(path.resolve(cwd, opts.notesFile), 'utf8')
    : opts.notes;

  const { manifest, foundPlatforms, missingPlatforms } = buildLatestManifest({
    assetsDir: path.resolve(cwd, opts.assetsDir),
    version,
    tag,
    repo: opts.repo,
    notes,
    pubDate: opts.pubDate,
  });

  if (!manifest) {
    const msg =
      'No signed updater artifacts (.sig) found; skipping latest.json generation (TAURI_SIGNING_PRIVATE_KEY not configured).';
    if (opts.strict) {
      throw new Error(msg);
    }
    console.log(msg);
    return { manifest: null, outPath: null, foundPlatforms, missingPlatforms };
  }

  if (missingPlatforms.length > 0 && opts.strict) {
    throw new Error(`Missing updater signatures for platforms: ${missingPlatforms.join(', ')}`);
  }

  const outPath = path.resolve(cwd, opts.out);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  console.log(
    `Generated ${opts.out} for v${manifest.version} (${foundPlatforms.join(', ')})` +
      (missingPlatforms.length > 0 ? `; missing: ${missingPlatforms.join(', ')}` : ''),
  );
  return { manifest, outPath, foundPlatforms, missingPlatforms };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    runGenerateLatestCli();
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}
