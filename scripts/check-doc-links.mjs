import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const ROOT_DOC_FILES = Object.freeze([
  'README.md',
  'README.zh-CN.md',
  'AGENTS.md',
  'CONTRIBUTING.md',
]);
export const DOCS_DIR = 'docs';

const EXTERNAL_SCHEME_RE = /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i;

function toPosix(filePath) {
  return filePath.split(path.sep).join('/');
}

/**
 * Replace fenced code blocks and inline code spans with spaces while preserving `\n`
 * so 1-based line numbers remain exact.
 */
export function stripMarkdownCode(markdown) {
  const lines = String(markdown ?? '').split('\n');
  const maskedLines = [];
  let activeFence = null;

  for (const line of lines) {
    if (activeFence) {
      const closeMatch = line.match(/^\s{0,3}(`{3,}|~{3,})\s*$/);
      if (
        closeMatch &&
        closeMatch[1][0] === activeFence.char &&
        closeMatch[1].length >= activeFence.length
      ) {
        activeFence = null;
      }
      maskedLines.push('');
      continue;
    }

    const openMatch = line.match(/^\s{0,3}(`{3,}|~{3,})/);
    if (openMatch) {
      const marker = openMatch[1];
      const rest = line.slice(openMatch[0].length);
      // Backtick info strings cannot contain backticks in CommonMark
      if (marker[0] !== '`' || !rest.includes('`')) {
        activeFence = { char: marker[0], length: marker.length };
        maskedLines.push('');
        continue;
      }
    }

    // Mask inline code spans (`...`, ``...``, etc.) within the line
    let masked = '';
    let i = 0;
    while (i < line.length) {
      if (line[i] === '`') {
        let tickLen = 0;
        while (i + tickLen < line.length && line[i + tickLen] === '`') {
          tickLen += 1;
        }
        const closeMarker = '`'.repeat(tickLen);
        let searchIdx = i + tickLen;
        let closeIdx = -1;
        while (searchIdx < line.length) {
          const idx = line.indexOf(closeMarker, searchIdx);
          if (idx === -1) break;
          const after = line[idx + tickLen];
          const before = line[idx - 1];
          if (after !== '`' && before !== '`') {
            closeIdx = idx;
            break;
          }
          searchIdx = idx + 1;
        }
        if (closeIdx !== -1) {
          const endIdx = closeIdx + tickLen;
          masked += ' '.repeat(endIdx - i);
          i = endIdx;
          continue;
        }
      }
      masked += line[i];
      i += 1;
    }
    maskedLines.push(masked);
  }

  return maskedLines.join('\n');
}

/**
 * Compute GitHub-style heading anchor slug from raw ATX heading text.
 */
export function githubHeadingSlug(rawHeading) {
  const cleaned = String(rawHeading ?? '')
    .trim()
    .replace(/\s+#+\s*$/, '')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/<[^>]+>/g, '')
    .toLowerCase();

  return cleaned.replace(/[^\p{L}\p{N} _-]/gu, '').replace(/ /g, '-');
}

/**
 * Extract all valid GitHub heading anchors and explicit HTML `id` / `name` anchors
 * from a Markdown document.
 */
export function extractHeadingSlugs(markdownText) {
  const slugs = new Set();
  const counts = new Map();
  const lines = String(markdownText ?? '').split('\n');
  let activeFence = null;

  for (const line of lines) {
    if (activeFence) {
      const closeMatch = line.match(/^\s{0,3}(`{3,}|~{3,})\s*$/);
      if (
        closeMatch &&
        closeMatch[1][0] === activeFence.char &&
        closeMatch[1].length >= activeFence.length
      ) {
        activeFence = null;
      }
      continue;
    }

    const openMatch = line.match(/^\s{0,3}(`{3,}|~{3,})/);
    if (openMatch) {
      const marker = openMatch[1];
      const rest = line.slice(openMatch[0].length);
      if (marker[0] !== '`' || !rest.includes('`')) {
        activeFence = { char: marker[0], length: marker.length };
        continue;
      }
    }

    const headingMatch = line.match(/^#{1,6}\s+(.+)$/);
    if (headingMatch) {
      const base = githubHeadingSlug(headingMatch[1]);
      if (base) {
        const seen = counts.get(base) ?? 0;
        counts.set(base, seen + 1);
        slugs.add(seen === 0 ? base : `${base}-${seen}`);
      }
    }

    for (const idMatch of line.matchAll(/<[^>]+\b(?:id|name)=["']([^"']+)["'][^>]*>/gi)) {
      slugs.add(idMatch[1].trim().toLowerCase());
    }
  }

  return slugs;
}

function cleanLinkTarget(raw) {
  let target = raw.trim();
  if (target.startsWith('<') && target.endsWith('>')) {
    target = target.slice(1, -1).trim();
  }
  // Strip optional Markdown link title: path "title" or path 'title'
  const titleSplit = target.match(/^(\S+)\s+(?:"[^"]*"|'[^']*'|\([^)]*\))$/);
  if (titleSplit) {
    target = titleSplit[1];
  }
  return target;
}

export function extractDocLinks(markdownText) {
  const stripped = stripMarkdownCode(markdownText);
  const lines = stripped.split('\n');
  const links = [];

  for (let idx = 0; idx < lines.length; idx += 1) {
    const line = lines[idx];
    const lineNum = idx + 1;

    // Inline Markdown links and images: [text](url) / ![alt](url)
    for (const m of line.matchAll(/!?\[[^\]]*\]\(([^)\n]+)\)/g)) {
      const target = cleanLinkTarget(m[1]);
      if (target) {
        links.push({ target, line: lineNum, kind: 'markdown' });
      }
    }

    // Reference-style link definitions: [label]: url
    const refMatch = line.match(/^\s{0,3}\[[^\]]+\]:\s*(\S+)/);
    if (refMatch) {
      const target = cleanLinkTarget(refMatch[1]);
      if (target) {
        links.push({ target, line: lineNum, kind: 'markdown-ref' });
      }
    }

    // HTML <a href="..."> and <img src="...">
    for (const m of line.matchAll(/<(?:a|img)\b[^>]*?\b(?:href|src)=["']([^"']+)["'][^>]*>/gi)) {
      const target = cleanLinkTarget(m[1]);
      if (target) {
        links.push({ target, line: lineNum, kind: 'html' });
      }
    }
  }

  return links;
}

export function collectTargetDocFiles(repoRoot) {
  const absRoot = path.resolve(repoRoot);
  const files = [];

  for (const rel of ROOT_DOC_FILES) {
    const abs = path.join(absRoot, rel);
    if (fs.existsSync(abs) && fs.statSync(abs).isFile()) {
      files.push({ rel, abs });
    }
  }

  const docsDirAbs = path.join(absRoot, DOCS_DIR);
  const visitDocs = (dirAbs) => {
    if (!fs.existsSync(dirAbs) || !fs.statSync(dirAbs).isDirectory()) {
      return;
    }
    const entries = fs.readdirSync(dirAbs, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const entryAbs = path.join(dirAbs, entry.name);
      if (entry.isDirectory()) {
        visitDocs(entryAbs);
      } else if (entry.isFile() && /\.md$/i.test(entry.name)) {
        files.push({
          rel: toPosix(path.relative(absRoot, entryAbs)),
          abs: entryAbs,
        });
      }
    }
  };

  visitDocs(docsDirAbs);
  files.sort((a, b) => a.rel.localeCompare(b.rel));
  return files;
}

export function evaluateDocLinks(repoRoot, options = {}) {
  const absRoot = path.resolve(repoRoot);
  const docFiles = options.files
    ? options.files.map((rel) => ({ rel: toPosix(rel), abs: path.resolve(absRoot, rel) }))
    : collectTargetDocFiles(absRoot);

  const headingCache = new Map();
  const getAnchorsForFile = (fileAbs) => {
    if (!headingCache.has(fileAbs)) {
      const content = fs.readFileSync(fileAbs, 'utf8');
      headingCache.set(fileAbs, extractHeadingSlugs(content));
    }
    return headingCache.get(fileAbs);
  };

  const violations = [];
  let checkedLinkCount = 0;

  for (const docFile of docFiles) {
    if (!fs.existsSync(docFile.abs)) {
      violations.push({
        file: docFile.rel,
        line: 1,
        target: docFile.rel,
        reason: 'missing-source-doc',
        message: `Document file does not exist: ${docFile.rel}`,
      });
      continue;
    }

    const content = fs.readFileSync(docFile.abs, 'utf8');
    const links = extractDocLinks(content);
    const sourceDir = path.dirname(docFile.abs);

    for (const link of links) {
      const rawTarget = link.target;
      if (EXTERNAL_SCHEME_RE.test(rawTarget)) {
        continue;
      }

      const hashIdx = rawTarget.indexOf('#');
      const beforeHash = hashIdx === -1 ? rawTarget : rawTarget.slice(0, hashIdx);
      const anchorRaw = hashIdx === -1 ? '' : rawTarget.slice(hashIdx + 1);
      const queryIdx = beforeHash.indexOf('?');
      const rawPathPart = queryIdx === -1 ? beforeHash : beforeHash.slice(0, queryIdx);
      let decodedPathPart = rawPathPart;
      try {
        decodedPathPart = decodeURIComponent(rawPathPart);
      } catch {
        // keep raw if malformed percent-encoding
      }

      checkedLinkCount += 1;

      const targetAbs =
        decodedPathPart === ''
          ? docFile.abs
          : path.resolve(sourceDir, decodedPathPart);

      const relFromRoot = toPosix(path.relative(absRoot, targetAbs));
      if (relFromRoot.startsWith('..') || path.isAbsolute(relFromRoot)) {
        violations.push({
          file: docFile.rel,
          line: link.line,
          target: rawTarget,
          reason: 'outside-repo',
          message: `Link escapes repository root: ${rawTarget}`,
        });
        continue;
      }

      if (!fs.existsSync(targetAbs)) {
        violations.push({
          file: docFile.rel,
          line: link.line,
          target: rawTarget,
          reason: 'missing-target',
          message: `Target path does not exist: ${relFromRoot || '.'}`,
        });
        continue;
      }

      if (anchorRaw) {
        let decodedAnchor = anchorRaw;
        try {
          decodedAnchor = decodeURIComponent(anchorRaw);
        } catch {
          // keep raw
        }
        const normalizedAnchor = decodedAnchor.trim().toLowerCase();
        if (fs.statSync(targetAbs).isFile() && /\.md$/i.test(targetAbs)) {
          const anchors = getAnchorsForFile(targetAbs);
          if (!anchors.has(normalizedAnchor)) {
            violations.push({
              file: docFile.rel,
              line: link.line,
              target: rawTarget,
              reason: 'missing-anchor',
              message: `Anchor "#${decodedAnchor}" not found in ${relFromRoot}`,
            });
          }
        }
      }
    }
  }

  return {
    ok: violations.length === 0,
    scannedFiles: docFiles.map((d) => d.rel),
    checkedLinkCount,
    violations,
  };
}

export function runCheckDocLinksCli(argv = process.argv.slice(2), defaultRoot = process.cwd()) {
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
    console.log('Usage: node scripts/check-doc-links.mjs [--json] [--root <dir>]');
    return 0;
  }

  const repoRoot = rootArg ? path.resolve(defaultRoot, rootArg) : defaultRoot;
  const result = evaluateDocLinks(repoRoot);

  if (json) {
    console.log(JSON.stringify(result, null, 2));
  } else if (!result.ok) {
    console.error(
      `Doc link check failed with ${result.violations.length} broken link(s) across ${result.scannedFiles.length} doc file(s):`,
    );
    for (const v of result.violations) {
      console.error(`  - ${v.file}:${v.line} [${v.reason}] "${v.target}" -> ${v.message}`);
    }
  } else {
    console.log(
      `Doc link check passed (${result.checkedLinkCount} links verified across ${result.scannedFiles.length} doc files).`,
    );
  }

  return result.ok ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    process.exitCode = runCheckDocLinksCli();
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  }
}
