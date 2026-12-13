import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import * as acpTimelineBarrel from '../src/features/agent/timeline/model/acpSessionTimeline';
import * as acpTimelineIndex from '../src/features/agent/timeline/model/acp-timeline';
import {
  NotificationsSettingsTab,
  type NotificationTopicFilter,
} from '../src/components/settings/NotificationsTab';
import {
  createDraftFromRule,
  draftToRule,
} from '../src/components/settings/notifications/ruleDraft';
import type { NotificationRule, NotificationSettings } from '@contracts';
import * as canvasGesturesBarrel from '../src/hooks/useCanvasGestures';
import * as canvasGesturesIndex from '../src/hooks/canvas-gestures';

function listCodeFiles(relDir: string): string[] {
  const absDir = path.join(process.cwd(), relDir);
  return fs
    .readdirSync(absDir)
    .filter((name) => name.endsWith('.ts') || name.endsWith('.tsx'))
    .sort()
    .map((name) => path.join(relDir, name));
}

function findInternalCycles(relDir: string): string[][] {
  const files = listCodeFiles(relDir);
  const absDir = path.join(process.cwd(), relDir);
  const moduleNames = new Set(files.map((f) => path.basename(f, path.extname(f))));
  const graph = new Map<string, string[]>();

  for (const relFile of files) {
    const name = path.basename(relFile, path.extname(relFile));
    const content = fs.readFileSync(path.join(process.cwd(), relFile), 'utf8');
    const deps: string[] = [];
    const importRegex = /(?:from|import)\s+['"]\.\/([^'"]+)['"]/g;
    for (const match of content.matchAll(importRegex)) {
      const target = match[1].replace(/\.(ts|tsx)$/, '');
      if (moduleNames.has(target)) {
        deps.push(target);
      }
    }
    graph.set(name, deps);
  }

  const cycles: string[][] = [];
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const stack: string[] = [];

  const dfs = (node: string) => {
    visiting.add(node);
    stack.push(node);
    for (const next of graph.get(node) ?? []) {
      if (visiting.has(next)) {
        const idx = stack.indexOf(next);
        cycles.push([...stack.slice(idx), next]);
      } else if (!visited.has(next)) {
        dfs(next);
      }
    }
    stack.pop();
    visiting.delete(node);
    visited.add(node);
  };

  for (const node of graph.keys()) {
    if (!visited.has(node)) {
      dfs(node);
    }
  }

  // Ensure absDir existed
  expect(fs.existsSync(absDir)).toBe(true);
  return cycles;
}

describe('L1: Frontend Monolith Modular Split & Compatibility (Issue #197)', () => {
  it('preserves 100% backward-compatible exports for acpSessionTimeline and useCanvasGestures barrels', () => {
    expect(Object.keys(acpTimelineBarrel).sort()).toEqual(Object.keys(acpTimelineIndex).sort());
    for (const key of Object.keys(acpTimelineIndex) as Array<keyof typeof acpTimelineIndex>) {
      expect(acpTimelineBarrel[key]).toBe(acpTimelineIndex[key]);
    }

    expect(Object.keys(canvasGesturesBarrel).sort()).toEqual(
      Object.keys(canvasGesturesIndex).sort(),
    );
    expect(canvasGesturesBarrel.useCanvasGestures).toBe(canvasGesturesIndex.useCanvasGestures);
    expect(canvasGesturesBarrel.isCanvasPanTarget).toBe(canvasGesturesIndex.isCanvasPanTarget);
    expect(typeof NotificationsSettingsTab).toBe('function');
  });

  it('keeps every split submodule <= 550 lines and free of intra-directory circular dependencies', () => {
    const dirs = [
      'src/features/agent/timeline/model/acp-timeline',
      'src/hooks/canvas-gestures',
      'src/components/settings/notifications',
    ];
    for (const dir of dirs) {
      const files = listCodeFiles(dir);
      expect(files.length).toBeGreaterThanOrEqual(5);
      for (const relFile of files) {
        const lineCount = fs
          .readFileSync(path.join(process.cwd(), relFile), 'utf8')
          .split('\n').length;
        expect(lineCount, `${relFile} should stay <= 550 lines`).toBeLessThanOrEqual(550);
      }
      expect(findInternalCycles(dir), `${dir} should have zero circular imports`).toEqual([]);
    }

    for (const entry of [
      'src/features/agent/timeline/model/acpSessionTimeline.ts',
      'src/hooks/useCanvasGestures.ts',
      'src/components/settings/NotificationsTab.tsx',
    ]) {
      const lineCount = fs.readFileSync(path.join(process.cwd(), entry), 'utf8').split('\n').length;
      expect(lineCount, `${entry} should stay <= 550 lines`).toBeLessThanOrEqual(550);
    }
  });

  it('round-trips notification rule drafts and validates required fields cleanly', () => {
    const emptyDraft = createDraftFromRule(null, 'alerts.cpu', 'en-US');
    expect(emptyDraft.topic).toBe('alerts.cpu');
    expect(draftToRule(emptyDraft, 'en-US').ok).toBe(false);

    const validDraft = {
      ...emptyDraft,
      name: 'High CPU',
      conditions: [{ path: 'cpuPercent', op: 'gt' as const, rawValue: '85' }],
      dedupKeyTemplate: '{{host}}',
      dedupTtlSec: '120',
      acpRouteEnabled: true,
      acpTargetSessionId: 'acp-1',
    };
    const parsed = draftToRule(validDraft, 'en-US');
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.rule.name).toBe('High CPU');
      expect(parsed.rule.conditions).toEqual([{ path: 'cpuPercent', op: 'gt', value: 85 }]);
      expect(parsed.rule.dedupKeyTemplate).toBe('{{host}}');
      expect(parsed.rule.dedupTtlSec).toBe(120);
      expect(parsed.rule.actions?.routeToAcpSession?.targetSessionId).toBe('acp-1');

      const rehydrated = createDraftFromRule(parsed.rule, '', 'en-US');
      expect(rehydrated.name).toBe('High CPU');
      expect(rehydrated.acpRouteEnabled).toBe(true);
      expect(rehydrated.acpTargetSessionId).toBe('acp-1');
    }
  });

  it('renders NotificationsSettingsTab with intact overview, filter banner, and rule list markup', () => {
    const sampleRule: NotificationRule = {
      id: 'rule-1',
      name: 'CPU Spike',
      enabled: true,
      topic: 'system.pulse',
      matchMode: 'all',
      conditions: [{ path: 'cpuPercent', op: 'gt', value: 90 }],
      forSec: 10,
      cooldownSec: 60,
      dedupKeyTemplate: null,
      dedupTtlSec: 0,
      actions: {
        osNotification: { enabled: true, title: 'CPU', body: 'High' },
        highlightWidgetId: null,
        summonEdge: null,
        routeToAcpSession: null,
      },
      sourceWidgetId: null,
      createdAt: 1,
      updatedAt: 1,
    };
    const settings: NotificationSettings = {
      notificationsMuted: false,
      autoRoutingPaused: false,
      quietHours: { enabled: false, startHhmm: '23:00', endHhmm: '08:00' },
    };
    const topicFilter: NotificationTopicFilter = {
      widgetId: 'w-cpu',
      widgetName: 'CPU Monitor',
      topics: ['system.pulse'],
    };

    const baseProps = {
      bundles: [],
      acpSessions: [],
      rules: [sampleRule],
      settings,
      unreadCount: 2,
      busTopics: [],
      onClearTopicFilter: () => {},
      onSaveRule: async () => sampleRule,
      onToggleRule: async () => {},
      onDeleteRule: async () => {},
      onTestFireRule: async () => {},
      onUpdateSettings: async () => {},
      onRefreshData: async () => {},
      onOpenNotificationCenter: () => {},
      onNotify: () => {},
    };

    const systemHtml = renderToStaticMarkup(
      React.createElement(NotificationsSettingsTab, {
        ...baseProps,
        topicFilter: null,
      }),
    );
    expect(systemHtml).toContain('data-testid="notifications-settings-tab"');
    expect(systemHtml).toContain('data-notif-subview="system"');
    expect(systemHtml).toContain('data-testid="notif-settings-center-strip"');
    expect(systemHtml).toContain('data-testid="notif-global-mute-switch"');
    expect(systemHtml).toContain('data-testid="notif-auto-routing-pause-switch"');

    const rulesHtml = renderToStaticMarkup(
      React.createElement(NotificationsSettingsTab, {
        ...baseProps,
        topicFilter,
      }),
    );

    expect(rulesHtml).toContain('data-testid="notifications-settings-tab"');
    expect(rulesHtml).toContain('data-notif-subview="rules"');
    expect(rulesHtml).toContain('data-testid="notif-settings-center-strip"');
    expect(rulesHtml).toContain('data-testid="notif-topic-filter-banner"');
    expect(rulesHtml).toContain('data-testid="notif-new-rule-btn"');
    expect(rulesHtml).toContain('data-rule-id="rule-1"');
    expect(rulesHtml).toContain('CPU Spike');
  });
});
