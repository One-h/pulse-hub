import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { createInitialAcpRuntimeState } from '../src/canvas-runtime/acpSessionTimeline';
import { AppUpdateModal } from '../src/components/AppUpdateModal';
import { DesktopTab } from '../src/components/settings/DesktopTab';
import { UpdatesTab } from '../src/components/settings/UpdatesTab';
import type { AcpSessionCardRecord, AppUpdateState } from '../src/generated/protocol';
import {
  countActiveAcpSessions,
  createInitialUpdateState,
  formatByteSize,
  formatReleasePubDate,
  shouldShowUpdateHudPill,
} from '../src/hooks/useAppUpdater';
import { I18nProvider, getDictionary } from '../src/i18n';
import { DEFAULT_DESKTOP_SETTINGS } from '../src/theme/desktopConfig';
import { THEMES } from '../src/theme/tokens';

const CJK_RE = /[\u4e00-\u9fff]/;

function makeAcpRecord(overrides: Partial<AcpSessionCardRecord>): AcpSessionCardRecord {
  return {
    sessionId: 'acp-1',
    canvasId: 'default',
    title: 'Claude · repo',
    engine: 'claude',
    cwd: '/tmp/repo',
    x: 60,
    y: 80,
    w: 420,
    h: 340,
    visible: true,
    zIndex: 2,
    status: 'idle',
    createdAt: 1000,
    updatedAt: 1000,
    ...overrides,
  };
}

function makeAvailableState(overrides?: Partial<AppUpdateState>): AppUpdateState {
  return {
    ...createInitialUpdateState('0.1.1'),
    status: 'available',
    updaterConfigured: true,
    availableRelease: {
      version: '0.2.0',
      notes: '### 更新亮点\n- 支持应用内一键更新\n- 优化工作区性能',
      pubDate: '2026-12-07T08:00:00Z',
      releaseUrl: 'https://github.com/One-h/pulse-hub/releases/tag/v0.2.0',
      canInAppInstall: true,
    },
    ...overrides,
  };
}

describe('L1: App Updater State Machine, Restart Protection & Copy Guardrails (Issue #153)', () => {
  it('controls HUD update pill visibility based on status, skipped version, and session dismissal', () => {
    const idle = createInitialUpdateState('0.1.1');
    expect(shouldShowUpdateHudPill(idle, null, null)).toBe(false);
    expect(shouldShowUpdateHudPill({ ...idle, status: 'checking' }, null, null)).toBe(false);
    expect(shouldShowUpdateHudPill({ ...idle, status: 'up_to_date' }, null, null)).toBe(false);
    expect(shouldShowUpdateHudPill({ ...idle, status: 'error', error: 'net' }, null, null)).toBe(
      false,
    );

    const available = makeAvailableState();
    expect(shouldShowUpdateHudPill(available, null, null)).toBe(true);
    expect(shouldShowUpdateHudPill(available, '0.2.0', null)).toBe(false);
    expect(shouldShowUpdateHudPill(available, 'v0.2.0', null)).toBe(false);
    expect(shouldShowUpdateHudPill(available, '0.1.9', null)).toBe(true);
    expect(shouldShowUpdateHudPill(available, null, '0.2.0')).toBe(false);

    // Downloading & ready_to_restart remain visible even if version was previously skipped
    const downloading: AppUpdateState = {
      ...available,
      status: 'downloading',
      progress: { downloadedBytes: 500, totalBytes: 1000, percent: 50 },
    };
    expect(shouldShowUpdateHudPill(downloading, '0.2.0', '0.2.0')).toBe(true);

    const ready: AppUpdateState = { ...available, status: 'ready_to_restart' };
    expect(shouldShowUpdateHudPill(ready, '0.2.0', '0.2.0')).toBe(true);
  });

  it('counts active running and waiting ACP sessions including drawer without double counting', () => {
    const sessions = [
      makeAcpRecord({ sessionId: 'acp-run', title: 'Planner', status: 'running' }),
      makeAcpRecord({ sessionId: 'acp-wait', title: 'Reviewer', status: 'idle' }),
      makeAcpRecord({ sessionId: 'acp-done', title: 'Done Task', status: 'done' }),
      makeAcpRecord({
        sessionId: 'acp-archived',
        title: 'Archived Running',
        status: 'running',
        archived: true,
      }),
    ];
    const drawer = makeAcpRecord({ sessionId: 'acp-drawer', title: 'Quick Drawer', status: 'idle' });
    const runtimeById = {
      'acp-wait': createInitialAcpRuntimeState('waiting'),
      'acp-drawer': createInitialAcpRuntimeState('running'),
    };

    const summary = countActiveAcpSessions(sessions, runtimeById, drawer);
    expect(summary.count).toBe(3);
    expect(summary.runningCount).toBe(2);
    expect(summary.waitingCount).toBe(1);
    expect(summary.titles).toEqual(['Planner', 'Reviewer', 'Quick Drawer']);
  });

  it('formats download byte sizes and release dates cleanly', () => {
    expect(formatByteSize(0)).toBe('0 B');
    expect(formatByteSize(512)).toBe('512 B');
    expect(formatByteSize(1536)).toBe('1.5 KB');
    expect(formatByteSize(12.4 * 1024 * 1024)).toBe('12.4 MB');
    expect(formatReleasePubDate('2026-12-07T08:00:00Z', 'zh-CN')).toBeTruthy();
    expect(formatReleasePubDate('2026-12-07T08:00:00Z', 'en-US')).toBeTruthy();
    expect(formatReleasePubDate('invalid-date', 'en-US')).toBeNull();
  });

  it('renders AppUpdateModal states with Markdown release notes, ACP restart warning, and zero jargon in default mode', () => {
    const availableHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'zh-CN' },
        React.createElement(AppUpdateModal, {
          open: true,
          state: makeAvailableState(),
          activeAcpSummary: { count: 0, runningCount: 0, waitingCount: 0, titles: [] },
          developerMode: false,
          onCheckAgain: () => {},
          onUpdateNow: () => {},
          onRestartNow: () => {},
          onRemindLater: () => {},
          onSkipVersion: () => {},
          onOpenReleasePage: () => {},
          onClose: () => {},
        }),
      ),
    );
    expect(availableHtml).toContain('v0.1.1 → v0.2.0');
    expect(availableHtml).toContain('立即更新');
    expect(availableHtml).toContain('跳过此版本');
    expect(availableHtml).toContain('前往 GitHub 下载');
    expect(availableHtml).toContain('支持应用内一键更新');
    expect(availableHtml).not.toContain('app-update-dev-meta');
    expect(availableHtml).not.toContain('latest.json');
    expect(availableHtml).not.toContain('Ed25519');

    // Developer mode exposes diagnostic metadata
    const devHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'zh-CN' },
        React.createElement(AppUpdateModal, {
          open: true,
          state: makeAvailableState(),
          activeAcpSummary: { count: 0, runningCount: 0, waitingCount: 0, titles: [] },
          developerMode: true,
          onCheckAgain: () => {},
          onUpdateNow: () => {},
          onRestartNow: () => {},
          onRemindLater: () => {},
          onSkipVersion: () => {},
          onOpenReleasePage: () => {},
          onClose: () => {},
        }),
      ),
    );
    expect(devHtml).toContain('app-update-dev-meta');
    expect(devHtml).toContain('latest.json');

    // Ready-to-restart with active ACP sessions renders explicit warning without leaking "ACP" jargon
    const readyActiveHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'zh-CN' },
        React.createElement(AppUpdateModal, {
          open: true,
          state: makeAvailableState({ status: 'ready_to_restart' }),
          activeAcpSummary: {
            count: 2,
            runningCount: 1,
            waitingCount: 1,
            titles: ['Issue #153 Worker', 'PR Reviewer'],
          },
          developerMode: false,
          onCheckAgain: () => {},
          onUpdateNow: () => {},
          onRestartNow: () => {},
          onRemindLater: () => {},
          onSkipVersion: () => {},
          onOpenReleasePage: () => {},
          onClose: () => {},
        }),
      ),
    );
    expect(readyActiveHtml).toContain('data-testid="update-active-acp-warning"');
    expect(readyActiveHtml).toContain('当前有 2 个 AI 会话正在运行，重启后将尝试自动恢复。');
    expect(readyActiveHtml).toContain('立即重启生效');
    expect(readyActiveHtml).toContain('稍后手动重启');
    expect(readyActiveHtml).not.toContain('ACP');

    // Error state hides raw reqwest/Rust error inside collapsible details
    const errHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'zh-CN' },
        React.createElement(AppUpdateModal, {
          open: true,
          state: {
            ...createInitialUpdateState('0.1.1'),
            status: 'error',
            error: 'reqwest::Error: ECONNREFUSED 127.0.0.1:443',
          },
          activeAcpSummary: { count: 0, runningCount: 0, waitingCount: 0, titles: [] },
          developerMode: false,
          onCheckAgain: () => {},
          onUpdateNow: () => {},
          onRestartNow: () => {},
          onRemindLater: () => {},
          onSkipVersion: () => {},
          onOpenReleasePage: () => {},
          onClose: () => {},
        }),
      ),
    );
    expect(errHtml).toContain('暂时无法获取最新版本');
    expect(errHtml).toContain('查看技术详情');
    expect(errHtml).toContain('前往 GitHub 下载');
    expect(errHtml).not.toContain('<details class="app-update-details" open');
  });

  it('renders en-US modal and settings version section without stray CJK characters', () => {
    const enModalHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'en-US' },
        React.createElement(AppUpdateModal, {
          open: true,
          state: makeAvailableState({
            status: 'downloading',
            availableRelease: {
              version: '0.2.0',
              notes: '### Release Notes\n- Added one-click in-app updater',
              pubDate: '2026-12-07T08:00:00Z',
              releaseUrl: 'https://github.com/One-h/pulse-hub/releases/tag/v0.2.0',
              canInAppInstall: true,
            },
            progress: {
              downloadedBytes: 12_800_000,
              totalBytes: 25_600_000,
              percent: 50,
            },
          }),
          activeAcpSummary: { count: 0, runningCount: 0, waitingCount: 0, titles: [] },
          developerMode: false,
          onCheckAgain: () => {},
          onUpdateNow: () => {},
          onRestartNow: () => {},
          onRemindLater: () => {},
          onSkipVersion: () => {},
          onOpenReleasePage: () => {},
          onClose: () => {},
        }),
      ),
    );
    expect(enModalHtml).not.toMatch(CJK_RE);
    expect(enModalHtml).toContain('Downloading Update');
    expect(enModalHtml).toContain('50%');

    const commonTabProps = {
      open: true,
      runtime: null,
      activeTheme: THEMES.obsidian,
      desktopSettings: {
        ...DEFAULT_DESKTOP_SETTINGS,
        skippedUpdateVersion: '0.2.0',
      },
      hotkeyRegistered: false,
      hotkeyError: null,
      canvases: [{ id: 'default', name: '默认画布', sortOrder: 0 }],
      agents: [],
      agentPref: { selectedId: 'claude', customCommand: '', customArgs: '' },
      installedWidgetIds: new Set<string>(),
      galleryBusyId: null,
      developerMode: false,
      appUpdateState: createInitialUpdateState('0.1.1'),
      savingDesktop: false,
      applyDesktopPatch: async () => true,
      applyEdgeSlotPatch: async () => {},
      onSelectTab: () => {},
      onSelectTheme: () => {},
      onUpdateDesktopSettings: async () => true,
      onSwitchCanvas: () => {},
      onCreateCanvas: () => {},
      onDeleteCanvas: () => {},
      onToggleWindowVisibility: () => {},
      onChangeAgentPref: () => {},
      onDisconnectAgent: () => {},
      onInstallBuiltinWidget: async () => {},
      onInstallAllBuiltinWidgets: async () => {},
      onRemoveBuiltinWidget: async () => {},
      onWidgetInstalled: () => {},
      onSimulatePush: () => {},
      onNotify: () => {},
      onClose: () => {},
    };

    const enSettingsHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'en-US' },
        React.createElement(UpdatesTab, {
          ...commonTabProps,
          tab: 'updates',
        }),
      ),
    );
    expect(enSettingsHtml).not.toMatch(CJK_RE);
    expect(enSettingsHtml).toContain('Version &amp; Updates');
    expect(enSettingsHtml).toContain('Current version v0.1.1');
    expect(enSettingsHtml).toContain('Notify on new versions');
    expect(enSettingsHtml).not.toContain('settings-updater-dev-meta');

    const enDesktopHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'en-US' },
        React.createElement(DesktopTab, {
          ...commonTabProps,
          tab: 'desktop',
        }),
      ),
    );
    expect(enDesktopHtml).not.toContain('settings-updater-section');

    // Verify all en-US updater dictionary entries have zero CJK characters
    const enU = getDictionary('en-US').updater;
    expect(enU.hudNewVersionPill('0.2.0')).not.toMatch(CJK_RE);
    expect(enU.activeSessionsWarningBody(2)).not.toMatch(CJK_RE);
    expect(enU.activeSessionsConfirmPrompt(1)).not.toMatch(CJK_RE);
    expect(enU.toastVersionSkipped('0.2.0')).not.toMatch(CJK_RE);
  });
});
