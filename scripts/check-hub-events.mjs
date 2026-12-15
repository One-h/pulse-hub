import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { extractCfgTestSpans, stripRustCommentsAndStrings } from './check-adapter-purity.mjs';

export const ALLOWED_RUST_HUB_EVENT_FILE = 'crates/hub-contracts/src/events.rs';
export const ALLOWED_TS_CONTRACTS_PREFIX = 'src/contracts/';
export const HUB_TOPIC_PREFIX_LITERAL = 'hub.';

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

function collectRustProductionFiles(repoRoot) {
  const files = [];
  const seen = new Set();

  const visitDir = (absDir) => {
    let stat;
    try {
      stat = fs.statSync(absDir);
    } catch {
      return;
    }
    if (!stat.isDirectory()) return;
    const entries = fs.readdirSync(absDir, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const absPath = path.join(absDir, entry.name);
      if (entry.isDirectory()) {
        visitDir(absPath);
      } else if (entry.isFile() && entry.name.endsWith('.rs')) {
        const rel = toPosixPath(path.relative(repoRoot, absPath));
        if (!isExcludedRustPath(rel) && !seen.has(rel)) {
          seen.add(rel);
          files.push({ rel, abs: absPath });
        }
      }
    }
  };

  const cratesDir = path.join(repoRoot, 'crates');
  if (fs.existsSync(cratesDir) && fs.statSync(cratesDir).isDirectory()) {
    const crates = fs.readdirSync(cratesDir, { withFileTypes: true });
    crates.sort((a, b) => a.name.localeCompare(b.name));
    for (const crateEntry of crates) {
      if (crateEntry.isDirectory()) {
        visitDir(path.join(cratesDir, crateEntry.name, 'src'));
      }
    }
  }

  visitDir(path.join(repoRoot, 'src-tauri', 'src'));
  files.sort((a, b) => a.rel.localeCompare(b.rel));
  return files;
}

function collectTsFiles(repoRoot) {
  const srcDir = path.join(repoRoot, 'src');
  if (!fs.existsSync(srcDir) || !fs.statSync(srcDir).isDirectory()) {
    return [];
  }
  const files = [];
  const visit = (absDir) => {
    const entries = fs.readdirSync(absDir, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const absPath = path.join(absDir, entry.name);
      if (entry.isDirectory()) {
        visit(absPath);
      } else if (
        entry.isFile() &&
        (entry.name.endsWith('.ts') || entry.name.endsWith('.tsx')) &&
        !entry.name.endsWith('.d.ts')
      ) {
        const rel = toPosixPath(path.relative(repoRoot, absPath));
        files.push({ rel, abs: absPath });
      }
    }
  };
  visit(srcDir);
  files.sort((a, b) => a.rel.localeCompare(b.rel));
  return files;
}

function isIdentContinue(ch) {
  return ch !== undefined && /[A-Za-z0-9_]/.test(ch);
}

function isInsideSpan(index, spans) {
  for (const span of spans) {
    if (index >= span.start && index < span.end) {
      return true;
    }
    if (span.start > index) {
      break;
    }
  }
  return false;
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

function unescapeSimpleRustPrefix(rawInner) {
  // Handle basic escapes at the start if someone wrote e.g. "\x68ub." or standard string
  return rawInner.replace(/\\"/g, '"').replace(/\\\\/g, '\\');
}

export function scanRustHubEventLiterals(filePath, source) {
  const rel = toPosixPath(filePath);
  if (rel === ALLOWED_RUST_HUB_EVENT_FILE) {
    return [];
  }

  const stripped = stripRustCommentsAndStrings(source);
  const cfgTestSpans = extractCfgTestSpans(stripped);
  const rawLines = source.split(/\r?\n/);
  const violations = [];
  const len = source.length;
  let i = 0;

  while (i < len) {
    const ch = source[i];
    const next = source[i + 1];

    // Line comment
    if (ch === '/' && next === '/') {
      i += 2;
      while (i < len && source[i] !== '\n') i++;
      continue;
    }

    // Nested block comment
    if (ch === '/' && next === '*') {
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
      continue;
    }

    const prev = i > 0 ? source[i - 1] : undefined;

    // Raw string literal: r"...", r#"..."#, br"...", br#"..."#, cr"...", cr#"..."#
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
          const literalStart = i;
          const contentStart = j + 1;
          j++;
          let contentEnd = len;
          while (j < len) {
            if (source[j] === '"') {
              let closingHashes = 0;
              while (closingHashes < hashes && source[j + 1 + closingHashes] === '#') {
                closingHashes++;
              }
              if (closingHashes === hashes) {
                contentEnd = j;
                j += 1 + hashes;
                break;
              }
            }
            j++;
          }
          if (!isInsideSpan(literalStart, cfgTestSpans)) {
            const inner = source.slice(contentStart, contentEnd);
            if (inner.startsWith(HUB_TOPIC_PREFIX_LITERAL)) {
              const line = lineNumberAt(source, literalStart);
              violations.push({
                file: rel,
                line,
                literal: inner,
                snippet: (rawLines[line - 1] ?? '').trim(),
              });
            }
          }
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
      const literalStart = i;
      const contentStart = ch === '"' ? i + 1 : i + 2;
      i = contentStart;
      let contentEnd = len;
      while (i < len) {
        if (source[i] === '\\') {
          i += 2;
          continue;
        }
        if (source[i] === '"') {
          contentEnd = i;
          i++;
          break;
        }
        i++;
      }
      if (!isInsideSpan(literalStart, cfgTestSpans)) {
        const inner = unescapeSimpleRustPrefix(source.slice(contentStart, contentEnd));
        if (inner.startsWith(HUB_TOPIC_PREFIX_LITERAL)) {
          const line = lineNumberAt(source, literalStart);
          violations.push({
            file: rel,
            line,
            literal: inner,
            snippet: (rawLines[line - 1] ?? '').trim(),
          });
        }
      }
      continue;
    }

    // Char / byte-char literal vs lifetime
    const isByteChar = ch === 'b' && next === '\'' && !isIdentContinue(prev);
    if (ch === '\'' || isByteChar) {
      const quoteIdx = isByteChar ? i + 1 : i;
      const afterQuote = source[quoteIdx + 1];
      if (afterQuote === '\\') {
        let j = quoteIdx + 2;
        while (j < len && source[j] !== '\n' && source[j] !== '\'') {
          j += source[j] === '\\' ? 2 : 1;
        }
        if (j < len && source[j] === '\'') {
          i = j + 1;
          continue;
        }
      } else if (
        afterQuote !== undefined &&
        afterQuote !== '\n' &&
        afterQuote !== '\'' &&
        source[quoteIdx + 2] === '\''
      ) {
        i = quoteIdx + 3;
        continue;
      }
    }

    i++;
  }

  return violations;
}

export function scanTsHubEventLiterals(filePath, source, ts) {
  const rel = toPosixPath(filePath);
  if (rel.startsWith(ALLOWED_TS_CONTRACTS_PREFIX) || rel.endsWith('.d.ts')) {
    return [];
  }

  const scriptKind = rel.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sourceFile = ts.createSourceFile(rel, source, ts.ScriptTarget.Latest, true, scriptKind);
  const rawLines = source.split(/\r?\n/);
  const violations = [];

  const visit = (node) => {
    if (
      ts.isStringLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node)
    ) {
      const text = node.text ?? '';
      if (text.startsWith(HUB_TOPIC_PREFIX_LITERAL)) {
        const { line: zeroLine } = sourceFile.getLineAndCharacterOfPosition(
          node.getStart(sourceFile),
        );
        const line = zeroLine + 1;
        violations.push({
          file: rel,
          line,
          literal: text,
          snippet: (rawLines[line - 1] ?? '').trim(),
        });
      }
    }
    ts.forEachChild(node, visit);
  };

  visit(sourceFile);
  violations.sort((a, b) => a.line - b.line || a.literal.localeCompare(b.literal));
  return violations;
}

export async function checkHubEventLiterals({
  repoRoot = process.cwd(),
  rustOnly = false,
  webOnly = false,
} = {}) {
  const violations = [];
  let scannedRustFiles = [];
  let scannedTsFiles = [];

  if (!webOnly) {
    const rustFiles = collectRustProductionFiles(repoRoot);
    scannedRustFiles = rustFiles.map((f) => f.rel);
    for (const file of rustFiles) {
      const content = fs.readFileSync(file.abs, 'utf8');
      violations.push(...scanRustHubEventLiterals(file.rel, content));
    }
  }

  if (!rustOnly) {
    const tsMod = await import('typescript');
    const ts = tsMod.default ?? tsMod;
    const tsFiles = collectTsFiles(repoRoot);
    scannedTsFiles = tsFiles.map((f) => f.rel);
    for (const file of tsFiles) {
      const content = fs.readFileSync(file.abs, 'utf8');
      violations.push(...scanTsHubEventLiterals(file.rel, content, ts));
    }
  }

  violations.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
  return {
    ok: violations.length === 0,
    rustOnly,
    webOnly,
    scannedRustFiles,
    scannedTsFiles,
    violations,
  };
}

export function formatHubEventsReport(result) {
  if (result.ok) {
    const parts = [];
    if (!result.webOnly) {
      parts.push(`${result.scannedRustFiles.length} Rust files`);
    }
    if (!result.rustOnly) {
      parts.push(`${result.scannedTsFiles.length} TS files`);
    }
    return `hub-events: OK (${parts.join(' + ')} checked, 0 raw "hub.*" literals outside contracts)`;
  }
  const lines = [
    `hub-events: FAILED (${result.violations.length} raw "hub.*" literal(s) found outside HubEvent contracts):`,
  ];
  for (const v of result.violations) {
    lines.push(`  ${v.file}:${v.line} raw '${v.literal}' -> ${v.snippet}`);
  }
  return lines.join('\n');
}

export async function runCheckHubEventsCli(
  argv = process.argv.slice(2),
  defaultRoot = process.cwd(),
) {
  let rootArg = '';
  let rustOnly = false;
  let webOnly = false;
  let json = false;
  let help = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--rust-only') {
      rustOnly = true;
    } else if (arg === '--web-only') {
      webOnly = true;
    } else if (arg === '--json') {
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
    console.log(
      'Usage: node scripts/check-hub-events.mjs [--rust-only|--web-only] [--json] [--root <dir>]',
    );
    return 0;
  }

  const repoRoot = rootArg ? path.resolve(defaultRoot, rootArg) : defaultRoot;
  const result = await checkHubEventLiterals({ repoRoot, rustOnly, webOnly });

  if (json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    const report = formatHubEventsReport(result);
    if (result.ok) {
      console.log(report);
    } else {
      console.error(report);
    }
  }

  return result.ok ? 0 : 1;
}

const isDirectExecution =
  typeof process !== 'undefined' &&
  Array.isArray(process.argv) &&
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isDirectExecution) {
  runCheckHubEventsCli()
    .then((code) => {
      if (code !== 0) process.exit(code);
    })
    .catch((err) => {
      console.error(err instanceof Error ? err.stack ?? err.message : String(err));
      process.exit(1);
    });
}
