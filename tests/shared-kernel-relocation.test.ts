import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import * as contracts from '@contracts';
import * as artifactsFeature from '@features/artifacts';
import * as agentFeature from '@features/agent';
import * as canvasFeature from '@features/canvas';
import * as notificationsFeature from '@features/notifications';
import * as searchFeature from '@features/search';
import * as settingsFeature from '@features/settings';
import {
  DEFAULT_DESKTOP_SETTINGS,
  DEFAULT_MAX_ACTIVE_HTML_SANDBOXES,
  DEFAULT_MAX_CONCURRENT_ACP_SESSIONS,
  EDGE_DIRECTIONS,
  EDGE_SIZE_MAX_PERCENT,
  EDGE_SIZE_MIN_PERCENT,
  defaultToAcpPermissionMode,
  getEdgeDirectionMeta,
  normalizeCanvasObserverSettings,
  normalizeDefaultAcpPermissionMode,
  normalizeMaxConcurrentAcpSessions,
  type AgentPreference,
} from '@shared/config/desktopSettings';
import { copyTextToClipboard } from '@shared/lib/clipboard';
import { toPlainRecord } from '@shared/lib/plainRecord';
import { isMacPlatform } from '@shared/lib/platformInfo';
import type { ToastTone } from '@shared/ui/HudToast';
import {
  copyMcpConfigToClipboard,
  type SettingsTab,
  type SettingsTabContext,
} from '@shared/ui/settings-kit';

function collectFeatureSourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectFeatureSourceFiles(full));
    } else if (/\.(ts|tsx)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

describe('Issue #405: Shared kernel relocation & pseudo-dependency elimination', () => {
  it('exports Rust contract constants in schemas/constants.json and @contracts', () => {
    const root = process.cwd();
    const rawConstants = JSON.parse(
      fs.readFileSync(path.join(root, 'schemas', 'constants.json'), 'utf8'),
    ) as Record<string, string | number>;

    expect(contracts.ACP_DRAWER_SESSION_ID).toBe(rawConstants.ACP_DRAWER_SESSION_ID);
    expect(contracts.ACP_DRAWER_SESSION_ID).toBe('acp-drawer');
    expect(contracts.CANVAS_GRID_SNAP).toBe(rawConstants.CANVAS_GRID_SNAP);
    expect(contracts.CANVAS_RECOMMENDED_GAP).toBe(rawConstants.CANVAS_RECOMMENDED_GAP);
    expect(contracts.CANVAS_SAFE_ORIGIN_X).toBe(rawConstants.CANVAS_DEFAULT_ORIGIN_X);
    expect(contracts.CANVAS_SAFE_ORIGIN_Y).toBe(rawConstants.CANVAS_DEFAULT_ORIGIN_Y);
    expect(contracts.WIDGET_HEADER_HEIGHT).toBe(rawConstants.CARD_HEADER_HEIGHT);
    expect(contracts.WIDGET_ACTION_BAR_HEIGHT).toBe(rawConstants.DEFAULT_ACTION_BAR_HEIGHT);
    expect(contracts.WIDGET_FRAME_BORDER_PX).toBe(rawConstants.CARD_FRAME_BORDER_PX);
    expect(contracts.DEFAULT_MAX_ACTIVE_HTML_SANDBOXES).toBe(
      rawConstants.DEFAULT_MAX_ACTIVE_HTML_SANDBOXES,
    );
    expect(contracts.DEFAULT_MAX_CONCURRENT_ACP_SESSIONS).toBe(
      rawConstants.DEFAULT_MAX_CONCURRENT_ACP_SESSIONS,
    );
    expect(contracts.EDGE_SIZE_MIN_PERCENT).toBe(rawConstants.EDGE_SIZE_PERCENT_MIN);
    expect(contracts.EDGE_SIZE_MAX_PERCENT).toBe(rawConstants.EDGE_SIZE_PERCENT_MAX);
  });

  it('removes relocated symbols from legacy feature public entrypoints', () => {
    expect('isMacPlatform' in searchFeature).toBe(false);
    expect('isMacPlatform' in settingsFeature).toBe(false);
    expect('copyTextToClipboard' in agentFeature).toBe(false);
    expect('ACP_DRAWER_SESSION_ID' in agentFeature).toBe(false);
    expect('DEFAULT_ACP_CARD_WIDTH' in agentFeature).toBe(false);
    expect('DEFAULT_ACP_CARD_HEIGHT' in agentFeature).toBe(false);
    expect('toPlainRecord' in canvasFeature).toBe(false);
    expect('CANVAS_GRID_SNAP' in canvasFeature).toBe(false);
    expect('CANVAS_RECOMMENDED_GAP' in canvasFeature).toBe(false);
    expect('CANVAS_SAFE_ORIGIN_X' in canvasFeature).toBe(false);
    expect('WIDGET_HEADER_HEIGHT' in canvasFeature).toBe(false);
    expect('WIDGET_FRAME_BORDER_PX' in canvasFeature).toBe(false);
    expect('WIDGET_ACTION_BAR_HEIGHT' in canvasFeature).toBe(false);
    expect('DEFAULT_DESKTOP_SETTINGS' in settingsFeature).toBe(false);
    expect('normalizeCanvasObserverSettings' in settingsFeature).toBe(false);
    expect('normalizeDefaultAcpPermissionMode' in settingsFeature).toBe(false);
    expect('normalizeMaxConcurrentAcpSessions' in settingsFeature).toBe(false);
    expect('defaultToAcpPermissionMode' in settingsFeature).toBe(false);
    expect('DEFAULT_MAX_CONCURRENT_ACP_SESSIONS' in settingsFeature).toBe(false);
    expect('DEFAULT_MAX_ACTIVE_HTML_SANDBOXES' in settingsFeature).toBe(false);
    expect('EDGE_SIZE_MIN_PERCENT' in settingsFeature).toBe(false);
    expect('EDGE_SIZE_MAX_PERCENT' in settingsFeature).toBe(false);
    expect('EDGE_DIRECTIONS' in settingsFeature).toBe(false);
    expect('getEdgeDirectionMeta' in settingsFeature).toBe(false);
    expect('copyMcpConfigToClipboard' in settingsFeature).toBe(false);
    expect('isArtifactFeedbackRuleId' in notificationsFeature).toBe(false);
    expect('describeArtifactFeedbackProposal' in notificationsFeature).toBe(false);
    expect('isArtifactFeedbackRuleId' in artifactsFeature).toBe(true);
    expect('describeArtifactFeedbackProposal' in artifactsFeature).toBe(true);
  });

  it('eliminates all 8 targeted pseudo-dependency edges across features', () => {
    const featuresRoot = path.join(process.cwd(), 'src', 'features');
    const forbiddenEdges = new Set([
      'agent->search',
      'canvas->search',
      'agent->notifications',
      'artifacts->notifications',
      'desktop->settings',
      'widgets->settings',
      'notifications->settings',
      'search->settings',
      'agent->settings',
    ]);

    const discovered = new Set<string>();
    const domains = fs
      .readdirSync(featuresRoot, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name);

    for (const domain of domains) {
      for (const filePath of collectFeatureSourceFiles(path.join(featuresRoot, domain))) {
        const text = fs.readFileSync(filePath, 'utf8');
        const re = /from\s+['"]@features\/([a-z-]+)(?:\/[^'"]*)?['"]/g;
        let match: RegExpExecArray | null;
        while ((match = re.exec(text)) !== null) {
          const target = match[1];
          if (target !== domain) {
            discovered.add(`${domain}->${target}`);
          }
        }
      }
    }

    for (const edge of forbiddenEdges) {
      expect(discovered.has(edge), `Expected pseudo-dependency ${edge} to be removed`).toBe(false);
    }
  });

  it('preserves behavior for relocated shared helpers and desktop settings model', async () => {
    expect(isMacPlatform('MacIntel')).toBe(true);
    expect(isMacPlatform('Win32')).toBe(false);
    expect(toPlainRecord({ a: 1 })).toEqual({ a: 1 });
    expect(toPlainRecord(['x'])).toEqual({});
    expect(toPlainRecord(null)).toEqual({});
    expect(typeof copyTextToClipboard).toBe('function');
    expect(typeof copyMcpConfigToClipboard).toBe('function');

    const writtenTexts: string[] = [];
    const prevNavigator = globalThis.navigator;
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {
        clipboard: {
          writeText: async (text: string) => {
            writtenTexts.push(text);
          },
        },
      },
    });
    const notifications: string[] = [];
    try {
      await copyMcpConfigToClipboard(
        {
          baseUrl: 'http://127.0.0.1:43123',
          wsUrl: 'ws://127.0.0.1:43123/ws',
          mcpUrl: 'http://127.0.0.1:43124/mcp',
          token: 'test-token-123',
        },
        (msg) => notifications.push(msg),
      );
    } finally {
      Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        value: prevNavigator,
      });
    }
    expect(writtenTexts).toHaveLength(1);
    expect(JSON.parse(writtenTexts[0])).toEqual({
      mcpServers: {
        'pulse-hub': {
          type: 'http',
          url: 'http://127.0.0.1:43124/mcp',
          headers: { Authorization: 'Bearer test-token-123' },
        },
      },
    });
    expect(notifications).toHaveLength(1);

    const tone: ToastTone = 'info';
    const tab: SettingsTab = 'agent';
    const pref: AgentPreference = { selectedId: 'claude', customCommand: '', customArgs: '' };
    const ctxCheck: Pick<SettingsTabContext, 'tab' | 'agentPref'> = { tab, agentPref: pref };
    expect(tone).toBe('info');
    expect(ctxCheck.tab).toBe('agent');

    expect(DEFAULT_DESKTOP_SETTINGS.maxConcurrentAcpSessions).toBe(
      DEFAULT_MAX_CONCURRENT_ACP_SESSIONS,
    );
    expect(DEFAULT_DESKTOP_SETTINGS.maxActiveHtmlSandboxes).toBe(
      DEFAULT_MAX_ACTIVE_HTML_SANDBOXES,
    );
    expect(EDGE_DIRECTIONS).toEqual(['left', 'right', 'top', 'bottom']);
    expect(EDGE_SIZE_MIN_PERCENT).toBe(20);
    expect(EDGE_SIZE_MAX_PERCENT).toBe(60);
    expect(getEdgeDirectionMeta('left', 'en-US').shortLabel.length).toBeGreaterThan(0);
    expect(normalizeDefaultAcpPermissionMode('auto_session')).toBe('auto_allow');
    expect(defaultToAcpPermissionMode('auto_allow')).toBe('auto_session');
    expect(normalizeMaxConcurrentAcpSessions(99)).toBe(32);
    expect(normalizeCanvasObserverSettings({ minToolCalls: 999 }).minToolCalls).toBe(20);
    expect(artifactsFeature.isArtifactFeedbackRuleId('artifact-fb:w1:0')).toBe(true);
  });
});
