import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type {
  AcpSessionCardRecord,
  CanvasLayoutItem,
  CardChromeMetrics,
  PlaceCardArgs,
  PlaceCardResult,
  RenderedBox,
  WidgetPackage,
} from '@contracts';
import { computeCardChrome, computeRenderedBox } from '../src/features/widgets/model/widgetGeometry';
import {
  computeAcpCardChrome,
  computeAcpCardRenderedBox,
} from '../src/features/agent/session/model/acpCardGeometry';
import { computeArtifactCardRenderedBox } from '../src/features/artifacts/model/offscreenArtifactLocate';
import {
  computePreviewAcpRenderedBox,
  computePreviewCardChrome,
  computePreviewRenderedBox,
  placeCardInPreviewSnapshot,
} from '../src/platform/preview/previewPlacement';
import { placeCard, saveLayout } from '@platform/api/canvas';
import { installWidgetPackage } from '@platform/api/widgets';

interface RenderedBoxesFixture {
  widgetCases: Array<{
    name: string;
    layout: CanvasLayoutItem;
    package: WidgetPackage | null;
    expectedChrome: CardChromeMetrics;
    expectedRenderedBox: RenderedBox;
    expectedArtifactRenderedBox: RenderedBox;
  }>;
  acpCases: Array<{
    name: string;
    card: { x: number; y: number; w: number; h: number };
    expectedChrome: CardChromeMetrics;
    expectedRenderedBox: RenderedBox;
  }>;
}

interface PlaceCardScenariosFixture {
  scenarios: Array<{
    name: string;
    widgets: WidgetPackage[];
    layouts: CanvasLayoutItem[];
    acpSessions: Array<{
      sessionId: string;
      canvasId: string;
      x: number;
      y: number;
      w: number;
      h: number;
      visible: boolean;
      zIndex: number;
      pinned: boolean;
      archived?: boolean;
      parentSessionId?: string | null;
    }>;
    request: PlaceCardArgs;
    expected: PlaceCardResult;
  }>;
}

function readFixture<T>(relPath: string): T {
  const fullPath = path.resolve(process.cwd(), relPath);
  return JSON.parse(fs.readFileSync(fullPath, 'utf8')) as T;
}

function toAcpRecord(
  item: PlaceCardScenariosFixture['scenarios'][number]['acpSessions'][number],
): AcpSessionCardRecord {
  return {
    sessionId: item.sessionId,
    canvasId: item.canvasId,
    title: item.sessionId,
    engine: 'codex',
    command: null,
    args: [],
    cwd: '/tmp',
    remoteSessionId: null,
    model: null,
    systemPrompt: null,
    parentSessionId: item.parentSessionId ?? null,
    archived: Boolean(item.archived),
    x: item.x,
    y: item.y,
    w: item.w,
    h: item.h,
    visible: item.visible,
    zIndex: item.zIndex,
    pinned: item.pinned,
    status: 'idle',
    lastError: null,
    permissionMode: 'ask',
    timeline: [],
    archivedAt: item.archived ? 100 : null,
    createdAt: 100,
    updatedAt: 100,
  };
}

describe('Cross-Boundary Geometry Consistency (Issue #428)', () => {
  it('matches Rust renderedBox and chrome metrics across widget, artifact, ACP, and pinned fixtures', () => {
    const fixture = readFixture<RenderedBoxesFixture>('fixtures/geometry/rendered-boxes.json');
    expect(fixture.widgetCases.length).toBeGreaterThan(0);
    expect(fixture.acpCases.length).toBeGreaterThan(0);

    for (const testCase of fixture.widgetCases) {
      expect(computeCardChrome(testCase.package)).toEqual(testCase.expectedChrome);
      expect(computePreviewCardChrome(testCase.package)).toEqual(testCase.expectedChrome);

      expect(computeRenderedBox(testCase.layout, testCase.package)).toEqual(
        testCase.expectedRenderedBox,
      );
      expect(computePreviewRenderedBox(testCase.layout, testCase.package)).toEqual(
        testCase.expectedRenderedBox,
      );

      expect(computeArtifactCardRenderedBox(testCase.layout, testCase.package)).toEqual(
        testCase.expectedArtifactRenderedBox,
      );
    }

    for (const testCase of fixture.acpCases) {
      expect(computeAcpCardChrome()).toEqual(testCase.expectedChrome);
      expect(computeAcpCardRenderedBox(testCase.card)).toEqual(testCase.expectedRenderedBox);
      expect(computePreviewAcpRenderedBox(testCase.card)).toEqual(testCase.expectedRenderedBox);
    }
  });

  it('matches Rust CanvasService::place_card across empty, crowded, child-anchor, and pinned scenarios', () => {
    const fixture = readFixture<PlaceCardScenariosFixture>(
      'fixtures/geometry/place-card-scenarios.json',
    );
    expect(fixture.scenarios.length).toBeGreaterThan(0);

    for (const scenario of fixture.scenarios) {
      const actual = placeCardInPreviewSnapshot({
        args: scenario.request,
        widgets: scenario.widgets,
        layouts: scenario.layouts,
        acpSessions: scenario.acpSessions.map(toAcpRecord),
      });
      expect(actual, `scenario mismatch: ${scenario.name}`).toEqual(scenario.expected);
    }
  });

  it('routes platform placeCard command through previewTransport consistently for sequential and pinned cards', async () => {
    const prevWindow = (globalThis as { window?: unknown }).window;
    const store = new Map<string, string>();
    (globalThis as { window?: unknown }).window = {
      localStorage: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => {
          store.set(key, value);
        },
        removeItem: (key: string) => {
          store.delete(key);
        },
      },
    };
    try {
      const customId = 'com.pulsehub.test.pinned-place-card';
      await installWidgetPackage({
        manifest: {
          schemaVersion: '1.0',
          id: customId,
          name: 'Pinned Test Card',
          version: '0.1.0',
          author: 'test',
          renderer: 'schema',
          defaultSize: { w: 320, h: 180 },
          topics: [],
          sources: [],
          permissions: { network: [] },
          configSchema: {},
          actions: [],
          defaultPinned: true,
        },
        viewJs: 'export function render() { return false; }',
      });

      const first = await placeCard({
        canvasId: 'consistency-test',
        kind: 'widget',
        size: { w: 320, h: 180 },
        pinned: false,
        extraChromeHeight: 0,
      });
      expect(first).toMatchObject({
        canvasId: 'consistency-test',
        x: 60,
        y: 80,
        w: 320,
        h: 180,
        pinned: false,
      });

      await saveLayout({
        canvasId: first.canvasId,
        widgetId: 'consistency-stage-1',
        x: first.x,
        y: first.y,
        w: first.w,
        h: first.h,
        visible: true,
        zIndex: first.zIndex,
        pinned: false,
      });

      const second = await placeCard({
        canvasId: 'consistency-test',
        kind: 'widget',
        size: { w: 320, h: 180 },
        pinned: false,
        extraChromeHeight: 40,
      });
      expect(second.x).toBe(460);
      expect(second.y).toBe(80);
      expect(second.renderedBox.height).toBe(252);

      const pinned = await placeCard({
        canvasId: 'consistency-test',
        kind: 'widget',
        size: { w: 320, h: 180 },
        pinned: true,
        extraChromeHeight: 0,
        viewportSize: { width: 1280, height: 800 },
      });
      expect(pinned.pinned).toBe(true);
      expect(pinned.x).toBe(942);
      expect(pinned.y).toBe(72);
    } finally {
      if (prevWindow === undefined) {
        delete (globalThis as { window?: unknown }).window;
      } else {
        (globalThis as { window?: unknown }).window = prevWindow;
      }
    }
  });
});
