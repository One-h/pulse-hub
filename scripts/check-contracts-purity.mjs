import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { maskCfgTestBlocks, stripRustCommentsAndStrings } from './check-adapter-purity.mjs';

export const HUB_CONTRACTS_SRC_ROOT = 'crates/hub-contracts/src';
export const HUB_STORE_SRC_ROOT = 'crates/hub-store/src';

export const ALLOWED_CONTRACTS_PUB_FN_PREFIXES = Object.freeze([
  'validate_',
  'is_',
  'default_',
]);

export const FORBIDDEN_DOMAIN_FN_PREFIXES = Object.freeze([
  'project_',
  'compute_',
  'build_',
  'derive_',
  'summarize_',
]);

/**
 * Explicit allowlist for the very small set of pure single-value contract/validation helpers
 * in `hub-contracts` that do not use `validate_*` / `is_*` / `default_*` naming yet are
 * shared across `hub-contracts` and downstream crates (`widget-pkg`, `core-bus`, `src-tauri`).
 */
export const CONTRACTS_PUB_FN_ALLOWLIST = Object.freeze([
  {
    file: 'crates/hub-contracts/src/validation.rs',
    name: 'contains_control_chars',
    reason:
      'Pure single-value control-character validation predicate used across hub-contracts, widget-pkg, core-bus, and agent-workspace',
  },
  {
    file: 'crates/hub-contracts/src/desktop.rs',
    name: 'normalize_hotkey_spec',
    reason:
      'Pure single-value hotkey string validator/canonicalizer used by DesktopSettings::normalized_with and src-tauri hotkeys',
  },
  {
    file: 'crates/hub-contracts/src/notifications.rs',
    name: 'parse_finite_number',
    reason:
      'Pure single-value finite JSON number parser shared by NotificationCondition validation and core-bus condition evaluator',
  },
  {
    file: 'crates/hub-contracts/src/notifications.rs',
    name: 'parse_hhmm_minutes',
    reason:
      'Pure single-value HH:MM time parser/validator shared by QuietHoursConfig::normalized and core-bus quiet-hours check',
  },
  {
    file: 'crates/hub-contracts/src/notifications.rs',
    name: 'normalize_notification_conditions',
    reason:
      'Pure single-DTO notification condition list validator/normalizer shared by NotificationRule::normalized and widget-pkg manifest validation',
  },
  {
    file: 'crates/hub-contracts/src/acp.rs',
    name: 'truncate_tool_detail_for_storage',
    reason:
      'Pure single-value UTF-8 head/tail truncation helper shared by agent-workspace timeline writes and storage compaction',
  },
]);

function toPosixPath(p) {
  return p.replace(/\\/g, '/');
}

function isExcludedRustPath(relPosixPath) {
  if (relPosixPath.endsWith('_tests.rs')) {
    return true;
  }
  const segments = relPosixPath.split('/');
  return segments.includes('tests');
}

function collectRustFiles(repoRoot, rootRel) {
  const absRoot = path.join(repoRoot, rootRel);
  const files = [];
  const seen = new Set();

  const visit = (absPath) => {
    let stat;
    try {
      stat = fs.statSync(absPath);
    } catch {
      return;
    }
    if (stat.isDirectory()) {
      const entries = fs.readdirSync(absPath, { withFileTypes: true });
      entries.sort((a, b) => a.name.localeCompare(b.name));
      for (const entry of entries) {
        visit(path.join(absPath, entry.name));
      }
      return;
    }
    if (!stat.isFile() || !absPath.endsWith('.rs')) {
      return;
    }
    const rel = toPosixPath(path.relative(repoRoot, absPath));
    if (isExcludedRustPath(rel) || seen.has(rel)) {
      return;
    }
    seen.add(rel);
    files.push({ rel, abs: absPath });
  };

  visit(absRoot);
  files.sort((a, b) => a.rel.localeCompare(b.rel));
  return files;
}

function lineNumberAt(text, index) {
  let line = 1;
  for (let i = 0; i < index; i++) {
    if (text[i] === '\n') {
      line++;
    }
  }
  return line;
}

function stripLeadingAttributes(rawHeader) {
  let i = 0;
  const len = rawHeader.length;
  while (i < len) {
    while (i < len && /\s/.test(rawHeader[i])) i++;
    if (rawHeader[i] === '#') {
      let j = i + 1;
      while (j < len && /\s/.test(rawHeader[j])) j++;
      if (rawHeader[j] === '[') {
        let depth = 1;
        j++;
        while (j < len && depth > 0) {
          if (rawHeader[j] === '[') depth++;
          else if (rawHeader[j] === ']') depth--;
          j++;
        }
        i = j;
        continue;
      }
    }
    break;
  }
  return rawHeader.slice(i).trim();
}

function isSerdeHelpersFile(relPosixPath) {
  const norm = toPosixPath(relPosixPath);
  return norm.endsWith('/serde_helpers.rs') || norm.includes('/serde_helpers/');
}

function isAllowedContractsPubFnName(filePath, fnName) {
  if (ALLOWED_CONTRACTS_PUB_FN_PREFIXES.some((prefix) => fnName.startsWith(prefix))) {
    return true;
  }
  const norm = toPosixPath(filePath);
  return CONTRACTS_PUB_FN_ALLOWLIST.some(
    (entry) => entry.file === norm && entry.name === fnName,
  );
}

/**
 * Scan a Rust file in `crates/hub-contracts/src/` for disallowed `pub fn` declarations.
 * Only free `pub fn`s starting with `validate_`, `is_`, `default_`, placed in `serde_helpers`,
 * or explicitly listed in `CONTRACTS_PUB_FN_ALLOWLIST` are permitted.
 * `impl` / `trait` methods are distinguished from free functions, though domain prefixes
 * (`project_`, `compute_`, `build_`, `derive_`, `summarize_`) are forbidden on `impl` methods too.
 */
export function scanContractsRustSource(filePath, source) {
  const rel = toPosixPath(filePath);
  if (isSerdeHelpersFile(rel)) {
    return [];
  }

  const stripped = stripRustCommentsAndStrings(source);
  const prodOnly = maskCfgTestBlocks(stripped);
  const rawLines = source.split(/\r?\n/);
  const violations = [];

  // Build scope map (module vs impl/trait/body) and collect `pub fn` matches.
  const scopeStack = [];
  let stmtStart = 0;

  const isInsideImplOrTrait = () =>
    scopeStack.some((kind) => kind === 'impl' || kind === 'trait');
  const isInsideSerdeHelpers = () => scopeStack.includes('serde_helpers');
  const isModuleScope = () =>
    scopeStack.every((kind) => kind === 'mod' || kind === 'serde_helpers');

  const pubFnRegex =
    /\bpub\s+(?:(?:async|unsafe|const)\s+)*(?:extern\s+(?:[A-Za-z0-9_]+\s+)?)?fn\s+([A-Za-z_][A-Za-z0-9_]*)\b/g;

  const len = prodOnly.length;
  let i = 0;
  let parenDepth = 0;
  let bracketDepth = 0;

  // Walk character-by-character so we accurately track scopeStack at each statement boundary.
  while (i < len) {
    const ch = prodOnly[i];
    if (ch === '(') {
      parenDepth++;
      i++;
      continue;
    }
    if (ch === ')') {
      if (parenDepth > 0) parenDepth--;
      i++;
      continue;
    }
    if (ch === '[') {
      bracketDepth++;
      i++;
      continue;
    }
    if (ch === ']') {
      if (bracketDepth > 0) bracketDepth--;
      i++;
      continue;
    }
    if (ch === '{') {
      const header = stripLeadingAttributes(prodOnly.slice(stmtStart, i));
      let blockKind = 'other';
      const modMatch = /^(?:pub(?:\([^)]*\))?\s+)?mod\s+([A-Za-z_][A-Za-z0-9_]*)\b/.exec(header);
      if (modMatch) {
        blockKind = modMatch[1] === 'serde_helpers' ? 'serde_helpers' : 'mod';
      } else if (/^(?:pub(?:\([^)]*\))?\s+)?(?:unsafe\s+)?(?:impl|trait)\b/.test(header)) {
        blockKind = 'impl';
      }

      // Inspect the header before `{` for a `pub fn` declaration at module/impl scope.
      if (isModuleScope() || isInsideImplOrTrait()) {
        pubFnRegex.lastIndex = 0;
        let m = pubFnRegex.exec(header);
        while (m) {
          const fnName = m[1];
          const absIdx = stmtStart + (prodOnly.slice(stmtStart, i).indexOf(m[0]));
          const line = lineNumberAt(prodOnly, Math.max(0, absIdx));
          if (isInsideSerdeHelpers()) {
            // Allowed inside `mod serde_helpers { ... }`
          } else if (isInsideImplOrTrait()) {
            if (FORBIDDEN_DOMAIN_FN_PREFIXES.some((p) => fnName.startsWith(p))) {
              violations.push({
                file: rel,
                line,
                rule: 'hub-contracts-domain-method',
                name: fnName,
                snippet: (rawLines[line - 1] ?? '').trim(),
              });
            }
          } else if (isModuleScope()) {
            if (!isAllowedContractsPubFnName(rel, fnName)) {
              violations.push({
                file: rel,
                line,
                rule: 'hub-contracts-pub-fn',
                name: fnName,
                snippet: (rawLines[line - 1] ?? '').trim(),
              });
            }
          }
          m = pubFnRegex.exec(header);
        }
      }

      scopeStack.push(blockKind);
      stmtStart = i + 1;
      parenDepth = 0;
      bracketDepth = 0;
      i++;
      continue;
    }
    if (ch === '}') {
      if (scopeStack.length > 0) {
        scopeStack.pop();
      }
      stmtStart = i + 1;
      parenDepth = 0;
      bracketDepth = 0;
      i++;
      continue;
    }
    if (ch === ';' && parenDepth === 0 && bracketDepth === 0) {
      stmtStart = i + 1;
      i++;
      continue;
    }
    i++;
  }

  violations.sort((a, b) => a.line - b.line || a.name.localeCompare(b.name));
  return violations;
}

const HUB_STORE_FORBIDDEN_CALL_OR_DEF_REGEX =
  /\b(?:(?:project_|compute_|build_|derive_|summarize_)[A-Za-z0-9_]*|record_recent_cwd_list|remove_recent_cwd_list)\b/g;

/**
 * Scan a Rust file in `crates/hub-store/src/` for domain calculation imports, definitions, or calls.
 */
export function scanHubStoreRustSource(filePath, source) {
  const rel = toPosixPath(filePath);
  const stripped = stripRustCommentsAndStrings(source);
  const prodOnly = maskCfgTestBlocks(stripped);
  const rawLines = source.split(/\r?\n/);
  const violations = [];
  const seen = new Set();

  const recordViolation = (index, name, rule) => {
    const line = lineNumberAt(prodOnly, index);
    const key = `${line}:${name}:${rule}`;
    if (seen.has(key)) return;
    seen.add(key);
    violations.push({
      file: rel,
      line,
      rule,
      name,
      snippet: (rawLines[line - 1] ?? '').trim(),
    });
  };

  // 1. Check `use ...;` statements importing any forbidden domain computation identifier.
  const useRegex = /\buse\s+[^;]+;/g;
  let useMatch = useRegex.exec(prodOnly);
  while (useMatch) {
    const stmt = useMatch[0];
    HUB_STORE_FORBIDDEN_CALL_OR_DEF_REGEX.lastIndex = 0;
    let idMatch = HUB_STORE_FORBIDDEN_CALL_OR_DEF_REGEX.exec(stmt);
    while (idMatch) {
      recordViolation(
        useMatch.index + idMatch.index,
        idMatch[0],
        'hub-store-domain-import',
      );
      idMatch = HUB_STORE_FORBIDDEN_CALL_OR_DEF_REGEX.exec(stmt);
    }
    useMatch = useRegex.exec(prodOnly);
  }

  // 2. Check function definitions (`fn name`) and function calls (`name(` / `name::` / `path::name(`).
  const fnOrCallRegex =
    /\b(?:fn\s+((?:project_|compute_|build_|derive_|summarize_)[A-Za-z0-9_]*|record_recent_cwd_list|remove_recent_cwd_list)\b|((?:project_|compute_|build_|derive_|summarize_)[A-Za-z0-9_]*|record_recent_cwd_list|remove_recent_cwd_list)\s*(?:\(|::))/g;
  let callMatch = fnOrCallRegex.exec(prodOnly);
  while (callMatch) {
    const name = callMatch[1] ?? callMatch[2];
    recordViolation(callMatch.index, name, 'hub-store-domain-computation');
    callMatch = fnOrCallRegex.exec(prodOnly);
  }

  violations.sort((a, b) => a.line - b.line || a.name.localeCompare(b.name));
  return violations;
}

export function checkContractsPurity({
  repoRoot = process.cwd(),
  contractsRoot = HUB_CONTRACTS_SRC_ROOT,
  storeRoot = HUB_STORE_SRC_ROOT,
} = {}) {
  const contractsFiles = contractsRoot ? collectRustFiles(repoRoot, contractsRoot) : [];
  const storeFiles = storeRoot ? collectRustFiles(repoRoot, storeRoot) : [];
  const violations = [];

  for (const file of contractsFiles) {
    const content = fs.readFileSync(file.abs, 'utf8');
    violations.push(...scanContractsRustSource(file.rel, content));
  }

  for (const file of storeFiles) {
    const content = fs.readFileSync(file.abs, 'utf8');
    violations.push(...scanHubStoreRustSource(file.rel, content));
  }

  const scannedFiles = [...contractsFiles, ...storeFiles]
    .map((f) => f.rel)
    .sort((a, b) => a.localeCompare(b));

  return {
    ok: violations.length === 0,
    scannedFiles,
    contractsFileCount: contractsFiles.length,
    storeFileCount: storeFiles.length,
    violations,
  };
}

export function formatContractsPurityReport(result) {
  if (result.ok) {
    return `contracts-purity: OK (${result.contractsFileCount} hub-contracts + ${result.storeFileCount} hub-store production files checked, 0 violations)`;
  }
  const lines = [
    `contracts-purity: FAILED (${result.violations.length} violation(s) found in hub-contracts / hub-store):`,
  ];
  for (const v of result.violations) {
    lines.push(`  ${v.file}:${v.line} [${v.rule}] ${v.name} -> ${v.snippet}`);
  }
  return lines.join('\n');
}

export function runContractsPurityCli(argv = process.argv.slice(2), defaultRoot = process.cwd()) {
  let rootArg = '';
  let json = false;
  let help = false;

  for (let i = 0; i < argv.length; i++) {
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
    console.log('Usage: node scripts/check-contracts-purity.mjs [--json] [--root <dir>]');
    return 0;
  }

  const repoRoot = rootArg ? path.resolve(defaultRoot, rootArg) : defaultRoot;
  const result = checkContractsPurity({ repoRoot });

  if (json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    const report = formatContractsPurityReport(result);
    if (result.ok) {
      console.log(report);
    } else {
      console.error(report);
    }
  }

  return result.ok ? 0 : 1;
}

const isMain =
  typeof process !== 'undefined' &&
  Array.isArray(process.argv) &&
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isMain) {
  process.exitCode = runContractsPurityCli();
}
