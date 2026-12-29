import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyDiff } from './classify-diff.mjs';

const entry = (path, add = 1, del = 0) => [add, del, path].join('\t') + '\0';

test('docs, tests and fixtures do not consume the code budget', () => {
  const diff = ['README.md', 'src/a.test.tsx', 'scripts/gate.spec.mjs', 'tests/x.ts',
    'crates/lib/tests/a.rs', 'crates/lib/src/tests.rs', 'fixtures/x.json'].map(p => entry(p, 500)).join('');
  assert.equal(classifyDiff(diff + entry('src/main.tsx')).risk, 'low');
});

test('line budget includes additions and deletions, strictly over 400', () => {
  const diff = entry('src/main.tsx', 250, 150);
  assert.equal(classifyDiff(diff).risk, 'low');
  assert.match(classifyDiff(diff + entry('lib.rs', 0, 1)).reasons[0], /401/);
});

test('core budget is strictly over eight, including binary files', () => {
  const diff = Array.from({ length: 8 }, (_, i) => entry('crates/lib/src/' + i + '.rs')).join('');
  assert.equal(classifyDiff(diff + entry('src/extra.test.ts')).risk, 'low');
  assert.match(classifyDiff(diff + entry('widgets/x/icon.png', '-', '-')).reasons[0], /9 core/);
});

test('each dependency manifest or lockfile is high risk at any depth', () => {
  for (const name of ['package.json', 'package-lock.json', 'pnpm-lock.yaml', 'Cargo.toml', 'Cargo.lock']) {
    for (const prefix of ['', 'crates/hub-app/', 'src-tauri/']) {
      const path = prefix + name;
      const result = classifyDiff(entry(path));
      assert.equal(result.risk, 'high', path);
      assert.ok(result.reasons[0].includes(path));
    }
  }
  assert.equal(classifyDiff(entry('my-package.json') + entry('src-tauri/Cargo.lock.bak')).risk, 'low');
});

test('sensitive paths override size, extension and test exclusions even on deletion', () => {
  for (const path of [
    '.github/workflows/ci.yml', '.semgrep/tests/a.rs', '.semgrepignore', 'scripts/check-semgrep.sh',
    'scripts/bump-version.mjs', 'scripts/update-homebrew.sh', 'scripts/generate-updater-latest.d.mts',
    'scripts/check-a.mjs', 'scripts/detect-ci-changes.mjs', 'scripts/classify-diff.mjs',
    'src-tauri/capabilities/default.json', 'src-tauri/tauri.conf.json', 'src-tauri/src/commands/nested/a.rs',
    'crates/core-bus/src/bus/secrets.rs', 'crates/hub-app/src/secret_service.rs',
    'crates/hub-store/src/secrets.rs', 'crates/hub-store/src/migrations.rs',
    'src/features/widgets/sandbox/x.test.ts', 'src/features/widgets/renderers/HtmlSandboxCard.tsx',
    'schemas/a.json', 'crates/hub-contracts/README.md', 'crates/agent-workspace/tests/test.rs',
  ]) {
    const result = classifyDiff(entry(path, 0, 1));
    assert.equal(result.risk, 'high', path);
    assert.ok(result.reasons[0].includes(path));
  }
});

test('paths remain single-line outputs and malformed input fails closed', () => {
  assert.doesNotMatch(classifyDiff(entry('schemas/a\tfile\nname')).reasons[0], /[\t\n]/);
  assert.throws(() => classifyDiff('broken'));
});
