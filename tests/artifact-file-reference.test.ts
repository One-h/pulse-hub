import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  collectVisibleFileBackedWidgetIds,
  extractSourceFilename,
  resolveArtifactExportFilename,
} from '@features/artifacts/source-files/model/artifactSourceFiles';
import { ArtifactFocusModal } from '@features/artifacts';
import { ARTIFACT_FRAME_EXTENSION_ID } from '@features/artifacts/frame/artifactFrameExtension';
import { WidgetCardFrame } from '../src/features/widgets/frame/WidgetCardFrame';
import { registerWorkspaceExtensions } from '../src/app/workspace/registerWorkspaceExtensions';

registerWorkspaceExtensions();
import type { CanvasLayoutItem, WidgetBundle } from '@contracts';
import { I18nProvider } from '@shared/i18n';
import { THEMES } from '@shared/theme/tokens';

function makeFileBackedBundle(
  kind: 'markdown' | 'html',
  sourcePath: string | null,
  overrides: Partial<{
    id: string;
    name: string;
    version: number;
    visible: boolean;
    archivedAt: number | null;
  }> = {},
): WidgetBundle & { layout: CanvasLayoutItem } {
  const id =
    overrides.id ??
    (kind === 'markdown' ? 'com.pulsehub.artifact.q4-report' : 'com.pulsehub.artifact.ui-proto');
  const layout: CanvasLayoutItem = {
    canvasId: 'default',
    widgetId: id,
    x: 120,
    y: 100,
    w: 440,
    h: 340,
    visible: overrides.visible ?? true,
    zIndex: 2,
    pinned: false,
  };
  return {
    package: {
      manifest: {
        schemaVersion: '1.0',
        id,
        name: overrides.name ?? (kind === 'markdown' ? 'Q4 性能分析报告' : '交互原型 Demo'),
        version: `0.${overrides.version ?? 1}.0`,
        author: 'acp:canvas_deliver',
        renderer: kind === 'markdown' ? 'schema' : 'html-sandbox',
        defaultSize: { w: 440, h: 340 },
        topics: [],
        sources: [],
        permissions: { network: [], commands: [] },
        configSchema: {},
        actions: [],
        allowAiRead: true,
        artifact: {
          kind,
          sourceSessionId: 'acp-339',
          artifactId: kind === 'markdown' ? 'q4-report' : 'ui-proto',
          version: overrides.version ?? 1,
          sourceUrl: null,
          sourcePath,
          sourceMtimeMs: 1_700_000_000_000,
          sourceHash: 'abc123',
          sourceManaged: false,
          liveStatus: 'static',
          archivedAt: overrides.archivedAt ?? null,
        },
      },
      logicJs: 'export function toContext(state) { return state; }',
      viewJs: kind === 'markdown' ? 'export function render() { return false; }' : '',
      viewHtml:
        kind === 'html'
          ? '<!doctype html><html><body><h1>Interactive HTML</h1></body></html>'
          : null,
    },
    state: {
      widgetId: id,
      state:
        kind === 'markdown'
          ? {
              title: overrides.name ?? 'Q4 性能分析报告',
              badge: 'MD',
              badgeTone: 'accent',
              blocks: [{ type: 'markdown', content: '# Summary\n\n- Idle: 0 FPS' }],
            }
          : {
              title: overrides.name ?? '交互原型 Demo',
              artifactId: 'ui-proto',
              version: overrides.version ?? 1,
              sourcePath,
            },
      updatedAt: 1000,
    },
    layout,
    config: null,
    allowAiRead: true,
  };
}

const NOOP = () => {};

describe('Issue #339: Artifact File-First Source Bar, Controls & Missing Degradation (Tier 1)', () => {
  it('extracts cross-platform filenames, export names, and visible file-backed widget IDs', () => {
    expect(extractSourceFilename('/Users/hongan/docs/architecture-rfc.md')).toBe(
      'architecture-rfc.md',
    );
    expect(extractSourceFilename('C:\\workspace\\demo\\prototype.html')).toBe('prototype.html');
    expect(extractSourceFilename('   ')).toBeNull();

    const mdBundle = makeFileBackedBundle('markdown', '/tmp/project/docs/rfc.markdown');
    expect(resolveArtifactExportFilename(mdBundle)).toBe('rfc.markdown');

    const htmlNoPath = makeFileBackedBundle('html', null);
    expect(resolveArtifactExportFilename(htmlNoPath)).toBe('ui-proto.html');

    const hiddenMd = makeFileBackedBundle('markdown', '/tmp/a.md', {
      id: 'com.pulsehub.artifact.hidden',
      visible: false,
    });
    const archivedMd = makeFileBackedBundle('markdown', '/tmp/b.md', {
      id: 'com.pulsehub.artifact.archived',
      archivedAt: 12345,
    });
    expect(collectVisibleFileBackedWidgetIds([mdBundle, htmlNoPath, hiddenMd, archivedMd], 'default')).toEqual([
      mdBundle.package.manifest.id,
    ]);
  });

  it('renders clean filename pill (no verbose directory path in default mode) and file controls on WidgetCardFrame', () => {
    const fullPath = '/Users/hongan/private-repo/reports/q4-latency-audit.md';
    const bundle = makeFileBackedBundle('markdown', fullPath);

    const html = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        {
          localePreference: 'zh-CN',
          resolvedLocale: 'zh-CN',
          onChangeLocalePreference: NOOP,
        },
        React.createElement(WidgetCardFrame, {
          bundle,
          widgetConfig: null,
          secretKeySet: new Set<string>(),
          tokens: THEMES.obsidian,
          windowHidden: false,
          lowPower: false,
          cardPointerEventsEnabled: true,
          isSelected: false,
          dragPreview: null,
          resizingPreview: null,
          runningActionKey: null,
          lastActionOutcome: null,
          registerFrameRef: NOOP,
          onHoverWidget: NOOP,
          onShiftSelectPointerDown: NOOP,
          onDragStart: NOOP,
          onResizeStart: NOOP,
          onOpenConfig: NOOP,
          onTriggerAction: NOOP,
          onTriggerActionById: () => ({ ok: true }),
          onSandboxStateUpdate: NOOP,
          onRemixWidget: NOOP,
          onRemoveFromCanvas: NOOP,
          onExportWidget: NOOP,
          onDeleteWidget: NOOP,
          extensionData: {
            [ARTIFACT_FRAME_EXTENSION_ID]: {
              onReloadArtifactSource: NOOP,
              onRevealArtifactSourceFile: NOOP,
              onExportArtifactFile: NOOP,
            },
          },
          developerMode: false,
        }),
      ),
    );

    expect(html).toContain('data-testid="artifact-source-file-pill"');
    expect(html).toContain('>q4-latency-audit.md<');
    // Full absolute path stays in hover tooltip (`title`), not exposed in visible label text
    expect(html).toContain(`title="本地文件：${fullPath}"`);
    expect(html).not.toContain('>/Users/hongan/private-repo');
    expect(html).toContain('data-testid="artifact-source-reveal-btn"');
    expect(html).toContain('data-testid="artifact-source-reload-btn"');
    expect(html).toContain('data-testid="artifact-source-export-btn"');
    expect(html).toContain('导出 .md');
  });

  it('renders friendly missing-source degradation banner in zh-CN and en-US without clearing snapshot', () => {
    const htmlPath = '/tmp/deleted-demo/latency-proto.html';
    const bundle = makeFileBackedBundle('html', htmlPath);

    for (const locale of ['zh-CN', 'en-US'] as const) {
      const cardHtml = renderToStaticMarkup(
        React.createElement(
          I18nProvider,
          {
            localePreference: locale,
            resolvedLocale: locale,
            onChangeLocalePreference: NOOP,
          },
          React.createElement(WidgetCardFrame, {
            bundle,
            widgetConfig: null,
            secretKeySet: new Set<string>(),
            tokens: THEMES.obsidian,
            windowHidden: false,
            lowPower: false,
            cardPointerEventsEnabled: true,
            isSelected: false,
            dragPreview: null,
            resizingPreview: null,
            runningActionKey: null,
            lastActionOutcome: null,
            registerFrameRef: NOOP,
            onHoverWidget: NOOP,
            onShiftSelectPointerDown: NOOP,
            onDragStart: NOOP,
            onResizeStart: NOOP,
            onOpenConfig: NOOP,
            onTriggerAction: NOOP,
            onTriggerActionById: () => ({ ok: true }),
            onSandboxStateUpdate: NOOP,
            onRemixWidget: NOOP,
            onRemoveFromCanvas: NOOP,
            onExportWidget: NOOP,
            onDeleteWidget: NOOP,
            extensionData: {
              [ARTIFACT_FRAME_EXTENSION_ID]: {
                sourceState: { status: 'missing', error: 'source file not found on disk' },
                onReloadArtifactSource: NOOP,
                onRevealArtifactSourceFile: NOOP,
                onExportArtifactFile: NOOP,
              },
            },
            developerMode: false,
          }),
        ),
      );

      expect(cardHtml).toContain('data-testid="artifact-source-missing-banner"');
      expect(cardHtml).toContain('latency-proto.html');
      if (locale === 'zh-CN') {
        expect(cardHtml).toContain('源文件已移动或不存在（当前展示本地缓存快照）');
        expect(cardHtml).toContain('导出 .html');
      } else {
        expect(cardHtml).toContain('Source file moved or missing (showing cached snapshot)');
        expect(cardHtml).toContain('Export .html');
      }

      const focusHtml = renderToStaticMarkup(
        React.createElement(
          I18nProvider,
          {
            localePreference: locale,
            resolvedLocale: locale,
            onChangeLocalePreference: NOOP,
          },
          React.createElement(ArtifactFocusModal, {
            bundle,
            tokens: THEMES.obsidian,
            windowHidden: false,
            lowPower: false,
            lastActionOutcome: null,
            developerMode: false,
            sourceFileState: { status: 'missing', error: 'source file not found on disk' },
            onReloadSourceFile: NOOP,
            onRevealSourceFile: NOOP,
            onExportSourceFile: NOOP,
            onClose: NOOP,
            onSandboxStateUpdate: NOOP,
            onTriggerActionById: () => ({ ok: true }),
          }),
        ),
      );

      expect(focusHtml).toContain('data-testid="artifact-focus-file-controls"');
      expect(focusHtml).toContain('data-testid="artifact-focus-source-missing-banner"');
      expect(focusHtml).toContain('data-testid="artifact-focus-source-export-btn"');
    }
  });
});
