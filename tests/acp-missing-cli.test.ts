import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { AddAcpSessionSection } from '@features/agent';
import { formatFriendlyAcpError } from '@features/agent/timeline/model/acp-timeline/metadata';
import { I18nProvider } from '@shared/i18n';

const missing = ['claude', 'codex', 'opencode', 'agy', 'dsh'].map((id) => ({
  id, label: id, installed: false, args: [],
  command: ['claude', 'codex'].includes(id) ? 'npx' : id,
}));

describe.each(['zh-CN', 'en-US'] as const)('first session (%s)', (locale) => {
  const zh = locale === 'zh-CN';
  it.each([...missing, ...['claude-agent-acp', 'codex-acp', 'claude', 'codex'].map(command => ({
    id: command, command,
  }))])('names the missing executable for $id and suggests installation', ({ command }) => {
    for (const raw of [
      `ACP command not found: ${command}`,
      `failed to spawn ACP agent '${command}': No such file or directory (os error 2)`,
    ]) {
      const error = formatFriendlyAcpError(raw, locale);
      expect(error.summary).toBe(zh ? `找不到命令「${command}」` : `Command not found: ${command}`);
      expect(error.hint).toContain(zh ? '安装' : 'Install');
      expect(error.hint).toContain(command === 'npx' ? 'Node.js' : command);
      expect(error.technicalDetail).toBe(raw);
    }
  });

  it('keeps directory failures distinct and hides command paths', () => {
    const cwd = formatFriendlyAcpError("invalid working directory '/missing': ENOENT", locale);
    expect(cwd.summary).toBe(zh ? '工作目录不可用' : 'Working directory unavailable');
    const cli = formatFriendlyAcpError('ACP command not found: C:\\private\\npx.cmd', locale);
    expect(cli.summary).toContain('npx.cmd');
    expect(cli.summary).not.toContain('private');
    expect(cli.hint).toContain('Node.js');
    expect(formatFriendlyAcpError("failed to spawn ACP agent 'agy': Permission denied", locale).summary)
      .not.toMatch(/找不到|not found/);
  });

  function form(agents = missing, defaultEngine = 'claude') {
    return renderToStaticMarkup(React.createElement(I18nProvider, { locale },
      React.createElement(AddAcpSessionSection, {
        agents, defaultEngine, defaultCwd: '/tmp', onCreateSessionCard: vi.fn(),
      })));
  }

  it('shows installation help instead of offering a broken session', () => {
    const html = form();
    expect(html.split(zh ? '未安装' : 'Not Found')).toHaveLength(6);
    expect(html).toContain(zh ? '安装 Claude Code' : 'Install Claude Code');
    expect(html).toContain('Node.js (npx)');
    expect(html).toMatch(/type="submit"[^>]*disabled/);
  });

  it('prefers an available engine and respects a configured custom command', () => {
    const agents = missing.map((a) => a.id === 'codex' ? { ...a, installed: true } : a);
    const html = form(agents);
    expect(html).toContain('aria-checked="true" data-engine-id="codex"');
    expect(html).not.toMatch(/type="submit"[^>]*disabled/);
    const custom = form([...agents, { ...missing[0], id: 'custom', command: '/my/agent' }], 'custom');
    expect(custom).toContain('aria-checked="true" data-engine-id="custom"');
    expect(custom).not.toMatch(/type="submit"[^>]*disabled/);
  });
});
