import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';

function collectTsFiles(dir, files = []) {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectTsFiles(fullPath, files);
    } else if (
      entry.isFile() &&
      (entry.name.endsWith('.ts') || entry.name.endsWith('.tsx')) &&
      !entry.name.endsWith('.d.ts')
    ) {
      files.push(fullPath);
    }
  }
  return files;
}

function hasExportModifier(node) {
  if (!ts.canHaveModifiers(node)) return false;
  const modifiers = ts.getModifiers(node);
  return Boolean(modifiers?.some((mod) => mod.kind === ts.SyntaxKind.ExportKeyword));
}

function collectExportedTypeDeclsInStatements(statements, sourceFile, relFile, byName) {
  for (const stmt of statements) {
    if (
      (ts.isInterfaceDeclaration(stmt) || ts.isTypeAliasDeclaration(stmt)) &&
      hasExportModifier(stmt) &&
      stmt.name
    ) {
      const name = stmt.name.text;
      const { line } = sourceFile.getLineAndCharacterOfPosition(stmt.name.getStart(sourceFile));
      const list = byName.get(name) ?? [];
      list.push({
        name,
        kind: ts.isInterfaceDeclaration(stmt) ? 'interface' : 'type',
        file: relFile,
        line: line + 1,
      });
      byName.set(name, list);
    } else if (ts.isModuleDeclaration(stmt) && stmt.body && ts.isModuleBlock(stmt.body)) {
      collectExportedTypeDeclsInStatements(stmt.body.statements, sourceFile, relFile, byName);
    }
  }
}

export function evaluateDuplicateTypeExports(repoRoot) {
  const srcDir = path.join(repoRoot, 'src');
  if (!fs.existsSync(srcDir) || !fs.statSync(srcDir).isDirectory()) {
    return {
      ok: false,
      srcExists: false,
      scannedFiles: 0,
      exportedCount: 0,
      duplicates: [],
    };
  }

  const files = collectTsFiles(srcDir);
  const byName = new Map();
  let exportedCount = 0;

  for (const filePath of files) {
    const content = fs.readFileSync(filePath, 'utf8');
    const relFile = path.relative(repoRoot, filePath).split(path.sep).join('/');
    const scriptKind = filePath.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
    const sourceFile = ts.createSourceFile(
      filePath,
      content,
      ts.ScriptTarget.Latest,
      true,
      scriptKind,
    );
    const beforeSize = byName.size;
    collectExportedTypeDeclsInStatements(sourceFile.statements, sourceFile, relFile, byName);
    void beforeSize;
  }

  const duplicates = [];
  for (const [name, occurrences] of byName.entries()) {
    exportedCount += occurrences.length;
    if (occurrences.length > 1) {
      duplicates.push({
        name,
        occurrences: [...occurrences].sort((a, b) =>
          a.file === b.file ? a.line - b.line : a.file.localeCompare(b.file),
        ),
      });
    }
  }

  duplicates.sort((a, b) => a.name.localeCompare(b.name));

  return {
    ok: duplicates.length === 0,
    srcExists: true,
    scannedFiles: files.length,
    exportedCount,
    duplicates,
  };
}

export function runCheckDuplicateExportsCli(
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
    console.log('Usage: node scripts/check-duplicate-exports.mjs [--json] [--root <dir>]');
    return 0;
  }

  const repoRoot = rootArg ? path.resolve(defaultRoot, rootArg) : defaultRoot;
  const result = evaluateDuplicateTypeExports(repoRoot);

  if (json) {
    console.log(JSON.stringify(result, null, 2));
  } else if (!result.srcExists) {
    console.error('Duplicate type export check failed: src/ directory not found.');
  } else if (!result.ok) {
    console.error(
      `Duplicate type export check failed: found ${result.duplicates.length} duplicate exported type name(s) in src/:`,
    );
    for (const dup of result.duplicates) {
      const locs = dup.occurrences.map((o) => `${o.file}:${o.line} (${o.kind})`).join(', ');
      console.error(`  - ${dup.name}: ${locs}`);
    }
  } else {
    console.log(
      `Duplicate type export check passed (${result.exportedCount} unique exported types across ${result.scannedFiles} files in src/).`,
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
  const exitCode = runCheckDuplicateExportsCli();
  if (exitCode !== 0) {
    process.exit(exitCode);
  }
}
