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

function shortDirName(fullPath) {
  const clean = String(fullPath || '').replace(/[\\/]+$/, '');
  const parts = clean.split(/[\\/]/).filter(Boolean);
  if (parts.length <= 2) return clean || '.';
  return '…/' + parts.slice(-2).join('/');
}

function parsePorcelainWorktrees(stdout) {
  if (typeof stdout !== 'string' || !stdout.trim()) return [];
  const blocks = stdout.trim().split(/\r?\n\r?\n+/);
  const out = [];
  for (let i = 0; i < blocks.length; i += 1) {
    const lines = blocks[i].split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    let path = '';
    let head = '';
    let branch = '';
    let detached = false;
    let bare = false;
    let locked = false;
    let prunable = false;

    for (const line of lines) {
      if (line.startsWith('worktree ')) path = line.slice('worktree '.length).trim();
      else if (line.startsWith('HEAD ')) head = line.slice('HEAD '.length).trim().slice(0, 7);
      else if (line.startsWith('branch ')) branch = line.slice('branch '.length).trim().replace(/^refs\/heads\//, '');
      else if (line === 'detached') detached = true;
      else if (line === 'bare') bare = true;
      else if (line.startsWith('locked')) locked = true;
      else if (line.startsWith('prunable')) prunable = true;
    }

    if (path) {
      out.push({
        path,
        shortPath: shortDirName(path),
        head: head || '—',
        branch: branch || (bare ? 'bare' : 'HEAD'),
        detached,
        bare,
        locked,
        prunable,
        isPrimary: i === 0,
      });
    }
  }
  return out;
}

function statusMeta(wt, isZh) {
  if (wt.prunable) return { text: isZh ? '待清理' : 'Prunable', tone: 'danger' };
  if (wt.detached) return { text: isZh ? '游离' : 'Detached', tone: 'warning' };
  if (wt.locked) return { text: isZh ? '已锁定' : 'Locked', tone: 'muted' };
  if (wt.isPrimary) return { text: isZh ? '主工作区' : 'Main', tone: 'success' };
  return { text: isZh ? '并行分支' : 'Linked', tone: 'accent' };
}

export function onEvent(event, state, config, meta = {}) {
  const isZh = meta?.locale === 'zh-CN';
  const p = event && event.payload && typeof event.payload === 'object' ? event.payload : {};
  const repoPath = typeof config?.repoPath === 'string' && config.repoPath.trim() ? config.repoPath.trim() : '.';
  const maxRows =
    typeof config?.maxRows === 'number' && config.maxRows > 0 ? Math.min(20, Math.round(config.maxRows)) : 8;

  const overrides = {
    overrideBg: p.overrideBg ?? state?.overrideBg ?? config?.overrideBg ?? null,
    overrideAccent: p.overrideAccent ?? state?.overrideAccent ?? config?.overrideAccent ?? null,
    overrideBorder: p.overrideBorder ?? state?.overrideBorder ?? config?.overrideBorder ?? null,
    overrideText: p.overrideText ?? state?.overrideText ?? config?.overrideText ?? null,
  };

  let aiAdvice = typeof state?.aiAdvice === 'string' ? state.aiAdvice : '';
  if (event?.topic === 'dev.git.worktrees.ai') {
    if (typeof p.text === 'string' && p.text.trim()) aiAdvice = p.text;
    else if (typeof p.result === 'string' && p.result.trim()) aiAdvice = p.result;
  }

  let worktrees = Array.isArray(state?.worktrees) ? state.worktrees : [];
  let errorCode = typeof state?.errorCode === 'string' ? state.errorCode : '';
  let errorDetail = typeof state?.errorDetail === 'string' ? state.errorDetail : '';

  const isErrorPayload =
    p.status === 'error' || (typeof p.exitCode === 'number' && p.exitCode !== 0 && !p.stdout);

  if (isErrorPayload) {
    errorCode = p.errorKind === 'not_found' ? 'not_found' : 'no_repo';
    errorDetail = typeof p.error === 'string' ? p.error : '';
  } else if (typeof p.stdout === 'string') {
    worktrees = parsePorcelainWorktrees(p.stdout);
    errorCode = '';
    errorDetail = '';
  } else if (Array.isArray(p.worktrees)) {
    worktrees = p.worktrees.map((w, idx) => ({
      path: String(w.path || ''),
      shortPath: shortDirName(w.path || ''),
      head: String(w.head || '—').slice(0, 7),
      branch: String(w.branch || 'HEAD'),
      detached: Boolean(w.detached),
      bare: Boolean(w.bare),
      locked: Boolean(w.locked),
      prunable: Boolean(w.prunable),
      isPrimary: idx === 0,
    }));
    errorCode = '';
    errorDetail = '';
  }

  const prunableCount = worktrees.filter((w) => w.prunable || w.detached).length;
  const linkedCount = Math.max(0, worktrees.length - 1);
  const visible = worktrees.slice(0, maxRows);

  const blocks = [];
  if (errorCode) {
    const msg =
      errorCode === 'not_found'
        ? isZh
          ? '未检测到 `git` 命令，请安装 Git 后重试。'
          : '`git` CLI was not found on this system.'
        : isZh
          ? `目录 \`${repoPath}\` 不是有效的 Git 仓库，请在设置中调整本地仓库路径。`
          : `Path \`${repoPath}\` is not a Git repository. Update Repository Path in settings.`;
    blocks.push({
      type: 'markdown',
      id: 'wt-error',
      content: msg + (errorDetail ? `\n\n> ${errorDetail}` : ''),
    });
  } else {
    blocks.push({
      type: 'grid',
      id: 'wt-kpi-grid',
      columns: 3,
      gap: 'sm',
      children: [
        {
          type: 'kpi',
          id: 'wt-total',
          label: isZh ? '工作区总数' : 'WORKTREES',
          value: worktrees.length,
          tone: 'accent',
        },
        {
          type: 'kpi',
          id: 'wt-linked',
          label: isZh ? '并行分支' : 'LINKED',
          value: linkedCount,
          tone: linkedCount > 0 ? 'success' : 'muted',
        },
        {
          type: 'kpi',
          id: 'wt-cleanup',
          label: isZh ? '待关注' : 'CHECK',
          value: prunableCount,
          tone: prunableCount > 0 ? 'warning' : 'muted',
        },
      ],
    });

    blocks.push({
      type: 'table',
      id: 'wt-table',
      compact: true,
      columns: [
        { key: 'branch', label: isZh ? '分支' : 'Branch', align: 'left' },
        { key: 'dir', label: isZh ? '目录' : 'Path', align: 'left' },
        { key: 'state', label: isZh ? '状态' : 'State', align: 'right' },
      ],
      rows:
        visible.length > 0
          ? visible.map((wt) => {
              const st = statusMeta(wt, isZh);
              return {
                branch: wt.branch,
                dir: wt.shortPath,
                state: { text: st.text, tone: st.tone, badge: true },
              };
            })
          : [
              {
                branch: '—',
                dir: repoPath,
                state: { text: isZh ? '空' : 'Empty', tone: 'muted', badge: true },
              },
            ],
    });
  }

  if (aiAdvice.trim()) {
    blocks.push({
      type: 'markdown',
      id: 'wt-ai-advice',
      content: aiAdvice,
    });
  }

  return {
    title: isZh ? 'Worktree 总览' : 'Git Worktrees',
    subtitle: errorCode
      ? repoPath
      : isZh
        ? `${worktrees.length} 个工作区 · ${prunableCount} 个需检查`
        : `${worktrees.length} worktrees · ${prunableCount} to review`,
    badge: errorCode
      ? isZh ? '非仓库' : 'no-repo'
      : prunableCount > 0
        ? isZh ? `${prunableCount} 待清理` : `${prunableCount} review`
        : `${worktrees.length} active`,
    badgeTone: errorCode ? 'muted' : prunableCount > 0 ? 'warning' : 'success',
    worktrees,
    prunableCount,
    errorCode,
    errorDetail,
    blocks,
    footer: `Git Worktree (${repoPath}) · ${formatTime(event.ts)}`,
    ...(aiAdvice ? { aiAdvice } : {}),
    ...(state?.aiActionMeta ? { aiActionMeta: state.aiActionMeta } : {}),
    ...overrides,
  };
}

export function toContext(state = {}, config = {}) {
  return {
    repoPath: config?.repoPath || '.',
    totalWorktrees: Array.isArray(state?.worktrees) ? state.worktrees.length : 0,
    prunableCount: typeof state?.prunableCount === 'number' ? state.prunableCount : 0,
    worktrees: Array.isArray(state?.worktrees) ? state.worktrees.slice(0, 12) : [],
  };
}
