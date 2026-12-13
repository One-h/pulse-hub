import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  FramelessTitleBar,
  getCloseActionLabel,
  getFramelessBarLayout,
  performWindowControl,
  type WindowControlApi,
} from '../src/components/FramelessTitleBar';
import { I18nProvider } from '@shared/i18n';

describe('L1: Frameless Glass Hover Top Bar & Window Controls', () => {
  it('selects platform-appropriate control placement for macOS and Windows/Linux', () => {
    expect(getFramelessBarLayout('MacIntel')).toEqual({
      isMac: true,
      controlsSide: 'left',
    });
    expect(getFramelessBarLayout('Win32')).toEqual({
      isMac: false,
      controlsSide: 'right',
    });
    expect(getFramelessBarLayout('Linux x86_64')).toEqual({
      isMac: false,
      controlsSide: 'right',
    });

    expect(getCloseActionLabel(true, 'zh-CN')).toBe('隐藏至托盘');
    expect(getCloseActionLabel(false, 'zh-CN')).toBe('关闭窗口');
    expect(getCloseActionLabel(true, 'en-US')).toBe('Hide to tray');
    expect(getCloseActionLabel(false, 'en-US')).toBe('Close window');
  });

  it('renders macOS traffic-light controls on the left and deep drag regions', () => {
    const html = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'zh-CN' },
        React.createElement(FramelessTitleBar, {
          closeToTray: true,
          platformHint: 'MacIntel',
          onExitFrameless: () => {},
        }),
      ),
    );

    expect(html).toContain('class="frameless-top-sensor" data-tauri-drag-region="deep"');
    expect(html).toContain('class="frameless-bar-drag" data-tauri-drag-region="deep"');
    expect(html).toContain('class="frameless-window-controls is-mac" data-tauri-drag-region="false"');
    expect(html).toContain('aria-label="隐藏至托盘"');
    expect(html).toContain('aria-label="最小化"');
    expect(html).toContain('aria-label="最大化窗口"');
    expect(html).toContain('退出无边框');

    const controlsIdx = html.indexOf('frameless-window-controls is-mac');
    const dragIdx = html.indexOf('frameless-bar-drag');
    const exitIdx = html.indexOf('frameless-exit-btn');
    expect(controlsIdx).toBeLessThan(dragIdx);
    expect(dragIdx).toBeLessThan(exitIdx);
  });

  it('renders Windows window controls on the right and respects closeToTray=false label', () => {
    const html = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'zh-CN' },
        React.createElement(FramelessTitleBar, {
          closeToTray: false,
          platformHint: 'Win32',
          onExitFrameless: () => {},
        }),
      ),
    );

    expect(html).toContain('class="frameless-window-controls is-win" data-tauri-drag-region="false"');
    expect(html).toContain('aria-label="关闭窗口"');

    const enHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'en-US' },
        React.createElement(FramelessTitleBar, {
          closeToTray: false,
          platformHint: 'Win32',
          onExitFrameless: () => {},
        }),
      ),
    );
    expect(enHtml).toContain('aria-label="Close window"');
    expect(enHtml).toContain('Exit Frameless');
    expect(enHtml).not.toMatch(/[\u4e00-\u9fff]/);

    const exitIdx = html.indexOf('frameless-exit-btn');
    const dragIdx = html.indexOf('frameless-bar-drag');
    const controlsIdx = html.indexOf('frameless-window-controls is-win');
    expect(exitIdx).toBeLessThan(dragIdx);
    expect(dragIdx).toBeLessThan(controlsIdx);
  });

  it('executes minimize, maximize toggle, and close/hide fallback cleanly', async () => {
    const api: WindowControlApi = {
      minimize: vi.fn().mockResolvedValue(undefined),
      toggleMaximize: vi.fn().mockResolvedValue(undefined),
      isMaximized: vi.fn().mockResolvedValue(true),
      close: vi.fn().mockResolvedValue(undefined),
      hide: vi.fn().mockResolvedValue(undefined),
    };

    await performWindowControl('minimize', api);
    expect(api.minimize).toHaveBeenCalledTimes(1);

    const maxResult = await performWindowControl('toggle-maximize', api);
    expect(api.toggleMaximize).toHaveBeenCalledTimes(1);
    expect(api.isMaximized).toHaveBeenCalledTimes(1);
    expect(maxResult.maximized).toBe(true);

    await performWindowControl('close', api);
    expect(api.close).toHaveBeenCalledTimes(1);
    expect(api.hide).not.toHaveBeenCalled();

    const failingCloseApi: WindowControlApi = {
      ...api,
      close: vi.fn().mockRejectedValue(new Error('close denied')),
      hide: vi.fn().mockResolvedValue(undefined),
    };
    await performWindowControl('close', failingCloseApi);
    expect(failingCloseApi.hide).toHaveBeenCalledTimes(1);

    const previewResult = await performWindowControl('minimize', null);
    expect(previewResult).toEqual({ previewOnly: true });
  });

  it('suppresses drag regions and disables maximize control when edgeLocked is true', () => {
    const macLockedHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'zh-CN' },
        React.createElement(FramelessTitleBar, {
          closeToTray: true,
          edgeLocked: true,
          platformHint: 'MacIntel',
          onExitFrameless: () => {},
        }),
      ),
    );

    expect(macLockedHtml).toContain('class="frameless-top-sensor" data-tauri-drag-region="false"');
    expect(macLockedHtml).toContain('class="frameless-bar-drag is-edge-locked" data-tauri-drag-region="false"');
    expect(macLockedHtml).not.toContain('data-tauri-drag-region="deep"');
    expect(macLockedHtml).toContain('class="frameless-mac-btn is-maximize" disabled=""');

    const winLockedHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: 'zh-CN' },
        React.createElement(FramelessTitleBar, {
          closeToTray: false,
          edgeLocked: true,
          platformHint: 'Win32',
          onExitFrameless: () => {},
        }),
      ),
    );
    expect(winLockedHtml).not.toContain('data-tauri-drag-region="deep"');
    expect(winLockedHtml).toContain('disabled=""');
    expect(winLockedHtml).toContain('贴边抽屉模式下已禁用最大化');
  });
});
