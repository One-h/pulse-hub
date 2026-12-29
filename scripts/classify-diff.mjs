import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const sensitive = [
  /(?:^|\/)(?:Cargo\.(?:toml|lock)|package(?:-lock)?\.json|pnpm-lock\.yaml)$/,
  /^\.github\/workflows\//,
  /^\.semgrep(?:\/|ignore$)/,
  /^scripts\/(?:bump-version|update-homebrew|generate-updater-latest|detect-ci-changes)\.[^/]+$/,
  /^scripts\/(?:check-[^/]*|classify-diff)\.mjs$/,
  /^scripts\/check-semgrep\.sh$/,
  /^src-tauri\/(?:capabilities\/|tauri\.conf\.json$|src\/commands\/)/,
  /^crates\/(?:core-bus\/src\/bus\/secrets|hub-app\/src\/secret_service|hub-store\/src\/(?:secrets|migrations))\.rs$/,
  /^src\/features\/widgets\/(?:sandbox\/|renderers\/HtmlSandboxCard\.tsx$)/,
  /^(?:schemas|crates\/(?:hub-contracts|agent-workspace))\//,
];

function isTest(path) {
  return /(^|\/)(?:tests?|__tests__|fixtures)\//.test(path) ||
    /(?:^|[/.])(?:test|spec)\.[cm]?[jt]sx?$/.test(path) ||
    /(?:^|[/_])tests?\.rs$/.test(path);
}

// --no-renames exposes both sides, including moves out of a protected directory.
// NUL delimiters preserve tabs and line breaks in Git paths.
export function classifyDiff(numstat) {
  const reasons = [];
  let lines = 0;
  let coreFiles = 0;
  for (const entry of numstat.split('\0')) {
    if (!entry) continue;
    const match = /^(\d+|-)\t(\d+|-)\t(.+)$/s.exec(entry);
    if (!match) throw new Error('Invalid git diff --numstat entry');
    const [, added, deleted, path] = match;
    if (sensitive.some((pattern) => pattern.test(path))) {
      reasons.push('sensitive path ' + JSON.stringify(path));
    }
    if (isTest(path) || /\.(?:md|mdx|rst|txt)$/i.test(path)) continue;
    if (/^(?:crates|src|src-tauri|widgets|scripts)\//.test(path)) coreFiles++;
    if (added !== '-' && deleted !== '-') lines += Number(added) + Number(deleted);
  }
  if (lines > 400) reasons.push(lines + ' non-test lines > 400');
  if (coreFiles > 8) reasons.push(coreFiles + ' core files > 8');
  const risk = reasons.length ? 'high' : 'low';
  if (!reasons.length) reasons.push(lines + ' non-test lines, ' + coreFiles + ' core files, no sensitive paths');
  return { risk, reasons };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { EVENT_NAME, BASE_SHA, HEAD_SHA, GITHUB_OUTPUT } = process.env;
  if (!['pull_request', 'push'].includes(EVENT_NAME) ||
      ![BASE_SHA, HEAD_SHA].every((sha) => /^[a-f0-9]{40}$/.test(sha))) {
    throw new Error('Expected a push or pull_request with base and head SHAs');
  }
  const range = EVENT_NAME === 'pull_request' ? [BASE_SHA + '...' + HEAD_SHA] : [BASE_SHA, HEAD_SHA];
  const diff = execFileSync('git', ['diff', '--no-renames', '--numstat', '-z', ...range, '--'],
    { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const { risk, reasons } = classifyDiff(diff);
  const output = 'AUTO_MERGE_RISK=' + risk + '\nAUTO_MERGE_REASONS=' + JSON.stringify(reasons) + '\n';
  process.stdout.write(output);
  if (GITHUB_OUTPUT) appendFileSync(GITHUB_OUTPUT, output);
}
