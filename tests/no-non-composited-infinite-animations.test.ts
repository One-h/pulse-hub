import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { AcpSessionCardRecord } from '@contracts';
import { createAppCoordinator } from '../src/app/appCoordinator';
import {
  ACP_INACTIVE_TIMELINE_KEEP_ITEMS,
  compactArchivedSessionRecord,
  compactInactiveSessionRecord,
  createAcpRuntimeStore,
} from '@features/agent/session/model/acpRuntimeStore';
import { shouldApplyHydratedSnapshot } from '@features/agent/session/hooks/useAcpSessionLoader';
import { createInitialAcpRuntimeState } from '@features/agent/timeline/model/acpSessionTimeline';
import { createWidgetRuntimeStore } from '@features/widgets/model/widgetRuntimeStore';

const FORBIDDEN_INFINITE_KEYFRAME_PROPS = new Set([
  'background',
  'background-color',
  'background-image',
  'background-position',
  'background-position-x',
  'background-position-y',
  'background-size',
  'border',
  'border-color',
  'border-width',
  'bottom',
  'box-shadow',
  'clip-path',
  'filter',
  'font-size',
  'height',
  'left',
  'letter-spacing',
  'margin',
  'max-height',
  'max-width',
  'min-height',
  'min-width',
  'outline',
  'outline-color',
  'padding',
  'right',
  'stroke-dashoffset',
  'top',
  'width',
]);

function collectCssFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectCssFiles(full));
    } else if (entry.isFile() && entry.name.endsWith('.css')) {
      results.push(full);
    }
  }
  return results.sort();
}

function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function parseKeyframes(css: string): Map<string, string[]> {
  const cleaned = stripCssComments(css);
  const map = new Map<string, string[]>();
  const re = /@keyframes\s+([a-zA-Z0-9_-]+)\s*\{/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(cleaned)) !== null) {
    const name = match[1];
    let depth = 1;
    let i = match.index + match[0].length;
    const start = i;
    while (i < cleaned.length && depth > 0) {
      if (cleaned[i] === '{') depth += 1;
      else if (cleaned[i] === '}') depth -= 1;
      i += 1;
    }
    const body = cleaned.slice(start, i - 1);
    const props: string[] = [];
    const propRe = /(?:^|[{;\s])([a-z-]+)\s*:/gi;
    let p: RegExpExecArray | null;
    while ((p = propRe.exec(body)) !== null) {
      const propName = p[1].toLowerCase();
      if (!propName.startsWith('--')) {
        props.push(propName);
      }
    }
    map.set(name, props);
  }
  return map;
}

function findInfiniteAnimations(css: string): Array<{ selector: string; keyframeName: string }> {
  const cleaned = stripCssComments(css);
  const found: Array<{ selector: string; keyframeName: string }> = [];
  const blockRe = /([^{}@]+)\{([^{}]+)\}/g;
  let match: RegExpExecArray | null;
  while ((match = blockRe.exec(cleaned)) !== null) {
    const selector = match[1].trim().replace(/\s+/g, ' ');
    const body = match[2];
    const animRe = /animation(?:-name)?\s*:([^;]+)/gi;
    let a: RegExpExecArray | null;
    while ((a = animRe.exec(body)) !== null) {
      const value = a[1].trim();
      if (/\binfinite\b/i.test(value)) {
        const nameToken = value.split(/\s+/)[0];
        if (nameToken && nameToken.toLowerCase() !== 'none') {
          found.push({ selector, keyframeName: nameToken });
        }
      }
    }
  }
  return found;
}

describe('Issue #491: Composited CSS Infinite Animations & Runtime Memory Bounds', () => {
  it('forbids non-composited repaint/layout properties in all infinite CSS keyframes across src/', () => {
    const root = process.cwd();
    const cssFiles = [
      ...collectCssFiles(path.join(root, 'src/features')),
      ...collectCssFiles(path.join(root, 'src/app')),
      ...collectCssFiles(path.join(root, 'src/shared')),
    ];
    expect(cssFiles.length).toBeGreaterThan(10);

    const allKeyframes = new Map<string, { props: string[]; file: string }>();
    const allInfiniteRefs: Array<{ file: string; selector: string; keyframeName: string }> = [];

    for (const file of cssFiles) {
      const rel = path.relative(root, file);
      const css = fs.readFileSync(file, 'utf8');
      for (const [name, props] of parseKeyframes(css)) {
        allKeyframes.set(name, { props, file: rel });
      }
      for (const ref of findInfiniteAnimations(css)) {
        allInfiniteRefs.push({ file: rel, ...ref });
      }
    }

    expect(allInfiniteRefs.length).toBeGreaterThan(0);

    const violations: string[] = [];
    for (const ref of allInfiniteRefs) {
      const kf = allKeyframes.get(ref.keyframeName);
      if (!kf) {
        violations.push(`${ref.file} (${ref.selector}): unknown @keyframes ${ref.keyframeName}`);
        continue;
      }
      const forbidden = kf.props.filter((p) => FORBIDDEN_INFINITE_KEYFRAME_PROPS.has(p));
      if (forbidden.length > 0) {
        violations.push(
          `${ref.file} (${ref.selector}) -> @keyframes ${ref.keyframeName} (${kf.file}) uses non-composited props: ${forbidden.join(', ')}`,
        );
      }
    }

    expect(violations).toEqual([]);
  });

  it('enforces hidden/low-power/offscreen/reduced-motion gating and releases idle GPU layers', () => {
    const root = process.cwd();
    const acpCss = fs.readFileSync(
      path.join(root, 'src/features/agent/session/components/acp-session-card.css'),
      'utf8',
    );
    expect(acpCss).toContain('contain: layout paint;');
    expect(acpCss).toContain('overflow: hidden;');
    expect(acpCss).toContain('translate3d(-100%, 0, 0)');
    expect(acpCss).toContain('translate3d(100%, 0, 0)');
    expect(acpCss).toContain('animation: none !important;');

    for (const token of [
      "[data-window-hidden='true']",
      "[data-low-power='true']",
      "[data-offscreen-culled='true']",
      "[data-zone-collapsed='true']",
      '@media (prefers-reduced-motion: reduce)',
    ]) {
      expect(acpCss).toContain(token);
    }

    // Verify all infinite animation stylesheets gate hidden, low-power, and reduced motion
    const animatedSheets = [
      'src/features/agent/drawer/components/agent-drawer.css',
      'src/features/agent/session/components/acp-create-defaults.css',
      'src/features/widgets/ai-actions/card-ai-action.css',
      'src/features/hitl/components/hitl-tray.css',
      'src/features/settings/components/hotkey-recorder.css',
      'src/features/desktop/components/app-update.css',
    ];
    for (const rel of animatedSheets) {
      const css = fs.readFileSync(path.join(root, rel), 'utf8');
      expect(css, `${rel} missing data-window-hidden gate`).toContain("[data-window-hidden='true']");
      expect(css, `${rel} missing data-low-power gate`).toContain("[data-low-power='true']");
      expect(css, `${rel} missing prefers-reduced-motion gate`).toContain(
        '@media (prefers-reduced-motion: reduce)',
      );
      expect(css, `${rel} missing animation: none !important`).toContain(
        'animation: none !important;',
      );
    }

    // Offscreen culling must pause pseudo-elements and clear will-change
    const offscreenCss = fs.readFileSync(
      path.join(root, 'src/features/canvas/components/canvas-offscreen-perf.css'),
      'utf8',
    );
    expect(offscreenCss).toContain('.acp-status-bar.status-running::after');
    expect(offscreenCss).toContain(
      ".widget-frame[data-offscreen-culled='true'].acp-status-waiting::after",
    );
    expect(offscreenCss).toContain('will-change: auto !important;');
    expect(offscreenCss).not.toContain('background-image: none;');

    // Graph viewport layer must not permanently allocate a compositor layer at rest
    const graphCss = fs.readFileSync(
      path.join(root, 'src/features/artifacts/graph/components/artifact-graph.css'),
      'utf8',
    );
    const baseLayerMatch = graphCss.match(/\.artifact-graph-viewport-layer\s*\{([^}]+)\}/);
    expect(baseLayerMatch?.[1] ?? '').not.toContain('will-change');
    expect(graphCss).toMatch(
      /\.artifact-graph-viewport-layer\.is-panning,\s*\.artifact-graph-viewport-layer\.is-gesturing\s*\{[^}]*will-change:\s*transform/,
    );
  });

  it('prunes deleted/archived sessions and trims inactive-canvas timelines while preserving attention metadata and re-hydration', () => {
    const now = Date.now();
    const longItems = Array.from({ length: 40 }, (_, idx) => {
      if (idx === 3) {
        return {
          id: 'perm-pending',
          kind: 'permission' as const,
          requestId: 'req-open',
          title: 'Approve migration',
          options: [],
          ts: now - 40_000 + idx * 1000,
        };
      }
      return {
        id: `m-${idx}`,
        kind: 'assistant' as const,
        text: `Message ${idx}`,
        ts: now - 40_000 + idx * 1000,
      };
    });

    const activeState = {
      ...createInitialAcpRuntimeState('running', null, longItems, {
        totalTimelineCount: 40,
        hasMoreHistory: false,
        oldestTimelineSeq: 1,
      }),
      hydratedSeq: 40,
    };
    const inactiveState = {
      ...createInitialAcpRuntimeState('waiting', null, longItems, {
        totalTimelineCount: 120,
        hasMoreHistory: true,
        oldestTimelineSeq: 81,
      }),
      hydratedSeq: 120,
      hasUnreadReply: true,
    };
    const archivedState = createInitialAcpRuntimeState('idle', null, longItems);

    const acpStore = createAcpRuntimeStore({
      'active-s': activeState,
      'inactive-s': inactiveState,
      'archived-s': archivedState,
    });

    // 1. Prune archived/deleted session completely
    const pruned = acpStore.pruneNotIn(new Set(['active-s', 'inactive-s']));
    expect(pruned).toEqual(['archived-s']);
    expect(acpStore.get('archived-s')).toBeUndefined();

    // 2. Trim inactive canvas session while preserving active session untouched
    const statusVersionBefore = acpStore.getStatusVersion();
    const trimmed = acpStore.trimInactiveSessions(new Set(['active-s']));
    expect(trimmed).toEqual(['inactive-s']);
    expect(acpStore.getStatusVersion()).toBe(statusVersionBefore);

    expect(acpStore.get('active-s')?.items).toHaveLength(40);
    const afterTrim = acpStore.get('inactive-s')!;
    // Unresolved permission at index 3 + trailing ACP_INACTIVE_TIMELINE_KEEP_ITEMS entries
    expect(afterTrim.items).toHaveLength(1 + ACP_INACTIVE_TIMELINE_KEEP_ITEMS);
    expect(afterTrim.items[0].id).toBe('perm-pending');
    expect(afterTrim.items[afterTrim.items.length - 1].id).toBe('m-39');
    expect(afterTrim.status).toBe('waiting');
    expect(afterTrim.hasUnreadReply).toBe(true);
    expect(afterTrim.totalTimelineCount).toBe(120);
    expect(afterTrim.hasMoreHistory).toBe(true);
    expect(afterTrim.hydratedSeq).toBeUndefined();
    expect(afterTrim.oldestTimelineSeq).toBeNull();

    // Switching back and receiving a full snapshot must re-hydrate cleanly
    expect(shouldApplyHydratedSnapshot(afterTrim, activeState)).toBe(true);

    // 3. Compact archived & inactive AcpSessionCardRecord snapshots
    const fullRecord: AcpSessionCardRecord = {
      sessionId: 'rec-1',
      canvasId: 'other',
      title: 'Long Session',
      engine: 'claude',
      cwd: '/tmp/repo',
      archived: true,
      x: 0,
      y: 0,
      w: 360,
      h: 400,
      visible: false,
      zIndex: 1,
      pinned: false,
      status: 'idle',
      timeline: longItems,
      archivedAt: now,
      createdAt: now - 50_000,
      updatedAt: now,
    };
    const archivedCompacted = compactArchivedSessionRecord(fullRecord);
    expect(archivedCompacted.timeline).toEqual([]);
    expect(archivedCompacted.totalTimelineCount).toBe(40);
    expect(archivedCompacted.hasMoreHistory).toBe(true);

    const inactiveCompacted = compactInactiveSessionRecord({
      ...fullRecord,
      archived: false,
      archivedAt: null,
      visible: true,
    });
    expect(inactiveCompacted.timeline).toHaveLength(1 + ACP_INACTIVE_TIMELINE_KEEP_ITEMS);
    expect(inactiveCompacted.totalTimelineCount).toBe(40);
  });

  it('prunes deleted widgets from WidgetRuntimeStore and bounds AppCoordinator event caches', () => {
    const widgetStore = createWidgetRuntimeStore({
      'w-keep': { count: 1 },
      'w-deleted-1': { huge: 'a'.repeat(1024) },
      'w-deleted-2': { huge: 'b'.repeat(1024) },
    });
    const removed = widgetStore.pruneNotIn(new Set(['w-keep']));
    expect(removed.sort()).toEqual(['w-deleted-1', 'w-deleted-2']);
    expect(widgetStore.getState('w-keep')).toEqual({ count: 1 });
    expect(widgetStore.getState('w-deleted-1')).toBeUndefined();

    const coordinator = createAppCoordinator();
    coordinator.setLastWidgetEvent('w-keep', {
      topic: 't.keep',
      payload: {},
      source: 'test',
      ts: 1,
    });
    coordinator.setLastWidgetEvent('w-old', {
      topic: 't.old',
      payload: {},
      source: 'test',
      ts: 1,
    });
    expect(coordinator.pruneWidgets(new Set(['w-keep']))).toBe(1);
    expect(coordinator.getLastWidgetEvent('w-keep')).toBeDefined();
    expect(coordinator.getLastWidgetEvent('w-old')).toBeUndefined();

    for (let i = 0; i < 320; i += 1) {
      coordinator.setRecentTopicEvent(`custom.topic.${i}`, {
        topic: `custom.topic.${i}`,
        payload: { i },
        source: 'test',
        ts: i,
      });
    }
    expect(coordinator.getAllRecentTopicEvents().length).toBeLessThanOrEqual(256);
    expect(coordinator.getRecentTopicEvent('custom.topic.0')).toBeUndefined();
    expect(coordinator.getRecentTopicEvent('custom.topic.319')).toBeDefined();
  });
});
