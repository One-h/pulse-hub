import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { parseWorkflowYaml } from '../tests/workflowYamlParser.ts';

// Run the actual Ubuntu gate with synthetic needs, without GitHub credentials.
const workflow = parseWorkflowYaml(readFileSync('.github/workflows/ci.yml', 'utf8'));
const script = workflow.jobs['ci-gate'].steps[0].run;
const required = ['changes', 'docs-check', 'semgrep-check'];
const optional = ['rust-check', 'web-check', 'browser-smoke', 'build-matrix'];
const outputs = {
  AUTO_MERGE_RISK: 'high', rust: 'false', web: 'false', browser: 'false', tauri_build: 'false',
};

function check(job, result) {
  const needs = Object.fromEntries([...required, ...optional].map(name => [
    name, { result: name === job ? result : 'success', outputs: name === 'changes' ? outputs : {} },
  ]));
  const run = spawnSync('bash', ['-e', '-c', script], {
    env: { PATH: process.env.PATH, NEEDS: JSON.stringify(needs) },
    encoding: 'utf8',
  });
  if (run.error) throw run.error;
  assert.equal(run.stderr, '');
  return run.status;
}

test('high risk alone does not block a green CI run', () => {
  assert.equal(check(), 0);
});

for (const job of [...required, ...optional]) {
  test(job + ' enforces the gate policy', () => {
    assert.equal(check(job, 'skipped'), required.includes(job) ? 1 : 0);
    assert.equal(check(job, 'failure'), 1);
    assert.equal(check(job, 'cancelled'), 1);
  });
}
