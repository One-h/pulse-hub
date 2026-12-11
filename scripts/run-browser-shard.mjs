import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const DEFAULT_BROWSER_TEST_WEIGHT_MS = 6500;

/**
 * Measured per-file execution durations (ms) on GitHub Actions `ubuntu-latest`
 * (baseline: main f5d0033 / Run 47979191065). Any newly added `tests/browser/**\/*.test.ts`
 * file not listed here is still auto-discovered and assigned `DEFAULT_BROWSER_TEST_WEIGHT_MS`.
 */
export const BROWSER_TEST_WEIGHTS_MS = Object.freeze({
  'tests/browser/acp-session-cards.test.ts': 37048,
  'tests/browser/pulse-beam.test.ts': 20481,
  'tests/browser/notification-rules.test.ts': 18921,
  'tests/browser/drawer-outside-dismiss.test.ts': 11282,
  'tests/browser/auto-layout-acp-fit-view.test.ts': 10192,
  'tests/browser/confirm-modal-delete.test.ts': 9942,
  'tests/browser/markdown-external-links.test.ts': 8551,
  'tests/browser/pinned-cards.test.ts': 8266,
  'tests/browser/acp-lineage.test.ts': 8087,
  'tests/browser/acp-dsh-engine.test.ts': 8073,
  'tests/browser/acp-timeline-perf.test.ts': 7688,
  'tests/browser/acp-timeline-collapse-thought-tool.test.ts': 6500,
  'tests/browser/acp-timeline-process-group.test.ts': 6500,
  'tests/browser/i18n.test.ts': 7556,
  'tests/browser/acp-timeline-scroll-bottom.test.ts': 7531,
  'tests/browser/acp-force-send-queue.test.ts': 6500,
  'tests/browser/acp-timeline-artifact-locate.test.ts': 6500,
  'tests/browser/acp-focus-linked-artifacts.test.ts': 8500,
  'tests/browser/acp-focus-delete-linked-artifact.test.ts': 9000,
  'tests/browser/focus-modal-resize.test.ts': 7500,
  'tests/browser/notification-center.test.ts': 7453,
  'tests/browser/hitl-badge-and-clear.test.ts': 7217,
  'tests/browser/acp-lineage-tree.test.ts': 7191,
  'tests/browser/card-four-corner-resize.test.ts': 7300,
  'tests/browser/card-ai-actions.test.ts': 7167,
  'tests/browser/acp-thought-level.test.ts': 7094,
  'tests/browser/acp-create-engine-capabilities-probe.test.ts': 7200,
  'tests/browser/acp-shortcut-and-defaults.test.ts': 7000,
  'tests/browser/acp-create-viewport-focus.test.ts': 8500,
  'tests/browser/acp-canvas-shortcuts-blur.test.ts': 7000,
  'tests/browser/builtin-practical-widgets.test.ts': 6941,
  'tests/browser/agent-ops-widget.test.ts': 7000,
  'tests/browser/canvas-pan.test.ts': 6806,
  'tests/browser/canvas-offscreen-containment.test.ts': 11000,
  'tests/browser/canvas-pan-zoom-fastpath.test.ts': 9500,
  'tests/browser/canvas-semantic-zoom.test.ts': 9000,
  'tests/browser/canvas-wheel-gesture-lock.test.ts': 8500,
  'tests/browser/acp-markdown.test.ts': 6542,
  'tests/browser/schema-callout-flow-blocks.test.ts': 6500,
  'tests/browser/schema-sketch-block.test.ts': 7500,
  'tests/browser/sketch-color-aliases-dark-polish.test.ts': 7500,
  'tests/browser/vertical-scroll-graph-sketch.test.ts': 10000,
  'tests/browser/sketch-autostack-layout.test.ts': 7500,
  'tests/browser/sketch-callout-geometry-audit.test.ts': 7500,
  'tests/browser/artifact-deliverable.test.ts': 6503,
  'tests/browser/artifact-file-reference.test.ts': 7000,
  'tests/browser/canvas-rich-patch.test.ts': 6500,
  'tests/browser/github-dev-watcher-depends.test.ts': 6490,
  'tests/browser/settings-modal-ia.test.ts': 6397,
  'tests/browser/edge-adapted-drawer.test.ts': 6384,
  'tests/browser/acp-composer-multiline.test.ts': 6269,
  'tests/browser/acp-card-default-height.test.ts': 6249,
  'tests/browser/canvas-freeze-lifecycle.test.ts': 5758,
  'tests/browser/acp-attachments.test.ts': 5692,
  'tests/browser/trackpad-gestures.test.ts': 5457,
  'tests/browser/app-updater.test.ts': 5445,
  'tests/browser/hotkey-recording.test.ts': 4989,
  'tests/browser/artifact-live-promotion.test.ts': 4927,
  'tests/browser/http-poll-resolvers-approval.test.ts': 5000,
  'tests/browser/shared-resolvers.test.ts': 6000,
  'tests/browser/monitor-acp-feedback.test.ts': 6500,
  'tests/browser/pulse-topology.test.ts': 4586,
  'tests/browser/edgeDrawerLockResize.test.ts': 4571,
  'tests/browser/archived-artifacts-cascade.test.ts': 4501,
  'tests/browser/acp-collapse-session-artifacts.test.ts': 5200,
  'tests/browser/hitl-tray.test.ts': 4417,
  'tests/browser/app-store-isolation.test.ts': 4347,
  'tests/browser/settings-agent-cwd.test.ts': 4303,
  'tests/browser/artifact-living-graph.test.ts': 4155,
  'tests/browser/artifact-graph-rich-nodes.test.ts': 6800,
  'tests/browser/graph-live-replay-motion.test.ts': 7200,
  'tests/browser/graph-video-export.test.ts': 7500,
  'tests/browser/graph-video-export-v2.test.ts': 8500,
  'tests/browser/rich-sketch-replay-video.test.ts': 8500,
  'tests/browser/rich-whiteboard-surface.test.ts': 9000,
  'tests/browser/graph-wheel-pinch-zoom.test.ts': 6500,
  'tests/browser/updater-fallback.test.ts': 3581,
  'tests/browser/acp-batch-memo-sync.test.ts': 3284,
  'tests/browser/acp-sidecar-observer.test.ts': 6500,
  'tests/browser/acp-status-visuals-and-title.test.ts': 6800,
  'tests/browser/acp-timeline-history-pagination.test.ts': 3090,
  'tests/browser/html-sandbox.test.ts': 253,
});

function toPosixRelativePath(rootDir, fullPath) {
  return path.relative(rootDir, fullPath).replace(/\\/g, '/');
}

/**
 * Recursively discover all `tests/browser/**\/*.test.ts` files in deterministic sorted order.
 */
export function discoverBrowserTestFiles(rootDir = process.cwd(), relativeDir = 'tests/browser') {
  const startDir = path.resolve(rootDir, relativeDir);
  if (!fs.existsSync(startDir)) {
    return [];
  }

  const discovered = [];
  const walk = (currentDir) => {
    const entries = fs.readdirSync(currentDir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.name === 'node_modules') {
        continue;
      }
      const fullPath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
      } else if (entry.isFile() && entry.name.endsWith('.test.ts')) {
        discovered.push(toPosixRelativePath(rootDir, fullPath));
      }
    }
  };

  walk(startDir);
  discovered.sort((a, b) => a.localeCompare(b));
  return discovered;
}

export function parseShardSpec(rawSpec) {
  const trimmed = String(rawSpec ?? '').trim();
  const match = trimmed.match(/^(\d+)\/(\d+)$/);
  if (!match) {
    throw new Error(`Invalid --shard value "${trimmed}". Expected "<index>/<total>" (e.g. "1/4").`);
  }
  const shardIndex = Number.parseInt(match[1], 10);
  const totalShards = Number.parseInt(match[2], 10);
  if (!Number.isInteger(totalShards) || totalShards < 1) {
    throw new Error(`Invalid total shard count "${match[2]}": must be >= 1.`);
  }
  if (!Number.isInteger(shardIndex) || shardIndex < 1 || shardIndex > totalShards) {
    throw new Error(
      `Invalid shard index "${match[1]}" for total ${totalShards}: must be between 1 and ${totalShards}.`,
    );
  }
  return { shardIndex, totalShards };
}

/**
 * Longest Processing Time First (LPT) greedy bin-packing balancer across `totalShards` shards.
 * Guarantees deterministic assignment, zero omissions, and zero duplicates across shards.
 */
export function computeBalancedBrowserShards(
  testFiles,
  totalShards,
  weights = BROWSER_TEST_WEIGHTS_MS,
  defaultWeightMs = DEFAULT_BROWSER_TEST_WEIGHT_MS,
) {
  if (!Number.isInteger(totalShards) || totalShards < 1) {
    throw new Error(`totalShards must be a positive integer, got ${totalShards}`);
  }

  const uniqueFiles = [];
  const seen = new Set();
  for (const rawFile of testFiles ?? []) {
    const normalized = String(rawFile ?? '')
      .trim()
      .replace(/\\/g, '/')
      .replace(/^(?:\.\/)+/, '');
    if (normalized && !seen.has(normalized)) {
      seen.add(normalized);
      uniqueFiles.push(normalized);
    }
  }

  const weighted = uniqueFiles.map((file) => {
    const configured = weights?.[file];
    const weightMs =
      typeof configured === 'number' && Number.isFinite(configured) && configured > 0
        ? configured
        : defaultWeightMs;
    return { file, weightMs };
  });

  // Sort heaviest first; break ties lexicographically for cross-OS determinism.
  weighted.sort((a, b) => b.weightMs - a.weightMs || a.file.localeCompare(b.file));

  const buckets = Array.from({ length: totalShards }, (_, idx) => ({
    shardIndex: idx + 1,
    totalShards,
    files: [],
    totalWeightMs: 0,
    weightsByFile: {},
  }));

  for (const item of weighted) {
    let target = buckets[0];
    for (let i = 1; i < buckets.length; i += 1) {
      const candidate = buckets[i];
      if (
        candidate.totalWeightMs < target.totalWeightMs ||
        (candidate.totalWeightMs === target.totalWeightMs &&
          candidate.files.length < target.files.length) ||
        (candidate.totalWeightMs === target.totalWeightMs &&
          candidate.files.length === target.files.length &&
          candidate.shardIndex < target.shardIndex)
      ) {
        target = candidate;
      }
    }
    target.files.push(item.file);
    target.totalWeightMs += item.weightMs;
    target.weightsByFile[item.file] = item.weightMs;
  }

  return buckets;
}

export function getBrowserShardPlan({
  rootDir = process.cwd(),
  shardIndex,
  totalShards,
  weights = BROWSER_TEST_WEIGHTS_MS,
  defaultWeightMs = DEFAULT_BROWSER_TEST_WEIGHT_MS,
}) {
  const allFiles = discoverBrowserTestFiles(rootDir);
  const shards = computeBalancedBrowserShards(allFiles, totalShards, weights, defaultWeightMs);
  const selected = shards[shardIndex - 1];
  if (!selected) {
    throw new Error(`Shard ${shardIndex}/${totalShards} out of range.`);
  }
  return { allFiles, shards, selected };
}

function parseCliArgs(argv) {
  let shardSpec = process.env.BROWSER_SHARD ?? '';
  let dryRun = false;
  let rootDir = '';
  const extraVitestArgs = [];

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--') {
      extraVitestArgs.push(...argv.slice(i + 1));
      break;
    }
    if (arg.startsWith('--shard=')) {
      shardSpec = arg.slice('--shard='.length);
    } else if (arg === '--shard') {
      shardSpec = argv[++i] ?? '';
    } else if (arg === '--dry-run') {
      dryRun = true;
    } else if (arg.startsWith('--root=')) {
      rootDir = arg.slice('--root='.length);
    } else if (arg === '--root') {
      rootDir = argv[++i] ?? '';
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  const { shardIndex, totalShards } = parseShardSpec(shardSpec);
  return { shardIndex, totalShards, dryRun, rootDir, extraVitestArgs };
}

function defaultRunVitest(args, cwd) {
  const pnpmCmd = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm';
  const result = spawnSync(pnpmCmd, ['exec', 'vitest', ...args], {
    cwd,
    stdio: 'inherit',
    env: process.env,
  });
  if (result.error) {
    throw result.error;
  }
  return result.status ?? 1;
}

export function runBrowserShardCli(
  argv = process.argv.slice(2),
  defaultRootDir = process.cwd(),
  vitestRunner = defaultRunVitest,
) {
  const opts = parseCliArgs(argv);
  const rootDir = opts.rootDir ? path.resolve(opts.rootDir) : defaultRootDir;
  const plan = getBrowserShardPlan({
    rootDir,
    shardIndex: opts.shardIndex,
    totalShards: opts.totalShards,
  });

  const { selected, allFiles } = plan;
  console.log(
    `[browser-shard] Shard ${selected.shardIndex}/${selected.totalShards}: ${selected.files.length}/${allFiles.length} test file(s), estimated test time ${(selected.totalWeightMs / 1000).toFixed(1)}s`,
  );
  for (const file of selected.files) {
    console.log(
      `[browser-shard]   - ${file} (${(selected.weightsByFile[file] / 1000).toFixed(2)}s est)`,
    );
  }

  if (opts.dryRun) {
    return { exitCode: 0, plan };
  }

  if (selected.files.length === 0) {
    console.log(
      `[browser-shard] Shard ${selected.shardIndex}/${selected.totalShards} has no assigned browser test files; exiting 0.`,
    );
    return { exitCode: 0, plan };
  }

  const vitestArgs = [
    'run',
    '--config',
    'vitest.browser.config.ts',
    ...opts.extraVitestArgs,
    ...selected.files,
  ];
  const exitCode = vitestRunner(vitestArgs, rootDir);
  return { exitCode, plan };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const { exitCode } = runBrowserShardCli();
    process.exit(exitCode);
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}
