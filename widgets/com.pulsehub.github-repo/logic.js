export function onEvent(event, state, config, meta = {}) {
  const isZh = meta?.locale === 'zh-CN';
  const p = event && event.payload && typeof event.payload === 'object' ? event.payload : {};
  const slug =
    typeof p.full_name === 'string' && p.full_name
      ? p.full_name
      : typeof config?.repoSlug === 'string' && config.repoSlug.trim()
        ? config.repoSlug.trim()
        : typeof state?.title === 'string' && state.title.trim()
          ? state.title.trim()
          : 'One-h/pulse-hub';
  const scope = typeof config?.trackScope === 'string' ? config.trackScope : 'overview';
  const scopeLabels = isZh
    ? { overview: '总览', issues: 'Issues', releases: '发布' }
    : { overview: 'overview', issues: 'issues', releases: 'releases' };
  const intervalSec =
    typeof config?.pollIntervalSec === 'number' && config.pollIntervalSec >= 60
      ? config.pollIntervalSec
      : 120;

  const stars =
    typeof p.stargazers_count === 'number'
      ? p.stargazers_count
      : typeof state?.stars === 'number'
        ? state.stars
        : 0;
  const openIssues =
    typeof p.open_issues_count === 'number'
      ? p.open_issues_count
      : typeof state?.openIssues === 'number'
        ? state.openIssues
        : 0;
  const forks =
    typeof p.forks_count === 'number'
      ? p.forks_count
      : typeof state?.forks === 'number'
        ? state.forks
        : 0;
  const defaultBranch =
    typeof p.default_branch === 'string'
      ? p.default_branch
      : typeof state?.defaultBranch === 'string'
        ? state.defaultBranch
        : 'main';
  const language =
    typeof p.language === 'string'
      ? p.language
      : typeof state?.language === 'string'
        ? state.language
        : 'Rust + TS';

  return {
    title: slug,
    stars,
    openIssues,
    forks,
    defaultBranch,
    language,
    subtitle: language + ' · ' + defaultBranch + ' · ' + (scopeLabels[scope] || scope),
    badge: scope === 'issues' ? (isZh ? openIssues + ' 个开放' : openIssues + ' open') : '★ ' + stars,
    badgeTone: scope === 'issues' && openIssues > 20 ? 'warning' : 'accent',
    blocks: [
      {
        type: 'row',
        gap: 'sm',
        children: [
          { type: 'kpi', label: isZh ? 'Star 数' : 'Stars', value: stars, tone: 'accent' },
          {
            type: 'kpi',
            label: isZh ? '开放 Issue' : 'Open Issues',
            value: openIssues,
            tone: openIssues > 20 ? 'warning' : 'success',
          },
          { type: 'kpi', label: isZh ? 'Fork 数' : 'Forks', value: forks, tone: 'muted' },
        ],
      },
    ],
    footer: isZh
      ? '轮询 http_poll: api.github.com · 每 ' + intervalSec + ' 秒'
      : 'http_poll: api.github.com · every ' + intervalSec + 's',
    overrideBg: p.overrideBg ?? state?.overrideBg ?? config?.overrideBg ?? null,
    overrideAccent: p.overrideAccent ?? state?.overrideAccent ?? config?.overrideAccent ?? null,
    overrideBorder: p.overrideBorder ?? state?.overrideBorder ?? config?.overrideBorder ?? null,
    overrideText: p.overrideText ?? state?.overrideText ?? config?.overrideText ?? null,
  };
}
