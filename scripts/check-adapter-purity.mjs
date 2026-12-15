import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const ADAPTER_PURITY_TARGETS = Object.freeze([
  'src-tauri/src/commands',
  'crates/agent-workspace/src/mcp',
  'crates/core-bus/src/server.rs',
]);

export const AGENT_WORKSPACE_SRC_ROOT = 'crates/agent-workspace/src';
export const CRATES_ROOT = 'crates';

export const LINE_BUDGET_LIMITS = Object.freeze({
  mcpToolsMaxLines: 400,
  tauriCommandsMaxLines: 600,
  serviceMaxLines: 1000,
});

/**
 * Runtime-internal complexity exceptions exempt from the 1000-line service file budget.
 * These modules implement low-level ACP process multiplexing, pooling, and sidecar observation
 * rather than entry adapters or application services.
 */
export const LINE_BUDGET_RUNTIME_EXCEPTIONS = Object.freeze([
  {
    pattern: 'crates/agent-workspace/src/acp/pool/**',
    match: (rel) => rel.startsWith('crates/agent-workspace/src/acp/pool/'),
    reason: 'Runtime-internal ACP process pool multiplexing, turn queueing, and session lifecycle',
  },
  {
    pattern: 'crates/agent-workspace/src/acp/pool/observer.rs',
    match: (rel) => rel === 'crates/agent-workspace/src/acp/pool/observer.rs',
    reason: 'Runtime-internal sidecar visual observer loop and prompt delta builder',
  },
  {
    pattern: 'crates/agent-workspace/src/acp/host.rs',
    match: (rel) => rel === 'crates/agent-workspace/src/acp/host.rs',
    reason: 'Runtime-internal shared ACP engine host process multiplexer',
  },
]);

const FORBIDDEN_PATTERNS = Object.freeze([
  { name: '.store()', regex: /\.store\s*\(\s*\)/g },
  { name: 'schedule_widget_sources', regex: /\bschedule_widget_sources\b/g },
  { name: 'stop_widget_sources', regex: /\bstop_widget_sources\b/g },
  { name: 'StateStore', regex: /\bStateStore\b/g },
  { name: 'Service::new', regex: /\b[A-Za-z0-9_]+Service::new\b/g },
  {
    name: 'has_custom_*/rebuild_default_*',
    regex: /\b(?:has_custom|rebuild_default)_[A-Za-z0-9_]*/g,
  },
]);

const REVERSE_ADAPTER_PATTERNS = Object.freeze([
  { name: 'crate::mcp', regex: /\bcrate\s*::\s*mcp\b/g },
]);

function isExcludedPath(relPosixPath) {
  if (relPosixPath.endsWith('_tests.rs')) {
    return true;
  }
  const segments = relPosixPath.split('/');
  return segments.includes('tests');
}

function toPosixPath(p) {
  return p.replace(/\\/g, '/');
}

function collectRustFiles(repoRoot, targets) {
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
    if (isExcludedPath(rel) || seen.has(rel)) {
      return;
    }
    seen.add(rel);
    files.push({ rel, abs: absPath });
  };

  for (const target of targets) {
    visit(path.join(repoRoot, target));
  }
  files.sort((a, b) => a.rel.localeCompare(b.rel));
  return files;
}

function isIdentContinue(ch) {
  return ch !== undefined && /[A-Za-z0-9_]/.test(ch);
}

/**
 * Replace Rust comments, string literals, raw string literals, and char literals with spaces
 * while preserving `\n` so every character's 1-based line number remains identical.
 */
export function stripRustCommentsAndStrings(source) {
  const out = [];
  const len = source.length;
  let i = 0;

  const pushSpacePreservingNewlines = (start, end) => {
    for (let k = start; k < end; k++) {
      out.push(source[k] === '\n' ? '\n' : ' ');
    }
  };

  while (i < len) {
    const ch = source[i];
    const next = source[i + 1];

    // Line comment: // ... \n
    if (ch === '/' && next === '/') {
      const start = i;
      i += 2;
      while (i < len && source[i] !== '\n') {
        i++;
      }
      pushSpacePreservingNewlines(start, i);
      continue;
    }

    // Nested block comment: /* ... */
    if (ch === '/' && next === '*') {
      const start = i;
      i += 2;
      let depth = 1;
      while (i < len && depth > 0) {
        if (source[i] === '/' && source[i + 1] === '*') {
          depth++;
          i += 2;
        } else if (source[i] === '*' && source[i + 1] === '/') {
          depth--;
          i += 2;
        } else {
          i++;
        }
      }
      pushSpacePreservingNewlines(start, i);
      continue;
    }

    // Raw string literal: r"...", r#"..."#, br"...", br#"..."#, cr"...", cr#"..."#
    const prev = i > 0 ? source[i - 1] : undefined;
    if (!isIdentContinue(prev)) {
      let rawOffset = -1;
      if (ch === 'r' && (next === '"' || next === '#')) {
        rawOffset = i + 1;
      } else if (
        (ch === 'b' || ch === 'c') &&
        next === 'r' &&
        (source[i + 2] === '"' || source[i + 2] === '#')
      ) {
        rawOffset = i + 2;
      }

      if (rawOffset !== -1) {
        let hashes = 0;
        let j = rawOffset;
        while (j < len && source[j] === '#') {
          hashes++;
          j++;
        }
        if (j < len && source[j] === '"') {
          const start = i;
          j++;
          while (j < len) {
            if (source[j] === '"') {
              let closingHashes = 0;
              while (closingHashes < hashes && source[j + 1 + closingHashes] === '#') {
                closingHashes++;
              }
              if (closingHashes === hashes) {
                j += 1 + hashes;
                break;
              }
            }
            j++;
          }
          pushSpacePreservingNewlines(start, j);
          i = j;
          continue;
        }
      }
    }

    // Standard / byte / C string literal: "...", b"...", c"..."
    if (
      ch === '"' ||
      ((ch === 'b' || ch === 'c') && next === '"' && !isIdentContinue(prev))
    ) {
      const start = i;
      i += ch === '"' ? 1 : 2;
      while (i < len) {
        if (source[i] === '\\') {
          i += 2;
          continue;
        }
        if (source[i] === '"') {
          i++;
          break;
        }
        i++;
      }
      pushSpacePreservingNewlines(start, i);
      continue;
    }

    // Char / byte-char literal vs Rust lifetime: 'a', '\n', b'x'
    const isByteChar = ch === 'b' && next === '\'' && !isIdentContinue(prev);
    if (ch === '\'' || isByteChar) {
      const quoteIdx = isByteChar ? i + 1 : i;
      const afterQuote = source[quoteIdx + 1];
      if (afterQuote === '\\') {
        let j = quoteIdx + 2;
        while (j < len && source[j] !== '\n' && source[j] !== '\'') {
          if (source[j] === '\\') {
            j += 2;
          } else {
            j++;
          }
        }
        if (j < len && source[j] === '\'') {
          pushSpacePreservingNewlines(i, j + 1);
          i = j + 1;
          continue;
        }
      } else if (
        afterQuote !== undefined &&
        afterQuote !== '\n' &&
        afterQuote !== '\'' &&
        source[quoteIdx + 2] === '\''
      ) {
        pushSpacePreservingNewlines(i, quoteIdx + 3);
        i = quoteIdx + 3;
        continue;
      }
    }

    out.push(ch);
    i++;
  }

  return out.join('');
}

export function extractCfgTestSpans(strippedSource) {
  const len = strippedSource.length;
  const spans = [];

  let i = 0;
  while (i < len) {
    if (strippedSource[i] !== '#') {
      i++;
      continue;
    }

    let j = i + 1;
    while (j < len && /\s/.test(strippedSource[j])) {
      j++;
    }
    if (strippedSource[j] !== '[') {
      i++;
      continue;
    }

    let attrDepth = 1;
    let attrEnd = j + 1;
    while (attrEnd < len && attrDepth > 0) {
      if (strippedSource[attrEnd] === '[') attrDepth++;
      else if (strippedSource[attrEnd] === ']') attrDepth--;
      attrEnd++;
    }
    if (attrDepth !== 0) {
      i++;
      continue;
    }

    const attrText = strippedSource.slice(j + 1, attrEnd - 1);
    if (!/^\s*cfg\s*\([\s\S]*\btest\b[\s\S]*\)\s*$/.test(attrText)) {
      i = attrEnd;
      continue;
    }

    let cursor = attrEnd;
    while (cursor < len) {
      while (cursor < len && /\s/.test(strippedSource[cursor])) {
        cursor++;
      }
      if (strippedSource[cursor] === '#') {
        let nextBracket = cursor + 1;
        while (nextBracket < len && /\s/.test(strippedSource[nextBracket])) {
          nextBracket++;
        }
        if (strippedSource[nextBracket] === '[') {
          let d = 1;
          cursor = nextBracket + 1;
          while (cursor < len && d > 0) {
            if (strippedSource[cursor] === '[') d++;
            else if (strippedSource[cursor] === ']') d--;
            cursor++;
          }
          continue;
        }
      }
      break;
    }

    let braceDepth = 0;
    let seenBrace = false;
    while (cursor < len) {
      const c = strippedSource[cursor];
      if (c === '{') {
        braceDepth++;
        seenBrace = true;
        cursor++;
      } else if (c === '}') {
        cursor++;
        if (seenBrace) {
          braceDepth--;
          if (braceDepth <= 0) {
            break;
          }
        }
      } else if (c === ';' && !seenBrace) {
        cursor++;
        break;
      } else {
        cursor++;
      }
    }

    spans.push({ start: i, end: cursor });
    i = cursor;
  }

  return spans;
}

/**
 * Mask out `#[cfg(test)]` items (modules, functions, etc.) while preserving newlines so line numbers
 * of subsequent production code remain unchanged. Expects comments and strings already stripped.
 */
export function maskCfgTestBlocks(strippedSource) {
  const chars = [...strippedSource];
  for (const { start, end } of extractCfgTestSpans(strippedSource)) {
    for (let k = start; k < end; k++) {
      if (chars[k] !== '\n') {
        chars[k] = ' ';
      }
    }
  }
  return chars.join('');
}

/**
 * Count total production lines in a Rust source file, excluding `#[cfg(test)]` blocks.
 */
export function countRustProductionLines(source) {
  if (!source) {
    return 0;
  }
  const stripped = stripRustCommentsAndStrings(source);
  const spans = extractCfgTestSpans(stripped);

  let count = 0;
  let lineStart = 0;
  let spanIdx = 0;
  const len = source.length;

  const isLineInCfgTest = (start, end) => {
    while (spanIdx < spans.length && spans[spanIdx].end <= start) {
      spanIdx++;
    }
    if (spanIdx >= spans.length) {
      return false;
    }
    const span = spans[spanIdx];
    if (start >= span.start && start < span.end) {
      return true;
    }
    if (span.start >= start && span.start <= end) {
      return stripped.slice(start, span.start).trim().length === 0;
    }
    return false;
  };

  while (lineStart < len) {
    const nl = source.indexOf('\n', lineStart);
    const lineEnd = nl === -1 ? len : nl;
    if (!isLineInCfgTest(lineStart, lineEnd)) {
      count++;
    }
    if (nl === -1) {
      break;
    }
    lineStart = nl + 1;
  }

  return count;
}

export function isRuntimeComplexityException(relPosixPath) {
  const norm = toPosixPath(relPosixPath);
  return LINE_BUDGET_RUNTIME_EXCEPTIONS.some((entry) => entry.match(norm));
}

export function resolveLineBudgetForFile(
  relPosixPath,
  limits = LINE_BUDGET_LIMITS,
) {
  const norm = toPosixPath(relPosixPath);
  if (isExcludedPath(norm) || isRuntimeComplexityException(norm)) {
    return null;
  }
  const base = path.posix.basename(norm);
  if (norm.startsWith('crates/agent-workspace/src/mcp/tools_') && norm.endsWith('.rs')) {
    return {
      rule: `line-budget(<=${limits.mcpToolsMaxLines})`,
      maxLines: limits.mcpToolsMaxLines,
    };
  }
  if (
    norm.startsWith('src-tauri/src/commands/') &&
    !norm.slice('src-tauri/src/commands/'.length).includes('/') &&
    norm.endsWith('.rs')
  ) {
    return {
      rule: `line-budget(<=${limits.tauriCommandsMaxLines})`,
      maxLines: limits.tauriCommandsMaxLines,
    };
  }
  if (/^crates\/[^/]+\/src\//.test(norm) && norm.endsWith('.rs')) {
    const segments = norm.split('/');
    const isServiceFile =
      base.includes('service') ||
      segments.includes('services') ||
      segments.includes('service');
    if (isServiceFile) {
      return {
        rule: `line-budget(<=${limits.serviceMaxLines})`,
        maxLines: limits.serviceMaxLines,
      };
    }
  }
  return null;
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

function scanWithPatterns(filePath, source, patterns) {
  const stripped = stripRustCommentsAndStrings(source);
  const prodOnly = maskCfgTestBlocks(stripped);
  const rawLines = source.split(/\r?\n/);
  const violations = [];

  for (const rule of patterns) {
    rule.regex.lastIndex = 0;
    let match = rule.regex.exec(prodOnly);
    while (match) {
      const line = lineNumberAt(prodOnly, match.index);
      violations.push({
        file: toPosixPath(filePath),
        line,
        rule: rule.name,
        snippet: (rawLines[line - 1] ?? '').trim(),
      });
      match = rule.regex.exec(prodOnly);
    }
  }

  violations.sort((a, b) => a.line - b.line || a.rule.localeCompare(b.rule));
  return violations;
}

export function scanRustProductionSource(filePath, source) {
  return scanWithPatterns(filePath, source, FORBIDDEN_PATTERNS);
}

export function scanReverseAdapterImports(filePath, source) {
  return scanWithPatterns(filePath, source, REVERSE_ADAPTER_PATTERNS);
}

export function scanFileLineBudget(filePath, source, limits = LINE_BUDGET_LIMITS) {
  const budget = resolveLineBudgetForFile(filePath, limits);
  if (!budget) {
    return null;
  }
  const productionLines = countRustProductionLines(source);
  if (productionLines <= budget.maxLines) {
    return null;
  }
  return {
    file: toPosixPath(filePath),
    line: productionLines,
    rule: budget.rule,
    snippet: `${productionLines} production lines exceeds budget of ${budget.maxLines}`,
  };
}

export function checkAdapterPurity({
  repoRoot = process.cwd(),
  targets = ADAPTER_PURITY_TARGETS,
  reverseDepRoot = AGENT_WORKSPACE_SRC_ROOT,
  cratesRoot = CRATES_ROOT,
  lineBudgetLimits = LINE_BUDGET_LIMITS,
} = {}) {
  const files = collectRustFiles(repoRoot, targets);
  const violations = [];
  const scannedSet = new Set();
  const contentCache = new Map();

  const readCached = (file) => {
    if (!contentCache.has(file.rel)) {
      contentCache.set(file.rel, fs.readFileSync(file.abs, 'utf8'));
    }
    return contentCache.get(file.rel);
  };

  for (const file of files) {
    scannedSet.add(file.rel);
    const content = readCached(file);
    violations.push(...scanRustProductionSource(file.rel, content));
  }

  if (reverseDepRoot) {
    const mcpPrefix = `${toPosixPath(reverseDepRoot).replace(/\/+$/, '')}/mcp/`;
    const workspaceFiles = collectRustFiles(repoRoot, [reverseDepRoot]).filter(
      (file) => !file.rel.startsWith(mcpPrefix),
    );
    for (const file of workspaceFiles) {
      scannedSet.add(file.rel);
      const content = readCached(file);
      violations.push(...scanReverseAdapterImports(file.rel, content));
    }
  }

  const budgetCandidateRoots = [...targets];
  if (cratesRoot) {
    budgetCandidateRoots.push(cratesRoot);
  }
  const budgetFiles = collectRustFiles(repoRoot, budgetCandidateRoots);
  for (const file of budgetFiles) {
    if (!resolveLineBudgetForFile(file.rel, lineBudgetLimits)) {
      continue;
    }
    scannedSet.add(file.rel);
    const content = readCached(file);
    const budgetViolation = scanFileLineBudget(file.rel, content, lineBudgetLimits);
    if (budgetViolation) {
      violations.push(budgetViolation);
    }
  }

  const scannedFiles = [...scannedSet].sort((a, b) => a.localeCompare(b));
  return {
    scannedFiles,
    violations,
    ok: violations.length === 0,
  };
}

export function formatViolationsReport(result) {
  if (result.ok) {
    return `adapter-purity: OK (${result.scannedFiles.length} production files checked, 0 violations)`;
  }
  const lines = [
    `adapter-purity: FAILED (${result.violations.length} violation(s) found in production entry adapters / layer budgets):`,
  ];
  for (const v of result.violations) {
    lines.push(`  ${v.file}:${v.line} forbidden ${v.rule} -> ${v.snippet}`);
  }
  return lines.join('\n');
}

export function runAdapterPurityCli(argv = process.argv.slice(2), repoRoot = process.cwd()) {
  let customRoot = repoRoot;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--root' && argv[i + 1]) {
      customRoot = path.resolve(argv[i + 1]);
      i++;
    }
  }
  const result = checkAdapterPurity({ repoRoot: customRoot });
  const report = formatViolationsReport(result);
  if (result.ok) {
    console.log(report);
    return 0;
  }
  console.error(report);
  return 1;
}

const isMain =
  process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;

if (isMain) {
  process.exitCode = runAdapterPurityCli();
}
