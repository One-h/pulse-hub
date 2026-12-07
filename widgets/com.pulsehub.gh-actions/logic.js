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

function formatDurationSec(createdAt, updatedAt, fallbackSec) {
  if (typeof fallbackSec === 'number' && Number.isFinite(fallbackSec) && fallbackSec >= 0) {
    const mins = Math.floor(fallbackSec / 60);
    const secs = Math.round(fallbackSec % 60);
    return mins > 0 ? `${mins}m ${secs}s` : `${secs}s`;
  }
  const start = Date.parse(String(createdAt || ''));
  const end = Date.parse(String(updatedAt || ''));
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return '—';
  const totalSec = Math.round((end - start) / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return mins > 0 ? `${mins}m ${secs}s` : `${secs}s`;
}

function normalizeRuns(raw) {
  let list = [];
  if (Array.isArray(raw)) {
    list = raw;
  } else if (raw && typeof raw === 'object') {
    if (Array.isArray(raw.runs)) list = raw.runs;
    else if (Array.isArray(raw.workflow_runs)) list = raw.workflow_runs;
    else if (typeof raw.stdout === 'string' && raw.stdout.trim().startsWith('[')) {
      try {
        const parsed = JSON.parse(raw.stdout);
        if (Array.isArray(parsed)) list = parsed;
      } catch {
        list = [];
      }
    }
  }
  return list
    .filter((item) => item && typeof item === 'object')
    .map((item) => ({
      id: Number(item.databaseId || item.id) || 0,
      workflow: String(item.workflowName || item.name || 'CI'),
      title: String(item.displayTitle || item.title || item.workflowName || 'Workflow Run'),
      branch: String(item.headBranch || item.head_branch || item.branch || 'main'),
      status: String(item.status || 'completed').toLowerCase(),
      conclusion: String(item.conclusion || '').toLowerCase(),
      duration: formatDurationSec(item.createdAt || item.created_at, item.updatedAt || item.updated_at, item.durationSec),
      event: String(item.event || 'push'),
    }));
}

function statusBadge(run, isZh) {
  if (run.status === 'in_progress' || run.status === 'queued' || run.status === 'pending') {
    return { text: isZh ? '运行中' : 'Running', tone: 'accent' };
  }
  if (run.conclusion === 'success') {
    return { text: isZh ? '通过' : 'Pass', tone: 'success' };
  }
  if (run.conclusion === 'failure' || run.conclusion === 'timed_out') {
    return { text: isZh ? '失败' : 'Fail', tone: 'danger' };
  }
  if (run.conclusion === 'cancelled' || run.conclusion === 'skipped') {
    return { text: isZh ? '已取消' : 'Cancel', tone: 'muted' };
  }
  return { text: isZh ? '完成' : 'Done', tone: 'warning' };
}

export function onEvent(event, state, config, meta = {}) {
  const isZh = meta?.locale === 'zh-CN';
  const rawPayload = event?.payload;
  const p = rawPayload && typeof rawPayload === 'object' && !Array.isArray(rawPayload) ? rawPayload : {};

  const repoSlug =
    typeof config?.repoSlug === 'string' && config.repoSlug.trim()
      ? config.repoSlug.trim()
      : 'One-h/pulse-hub';
  const branchFilter =
    typeof config?.branchFilter === 'string' ? config.branchFilter.trim().toLowerCase() : '';
  const limit =
    typeof config?.limit === 'number' && config.limit > 0 ? Math.min(15, Math.round(config.limit)) : 5;

  const overrides = {
    overrideBg: p.overrideBg ?? state?.overrideBg ?? config?.overrideBg ?? null,
    overrideAccent: p.overrideAccent ?? state?.overrideAccent ?? config?.overrideAccent ?? null,
    overrideBorder: p.overrideBorder ?? state?.overrideBorder ?? config?.overrideBorder ?? null,
    overrideText: p.overrideText ?? state?.overrideText ?? config?.overrideText ?? null,
  };

  let aiAnalysis = typeof state?.aiAnalysis === 'string' ? state.aiAnalysis : '';
  if (event?.topic === 'dev.gh.actions.ai') {
    if (typeof p.text === 'string' && p.text.trim()) aiAnalysis = p.text;
    else if (typeof p.result === 'string' && p.result.trim()) aiAnalysis = p.result;
  }

  let runs = Array.isArray(state?.runs) ? state.runs : [];
  let errorCode = typeof state?.errorCode === 'string' ? state.errorCode : '';
  let errorDetail = typeof state?.errorDetail === 'string' ? state.errorDetail : '';

  const isErrorPayload =
    !Array.isArray(rawPayload) &&
    (p.status === 'error' || (typeof p.exitCode === 'number' && p.exitCode !== 0 && !p.stdout));

  if (isErrorPayload) {
    errorCode =
      p.errorKind === 'not_found'
        ? 'not_found'
        : p.timedOut || p.errorKind === 'timeout'
          ? 'timeout'
          : 'command_error';
    errorDetail = typeof p.error === 'string' ? p.error : '';
  } else if (
    event?.topic === 'dev.gh.actions' &&
    (Array.isArray(rawPayload) || Array.isArray(p.runs) || Array.isArray(p.workflow_runs) || typeof p.stdout === 'string')
  ) {
    runs = normalizeRuns(rawPayload);
    errorCode = '';
    errorDetail = '';
  }

  const filteredRuns = (branchFilter
    ? runs.filter((r) => r.branch.toLowerCase().includes(branchFilter))
    : runs
  ).slice(0, limit);

  const failedCount = filteredRuns.filter((r) => r.conclusion === 'failure' || r.conclusion === 'timed_out').length;
  const runningCount = filteredRuns.filter((r) => r.status === 'in_progress' || r.status === 'queued').length;
  const passedCount = filteredRuns.filter((r) => r.conclusion === 'success').length;

  const blocks = [];
  if (errorCode) {
    const msg =
      errorCode === 'not_found'
        ? isZh
          ? '未检测到 `gh` CLI。请安装 GitHub CLI 并运行 `gh auth login` 后自动恢复追踪。'
          : '`gh` CLI was not found. Install GitHub CLI and run `gh auth login` to resume tracking.'
        : errorCode === 'timeout'
          ? isZh
            ? '查询 GitHub Actions 超时，将在下个周期自动重试。'
            : 'GitHub Actions query timed out; retrying on next poll.'
          : isZh
            ? '获取构建列表失败，请检查 `gh auth status` 与仓库名称是否正确。'
            : 'Failed to load workflow runs. Check `gh auth status` and repository name.';
    blocks.push({
      type: 'markdown',
      id: 'gh-actions-error',
      content: msg + (errorDetail ? `\n\n> ${errorDetail}` : ''),
    });
  } else {
    blocks.push({
      type: 'grid',
      id: 'gh-actions-kpis',
      columns: 3,
      gap: 'sm',
      children: [
        {
          type: 'kpi',
          id: 'gh-actions-pass',
          label: isZh ? '通过' : 'PASSED',
          value: passedCount,
          tone: 'success',
        },
        {
          type: 'kpi',
          id: 'gh-actions-fail',
          label: isZh ? '失败' : 'FAILED',
          value: failedCount,
          tone: failedCount > 0 ? 'danger' : 'muted',
        },
        {
          type: 'kpi',
          id: 'gh-actions-running',
          label: isZh ? '运行中' : 'ACTIVE',
          value: runningCount,
          tone: runningCount > 0 ? 'accent' : 'muted',
        },
      ],
    });

    blocks.push({
      type: 'table',
      id: 'gh-actions-table',
      compact: true,
      columns: [
        { key: 'workflow', label: isZh ? '工作流' : 'Workflow', align: 'left' },
        { key: 'branch', label: isZh ? '分支' : 'Branch', align: 'left' },
        { key: 'duration', label: isZh ? '耗时' : 'Dur', align: 'right' },
        { key: 'status', label: isZh ? '状态' : 'Status', align: 'right' },
      ],
      rows:
        filteredRuns.length > 0
          ? filteredRuns.map((r) => {
              const b = statusBadge(r, isZh);
              return {
                workflow: r.workflow,
                branch: r.branch,
                duration: r.duration,
                status: { text: b.text, tone: b.tone, badge: true },
              };
            })
          : [
              {
                workflow: isZh ? '暂无构建记录' : 'No recent runs',
                branch: branchFilter || '—',
                duration: '—',
                status: { text: isZh ? '空闲' : 'Idle', tone: 'muted', badge: true },
              },
            ],
    });
  }

  if (aiAnalysis.trim()) {
    blocks.push({
      type: 'markdown',
      id: 'gh-actions-ai',
      content: aiAnalysis,
    });
  }

  return {
    title: isZh ? 'Actions 构建' : 'GitHub Actions',
    subtitle: repoSlug + (branchFilter ? ' · ' + branchFilter : ''),
    badge: errorCode
      ? isZh ? '未就绪' : 'unavailable'
      : failedCount > 0
        ? isZh ? `${failedCount} 失败` : `${failedCount} failed`
        : runningCount > 0
          ? isZh ? `${runningCount} 运行中` : `${runningCount} running`
          : isZh ? '全部通过' : 'all green',
    badgeTone: errorCode ? 'warning' : failedCount > 0 ? 'danger' : runningCount > 0 ? 'accent' : 'success',
    runs,
    filteredRuns,
    failedCount,
    runningCount,
    errorCode,
    errorDetail,
    blocks,
    footer: `Actions · ${repoSlug} · ${formatTime(event.ts)}`,
    ...(aiAnalysis ? { aiAnalysis } : {}),
    ...(state?.aiActionMeta ? { aiActionMeta: state.aiActionMeta } : {}),
    ...overrides,
  };
}

export function toContext(state = {}, config = {}) {
  const runs = Array.isArray(state?.filteredRuns) ? state.filteredRuns : Array.isArray(state?.runs) ? state.runs : [];
  return {
    repoSlug: config?.repoSlug || 'One-h/pulse-hub',
    branchFilter: config?.branchFilter || '',
    failedCount: typeof state?.failedCount === 'number' ? state.failedCount : 0,
    runningCount: typeof state?.runningCount === 'number' ? state.runningCount : 0,
    runs: runs.slice(0, 8),
  };
}
