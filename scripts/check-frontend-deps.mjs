import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';

export const FEATURE_LAYERS = Object.freeze({
  canvas: 0,
  widgets: 1,
  artifacts: 2,
  agent: 3,
  notifications: 4,
  search: 4,
  hitl: 4,
  desktop: 4,
  settings: 5,
});

export const ALLOWED_FEATURES = Object.freeze(Object.keys(FEATURE_LAYERS));

const SOURCE_EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts'];
const RESOLVE_CANDIDATE_EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts', '.d.ts', '.js', '.mjs', '.cjs'];

const DEFAULT_PATH_ALIASES = Object.freeze({
  '@app': ['src/app/index.ts'],
  '@app/*': ['src/app/*'],
  '@contracts': ['src/contracts/index.ts'],
  '@contracts/*': ['src/contracts/*'],
  '@features/*': ['src/features/*'],
  '@platform': ['src/platform/index.ts'],
  '@platform/*': ['src/platform/*'],
  '@shared/*': ['src/shared/*'],
});

function toPosix(filePath) {
  return filePath.split(path.sep).join('/');
}

function collectTsFiles(dir, files = []) {
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
    return files;
  }
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectTsFiles(fullPath, files);
    } else if (
      entry.isFile() &&
      SOURCE_EXTENSIONS.some((ext) => entry.name.endsWith(ext)) &&
      !entry.name.endsWith('.d.ts') &&
      !entry.name.endsWith('.d.mts')
    ) {
      files.push(path.resolve(fullPath));
    }
  }
  return files;
}

function loadCompilerContext(repoRoot) {
  const tsconfigPath = path.join(repoRoot, 'tsconfig.json');
  let options = {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    allowImportingTsExtensions: true,
    baseUrl: repoRoot,
    paths: { ...DEFAULT_PATH_ALIASES },
  };

  if (fs.existsSync(tsconfigPath)) {
    const readResult = ts.readConfigFile(tsconfigPath, (p) => fs.readFileSync(p, 'utf8'));
    if (!readResult.error && readResult.config) {
      const parsed = ts.parseJsonConfigFileContent(readResult.config, ts.sys, repoRoot);
      options = {
        ...parsed.options,
        baseUrl: parsed.options.baseUrl ?? repoRoot,
        paths: parsed.options.paths ?? { ...DEFAULT_PATH_ALIASES },
      };
    }
  }

  const host = ts.createCompilerHost(options);
  return { options, host };
}

function resolveCandidateOnDisk(baseAbsPath) {
  if (fs.existsSync(baseAbsPath) && fs.statSync(baseAbsPath).isFile()) {
    return path.resolve(baseAbsPath);
  }
  for (const ext of RESOLVE_CANDIDATE_EXTENSIONS) {
    const withExt = `${baseAbsPath}${ext}`;
    if (fs.existsSync(withExt) && fs.statSync(withExt).isFile()) {
      return path.resolve(withExt);
    }
  }
  if (fs.existsSync(baseAbsPath) && fs.statSync(baseAbsPath).isDirectory()) {
    for (const ext of RESOLVE_CANDIDATE_EXTENSIONS) {
      const indexFile = path.join(baseAbsPath, `index${ext}`);
      if (fs.existsSync(indexFile) && fs.statSync(indexFile).isFile()) {
        return path.resolve(indexFile);
      }
    }
  }
  return null;
}

function resolveModuleSpecifier(specifier, fromFileAbs, repoRoot, compilerContext) {
  const tsRes = ts.resolveModuleName(
    specifier,
    fromFileAbs,
    compilerContext.options,
    compilerContext.host,
  );
  if (tsRes.resolvedModule) {
    return {
      resolvedAbs: path.resolve(tsRes.resolvedModule.resolvedFileName),
      isExternal: Boolean(tsRes.resolvedModule.isExternalLibraryImport),
    };
  }

  // Fallback for relative CSS/asset/script imports or alias targets without tsconfig
  let candidateAbs = null;
  if (specifier.startsWith('.')) {
    candidateAbs = path.resolve(path.dirname(fromFileAbs), specifier);
  } else {
    const pathsMap = compilerContext.options.paths ?? DEFAULT_PATH_ALIASES;
    for (const [pattern, targets] of Object.entries(pathsMap)) {
      if (!Array.isArray(targets) || targets.length === 0) continue;
      if (pattern === specifier) {
        candidateAbs = path.resolve(repoRoot, targets[0]);
        break;
      }
      if (pattern.endsWith('/*')) {
        const prefix = pattern.slice(0, -1);
        if (specifier.startsWith(prefix)) {
          const rest = specifier.slice(prefix.length);
          const targetBase = targets[0].replace(/\*$/, rest);
          candidateAbs = path.resolve(repoRoot, targetBase);
          break;
        }
      }
    }
  }

  if (!candidateAbs) {
    return null;
  }
  const diskMatch = resolveCandidateOnDisk(candidateAbs);
  if (diskMatch) {
    return { resolvedAbs: diskMatch, isExternal: false };
  }
  // Even if file doesn't exist on disk (e.g. CSS or missing target), keep normalized path inside src/
  const relToRoot = toPosix(path.relative(repoRoot, candidateAbs));
  if (relToRoot.startsWith('src/')) {
    return { resolvedAbs: candidateAbs, isExternal: false };
  }
  return null;
}

function classifySrcFile(absPath, srcDir) {
  const relToSrc = toPosix(path.relative(srcDir, absPath));
  if (relToSrc.startsWith('..') || path.isAbsolute(relToSrc)) {
    return { layer: 'outside', relToSrc };
  }
  const parts = relToSrc.split('/');
  const top = parts[0];
  if (top === 'features' && parts.length >= 2) {
    const feature = parts[1];
    const isBarrelIndex =
      parts.length === 3 && (parts[2] === 'index.ts' || parts[2] === 'index.tsx');
    return {
      layer: 'features',
      feature,
      isBarrelIndex,
      relToSrc,
    };
  }
  if (top === 'platform') {
    const isPreview = parts[1] === 'preview' || parts[1] === 'preview.ts';
    return { layer: 'platform', isPreview, relToSrc };
  }
  if (top === 'shared') return { layer: 'shared', relToSrc };
  if (top === 'contracts') return { layer: 'contracts', relToSrc };
  if (top === 'app') return { layer: 'app', relToSrc };
  if (top === 'main.tsx') return { layer: 'main', relToSrc };
  return { layer: 'other', relToSrc };
}

function extractFileReferences(filePath) {
  const content = fs.readFileSync(filePath, 'utf8');
  const scriptKind = filePath.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sourceFile = ts.createSourceFile(filePath, content, ts.ScriptTarget.Latest, true, scriptKind);

  const imports = [];
  const tauriRuntimeRefs = [];

  function getLine(node) {
    return sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;
  }

  function visit(node) {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      imports.push({
        specifier: node.moduleSpecifier.text,
        kind: 'import',
        isTypeOnly: Boolean(node.importClause?.isTypeOnly),
        line: getLine(node),
      });
    } else if (
      ts.isExportDeclaration(node) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      imports.push({
        specifier: node.moduleSpecifier.text,
        kind: 'reexport',
        isTypeOnly: Boolean(node.isTypeOnly),
        line: getLine(node),
      });
    } else if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments.length === 1 &&
      ts.isStringLiteral(node.arguments[0])
    ) {
      imports.push({
        specifier: node.arguments[0].text,
        kind: 'dynamic-import',
        isTypeOnly: false,
        line: getLine(node),
      });
    } else if (
      ts.isNewExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === 'URL' &&
      node.arguments &&
      node.arguments.length >= 2 &&
      ts.isStringLiteral(node.arguments[0]) &&
      ts.isPropertyAccessExpression(node.arguments[1]) &&
      ts.isMetaProperty(node.arguments[1].expression) &&
      node.arguments[1].name.text === 'url'
    ) {
      imports.push({
        specifier: node.arguments[0].text,
        kind: 'url-worker',
        isTypeOnly: false,
        line: getLine(node),
      });
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference) &&
      ts.isStringLiteral(node.moduleReference.expression)
    ) {
      imports.push({
        specifier: node.moduleReference.expression.text,
        kind: 'import-equals',
        isTypeOnly: false,
        line: getLine(node),
      });
    } else if (ts.isIdentifier(node) && node.text === 'isTauriRuntime') {
      tauriRuntimeRefs.push(getLine(node));
    }

    ts.forEachChild(node, visit);
  }

  visit(sourceFile);
  return { imports, tauriRuntimeRefs };
}

/**
 * Compute all Strongly Connected Components (Tarjan) representing cycles:
 * either size > 1 or size === 1 with a self-loop.
 */
export function findDirectedCycles(nodes, adjMap) {
  let index = 0;
  const indices = new Map();
  const lowlink = new Map();
  const stack = [];
  const onStack = new Set();
  const cycles = [];

  const sortedNodes = [...nodes].sort();

  function strongConnect(v) {
    indices.set(v, index);
    lowlink.set(v, index);
    index += 1;
    stack.push(v);
    onStack.add(v);

    const neighbors = [...(adjMap.get(v) ?? [])].sort();
    for (const w of neighbors) {
      if (!indices.has(w)) {
        strongConnect(w);
        lowlink.set(v, Math.min(lowlink.get(v), lowlink.get(w)));
      } else if (onStack.has(w)) {
        lowlink.set(v, Math.min(lowlink.get(v), indices.get(w)));
      }
    }

    if (lowlink.get(v) === indices.get(v)) {
      const component = [];
      while (true) {
        const w = stack.pop();
        onStack.delete(w);
        component.push(w);
        if (w === v) break;
      }
      if (component.length > 1 || adjMap.get(v)?.has(v)) {
        cycles.push(component.sort());
      }
    }
  }

  for (const node of sortedNodes) {
    if (!indices.has(node)) {
      strongConnect(node);
    }
  }

  cycles.sort((a, b) => a[0].localeCompare(b[0]));
  return cycles;
}

function buildCycleTrail(componentNodes, adjMap) {
  const compSet = new Set(componentNodes);
  const start = componentNodes[0];
  // Find a simple closed walk inside the SCC starting from `start`
  const visited = new Set();
  const pathStack = [start];

  function dfs(curr) {
    const neighbors = [...(adjMap.get(curr) ?? [])].filter((n) => compSet.has(n)).sort();
    for (const next of neighbors) {
      if (next === start) {
        return [...pathStack, start];
      }
      if (!visited.has(next)) {
        visited.add(next);
        pathStack.push(next);
        const found = dfs(next);
        if (found) return found;
        pathStack.pop();
      }
    }
    return null;
  }

  return dfs(start) ?? componentNodes;
}

export function evaluateFrontendDeps(repoRoot) {
  const absRoot = path.resolve(repoRoot);
  const srcDir = path.join(absRoot, 'src');

  if (!fs.existsSync(srcDir) || !fs.statSync(srcDir).isDirectory()) {
    return {
      ok: false,
      srcExists: false,
      scannedFiles: 0,
      violations: [
        {
          rule: 'missing-src',
          file: 'src',
          line: 1,
          message: 'src/ directory not found.',
        },
      ],
      fileCycles: [],
      featureCycles: [],
      featureEdges: {},
    };
  }

  const files = collectTsFiles(srcDir);
  const compilerContext = loadCompilerContext(absRoot);

  const fileAdj = new Map();
  const fileNodes = new Set();
  const featureAdj = new Map();
  const featureNodes = new Set(ALLOWED_FEATURES);
  for (const feat of ALLOWED_FEATURES) {
    featureAdj.set(feat, new Set());
  }

  const violations = [];
  const unknownFeaturesReported = new Set();

  for (const fileAbs of files) {
    const fileRel = toPosix(path.relative(absRoot, fileAbs));
    fileNodes.add(fileRel);
    if (!fileAdj.has(fileRel)) {
      fileAdj.set(fileRel, new Set());
    }

    const fromInfo = classifySrcFile(fileAbs, srcDir);
    if (
      fromInfo.layer === 'features' &&
      !Object.prototype.hasOwnProperty.call(FEATURE_LAYERS, fromInfo.feature)
    ) {
      if (!unknownFeaturesReported.has(fromInfo.feature)) {
        unknownFeaturesReported.add(fromInfo.feature);
        violations.push({
          rule: 'unknown-feature-layer',
          file: fileRel,
          line: 1,
          message: `Feature "${fromInfo.feature}" is not registered in FEATURE_LAYERS (L0-L5).`,
        });
      }
    }

    const { imports, tauriRuntimeRefs } = extractFileReferences(fileAbs);

    // Preview isolation: isTauriRuntime identifier forbidden in features/ and app/
    if (fromInfo.layer === 'features' || fromInfo.layer === 'app') {
      for (const line of tauriRuntimeRefs) {
        violations.push({
          rule: 'forbidden-tauri-runtime-branch',
          file: fileRel,
          line,
          message: `${fromInfo.layer}/ must not reference isTauriRuntime; use @platform/api or @platform/events transport (#404).`,
        });
      }
    }

    for (const imp of imports) {
      const { specifier, line } = imp;

      // Tauri API isolation: only src/platform/** may import @tauri-apps/api*
      if (specifier === '@tauri-apps/api' || specifier.startsWith('@tauri-apps/api/')) {
        if (fromInfo.layer !== 'platform') {
          violations.push({
            rule: 'tauri-api-isolation',
            file: fileRel,
            line,
            specifier,
            message: `Only src/platform/** may import "${specifier}" (found in ${fileRel}:${line}).`,
          });
        }
        continue;
      }

      const resolved = resolveModuleSpecifier(specifier, fileAbs, absRoot, compilerContext);
      if (!resolved || resolved.isExternal) {
        continue;
      }

      const targetAbs = resolved.resolvedAbs;
      const targetRel = toPosix(path.relative(absRoot, targetAbs));
      const toInfo = classifySrcFile(targetAbs, srcDir);

      // Record file-level edge inside src/ (for TS source files)
      if (
        toInfo.layer !== 'outside' &&
        SOURCE_EXTENSIONS.some((ext) => targetAbs.endsWith(ext)) &&
        !targetAbs.endsWith('.d.ts') &&
        !targetAbs.endsWith('.d.mts')
      ) {
        fileNodes.add(targetRel);
        if (!fileAdj.has(targetRel)) {
          fileAdj.set(targetRel, new Set());
        }
        fileAdj.get(fileRel).add(targetRel);
      }

      // Rule: preview isolation in features/ and app/
      if ((fromInfo.layer === 'features' || fromInfo.layer === 'app') && toInfo.isPreview) {
        violations.push({
          rule: 'forbidden-preview-import',
          file: fileRel,
          line,
          specifier,
          target: targetRel,
          message: `${fromInfo.layer}/ must not import platform/preview ("${specifier}" -> ${targetRel}).`,
        });
      }

      // Rule: contracts/ cannot depend on higher layers
      if (
        fromInfo.layer === 'contracts' &&
        (toInfo.layer === 'shared' ||
          toInfo.layer === 'platform' ||
          toInfo.layer === 'features' ||
          toInfo.layer === 'app')
      ) {
        violations.push({
          rule: 'contracts-boundary',
          file: fileRel,
          line,
          specifier,
          target: targetRel,
          message: `contracts/ cannot import from ${toInfo.layer}/ ("${specifier}" -> ${targetRel}).`,
        });
      }

      // Rule: shared/ cannot import features/, platform/, or app/
      if (
        fromInfo.layer === 'shared' &&
        (toInfo.layer === 'features' || toInfo.layer === 'platform' || toInfo.layer === 'app')
      ) {
        violations.push({
          rule: 'shared-boundary',
          file: fileRel,
          line,
          specifier,
          target: targetRel,
          message: `shared/ cannot import from ${toInfo.layer}/ ("${specifier}" -> ${targetRel}).`,
        });
      }

      // Rule: platform/ cannot import features/ or app/
      if (
        fromInfo.layer === 'platform' &&
        (toInfo.layer === 'features' || toInfo.layer === 'app')
      ) {
        violations.push({
          rule: 'platform-boundary',
          file: fileRel,
          line,
          specifier,
          target: targetRel,
          message: `platform/ cannot import from ${toInfo.layer}/ ("${specifier}" -> ${targetRel}).`,
        });
      }

      // Rule: app/ can only be imported by app/ and main.tsx
      if (toInfo.layer === 'app' && fromInfo.layer !== 'app' && fromInfo.layer !== 'main') {
        violations.push({
          rule: 'app-boundary',
          file: fileRel,
          line,
          specifier,
          target: targetRel,
          message: `Only src/main.tsx and src/app/** may import app/ ("${specifier}" -> ${targetRel}).`,
        });
      }

      // Rule: cross-feature & app->feature imports MUST go through feature index.ts
      if (
        toInfo.layer === 'features' &&
        (fromInfo.layer !== 'features' || fromInfo.feature !== toInfo.feature)
      ) {
        if (!toInfo.isBarrelIndex) {
          violations.push({
            rule: 'feature-barrel-only',
            file: fileRel,
            line,
            specifier,
            target: targetRel,
            message: `Cross-boundary import into features/${toInfo.feature} must go through its index.ts ("${specifier}" -> ${targetRel}).`,
          });
        }
      }

      // Rule: L0-L5 strict unidirectional feature layering
      if (
        fromInfo.layer === 'features' &&
        toInfo.layer === 'features' &&
        fromInfo.feature !== toInfo.feature
      ) {
        featureNodes.add(fromInfo.feature);
        featureNodes.add(toInfo.feature);
        if (!featureAdj.has(fromInfo.feature)) {
          featureAdj.set(fromInfo.feature, new Set());
        }
        featureAdj.get(fromInfo.feature).add(toInfo.feature);

        const fromLevel = FEATURE_LAYERS[fromInfo.feature];
        const toLevel = FEATURE_LAYERS[toInfo.feature];
        if (fromLevel !== undefined && toLevel !== undefined && fromLevel <= toLevel) {
          const relation = fromLevel === toLevel ? 'same-layer' : 'upward';
          violations.push({
            rule: 'feature-layer-violation',
            file: fileRel,
            line,
            specifier,
            target: targetRel,
            message: `Forbidden ${relation} feature dependency: ${fromInfo.feature} (L${fromLevel}) -> ${toInfo.feature} (L${toLevel}) in ${fileRel}:${line}.`,
          });
        }
      }
    }
  }

  // Detect feature-level cycles
  const featureSccs = findDirectedCycles(featureNodes, featureAdj);
  const featureCycles = featureSccs.map((comp) => ({
    nodes: comp,
    trail: buildCycleTrail(comp, featureAdj),
  }));
  for (const cycle of featureCycles) {
    violations.push({
      rule: 'feature-cycle',
      file: `src/features/${cycle.nodes[0]}`,
      line: 1,
      message: `Feature-level dependency cycle detected: ${cycle.trail.join(' -> ')}.`,
    });
  }

  // Detect file-level cycles
  const fileSccs = findDirectedCycles(fileNodes, fileAdj);
  const fileCycles = fileSccs.map((comp) => ({
    nodes: comp,
    trail: buildCycleTrail(comp, fileAdj),
  }));
  for (const cycle of fileCycles) {
    violations.push({
      rule: 'file-cycle',
      file: cycle.nodes[0],
      line: 1,
      message: `File-level dependency cycle detected: ${cycle.trail.join(' -> ')}.`,
    });
  }

  const featureEdges = {};
  for (const feat of [...featureNodes].sort()) {
    featureEdges[feat] = [...(featureAdj.get(feat) ?? [])].sort();
  }

  return {
    ok: violations.length === 0,
    srcExists: true,
    scannedFiles: files.length,
    violations,
    fileCycles,
    featureCycles,
    featureEdges,
  };
}

export function runCheckFrontendDepsCli(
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
    console.log('Usage: node scripts/check-frontend-deps.mjs [--json] [--root <dir>]');
    return 0;
  }

  const repoRoot = rootArg ? path.resolve(defaultRoot, rootArg) : defaultRoot;
  const result = evaluateFrontendDeps(repoRoot);

  if (json) {
    console.log(JSON.stringify(result, null, 2));
  } else if (!result.srcExists) {
    console.error('Frontend dependency check failed: src/ directory not found.');
  } else if (!result.ok) {
    console.error(
      `Frontend dependency & cycle check failed with ${result.violations.length} violation(s):`,
    );
    for (const v of result.violations) {
      console.error(`  - [${v.rule}] ${v.message}`);
    }
  } else {
    console.log(
      `Frontend dependency & cycle check passed (${result.scannedFiles} files scanned, 0 layer violations, 0 feature cycles, 0 file cycles).`,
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
  const exitCode = runCheckFrontendDepsCli();
  if (exitCode !== 0) {
    process.exit(exitCode);
  }
}
