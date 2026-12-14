import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const ADAPTER_PURITY_TARGETS = Object.freeze([
  'src-tauri/src/commands',
  'crates/agent-workspace/src/mcp',
  'crates/core-bus/src/server.rs',
]);

export const AGENT_WORKSPACE_SRC_ROOT = 'crates/agent-workspace/src';

const FORBIDDEN_PATTERNS = Object.freeze([
  { name: '.store()', regex: /\.store\s*\(\s*\)/g },
  { name: 'schedule_widget_sources', regex: /\bschedule_widget_sources\b/g },
  { name: 'stop_widget_sources', regex: /\bstop_widget_sources\b/g },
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

/**
 * Mask out `#[cfg(test)]` items (modules, functions, etc.) while preserving newlines so line numbers
 * of subsequent production code remain unchanged. Expects comments and strings already stripped.
 */
export function maskCfgTestBlocks(strippedSource) {
  const chars = [...strippedSource];
  const len = chars.length;

  const maskSpan = (start, end) => {
    for (let k = start; k < end; k++) {
      if (chars[k] !== '\n') {
        chars[k] = ' ';
      }
    }
  };

  let i = 0;
  while (i < len) {
    if (chars[i] !== '#') {
      i++;
      continue;
    }

    // Match #[ ... ] (non-inner #![...])
    let j = i + 1;
    while (j < len && /\s/.test(chars[j])) {
      j++;
    }
    if (chars[j] !== '[') {
      i++;
      continue;
    }

    let attrDepth = 1;
    let attrEnd = j + 1;
    while (attrEnd < len && attrDepth > 0) {
      if (chars[attrEnd] === '[') attrDepth++;
      else if (chars[attrEnd] === ']') attrDepth--;
      attrEnd++;
    }
    if (attrDepth !== 0) {
      i++;
      continue;
    }

    const attrText = chars.slice(j + 1, attrEnd - 1).join('');
    if (!/^\s*cfg\s*\([\s\S]*\btest\b[\s\S]*\)\s*$/.test(attrText)) {
      i = attrEnd;
      continue;
    }

    // Advance past any subsequent sibling attributes like #[allow(...)] before the item body.
    let cursor = attrEnd;
    while (cursor < len) {
      while (cursor < len && /\s/.test(chars[cursor])) {
        cursor++;
      }
      if (chars[cursor] === '#') {
        let nextBracket = cursor + 1;
        while (nextBracket < len && /\s/.test(chars[nextBracket])) {
          nextBracket++;
        }
        if (chars[nextBracket] === '[') {
          let d = 1;
          cursor = nextBracket + 1;
          while (cursor < len && d > 0) {
            if (chars[cursor] === '[') d++;
            else if (chars[cursor] === ']') d--;
            cursor++;
          }
          continue;
        }
      }
      break;
    }

    // Scan the item up to either a balanced `{ ... }` block or a top-level `;` (e.g. `mod tests;`).
    let braceDepth = 0;
    let seenBrace = false;
    while (cursor < len) {
      const c = chars[cursor];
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

    maskSpan(i, cursor);
    i = cursor;
  }

  return chars.join('');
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

export function checkAdapterPurity({
  repoRoot = process.cwd(),
  targets = ADAPTER_PURITY_TARGETS,
  reverseDepRoot = AGENT_WORKSPACE_SRC_ROOT,
} = {}) {
  const files = collectRustFiles(repoRoot, targets);
  const violations = [];
  const scannedSet = new Set();

  for (const file of files) {
    scannedSet.add(file.rel);
    const content = fs.readFileSync(file.abs, 'utf8');
    violations.push(...scanRustProductionSource(file.rel, content));
  }

  if (reverseDepRoot) {
    const mcpPrefix = `${toPosixPath(reverseDepRoot).replace(/\/+$/, '')}/mcp/`;
    const workspaceFiles = collectRustFiles(repoRoot, [reverseDepRoot]).filter(
      (file) => !file.rel.startsWith(mcpPrefix),
    );
    for (const file of workspaceFiles) {
      scannedSet.add(file.rel);
      const content = fs.readFileSync(file.abs, 'utf8');
      violations.push(...scanReverseAdapterImports(file.rel, content));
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
    `adapter-purity: FAILED (${result.violations.length} violation(s) found in production entry adapters):`,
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
