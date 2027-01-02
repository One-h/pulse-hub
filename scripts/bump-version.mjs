import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const BUMP_KEYWORDS = Object.freeze(['patch', 'minor', 'major']);
export const CURRENT_KEYWORD = 'current';

export const SEMVER_RE =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*))?$/;

const GIT_MAX_BUFFER_BYTES = 16 * 1024 * 1024;

function defaultGitRunner(args, cwd) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    maxBuffer: GIT_MAX_BUFFER_BYTES,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function detectLineEnding(text) {
  return text.includes('\r\n') ? '\r\n' : '\n';
}

function normalizeLineEndings(text) {
  return String(text ?? '').replace(/\r\n/g, '\n');
}

function comparePrereleaseIdentifiers(a, b) {
  const aParts = a.split('.');
  const bParts = b.split('.');
  const len = Math.max(aParts.length, bParts.length);
  for (let i = 0; i < len; i += 1) {
    const aPart = aParts[i];
    const bPart = bParts[i];
    if (aPart === undefined) return -1;
    if (bPart === undefined) return 1;
    const aNum = /^\d+$/.test(aPart);
    const bNum = /^\d+$/.test(bPart);
    if (aNum && bNum) {
      const diff = Number.parseInt(aPart, 10) - Number.parseInt(bPart, 10);
      if (diff !== 0) return diff;
    } else if (aNum !== bNum) {
      return aNum ? -1 : 1;
    } else if (aPart !== bPart) {
      return aPart < bPart ? -1 : 1;
    }
  }
  return 0;
}

/**
 * Parse a SemVer string (with optional single leading `v` / `V` prefix).
 * Returns `null` if invalid.
 */
export function parseSemver(rawVersion) {
  if (typeof rawVersion !== 'string') {
    return null;
  }
  const trimmed = rawVersion.trim();
  if (!trimmed) {
    return null;
  }
  const normalized = trimmed.replace(/^v/i, '');
  const match = normalized.match(SEMVER_RE);
  if (!match) {
    return null;
  }
  const prerelease = match[4] ?? null;
  return {
    raw: trimmed,
    normalized,
    major: Number.parseInt(match[1], 10),
    minor: Number.parseInt(match[2], 10),
    patch: Number.parseInt(match[3], 10),
    prerelease,
  };
}

/**
 * Compare two SemVer strings or parsed SemVer objects per SemVer 2.0.0 precedence.
 */
export function compareSemver(a, b) {
  const parsedA = typeof a === 'string' ? parseSemver(a) : a;
  const parsedB = typeof b === 'string' ? parseSemver(b) : b;
  if (!parsedA || !parsedB) {
    throw new Error(`Cannot compare invalid semver values: "${String(a)}" vs "${String(b)}"`);
  }
  if (parsedA.major !== parsedB.major) return parsedA.major - parsedB.major;
  if (parsedA.minor !== parsedB.minor) return parsedA.minor - parsedB.minor;
  if (parsedA.patch !== parsedB.patch) return parsedA.patch - parsedB.patch;
  const aFormal = parsedA.prerelease === null;
  const bFormal = parsedB.prerelease === null;
  if (aFormal !== bFormal) return aFormal ? 1 : -1;
  if (parsedA.prerelease && parsedB.prerelease) {
    return comparePrereleaseIdentifiers(parsedA.prerelease, parsedB.prerelease);
  }
  return 0;
}

/**
 * Compute the next version from `currentVersion` and a bump target
 * (`patch` | `minor` | `major` | explicit semver with optional `v` prefix).
 * Rejects invalid formats, duplicate versions, and version downgrades.
 */
export function resolveNextVersion(currentVersion, targetSpec) {
  const current = parseSemver(currentVersion);
  if (!current) {
    throw new Error(`Current package.json version "${String(currentVersion)}" is not valid semver.`);
  }
  const rawTarget = typeof targetSpec === 'string' ? targetSpec.trim() : '';
  if (!rawTarget) {
    throw new Error(
      'Missing target version. Pass patch, minor, major, or an explicit semver (e.g. 0.1.10).',
    );
  }

  if (rawTarget === 'patch') {
    if (current.prerelease !== null) {
      return `${current.major}.${current.minor}.${current.patch}`;
    }
    return `${current.major}.${current.minor}.${current.patch + 1}`;
  }
  if (rawTarget === 'minor') {
    return `${current.major}.${current.minor + 1}.0`;
  }
  if (rawTarget === 'major') {
    return `${current.major + 1}.0.0`;
  }

  const parsedTarget = parseSemver(rawTarget);
  if (!parsedTarget) {
    throw new Error(
      `Invalid target version "${rawTarget}". Expected patch, minor, major, or strict semver (e.g. 0.1.10 or v0.1.10).`,
    );
  }

  if (compareSemver(parsedTarget, current) <= 0) {
    throw new Error(
      `Target version "${parsedTarget.normalized}" must be strictly greater than current version "${current.normalized}" (downgrade or unchanged version is not allowed).`,
    );
  }

  return parsedTarget.normalized;
}

/**
 * Read and validate top-level `"version"` from a JSON text document.
 */
export function readJsonVersion(jsonText, fileLabel = 'JSON file') {
  let parsed;
  try {
    parsed = JSON.parse(jsonText);
  } catch (err) {
    throw new Error(
      `Failed to parse ${fileLabel}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`${fileLabel} must contain a top-level JSON object.`);
  }
  if (typeof parsed.version !== 'string' || parsed.version.trim() === '') {
    throw new Error(`${fileLabel} is missing a non-empty string "version" field.`);
  }
  return parsed.version.trim();
}

/**
 * Update ONLY the top-level `"version"` string literal in a JSON file while preserving
 * all existing indentation, inline arrays, comments-free layout, and line endings.
 */
export function updateJsonTopLevelVersion(jsonText, nextVersion, fileLabel = 'JSON file') {
  readJsonVersion(jsonText, fileLabel);

  const text = String(jsonText);
  let i = 0;
  let objectDepth = 0;
  let arrayDepth = 0;
  let expectKeyAtRoot = false;

  const skipWhitespace = () => {
    while (i < text.length && /\s/.test(text[i])) {
      i += 1;
    }
  };

  const readStringLiteral = () => {
    const start = i;
    i += 1; // opening quote
    while (i < text.length) {
      const ch = text[i];
      if (ch === '\\') {
        i += 2;
        continue;
      }
      if (ch === '"') {
        i += 1;
        return { start, end: i, value: JSON.parse(text.slice(start, i)) };
      }
      i += 1;
    }
    throw new Error(`Unterminated string literal in ${fileLabel}.`);
  };

  while (i < text.length) {
    skipWhitespace();
    if (i >= text.length) break;
    const ch = text[i];

    if (ch === '{') {
      objectDepth += 1;
      expectKeyAtRoot = objectDepth === 1 && arrayDepth === 0;
      i += 1;
      continue;
    }
    if (ch === '}') {
      objectDepth -= 1;
      expectKeyAtRoot = false;
      i += 1;
      continue;
    }
    if (ch === '[') {
      arrayDepth += 1;
      i += 1;
      continue;
    }
    if (ch === ']') {
      arrayDepth -= 1;
      i += 1;
      continue;
    }
    if (ch === ',') {
      if (objectDepth === 1 && arrayDepth === 0) {
        expectKeyAtRoot = true;
      }
      i += 1;
      continue;
    }
    if (ch === '"') {
      const strToken = readStringLiteral();
      if (objectDepth === 1 && arrayDepth === 0 && expectKeyAtRoot) {
        expectKeyAtRoot = false;
        skipWhitespace();
        if (text[i] === ':') {
          i += 1;
          skipWhitespace();
          if (strToken.value === 'version' && text[i] === '"') {
            const valToken = readStringLiteral();
            const updated =
              text.slice(0, valToken.start) +
              JSON.stringify(nextVersion) +
              text.slice(valToken.end);
            const verified = readJsonVersion(updated, fileLabel);
            if (verified !== nextVersion) {
              throw new Error(`Verification failed after updating ${fileLabel}.`);
            }
            return updated;
          }
        }
      }
      continue;
    }
    i += 1;
  }

  throw new Error(`Could not locate top-level "version" field in ${fileLabel}.`);
}

/**
 * Parse `[workspace].members` array entries from a root `Cargo.toml`.
 */
export function parseWorkspaceMembers(rootCargoTomlText) {
  const lines = normalizeLineEndings(rootCargoTomlText).split('\n');
  let inWorkspace = false;
  let collectingMembers = false;
  let membersBuffer = '';

  for (const rawLine of lines) {
    const line = rawLine.replace(/#.*$/, '');
    const sectionMatch = line.match(/^\s*\[([^\]]+)\]\s*$/);
    if (sectionMatch) {
      if (collectingMembers) {
        break;
      }
      inWorkspace = sectionMatch[1].trim() === 'workspace';
      continue;
    }
    if (!inWorkspace) {
      continue;
    }
    if (!collectingMembers) {
      const startMatch = line.match(/^\s*members\s*=\s*(\[.*)$/);
      if (startMatch) {
        collectingMembers = true;
        membersBuffer += startMatch[1];
        if (membersBuffer.includes(']')) {
          break;
        }
      }
    } else {
      membersBuffer += `\n${line}`;
      if (line.includes(']')) {
        break;
      }
    }
  }

  if (!membersBuffer) {
    return [];
  }

  const endIdx = membersBuffer.indexOf(']');
  const arrayBody = endIdx >= 0 ? membersBuffer.slice(0, endIdx + 1) : membersBuffer;
  const members = [];
  const itemRegex = /["']([^"']+)["']/g;
  let match = itemRegex.exec(arrayBody);
  while (match) {
    members.push(match[1].trim());
    match = itemRegex.exec(arrayBody);
  }
  return members;
}

/**
 * Expand workspace member path specs (including simple trailing `/*` globs) into normalized
 * relative paths whose `Cargo.toml` exists on disk.
 */
function expandWorkspaceMemberDirs(memberSpecs, cwd) {
  const dirs = new Set();
  for (const spec of memberSpecs) {
    const normalized = spec.replace(/\\/g, '/').replace(/\/+$/, '');
    if (!normalized) continue;
    if (normalized.endsWith('/*')) {
      const parentRel = normalized.slice(0, -2);
      const parentAbs = path.join(cwd, parentRel);
      if (fs.existsSync(parentAbs) && fs.statSync(parentAbs).isDirectory()) {
        for (const entry of fs.readdirSync(parentAbs, { withFileTypes: true })) {
          if (!entry.isDirectory()) continue;
          const candidateRel = `${parentRel}/${entry.name}`;
          if (fs.existsSync(path.join(cwd, candidateRel, 'Cargo.toml'))) {
            dirs.add(candidateRel);
          }
        }
      }
    } else {
      dirs.add(normalized);
    }
  }
  return [...dirs];
}

/**
 * Inspect `[workspace.package]` and `[package]` sections of a `Cargo.toml` file.
 */
export function inspectCargoToml(tomlText) {
  const lines = normalizeLineEndings(tomlText).split('\n');
  let currentSection = '';
  let hasPackageSection = false;
  let hasWorkspacePackageSection = false;
  let packageName = null;
  let workspacePackageVersion = null;
  let packageVersion = null;
  let inheritsWorkspaceVersion = false;

  for (const rawLine of lines) {
    const sectionMatch = rawLine.match(/^\s*\[([^\]]+)\]\s*(?:#.*)?$/);
    if (sectionMatch) {
      currentSection = sectionMatch[1].trim();
      if (currentSection === 'package') hasPackageSection = true;
      if (currentSection === 'workspace.package') hasWorkspacePackageSection = true;
      continue;
    }

    if (currentSection === 'workspace.package') {
      const verMatch = rawLine.match(/^\s*version\s*=\s*(["'])([^"']+)\1\s*(?:#.*)?$/);
      if (verMatch) {
        workspacePackageVersion = verMatch[2].trim();
      }
    } else if (currentSection === 'package') {
      const nameMatch = rawLine.match(/^\s*name\s*=\s*(["'])([^"']+)\1\s*(?:#.*)?$/);
      if (nameMatch) {
        packageName = nameMatch[2].trim();
        continue;
      }
      if (
        /^\s*version\.workspace\s*=\s*true\s*(?:#.*)?$/.test(rawLine) ||
        /^\s*version\s*=\s*\{\s*workspace\s*=\s*true\s*\}\s*(?:#.*)?$/.test(rawLine)
      ) {
        inheritsWorkspaceVersion = true;
        continue;
      }
      const verMatch = rawLine.match(/^\s*version\s*=\s*(["'])([^"']+)\1\s*(?:#.*)?$/);
      if (verMatch) {
        packageVersion = verMatch[2].trim();
      }
    }
  }

  return {
    hasPackageSection,
    hasWorkspacePackageSection,
    packageName,
    workspacePackageVersion,
    packageVersion,
    inheritsWorkspaceVersion,
  };
}

/**
 * Update `version = "..."` inside the requested TOML section(s) (`workspace.package`, `package`)
 * while preserving original quotes, comments, and line endings.
 */
export function updateCargoTomlVersion(tomlText, nextVersion, targetSections) {
  const eol = detectLineEnding(tomlText);
  const sectionSet = new Set(targetSections);
  const lines = normalizeLineEndings(tomlText).split('\n');
  let currentSection = '';
  let updatedCount = 0;

  const nextLines = lines.map((line) => {
    const sectionMatch = line.match(/^\s*\[([^\]]+)\]\s*(?:#.*)?$/);
    if (sectionMatch) {
      currentSection = sectionMatch[1].trim();
      return line;
    }

    if (sectionSet.has(currentSection)) {
      const verMatch = line.match(/^(\s*version\s*=\s*)(["'])([^"']+)\2(\s*(?:#.*)?)$/);
      if (verMatch) {
        updatedCount += 1;
        return `${verMatch[1]}${verMatch[2]}${nextVersion}${verMatch[2]}${verMatch[4]}`;
      }
    }
    return line;
  });

  return {
    content: nextLines.join(eol),
    updatedCount,
  };
}

/**
 * Inspect local workspace `[[package]]` entries (those without `source = ...`) in `Cargo.lock`.
 */
export function inspectCargoLockWorkspaceVersions(lockText, workspaceCrateNames) {
  const workspaceSet =
    workspaceCrateNames instanceof Set ? workspaceCrateNames : new Set(workspaceCrateNames ?? []);
  const lines = normalizeLineEndings(lockText).split('\n');
  const entries = [];
  const seenNames = new Set();

  let i = 0;
  while (i < lines.length) {
    if (lines[i].trim() !== '[[package]]') {
      i += 1;
      continue;
    }
    const block = [lines[i]];
    i += 1;
    while (i < lines.length) {
      const trimmed = lines[i].trim();
      if (trimmed.startsWith('[[') || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
        break;
      }
      block.push(lines[i]);
      i += 1;
    }

    let pkgName = null;
    let pkgVersion = null;
    let hasSource = false;
    for (let j = 1; j < block.length; j += 1) {
      const nameMatch = block[j].match(/^name\s*=\s*"([^"]+)"\s*$/);
      if (nameMatch) {
        pkgName = nameMatch[1];
      } else if (/^source\s*=/.test(block[j])) {
        hasSource = true;
      } else {
        const verMatch = block[j].match(/^version\s*=\s*"([^"]+)"\s*$/);
        if (verMatch) {
          pkgVersion = verMatch[1];
        }
      }
    }

    if (pkgName && workspaceSet.has(pkgName) && !hasSource) {
      seenNames.add(pkgName);
      entries.push({ name: pkgName, version: pkgVersion });
    }
  }

  const missing = [...workspaceSet].filter((name) => !seenNames.has(name));
  return { entries, missing };
}

/**
 * Update ONLY `version = "..."` on local workspace `[[package]]` blocks in `Cargo.lock`
 * (matching `workspaceCrateNames` with no `source = ...`). Third-party crates remain untouched.
 */
export function updateCargoLockWorkspaceVersions(lockText, workspaceCrateNames, nextVersion) {
  const eol = detectLineEnding(lockText);
  const workspaceSet =
    workspaceCrateNames instanceof Set ? workspaceCrateNames : new Set(workspaceCrateNames ?? []);
  const lines = normalizeLineEndings(lockText).split('\n');
  const output = [];
  const updatedPackages = [];

  let i = 0;
  while (i < lines.length) {
    if (lines[i].trim() !== '[[package]]') {
      output.push(lines[i]);
      i += 1;
      continue;
    }

    const block = [lines[i]];
    i += 1;
    while (i < lines.length) {
      const trimmed = lines[i].trim();
      if (trimmed.startsWith('[[') || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
        break;
      }
      block.push(lines[i]);
      i += 1;
    }

    let pkgName = null;
    let hasSource = false;
    for (let j = 1; j < block.length; j += 1) {
      const nameMatch = block[j].match(/^name\s*=\s*"([^"]+)"\s*$/);
      if (nameMatch) {
        pkgName = nameMatch[1];
      } else if (/^source\s*=/.test(block[j])) {
        hasSource = true;
      }
    }

    if (pkgName && workspaceSet.has(pkgName) && !hasSource) {
      let updatedBlock = false;
      for (const blockLine of block) {
        const verMatch = blockLine.match(/^(\s*version\s*=\s*)"[^"]*"(\s*)$/);
        if (verMatch) {
          output.push(`${verMatch[1]}"${nextVersion}"${verMatch[2]}`);
          updatedBlock = true;
        } else {
          output.push(blockLine);
        }
      }
      if (updatedBlock) {
        updatedPackages.push(pkgName);
      }
    } else {
      output.push(...block);
    }
  }

  const missingPackages = [...workspaceSet].filter((name) => !updatedPackages.includes(name));
  return {
    content: output.join(eol),
    updatedPackages,
    missingPackages,
  };
}

/**
 * Check whether git tag `tagName` already exists in `cwd`.
 * Returns `false` if `cwd` is not a git work tree.
 */
export function gitTagExists(tagName, cwd = process.cwd(), gitRunner = defaultGitRunner) {
  try {
    const stdout = String(gitRunner(['tag', '--list', tagName], cwd) ?? '');
    return normalizeLineEndings(stdout)
      .split('\n')
      .map((line) => line.trim())
      .includes(tagName);
  } catch {
    return false;
  }
}

function loadRepoVersionState(cwd) {
  const packageJsonPath = path.join(cwd, 'package.json');
  if (!fs.existsSync(packageJsonPath)) {
    throw new Error(`Missing required file: package.json (in ${cwd})`);
  }
  const packageJsonText = fs.readFileSync(packageJsonPath, 'utf8');
  const packageJsonVersion = readJsonVersion(packageJsonText, 'package.json');

  const rootCargoPath = path.join(cwd, 'Cargo.toml');
  if (!fs.existsSync(rootCargoPath)) {
    throw new Error(`Missing required file: Cargo.toml (in ${cwd})`);
  }
  const rootCargoText = fs.readFileSync(rootCargoPath, 'utf8');
  const rootCargoInfo = inspectCargoToml(rootCargoText);

  const memberSpecs = parseWorkspaceMembers(rootCargoText);
  const memberDirs = expandWorkspaceMemberDirs(memberSpecs, cwd);
  if (
    !memberDirs.includes('src-tauri') &&
    fs.existsSync(path.join(cwd, 'src-tauri', 'Cargo.toml'))
  ) {
    memberDirs.push('src-tauri');
  }

  const workspaceCrateNames = new Set();
  if (rootCargoInfo.packageName) {
    workspaceCrateNames.add(rootCargoInfo.packageName);
  }

  const memberManifests = [];
  for (const dir of memberDirs) {
    const relPath = `${dir}/Cargo.toml`;
    const absPath = path.join(cwd, relPath);
    if (!fs.existsSync(absPath)) {
      throw new Error(`Workspace member Cargo.toml not found: ${relPath}`);
    }
    const text = fs.readFileSync(absPath, 'utf8');
    const info = inspectCargoToml(text);
    if (info.packageName) {
      workspaceCrateNames.add(info.packageName);
    }
    memberManifests.push({ relPath, absPath, text, info });
  }

  const tauriConfRel = 'src-tauri/tauri.conf.json';
  const tauriConfAbs = path.join(cwd, tauriConfRel);
  if (!fs.existsSync(tauriConfAbs)) {
    throw new Error(`Missing required file: ${tauriConfRel} (in ${cwd})`);
  }
  const tauriConfText = fs.readFileSync(tauriConfAbs, 'utf8');
  const tauriConfVersion = readJsonVersion(tauriConfText, tauriConfRel);

  const cargoLockRel = 'Cargo.lock';
  const cargoLockAbs = path.join(cwd, cargoLockRel);
  const hasCargoLock = fs.existsSync(cargoLockAbs);
  const cargoLockText = hasCargoLock ? fs.readFileSync(cargoLockAbs, 'utf8') : null;

  return {
    packageJson: {
      relPath: 'package.json',
      absPath: packageJsonPath,
      text: packageJsonText,
      version: packageJsonVersion,
    },
    rootCargo: {
      relPath: 'Cargo.toml',
      absPath: rootCargoPath,
      text: rootCargoText,
      info: rootCargoInfo,
    },
    memberManifests,
    tauriConf: {
      relPath: tauriConfRel,
      absPath: tauriConfAbs,
      text: tauriConfText,
      version: tauriConfVersion,
    },
    cargoLock: {
      relPath: cargoLockRel,
      absPath: cargoLockAbs,
      exists: hasCargoLock,
      text: cargoLockText,
    },
    workspaceCrateNames,
  };
}

/**
 * Verify that all version declarations across `package.json`, root `Cargo.toml`,
 * workspace member `Cargo.toml` files (including `src-tauri/Cargo.toml`),
 * `src-tauri/tauri.conf.json`, and local workspace entries in `Cargo.lock`
 * are valid and strictly consistent.
 */
export function checkVersionConsistency({ cwd = process.cwd() } = {}) {
  const state = loadRepoVersionState(cwd);
  const expectedVersion = state.packageJson.version;
  const entries = [];
  const mismatches = [];
  const errors = [];

  if (!parseSemver(expectedVersion)) {
    errors.push(`package.json version "${expectedVersion}" is not valid semver.`);
  }
  entries.push({ target: 'package.json', version: expectedVersion, source: 'explicit' });

  const { info: rootInfo } = state.rootCargo;
  if (rootInfo.workspacePackageVersion !== null) {
    entries.push({
      target: 'Cargo.toml [workspace.package]',
      version: rootInfo.workspacePackageVersion,
      source: 'explicit',
    });
    if (rootInfo.workspacePackageVersion !== expectedVersion) {
      mismatches.push({
        target: 'Cargo.toml [workspace.package]',
        expected: expectedVersion,
        actual: rootInfo.workspacePackageVersion,
      });
    }
  }
  if (rootInfo.hasPackageSection) {
    if (rootInfo.inheritsWorkspaceVersion) {
      if (rootInfo.workspacePackageVersion === null) {
        errors.push(
          'Cargo.toml [package] declares version.workspace = true, but [workspace.package].version is missing.',
        );
      } else {
        entries.push({
          target: 'Cargo.toml [package]',
          version: rootInfo.workspacePackageVersion,
          source: 'workspace',
        });
      }
    } else if (rootInfo.packageVersion !== null) {
      entries.push({
        target: 'Cargo.toml [package]',
        version: rootInfo.packageVersion,
        source: 'explicit',
      });
      if (rootInfo.packageVersion !== expectedVersion) {
        mismatches.push({
          target: 'Cargo.toml [package]',
          expected: expectedVersion,
          actual: rootInfo.packageVersion,
        });
      }
    } else {
      errors.push('Cargo.toml [package] is missing version or version.workspace = true.');
    }
  }
  if (rootInfo.workspacePackageVersion === null && !rootInfo.hasPackageSection) {
    errors.push('Cargo.toml is missing [workspace.package].version.');
  }

  for (const member of state.memberManifests) {
    if (member.info.inheritsWorkspaceVersion) {
      if (rootInfo.workspacePackageVersion === null) {
        errors.push(
          `${member.relPath} declares version.workspace = true, but root Cargo.toml [workspace.package].version is missing.`,
        );
      } else {
        entries.push({
          target: member.relPath,
          version: rootInfo.workspacePackageVersion,
          source: 'workspace',
        });
        if (rootInfo.workspacePackageVersion !== expectedVersion) {
          mismatches.push({
            target: member.relPath,
            expected: expectedVersion,
            actual: rootInfo.workspacePackageVersion,
          });
        }
      }
    } else if (member.info.packageVersion !== null) {
      entries.push({
        target: member.relPath,
        version: member.info.packageVersion,
        source: 'explicit',
      });
      if (member.info.packageVersion !== expectedVersion) {
        mismatches.push({
          target: member.relPath,
          expected: expectedVersion,
          actual: member.info.packageVersion,
        });
      }
    } else {
      errors.push(`${member.relPath} is missing version or version.workspace = true.`);
    }
  }

  entries.push({
    target: state.tauriConf.relPath,
    version: state.tauriConf.version,
    source: 'explicit',
  });
  if (state.tauriConf.version !== expectedVersion) {
    mismatches.push({
      target: state.tauriConf.relPath,
      expected: expectedVersion,
      actual: state.tauriConf.version,
    });
  }

  if (state.cargoLock.exists && state.cargoLock.text !== null) {
    const lockInspection = inspectCargoLockWorkspaceVersions(
      state.cargoLock.text,
      state.workspaceCrateNames,
    );
    for (const pkg of lockInspection.entries) {
      const targetLabel = `Cargo.lock (${pkg.name})`;
      entries.push({
        target: targetLabel,
        version: pkg.version ?? '(missing)',
        source: 'lockfile',
      });
      if (pkg.version !== expectedVersion) {
        mismatches.push({
          target: targetLabel,
          expected: expectedVersion,
          actual: pkg.version ?? '(missing)',
        });
      }
    }
    for (const missingPkg of lockInspection.missing) {
      errors.push(`Cargo.lock is missing local workspace package entry for "${missingPkg}".`);
    }
  }

  const ok = mismatches.length === 0 && errors.length === 0;
  return {
    ok,
    version: expectedVersion,
    entries,
    mismatches,
    errors,
  };
}

function formatConsistencyFailure(result) {
  return [
    `Version consistency check failed (package.json = ${result.version}):`,
    ...result.errors.map((e) => `  - ERROR: ${e}`),
    ...result.mismatches.map(
      (m) => `  - MISMATCH ${m.target}: expected ${m.expected}, found ${m.actual}`,
    ),
  ].join('\n');
}

function assertVersionConsistency(cwd) {
  const result = checkVersionConsistency({ cwd });
  if (!result.ok) {
    throw new Error(formatConsistencyFailure(result));
  }
  return result;
}

/**
 * Validate that a git tag strictly follows `v<semver>` (lowercase `v`, no whitespace or build
 * metadata) and matches every version declaration across the workspace.
 */
export function checkTagMatchesVersion(tagName, { cwd = process.cwd() } = {}) {
  if (typeof tagName !== 'string' || tagName.length === 0) {
    throw new Error('Tag name must be a non-empty string (expected vX.Y.Z).');
  }
  if (!tagName.startsWith('v') || !SEMVER_RE.test(tagName.slice(1))) {
    throw new Error(
      `Invalid release tag "${tagName}". Expected strict semver tag with lowercase "v" prefix (e.g. v0.1.28).`,
    );
  }
  const consistency = assertVersionConsistency(cwd);
  const tagVersion = tagName.slice(1);
  if (tagVersion !== consistency.version) {
    throw new Error(
      `Tag "${tagName}" does not match repository version "${consistency.version}" (expected "v${consistency.version}").`,
    );
  }
  return {
    ...consistency,
    tagName,
  };
}

/**
 * Atomically bump all version declarations and local workspace entries in `Cargo.lock`,
 * or validate and resolve the current version without modifying files when `target === "current"`
 * (or when `allowCurrent` is true and an explicit semver equals the current version).
 */
export function bumpVersion({
  target,
  cwd = process.cwd(),
  gitRunner = defaultGitRunner,
  skipTagCheck = false,
  allowCurrent = false,
  dryRun = false,
} = {}) {
  const state = loadRepoVersionState(cwd);
  const previousVersion = state.packageJson.version;
  const rawTarget = typeof target === 'string' ? target.trim() : '';

  const isCurrentTarget = rawTarget === CURRENT_KEYWORD;
  const currentParsed = parseSemver(previousVersion);
  const explicitParsed =
    allowCurrent &&
    !isCurrentTarget &&
    !BUMP_KEYWORDS.includes(rawTarget)
      ? parseSemver(rawTarget)
      : null;
  const matchesCurrent =
    Boolean(currentParsed && explicitParsed) &&
    compareSemver(explicitParsed, currentParsed) === 0;

  if (isCurrentTarget || matchesCurrent) {
    const consistency = assertVersionConsistency(cwd);
    return {
      previousVersion: consistency.version,
      version: consistency.version,
      tagName: `v${consistency.version}`,
      updatedFiles: [],
      verified: true,
      needsBump: false,
    };
  }

  const nextVersion = resolveNextVersion(previousVersion, rawTarget);
  const tagName = `v${nextVersion}`;

  if (dryRun) {
    assertVersionConsistency(cwd);
  }

  if (!skipTagCheck && gitTagExists(tagName, cwd, gitRunner)) {
    throw new Error(`Git tag "${tagName}" already exists.`);
  }

  const plannedWrites = [];

  // 1. package.json
  const nextPackageJson = updateJsonTopLevelVersion(
    state.packageJson.text,
    nextVersion,
    state.packageJson.relPath,
  );
  plannedWrites.push({
    relPath: state.packageJson.relPath,
    absPath: state.packageJson.absPath,
    oldContent: state.packageJson.text,
    newContent: nextPackageJson,
  });

  // 2. Root Cargo.toml ([workspace.package] and/or explicit [package])
  const rootSections = [];
  if (state.rootCargo.info.workspacePackageVersion !== null) {
    rootSections.push('workspace.package');
  }
  if (
    state.rootCargo.info.hasPackageSection &&
    !state.rootCargo.info.inheritsWorkspaceVersion &&
    state.rootCargo.info.packageVersion !== null
  ) {
    rootSections.push('package');
  }
  if (rootSections.length === 0) {
    throw new Error('Root Cargo.toml has neither [workspace.package].version nor explicit [package].version.');
  }
  const rootUpdated = updateCargoTomlVersion(state.rootCargo.text, nextVersion, rootSections);
  if (rootUpdated.updatedCount === 0) {
    throw new Error('Failed to update version in root Cargo.toml.');
  }
  plannedWrites.push({
    relPath: state.rootCargo.relPath,
    absPath: state.rootCargo.absPath,
    oldContent: state.rootCargo.text,
    newContent: rootUpdated.content,
  });

  // 3. Workspace member Cargo.toml files (including src-tauri/Cargo.toml)
  for (const member of state.memberManifests) {
    if (member.info.inheritsWorkspaceVersion) {
      if (state.rootCargo.info.workspacePackageVersion === null) {
        throw new Error(
          `${member.relPath} declares version.workspace = true, but root Cargo.toml [workspace.package].version is missing.`,
        );
      }
      continue;
    }
    if (member.info.packageVersion !== null) {
      const updated = updateCargoTomlVersion(member.text, nextVersion, ['package']);
      if (updated.updatedCount === 0) {
        throw new Error(`Failed to update explicit version in ${member.relPath}.`);
      }
      plannedWrites.push({
        relPath: member.relPath,
        absPath: member.absPath,
        oldContent: member.text,
        newContent: updated.content,
      });
    } else {
      throw new Error(`${member.relPath} is missing version or version.workspace = true.`);
    }
  }

  // 4. src-tauri/tauri.conf.json
  const nextTauriConf = updateJsonTopLevelVersion(
    state.tauriConf.text,
    nextVersion,
    state.tauriConf.relPath,
  );
  plannedWrites.push({
    relPath: state.tauriConf.relPath,
    absPath: state.tauriConf.absPath,
    oldContent: state.tauriConf.text,
    newContent: nextTauriConf,
  });

  // 5. Cargo.lock (only local workspace packages, preserving third-party crates verbatim)
  if (state.cargoLock.exists && state.cargoLock.text !== null) {
    const lockUpdated = updateCargoLockWorkspaceVersions(
      state.cargoLock.text,
      state.workspaceCrateNames,
      nextVersion,
    );
    if (lockUpdated.missingPackages.length > 0) {
      throw new Error(
        `Cargo.lock is missing local workspace package(s): ${lockUpdated.missingPackages.join(', ')}.`,
      );
    }
    plannedWrites.push({
      relPath: state.cargoLock.relPath,
      absPath: state.cargoLock.absPath,
      oldContent: state.cargoLock.text,
      newContent: lockUpdated.content,
    });
  }

  if (dryRun) {
    return {
      previousVersion,
      version: nextVersion,
      tagName,
      updatedFiles: [],
      verified: true,
      needsBump: true,
    };
  }

  // Apply writes atomically with rollback on failure
  const written = [];
  try {
    for (const plan of plannedWrites) {
      if (plan.newContent !== plan.oldContent) {
        fs.writeFileSync(plan.absPath, plan.newContent, 'utf8');
        written.push(plan);
      }
    }

    const consistency = checkVersionConsistency({ cwd });
    if (!consistency.ok) {
      const details = [
        ...consistency.errors,
        ...consistency.mismatches.map(
          (m) => `${m.target}: expected ${m.expected}, found ${m.actual}`,
        ),
      ].join('; ');
      throw new Error(`Post-bump consistency check failed: ${details}`);
    }
  } catch (err) {
    for (const plan of written.reverse()) {
      try {
        fs.writeFileSync(plan.absPath, plan.oldContent, 'utf8');
      } catch {
        // Best-effort rollback
      }
    }
    throw err;
  }

  return {
    previousVersion,
    version: nextVersion,
    tagName,
    updatedFiles: written.map((plan) => plan.relPath),
    verified: true,
    needsBump: true,
  };
}

function parseCliArgs(argv) {
  const opts = {
    check: false,
    checkTag: '',
    allowCurrent: false,
    dryRun: false,
    target: '',
    cwd: '',
    skipTagCheck: false,
    githubOutput: '',
    json: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--check') {
      opts.check = true;
    } else if (arg === '--check-tag') {
      opts.checkTag = argv[++i] ?? '';
      if (!opts.checkTag) throw new Error('--check-tag requires a tag name (e.g. v0.1.28).');
    } else if (arg === '--allow-current') {
      opts.allowCurrent = true;
    } else if (arg === '--dry-run') {
      opts.dryRun = true;
    } else if (arg === '--skip-tag-check') {
      opts.skipTagCheck = true;
    } else if (arg === '--json') {
      opts.json = true;
    } else if (arg === '--cwd') {
      opts.cwd = argv[++i] ?? '';
      if (!opts.cwd) throw new Error('--cwd requires a directory path.');
    } else if (arg === '--github-output') {
      opts.githubOutput = argv[++i] ?? '';
      if (!opts.githubOutput) throw new Error('--github-output requires a file path.');
    } else if (arg.startsWith('-')) {
      throw new Error(`Unknown argument: ${arg}`);
    } else if (!opts.target) {
      opts.target = arg;
    } else {
      throw new Error(`Unexpected extra positional argument: ${arg}`);
    }
  }

  return opts;
}

export function runBumpVersionCli(
  argv = process.argv.slice(2),
  cwd = process.cwd(),
  gitRunner = defaultGitRunner,
) {
  const opts = parseCliArgs(argv);
  const effectiveCwd = opts.cwd ? path.resolve(cwd, opts.cwd) : cwd;

  if (opts.check && opts.checkTag) {
    throw new Error('Cannot combine --check with --check-tag.');
  }

  if (opts.check) {
    if (opts.target) {
      throw new Error('Cannot combine --check with a target version argument.');
    }
    const result = assertVersionConsistency(effectiveCwd);
    if (opts.json) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log(
        `Version consistency OK: ${result.version} (${result.entries.length} targets verified).`,
      );
    }
    return result;
  }

  if (opts.checkTag) {
    if (opts.target) {
      throw new Error('Cannot combine --check-tag with a target version argument.');
    }
    const result = checkTagMatchesVersion(opts.checkTag, { cwd: effectiveCwd });
    if (opts.json) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log(
        `Tag version consistency OK: ${result.tagName} (${result.entries.length} targets verified).`,
      );
    }
    return result;
  }

  if (!opts.target) {
    throw new Error(
      'Usage: node scripts/bump-version.mjs <current|patch|minor|major|X.Y.Z|vX.Y.Z> [--allow-current] [--dry-run] [--cwd <dir>] [--github-output <path>]\n       node scripts/bump-version.mjs --check [--cwd <dir>]\n       node scripts/bump-version.mjs --check-tag <vX.Y.Z> [--cwd <dir>]',
    );
  }

  const result = bumpVersion({
    target: opts.target,
    cwd: effectiveCwd,
    gitRunner,
    skipTagCheck: opts.skipTagCheck,
    allowCurrent: opts.allowCurrent,
    dryRun: opts.dryRun,
  });

  if (opts.githubOutput) {
    const lines = [
      `previous_version=${result.previousVersion}`,
      `version=${result.version}`,
      `tag_name=${result.tagName}`,
      `needs_bump=${result.needsBump ? 'true' : 'false'}`,
    ];
    fs.appendFileSync(opts.githubOutput, `${lines.join('\n')}\n`, 'utf8');
  }

  if (opts.json) {
    console.log(JSON.stringify(result, null, 2));
  } else if (!result.needsBump) {
    console.log(`Current version OK: ${result.version} (${result.tagName}); no files modified.`);
  } else if (opts.dryRun) {
    console.log(
      `Dry run bump: ${result.previousVersion} -> ${result.version} (${result.tagName}); no files modified.`,
    );
  } else {
    console.log(
      `Bumped version: ${result.previousVersion} -> ${result.version} (${result.tagName}); updated ${result.updatedFiles.join(', ')}.`,
    );
  }

  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    runBumpVersionCli();
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}
