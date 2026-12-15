import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import {
  ALLOWED_CONTRACTS_PUB_FN_PREFIXES,
  CONTRACTS_PUB_FN_ALLOWLIST,
  checkContractsPurity,
  formatContractsPurityReport,
  runContractsPurityCli,
  scanContractsRustSource,
  scanHubStoreRustSource,
} from '../scripts/check-contracts-purity.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function writeTempFile(root: string, relPath: string, content: string): void {
  const full = path.join(root, relPath);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content, 'utf8');
}

describe('L1: hub-contracts & hub-store Purity Gate (Issue #432)', () => {
  it('allows validate_*, is_*, default_*, impl methods, serde_helpers, and allowlisted helpers in hub-contracts', () => {
    expect(ALLOWED_CONTRACTS_PUB_FN_PREFIXES).toEqual(['validate_', 'is_', 'default_']);
    expect(CONTRACTS_PUB_FN_ALLOWLIST.length).toBeGreaterThan(0);

    const safeContracts = `
// pub fn build_fake() {}
pub fn validate_graph_id(raw: &str) -> bool { !raw.is_empty() }
pub fn is_hub_topic(topic: &str) -> bool { topic.starts_with("hub.") }
pub fn default_canvas_id() -> String { "default".to_string() }
pub(crate) fn normalize_internal(raw: &str) -> &str { raw.trim() }

pub fn with_closure<F>(cb: F) -> bool where F: FnOnce() -> bool {
    // wait: wait — above is not prefixed, so let's test impl Foo with impl Trait!
    true
}
`;
    // `with_closure` is a free pub fn without allowed prefix, so it should be flagged!
    const withClosureViolations = scanContractsRustSource(
      'crates/hub-contracts/src/sample.rs',
      safeContracts,
    );
    expect(withClosureViolations).toEqual([
      {
        file: 'crates/hub-contracts/src/sample.rs',
        line: 8,
        rule: 'hub-contracts-pub-fn',
        name: 'with_closure',
        snippet: 'pub fn with_closure<F>(cb: F) -> bool where F: FnOnce() -> bool {',
      },
    ]);

    const cleanContracts = `
pub fn validate_with_impl_arg(f: impl FnOnce() -> bool) -> bool { f() }
pub fn is_valid_flag() -> bool { true }
pub fn default_limit() -> usize { 10 }
pub(crate) fn helper_only_in_crate() {}

pub struct SampleDto {
    pub id: String,
}

impl SampleDto {
    pub fn as_str(&self) -> &str { &self.id }
    pub fn parse(raw: &str) -> Option<Self> { Some(Self { id: raw.into() }) }
    pub fn normalized(self) -> Self { self }
}

pub mod serde_helpers {
    pub fn deserialize_custom<'de, D>(d: D) -> Result<String, D::Error>
    where
        D: serde::Deserializer<'de>,
    {
        serde::Deserialize::deserialize(d)
    }
}

#[cfg(test)]
mod tests {
    pub fn build_test_fixture() {}
}
`;
    expect(scanContractsRustSource('crates/hub-contracts/src/sample.rs', cleanContracts)).toEqual(
      [],
    );
    expect(
      scanContractsRustSource(
        'crates/hub-contracts/src/serde_helpers.rs',
        'pub fn deserialize_anything() {}',
      ),
    ).toEqual([]);
  });

  it('rejects non-prefixed pub fn and domain-prefixed impl methods in hub-contracts', () => {
    const badContracts = `
pub fn build_x() -> String { String::new() }
pub async fn project_something() {}

pub struct BadDto;
impl BadDto {
    pub fn compute_projection(&self) {}
}
`;
    expect(scanContractsRustSource('crates/hub-contracts/src/graph.rs', badContracts)).toEqual([
      {
        file: 'crates/hub-contracts/src/graph.rs',
        line: 2,
        rule: 'hub-contracts-pub-fn',
        name: 'build_x',
        snippet: 'pub fn build_x() -> String { String::new() }',
      },
      {
        file: 'crates/hub-contracts/src/graph.rs',
        line: 3,
        rule: 'hub-contracts-pub-fn',
        name: 'project_something',
        snippet: 'pub async fn project_something() {}',
      },
      {
        file: 'crates/hub-contracts/src/graph.rs',
        line: 7,
        rule: 'hub-contracts-domain-method',
        name: 'compute_projection',
        snippet: 'pub fn compute_projection(&self) {}',
      },
    ]);
  });

  it('rejects domain computation imports, definitions, and calls in hub-store production code', () => {
    const badStore = `
use hub_contracts::graph::{project_graph_ops, GraphOpRecord};
use hub_contracts::acp::record_recent_cwd_list;

pub fn load_thing() {
    let _ = compute_rich_step_diff(None, &val);
    let _ = build_widget_state();
    let _ = summarize_preview();
}

fn derive_title() -> String {
    String::new()
}

#[cfg(test)]
mod tests {
    fn test_only() {
        let _ = project_graph_ops("a", "main", &[], None);
    }
}
`;
    expect(scanHubStoreRustSource('crates/hub-store/src/artifacts/graph.rs', badStore)).toEqual([
      {
        file: 'crates/hub-store/src/artifacts/graph.rs',
        line: 2,
        rule: 'hub-store-domain-import',
        name: 'project_graph_ops',
        snippet: 'use hub_contracts::graph::{project_graph_ops, GraphOpRecord};',
      },
      {
        file: 'crates/hub-store/src/artifacts/graph.rs',
        line: 3,
        rule: 'hub-store-domain-import',
        name: 'record_recent_cwd_list',
        snippet: 'use hub_contracts::acp::record_recent_cwd_list;',
      },
      {
        file: 'crates/hub-store/src/artifacts/graph.rs',
        line: 6,
        rule: 'hub-store-domain-computation',
        name: 'compute_rich_step_diff',
        snippet: 'let _ = compute_rich_step_diff(None, &val);',
      },
      {
        file: 'crates/hub-store/src/artifacts/graph.rs',
        line: 7,
        rule: 'hub-store-domain-computation',
        name: 'build_widget_state',
        snippet: 'let _ = build_widget_state();',
      },
      {
        file: 'crates/hub-store/src/artifacts/graph.rs',
        line: 8,
        rule: 'hub-store-domain-computation',
        name: 'summarize_preview',
        snippet: 'let _ = summarize_preview();',
      },
      {
        file: 'crates/hub-store/src/artifacts/graph.rs',
        line: 11,
        rule: 'hub-store-domain-computation',
        name: 'derive_title',
        snippet: 'fn derive_title() -> String {',
      },
    ]);

    const cleanStore = `
// project_graph_ops is forbidden in comments too
pub struct ProjectRow {
    pub project_id: String,
    pub build_number: u64,
}
pub fn load_ops() -> Vec<String> {
    let _ = median_u64(&mut []);
    Vec::new()
}
`;
    expect(scanHubStoreRustSource('crates/hub-store/src/search.rs', cleanStore)).toEqual([]);
  });

  it('exits non-zero on temp workspace violations and passes cleanly on the real repository', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pulse-hub-contracts-purity-'));
    try {
      writeTempFile(
        tmpRoot,
        'crates/hub-contracts/src/bad.rs',
        'pub fn build_x() -> i32 { 42 }\n',
      );
      writeTempFile(
        tmpRoot,
        'crates/hub-store/src/bad.rs',
        'pub fn run() { let _ = compute_diff(); }\n',
      );

      const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const exitCode = runContractsPurityCli(['--root', tmpRoot]);
      errSpy.mockRestore();
      expect(exitCode).toBe(1);

      const badResult = checkContractsPurity({ repoRoot: tmpRoot });
      expect(badResult.ok).toBe(false);
      expect(badResult.violations).toHaveLength(2);
      expect(formatContractsPurityReport(badResult)).toContain('contracts-purity: FAILED');
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }

    const realResult = checkContractsPurity({ repoRoot: REPO_ROOT });
    expect(realResult.violations).toEqual([]);
    expect(realResult.ok).toBe(true);
    expect(formatContractsPurityReport(realResult)).toContain('contracts-purity: OK');
  });
});
