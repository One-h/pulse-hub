import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';

export const DEFAULT_MAX_FEATURE_EXPORTS = 40;

function hasExportModifier(node) {
  if (!ts.canHaveModifiers(node)) return false;
  const modifiers = ts.getModifiers(node);
  return Boolean(modifiers?.some((mod) => mod.kind === ts.SyntaxKind.ExportKeyword));
}

function collectBindingIdentifiers(nameNode, out) {
  if (ts.isIdentifier(nameNode)) {
    out.push(nameNode.text);
    return;
  }
  if (ts.isObjectBindingPattern(nameNode) || ts.isArrayBindingPattern(nameNode)) {
    for (const el of nameNode.elements) {
      if (ts.isBindingElement(el)) {
        collectBindingIdentifiers(el.name, out);
      }
    }
  }
}

export function analyzeFeatureIndexExports(filePath, content = fs.readFileSync(filePath, 'utf8')) {
  const sourceFile = ts.createSourceFile(
    filePath,
    content,
    ts.ScriptTarget.Latest,
    true,
    filePath.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );

  const exportedSymbols = [];
  const wildcardExports = [];

  for (const stmt of sourceFile.statements) {
    const line = sourceFile.getLineAndCharacterOfPosition(stmt.getStart(sourceFile)).line + 1;

    if (ts.isExportDeclaration(stmt)) {
      if (!stmt.exportClause) {
        const moduleSpec =
          stmt.moduleSpecifier && ts.isStringLiteral(stmt.moduleSpecifier)
            ? stmt.moduleSpecifier.text
            : '<unknown>';
        wildcardExports.push({ line, moduleSpecifier: moduleSpec });
      } else if (ts.isNamespaceExport(stmt.exportClause)) {
        exportedSymbols.push(stmt.exportClause.name.text);
      } else if (ts.isNamedExports(stmt.exportClause)) {
        for (const spec of stmt.exportClause.elements) {
          exportedSymbols.push(spec.name.text);
        }
      }
      continue;
    }

    if (ts.isExportAssignment(stmt)) {
      exportedSymbols.push(stmt.isExportEquals ? 'export=' : 'default');
      continue;
    }

    if (!hasExportModifier(stmt)) {
      continue;
    }

    const modifiers = ts.getModifiers(stmt) ?? [];
    if (modifiers.some((mod) => mod.kind === ts.SyntaxKind.DefaultKeyword)) {
      exportedSymbols.push('default');
      continue;
    }

    if (ts.isVariableStatement(stmt)) {
      for (const decl of stmt.declarationList.declarations) {
        collectBindingIdentifiers(decl.name, exportedSymbols);
      }
    } else if (
      (ts.isFunctionDeclaration(stmt) ||
        ts.isClassDeclaration(stmt) ||
        ts.isInterfaceDeclaration(stmt) ||
        ts.isTypeAliasDeclaration(stmt) ||
        ts.isEnumDeclaration(stmt)) &&
      stmt.name
    ) {
      exportedSymbols.push(stmt.name.text);
    } else if (ts.isModuleDeclaration(stmt) && stmt.name) {
      exportedSymbols.push(ts.isIdentifier(stmt.name) ? stmt.name.text : stmt.name.text);
    }
  }

  return {
    exportCount: exportedSymbols.length,
    exportedSymbols,
    wildcardExports,
  };
}

export function evaluateFeatureExports(repoRoot, options = {}) {
  const maxExports = options.maxExports ?? DEFAULT_MAX_FEATURE_EXPORTS;
  const absRoot = path.resolve(repoRoot);
  const featuresDir = path.join(absRoot, 'src', 'features');

  if (!fs.existsSync(featuresDir) || !fs.statSync(featuresDir).isDirectory()) {
    return {
      ok: false,
      featuresDirExists: false,
      maxExports,
      features: [],
      violations: [
        {
          feature: '*',
          file: 'src/features',
          reason: 'missing-features-dir',
          message: 'src/features directory not found.',
        },
      ],
    };
  }

  const featureNames = fs
    .readdirSync(featuresDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();

  const features = [];
  const violations = [];

  for (const feature of featureNames) {
    const indexAbs = path.join(featuresDir, feature, 'index.ts');
    const relIndex = `src/features/${feature}/index.ts`;
    if (!fs.existsSync(indexAbs) || !fs.statSync(indexAbs).isFile()) {
      features.push({
        feature,
        file: relIndex,
        exists: false,
        exportCount: 0,
        exportedSymbols: [],
        wildcardExports: [],
        ok: false,
      });
      violations.push({
        feature,
        file: relIndex,
        reason: 'missing-index',
        message: `Missing feature barrel entrypoint: ${relIndex}`,
      });
      continue;
    }

    const analysis = analyzeFeatureIndexExports(indexAbs);
    const hasWildcard = analysis.wildcardExports.length > 0;
    const exceedsMax = analysis.exportCount > maxExports;
    const featureOk = !hasWildcard && !exceedsMax;

    features.push({
      feature,
      file: relIndex,
      exists: true,
      exportCount: analysis.exportCount,
      exportedSymbols: analysis.exportedSymbols,
      wildcardExports: analysis.wildcardExports,
      ok: featureOk,
    });

    if (hasWildcard) {
      for (const wc of analysis.wildcardExports) {
        violations.push({
          feature,
          file: relIndex,
          reason: 'wildcard-export-forbidden',
          message: `Wildcard re-export "export * from '${wc.moduleSpecifier}'" is forbidden in ${relIndex}:${wc.line}.`,
        });
      }
    }

    if (exceedsMax) {
      violations.push({
        feature,
        file: relIndex,
        reason: 'exceeds-max-exports',
        exportCount: analysis.exportCount,
        maxExports,
        message: `Feature "${feature}" exports ${analysis.exportCount} symbols in ${relIndex}, exceeding limit of ${maxExports}.`,
      });
    }
  }

  return {
    ok: violations.length === 0,
    featuresDirExists: true,
    maxExports,
    features,
    violations,
  };
}

export function runCheckFeatureExportsCli(
  argv = process.argv.slice(2),
  defaultRoot = process.cwd(),
) {
  let rootArg = '';
  let maxArg = '';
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
    } else if (arg === '--max') {
      const value = argv[++i];
      if (!value) throw new Error('Missing value for --max.');
      maxArg = value;
    } else if (arg.startsWith('--max=')) {
      maxArg = arg.slice('--max='.length);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  if (help) {
    console.log(
      'Usage: node scripts/check-feature-exports.mjs [--json] [--root <dir>] [--max <count>]',
    );
    return 0;
  }

  const maxExports = maxArg ? Number.parseInt(maxArg, 10) : DEFAULT_MAX_FEATURE_EXPORTS;
  if (!Number.isFinite(maxExports) || maxExports < 1) {
    throw new Error(`Invalid --max value: ${maxArg}`);
  }

  const repoRoot = rootArg ? path.resolve(defaultRoot, rootArg) : defaultRoot;
  const result = evaluateFeatureExports(repoRoot, { maxExports });

  if (json) {
    console.log(JSON.stringify(result, null, 2));
  } else if (!result.featuresDirExists) {
    console.error('Feature exports check failed: src/features directory not found.');
  } else if (!result.ok) {
    console.error(
      `Feature exports check failed (${result.violations.length} violation(s), limit <= ${result.maxExports}):`,
    );
    for (const v of result.violations) {
      console.error(`  - ${v.message}`);
    }
  } else {
    const summary = result.features
      .map((f) => `${f.feature}=${f.exportCount}`)
      .join(', ');
    console.log(
      `Feature exports check passed (all ${result.features.length} features <= ${result.maxExports}: ${summary}).`,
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
  const exitCode = runCheckFeatureExportsCli();
  if (exitCode !== 0) {
    process.exit(exitCode);
  }
}
