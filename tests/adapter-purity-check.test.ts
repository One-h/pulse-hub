import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import {
  checkAdapterPurity,
  formatViolationsReport,
  maskCfgTestBlocks,
  runAdapterPurityCli,
  scanReverseAdapterImports,
  scanRustProductionSource,
  stripRustCommentsAndStrings,
} from '../scripts/check-adapter-purity.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function writeTempFile(root: string, relPath: string, content: string): void {
  const full = path.join(root, relPath);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content, 'utf8');
}

describe('L1: Entry Adapter Purity Gate (scripts/check-adapter-purity.mjs)', () => {
  it('detects .store(), schedule_widget_sources, and stop_widget_sources in production code with exact file:line', () => {
    const sample = [
      'pub fn ok_handler() {}',
      'pub fn bad_store(ctx: &Ctx) {',
      '    let _ = ctx.bus.store().list_widgets();',
      '}',
      'pub fn bad_schedule(bus: &Bus, pkg: &Pkg) {',
      '    let _ = bus.schedule_widget_sources(pkg);',
      '}',
      'pub fn bad_stop(bus: &Bus, id: &str) {',
      '    bus.stop_widget_sources(id);',
      '}',
    ].join('\n');

    const violations = scanRustProductionSource('src-tauri/src/commands/widgets.rs', sample);
    expect(violations).toEqual([
      {
        file: 'src-tauri/src/commands/widgets.rs',
        line: 3,
        rule: '.store()',
        snippet: 'let _ = ctx.bus.store().list_widgets();',
      },
      {
        file: 'src-tauri/src/commands/widgets.rs',
        line: 6,
        rule: 'schedule_widget_sources',
        snippet: 'let _ = bus.schedule_widget_sources(pkg);',
      },
      {
        file: 'src-tauri/src/commands/widgets.rs',
        line: 9,
        rule: 'stop_widget_sources',
        snippet: 'bus.stop_widget_sources(id);',
      },
    ]);
  });

  it('ignores comments, string literals, raw strings, and AtomicBool::store(val, Ordering)', () => {
    const sample = `
// ctx.bus.store().list_widgets();
/*
   nested /* bus.schedule_widget_sources(pkg) */
   bus.stop_widget_sources("id");
*/
pub fn safe_with_lifetimes<'a>(flag: &'a AtomicBool, label: &'a str) -> &'a str {
    let s1 = "ctx.bus.store()";
    let s2 = r#"schedule_widget_sources and stop_widget_sources"#;
    let s3 = r##"with "quotes" and .store()"##;
    let ch = '"';
    flag.store(true, Ordering::SeqCst);
    let _ = (s1, s2, s3, ch);
    label
}
`;
    const stripped = stripRustCommentsAndStrings(sample);
    expect(stripped).not.toContain('list_widgets');
    expect(stripped).toContain("safe_with_lifetimes<'a>");
    const violations = scanRustProductionSource('crates/core-bus/src/server.rs', sample);
    expect(violations).toEqual([]);
  });

  it('skips #[cfg(test)] blocks accurately while still checking code after the test block', () => {
    const sample = [
      'pub fn clean_before() {}',
      '',
      '#[cfg(test)]',
      '#[allow(dead_code)]',
      'mod tests {',
      '    fn helper_with_braces() { let _ = "{ .store() }"; }',
      '    #[test]',
      '    fn test_allows_direct_store() {',
      '        let _ = bus.store().list_widgets();',
      '        bus.schedule_widget_sources(&pkg);',
      '        bus.stop_widget_sources("w1");',
      '    }',
      '}',
      '',
      '#[cfg(all(test, unix))]',
      'fn unix_only_test() { let _ = bus.store(); }',
      '',
      'pub fn leaked_after_tests(bus: &Bus) {',
      '    let _ = bus.store().list_canvases();',
      '}',
    ].join('\n');

    const masked = maskCfgTestBlocks(stripRustCommentsAndStrings(sample));
    expect(masked.split('\n').length).toBe(sample.split('\n').length);

    const violations = scanRustProductionSource('crates/agent-workspace/src/mcp/tools_rule.rs', sample);
    expect(violations).toEqual([
      {
        file: 'crates/agent-workspace/src/mcp/tools_rule.rs',
        line: 19,
        rule: '.store()',
        snippet: 'let _ = bus.store().list_canvases();',
      },
    ]);
  });

  it('excludes tests/ subdirectories and *_tests.rs files and exits non-zero on production violations', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pulse-hub-adapter-purity-'));
    try {
      writeTempFile(
        tmpRoot,
        'src-tauri/src/commands/tests/helper.rs',
        'pub fn test_only() { let _ = bus.store(); }\n',
      );
      writeTempFile(
        tmpRoot,
        'src-tauri/src/commands/widgets_tests.rs',
        'pub fn test_only() { let _ = bus.store(); }\n',
      );
      writeTempFile(
        tmpRoot,
        'crates/core-bus/src/server.rs',
        'pub fn push_topic() { bus.publish("t", json!({}), "push:http"); }\n',
      );
      writeTempFile(
        tmpRoot,
        'crates/agent-workspace/src/mcp/tools_bad.rs',
        'pub fn bad() {\n    let _ = self.bus.store();\n}\n',
      );

      const result = checkAdapterPurity({ repoRoot: tmpRoot });
      expect(result.ok).toBe(false);
      expect(result.scannedFiles).toEqual([
        'crates/agent-workspace/src/mcp/tools_bad.rs',
        'crates/core-bus/src/server.rs',
      ]);
      expect(result.violations).toHaveLength(1);
      expect(formatViolationsReport(result)).toContain(
        'crates/agent-workspace/src/mcp/tools_bad.rs:2',
      );

      const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const exitCode = runAdapterPurityCli(['--root', tmpRoot]);
      expect(exitCode).toBe(1);
      expect(errSpy).toHaveBeenCalledWith(
        expect.stringContaining('crates/agent-workspace/src/mcp/tools_bad.rs:2'),
      );
      errSpy.mockRestore();
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('passes cleanly on the real Pulse Hub repository', () => {
    const result = checkAdapterPurity({ repoRoot: REPO_ROOT });
    expect(result.scannedFiles.length).toBeGreaterThan(0);
    expect(result.violations).toEqual([]);
    expect(result.ok).toBe(true);
  });

  it('rejects crate::mcp reverse dependencies anywhere in crates/agent-workspace/src outside mcp/', () => {
    const sample = [
      'use crate::artifact::ArtifactServiceError;',
      'use crate::mcp::tools_deliver::sanitize_artifact_slug;',
      '// use crate::mcp::ignored_in_comment;',
      'pub fn helper() -> &\'static str {',
      '    let _s = "crate::mcp::ignored_in_string";',
      '    crate::mcp::MCP_ROLE_OBSERVER',
      '}',
      '#[cfg(test)]',
      'mod tests {',
      '    #[test]',
      '    fn test_ok() { let _ = crate::mcp::McpError::InvalidParams("ok".into()); }',
      '}',
    ].join('\n');

    expect(scanReverseAdapterImports('crates/agent-workspace/src/services/rich.rs', sample)).toEqual([
      {
        file: 'crates/agent-workspace/src/services/rich.rs',
        line: 2,
        rule: 'crate::mcp',
        snippet: 'use crate::mcp::tools_deliver::sanitize_artifact_slug;',
      },
      {
        file: 'crates/agent-workspace/src/services/rich.rs',
        line: 6,
        rule: 'crate::mcp',
        snippet: 'crate::mcp::MCP_ROLE_OBSERVER',
      },
    ]);

    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pulse-hub-reverse-dep-'));
    try {
      writeTempFile(
        tmpRoot,
        'crates/agent-workspace/src/mcp/mod.rs',
        'pub use crate::mcp::tools_deliver::build_canvas_deliver_reply_hint;\n',
      );
      writeTempFile(
        tmpRoot,
        'crates/agent-workspace/src/services/graph.rs',
        'use crate::mcp::McpError;\npub fn broken() {}\n',
      );

      const result = checkAdapterPurity({ repoRoot: tmpRoot });
      expect(result.ok).toBe(false);
      expect(result.violations).toEqual([
        {
          file: 'crates/agent-workspace/src/services/graph.rs',
          line: 1,
          rule: 'crate::mcp',
          snippet: 'use crate::mcp::McpError;',
        },
      ]);

      const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      expect(runAdapterPurityCli(['--root', tmpRoot])).toBe(1);
      expect(errSpy).toHaveBeenCalledWith(
        expect.stringContaining('crates/agent-workspace/src/services/graph.rs:1 forbidden crate::mcp'),
      );
      errSpy.mockRestore();
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
