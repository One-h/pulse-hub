export function onEvent(event, state, config) {
  const p = event && event.payload && typeof event.payload === 'object' ? event.payload : {};
  const slug =
    typeof p.full_name === 'string' && p.full_name
      ? p.full_name
      : typeof config?.repoSlug === 'string' && config.repoSlug.trim()
        ? config.repoSlug.trim()
        : 'One-h/pulse-hub';
  const scope = typeof config?.trackScope === 'string' ? config.trackScope : 'overview';
  const intervalSec =
    typeof config?.pollIntervalSec === 'number' && config.pollIntervalSec >= 60
      ? config.pollIntervalSec
      : 120;

  const stars = typeof p.stargazers_count === 'number' ? p.stargazers_count : 0;
  const openIssues = typeof p.open_issues_count === 'number' ? p.open_issues_count : 0;
  const forks = typeof p.forks_count === 'number' ? p.forks_count : 0;
  const defaultBranch = typeof p.default_branch === 'string' ? p.default_branch : 'main';
  const language = typeof p.language === 'string' ? p.language : 'Rust + TS';

  return {
    title: slug,
    subtitle: language + ' · ' + defaultBranch + ' · ' + scope,
    badge: scope === 'issues' ? openIssues + ' open' : '★ ' + stars,
    badgeTone: scope === 'issues' && openIssues > 20 ? 'warning' : 'accent',
    blocks: [
      {
        type: 'row',
        gap: 'sm',
        children: [
          { type: 'kpi', label: 'Stars', value: stars, tone: 'accent' },
          { type: 'kpi', label: 'Open Issues', value: openIssues, tone: openIssues > 20 ? 'warning' : 'success' },
          { type: 'kpi', label: 'Forks', value: forks, tone: 'muted' },
        ],
      },
    ],
    footer: 'http_poll: api.github.com · every ' + intervalSec + 's',
    overrideBg: p.overrideBg ?? state?.overrideBg ?? config?.overrideBg ?? null,
    overrideAccent: p.overrideAccent ?? state?.overrideAccent ?? config?.overrideAccent ?? null,
    overrideBorder: p.overrideBorder ?? state?.overrideBorder ?? config?.overrideBorder ?? null,
    overrideText: p.overrideText ?? state?.overrideText ?? config?.overrideText ?? null,
  };
}
