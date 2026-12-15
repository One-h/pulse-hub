import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it, vi } from 'vitest';
import {
  HUB_NOTIFICATION_TOPIC_PREFIX,
  HUB_SYNTHETIC_TOPICS,
  HUB_TOPICS,
  HUB_TOPIC_PREFIX,
  HUB_TOPIC_WILDCARD,
  isHubBusEvent,
  isHubNotificationTopic,
  isHubTopic,
  type BusEvent,
} from '@contracts';
import {
  ALLOWED_RUST_HUB_EVENT_FILE,
  checkHubEventLiterals,
  formatHubEventsReport,
  runCheckHubEventsCli,
  scanRustHubEventLiterals,
  scanTsHubEventLiterals,
} from '../scripts/check-hub-events.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function writeTempFile(root: string, relPath: string, content: string): void {
  const full = path.join(root, relPath);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content, 'utf8');
}

describe('L1: HubEvent contracts & literal gate (Issue #431)', () => {
  it('exports generated HUB_TOPICS, prefix helpers, and typed event guards from @contracts', () => {
    expect(HUB_TOPIC_PREFIX).toBe('hub.');
    expect(HUB_TOPIC_WILDCARD).toBe('hub.*');
    expect(HUB_NOTIFICATION_TOPIC_PREFIX).toBe('hub.notification.');
    expect(HUB_TOPICS.widgetUpdated).toBe('hub.widget.updated');
    expect(HUB_TOPICS.notificationRouted).toBe('hub.notification.routed');
    expect(HUB_TOPICS.analyticsSummary).toBe('hub.analytics.summary');
    expect(HUB_SYNTHETIC_TOPICS.localeChanged).toBe('hub.locale.changed');

    expect(isHubTopic('hub.widget.updated')).toBe(true);
    expect(isHubTopic('system.pulse')).toBe(false);
    expect(isHubNotificationTopic('hub.notification.routed')).toBe(true);
    expect(isHubNotificationTopic('hub.widget.updated')).toBe(false);

    const sampleEvt: BusEvent = {
      topic: HUB_TOPICS.widgetDeleted,
      payload: { widgetId: 'w-1' },
      ts: 1,
      source: 'test',
    };
    expect(isHubBusEvent(sampleEvt, HUB_TOPICS.widgetDeleted)).toBe(true);
    expect(isHubBusEvent(sampleEvt, HUB_TOPICS.widgetUpdated)).toBe(false);
  });

  it('rejects raw hub.* string literals in Rust production files outside HubEvent definition', () => {
    const prodViolation = [
      'pub fn emit(bus: &EventBus) {',
      '    bus.publish("hub.widget.updated", json!({}), "ui:test");',
      '    let _raw = r#"hub.layout.updated"#;',
      '}',
    ].join('\n');

    expect(scanRustHubEventLiterals('crates/hub-app/src/widget_service.rs', prodViolation)).toEqual([
      {
        file: 'crates/hub-app/src/widget_service.rs',
        line: 2,
        literal: 'hub.widget.updated',
        snippet: 'bus.publish("hub.widget.updated", json!({}), "ui:test");',
      },
      {
        file: 'crates/hub-app/src/widget_service.rs',
        line: 3,
        literal: 'hub.layout.updated',
        snippet: 'let _raw = r#"hub.layout.updated"#;',
      },
    ]);

    expect(scanRustHubEventLiterals(ALLOWED_RUST_HUB_EVENT_FILE, prodViolation)).toEqual([]);

    const safeRust = [
      '// "hub.widget.updated" in comment is ignored',
      'pub fn ok(bus: &EventBus) {',
      '    bus.publish("system.pulse", json!({}), "push:http");',
      '    let _url = "https://github.com/One-h/pulse-hub";',
      '    let _id = "com.pulsehub.pulse-radar";',
      '}',
      '#[cfg(test)]',
      'mod tests {',
      '    fn test_only() { let _ = "hub.widget.updated"; }',
      '}',
    ].join('\n');
    expect(scanRustHubEventLiterals('crates/core-bus/src/server.rs', safeRust)).toEqual([]);
  });

  it('rejects raw hub.* string/template literals in TS outside src/contracts/**', () => {
    const badTs = [
      "const t1 = 'hub.widget.updated';",
      'const t2 = `hub.layout.updated`;',
      "const t3 = `hub.${'x'}`;",
    ].join('\n');

    expect(scanTsHubEventLiterals('src/app/busHandlers.ts', badTs, ts)).toEqual([
      {
        file: 'src/app/busHandlers.ts',
        line: 1,
        literal: 'hub.widget.updated',
        snippet: "const t1 = 'hub.widget.updated';",
      },
      {
        file: 'src/app/busHandlers.ts',
        line: 2,
        literal: 'hub.layout.updated',
        snippet: 'const t2 = `hub.layout.updated`;',
      },
      {
        file: 'src/app/busHandlers.ts',
        line: 3,
        literal: 'hub.',
        snippet: "const t3 = `hub.${'x'}`;",
      },
    ]);

    expect(scanTsHubEventLiterals('src/contracts/constants.ts', badTs, ts)).toEqual([]);

    const safeTs = [
      "// 'hub.widget.updated' in comment is ignored",
      "const dynamicTopic = 'system.pulse';",
      "const alertTopic = 'alerts.webhook';",
      "const agentTopic = 'agent.tasks.push';",
      "const widgetId = 'com.pulsehub.pulse-radar';",
    ].join('\n');
    expect(scanTsHubEventLiterals('src/features/widgets/busHandlers.ts', safeTs, ts)).toEqual([]);
  });

  it('exits non-zero on temp workspace violations and passes cleanly on the real repository', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pulse-hub-events-gate-'));
    try {
      writeTempFile(
        tmpRoot,
        'crates/hub-app/src/bad.rs',
        'pub fn bad() { let _ = "hub.canvas.updated"; }\n',
      );
      writeTempFile(
        tmpRoot,
        'src/features/bad.ts',
        "export const BAD = 'hub.hitl.updated';\n",
      );

      const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const code = await runCheckHubEventsCli(['--root', tmpRoot]);
      expect(code).toBe(1);
      expect(errSpy).toHaveBeenCalledWith(expect.stringContaining('crates/hub-app/src/bad.rs:1'));
      expect(errSpy).toHaveBeenCalledWith(expect.stringContaining('src/features/bad.ts:1'));
      errSpy.mockRestore();
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }

    const realResult = await checkHubEventLiterals({ repoRoot: REPO_ROOT });
    expect(realResult.violations).toEqual([]);
    expect(realResult.ok).toBe(true);
    expect(formatHubEventsReport(realResult)).toContain('0 raw "hub.*" literals outside contracts');
  });
});
