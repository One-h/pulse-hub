function formatTime(ts) {
  const d = typeof ts === 'number' && ts > 0 ? new Date(ts) : new Date();
  return (
    String(d.getHours()).padStart(2, '0') +
    ':' +
    String(d.getMinutes()).padStart(2, '0') +
    ':' +
    String(d.getSeconds()).padStart(2, '0')
  );
}

function parseBranchHeader(headerLine) {
  const raw = headerLine.replace(/^##\s*/, '').trim();
  let branch = raw;
  let upstream = '';
  let ahead = 0;
  let behind = 0;

  const bracketIdx = raw.indexOf(' [');
  let refPart = raw;
  if (bracketIdx !== -1 && raw.endsWith(']')) {
    refPart = raw.slice(0, bracketIdx);
    const metaPart = raw.slice(bracketIdx + 2, -1);
    const aheadMatch = metaPart.match(/ahead\s+(\d+)/);
    const behindMatch = metaPart.match(/behind\s+(\d+)/);
    if (aheadMatch) ahead = Number(aheadMatch[1]) || 0;
    if (behindMatch) behind = Number(behindMatch[1]) || 0;
  }

  if (refPart.startsWith('No commits yet on ')) {
    branch = refPart.slice('No commits yet on '.length).trim();
  } else {
    const dotsIdx = refPart.indexOf('...');
    if (dotsIdx !== -1) {
      branch = refPart.slice(0, dotsIdx).trim();
      upstream = refPart.slice(dotsIdx + 3).trim();
    } else {
      branch = refPart.trim();
    }
  }

  return { branch: branch || 'HEAD', upstream, ahead, behind };
}

function classifyChange(code) {
  if (code === '??') return { tag: 'untracked', level: 'accent' };
  const x = code[0] || ' ';
  const y = code[1] || ' ';
  if (x !== ' ' && x !== '?') return { tag: 'staged', level: 'success' };
  if (y === 'D') return { tag: 'deleted', level: 'danger' };
  return { tag: 'modified', level: 'warning' };
}

function resolveRepoLabel(repoPath, isZh) {
  if (typeof repoPath !== 'string') return isZh ? 'Git 工作区' : 'Git Working Tree';
  const trimmed = repoPath.trim().replace(/[\\/]+$/, '');
  if (!trimmed || trimmed === '.') return isZh ? 'Git 工作区' : 'Git Working Tree';
  const parts = trimmed.split(/[\\/]/).filter(Boolean);
  return parts.length > 0 ? parts[parts.length - 1] : trimmed;
}

function formatChangeTag(tag, isZh) {
  if (!isZh) return tag;
  if (tag === 'untracked') return '未跟踪';
  if (tag === 'staged') return '已暂存';
  if (tag === 'deleted') return '已删除';
  if (tag === 'modified') return '已修改';
  return tag;
}

export function onEvent(event, state, config, meta = {}) {
  const isZh = meta?.locale === 'zh-CN';
  const p = event && event.payload && typeof event.payload === 'object' ? event.payload : {};
  const maxFiles = typeof config?.maxFiles === 'number' && config.maxFiles > 0 ? config.maxFiles : 3;
  const repoPath = typeof config?.repoPath === 'string' && config.repoPath.trim() ? config.repoPath.trim() : '.';
  const trackedOnly = config?.statusFilter === 'tracked-only';
  const overrides = {
    overrideBg: p.overrideBg ?? state?.overrideBg ?? config?.overrideBg ?? null,
    overrideAccent: p.overrideAccent ?? state?.overrideAccent ?? config?.overrideAccent ?? null,
    overrideBorder: p.overrideBorder ?? state?.overrideBorder ?? config?.overrideBorder ?? null,
    overrideText: p.overrideText ?? state?.overrideText ?? config?.overrideText ?? null,
  };

  let aiSummary = typeof state?.aiSummary === 'string' ? state.aiSummary : '';
  if (event?.topic === 'dev.git.summary') {
    if (typeof p.text === 'string' && p.text.trim()) {
      aiSummary = p.text;
    } else if (typeof p.result === 'string' && p.result.trim()) {
      aiSummary = p.result;
    }
  }
  const aiMeta = state?.aiActionMeta ?? null;
  const aiBlocks = aiSummary.trim()
    ? [{ type: 'markdown', id: 'git-ai-summary', content: aiSummary }]
    : undefined;

  const hasGitPayload = typeof p.stdout === 'string' || Array.isArray(p.files) || typeof p.exitCode === 'number';
  if (
    !hasGitPayload &&
    event?.source !== 'ui:locale' &&
    event?.source !== 'ui:config' &&
    state &&
    typeof state === 'object' &&
    Array.isArray(state.metrics)
  ) {
    return {
      ...state,
      ...overrides,
      aiSummary,
      ...(aiMeta ? { aiActionMeta: aiMeta } : {}),
      ...(aiBlocks ? { blocks: aiBlocks } : {}),
    };
  }

  if (typeof p.exitCode === 'number' && p.exitCode !== 0) {
    return {
      title: p.repo || resolveRepoLabel(repoPath, isZh),
      subtitle: (isZh ? '命令退出码 ' : 'Command exited with code ') + p.exitCode + ' · ' + repoPath,
      badge: isZh ? '非仓库' : 'no-repo',
      badgeTone: 'muted',
      metrics: [
        { label: isZh ? '执行命令' : 'Command', value: 'git -C ' + repoPath + ' status' },
        { label: isZh ? '状态' : 'Status', value: isZh ? '当前目录不在 Git 仓库中' : 'Not inside a git working tree' },
      ],
      items: [],
      footer: (isZh ? 'Git 仓库 · ' : 'Git Repo · ') + formatTime(event.ts),
      ...(aiSummary ? { aiSummary } : {}),
      ...(aiMeta ? { aiActionMeta: aiMeta } : {}),
      ...(aiBlocks ? { blocks: aiBlocks } : {}),
      ...overrides,
    };
  }

  let branch = typeof p.branch === 'string' ? p.branch : state?.metrics?.[0]?.value || 'main';
  let upstream = typeof p.upstream === 'string' ? p.upstream : '';
  let ahead = typeof p.ahead === 'number' ? p.ahead : 0;
  let behind = typeof p.behind === 'number' ? p.behind : 0;
  let staged = 0;
  let modified = 0;
  let untracked = 0;
  const rawItems = [];

  if (typeof p.stdout === 'string') {
    const lines = p.stdout.split(/\r?\n/).filter((l) => l.length > 0);
    for (const line of lines) {
      if (line.startsWith('## ')) {
        const parsed = parseBranchHeader(line);
        branch = parsed.branch;
        upstream = parsed.upstream;
        ahead = parsed.ahead;
        behind = parsed.behind;
        continue;
      }
      const code = line.slice(0, 2);
      const filePath = line.slice(3).trim();
      const info = classifyChange(code);
      if (trackedOnly && info.tag === 'untracked') {
        continue;
      }
      if (info.tag === 'untracked') untracked += 1;
      else if (info.tag === 'staged') staged += 1;
      else modified += 1;

      if (rawItems.length < maxFiles && filePath) {
        rawItems.push({
          title: filePath,
          tag: info.tag,
          level: info.level,
        });
      }
    }
  } else if (Array.isArray(p.files)) {
    for (const f of p.files) {
      const tag = typeof f?.status === 'string' ? f.status : 'modified';
      if (trackedOnly && tag === 'untracked') {
        continue;
      }
      if (tag === 'untracked') untracked += 1;
      else if (tag === 'staged') staged += 1;
      else modified += 1;
      if (rawItems.length < maxFiles && f?.path) {
        rawItems.push({
          title: String(f.path),
          tag,
          level: tag === 'staged' ? 'success' : tag === 'untracked' ? 'accent' : 'warning',
        });
      }
    }
  } else if (event?.source === 'ui:locale' && state) {
    branch = typeof state.branch === 'string' ? state.branch : branch;
    upstream = typeof state.upstream === 'string' ? state.upstream : upstream;
    ahead = typeof state.ahead === 'number' ? state.ahead : ahead;
    behind = typeof state.behind === 'number' ? state.behind : behind;
    staged = typeof state.staged === 'number' ? state.staged : staged;
    modified = typeof state.modified === 'number' ? state.modified : modified;
    untracked = typeof state.untracked === 'number' ? state.untracked : untracked;
    if (Array.isArray(state.rawItems)) {
      rawItems.push(...state.rawItems);
    }
  }

  const items = rawItems.map((item) => ({
    title: item.title,
    detail: formatChangeTag(item.tag, isZh),
    level: item.level,
  }));

  const totalDirty = staged + modified + untracked;
  const parts = [];
  if (staged > 0) parts.push(staged + (isZh ? ' 暂存' : ' staged'));
  if (modified > 0) parts.push(modified + (isZh ? ' 修改' : ' mod'));
  if (untracked > 0) parts.push(untracked + (isZh ? ' 新增' : ' new'));

  const repoTitle =
    typeof p.repo === 'string'
      ? p.repo
      : repoPath === '.' && typeof state?.repoName === 'string'
        ? state.repoName
        : resolveRepoLabel(repoPath, isZh);

  return {
    title: repoTitle,
    repoName: typeof p.repo === 'string' ? p.repo : state?.repoName,
    branch,
    upstream,
    ahead,
    behind,
    staged,
    modified,
    untracked,
    rawItems,
    subtitle:
      (upstream
        ? upstream + ' · ↑' + ahead + ' ↓' + behind
        : (isZh ? '本地分支' : 'local branch') + ' · ↑' + ahead + ' ↓' + behind) +
      (repoPath !== '.' ? ' · ' + repoPath : ''),
    badge:
      totalDirty === 0
        ? isZh
          ? '工作区干净'
          : 'clean'
        : totalDirty + (isZh ? ' 项改动' : ' dirty'),
    badgeTone: totalDirty === 0 ? 'success' : 'warning',
    metrics: [
      { label: isZh ? '分支' : 'Branch', value: branch, tone: 'accent' },
      {
        label: isZh ? '变更' : 'Changes',
        value:
          totalDirty === 0
            ? isZh
              ? '工作区干净'
              : 'Clean working tree'
            : parts.join(' · '),
        tone: totalDirty === 0 ? 'success' : 'warning',
      },
    ],
    items,
    footer: 'Git (' + repoPath + ') · ' + formatTime(event.ts),
    ...(aiSummary ? { aiSummary } : {}),
    ...(aiMeta ? { aiActionMeta: aiMeta } : {}),
    ...(aiBlocks ? { blocks: aiBlocks } : {}),
    ...overrides,
  };
}

export function toContext(state = {}, config = {}, meta = {}) {
  const repoPath =
    typeof config?.repoPath === 'string' && config.repoPath.trim()
      ? config.repoPath.trim()
      : '.';
  const statusFilter =
    typeof config?.statusFilter === 'string' && config.statusFilter.trim()
      ? config.statusFilter.trim()
      : 'all';
  const metrics = Array.isArray(state?.metrics) ? state.metrics : [];
  const branchMetric = metrics.find(
    (m) => m && (m.label === 'Branch' || m.label === '分支'),
  );
  const changesMetric = metrics.find(
    (m) => m && (m.label === 'Changes' || m.label === '变更'),
  );
  const files = (Array.isArray(state?.items) ? state.items : [])
    .filter((item) => item && typeof item.title === 'string')
    .map((item) => ({
      path: String(item.title),
      status: String(item.detail || 'modified'),
    }));
  return {
    repo:
      typeof state?.title === 'string' && state.title.trim()
        ? state.title.trim()
        : resolveRepoLabel(repoPath, meta?.locale === 'zh-CN'),
    repoPath,
    statusFilter,
    branch:
      typeof branchMetric?.value === 'string' && branchMetric.value.trim()
        ? branchMetric.value.trim()
        : typeof state?.branch === 'string' && state.branch.trim()
          ? state.branch.trim()
          : 'unknown',
    upstreamInfo: typeof state?.subtitle === 'string' ? state.subtitle : '',
    status: typeof state?.badge === 'string' ? state.badge : 'unknown',
    changesSummary:
      typeof changesMetric?.value === 'string' ? changesMetric.value : 'unknown',
    dirtyCount: files.length,
    files,
  };
}
