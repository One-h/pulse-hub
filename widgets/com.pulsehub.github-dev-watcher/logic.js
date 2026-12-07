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

function readChecklistCheckedMap(prevState) {
  const map = {};
  if (!prevState || !Array.isArray(prevState.blocks)) return map;
  const tabs = prevState.blocks.find((b) => b && b.type === 'tabs');
  if (!tabs || !Array.isArray(tabs.tabs)) return map;
  const checkTab = tabs.tabs.find((t) => t && t.id === 'checklist');
  if (!checkTab || !Array.isArray(checkTab.blocks)) return map;
  const checklist = checkTab.blocks.find((b) => b && b.type === 'checklist');
  if (!checklist || !Array.isArray(checklist.items)) return map;
  for (const item of checklist.items) {
    if (item && typeof item.id === 'string') {
      map[item.id] = Boolean(item.checked);
    }
  }
  return map;
}

function normalizePrList(rawList) {
  if (!Array.isArray(rawList)) return [];
  return rawList
    .filter((item) => item && typeof item === 'object')
    .slice(0, 8)
    .map((pr) => ({
      number: Number(pr.number) || 0,
      title: String(pr.title || 'Untitled PR'),
      author: String(pr.user?.login || pr.author || 'dev'),
      branch: String(pr.head?.ref || pr.branch || 'feat'),
      draft: Boolean(pr.draft),
      hasConflict:
        Boolean(pr.hasConflict) ||
        pr.mergeable === false ||
        pr.mergeable_state === 'dirty',
      ciStatus: String(pr.ciStatus || (pr.draft ? 'pending' : 'passing')).toLowerCase(),
    }));
}

const MANUAL_BLOCKED_LABELS = new Set(['blocked', 'on-hold']);
const DEPENDENCY_LINE_RE =
  /^\s*(?:>\s*)*(?:[-*+]\s+)?(?:\*\*|__)?(?:depends[\s-]+on|blocked[\s-]+by|前置依赖|依赖)(?:\*\*|__)?\s*[:：]\s*(?:\*\*|__)?(.*)$/i;

function parseIssueDependsOn(body, selfNumber) {
  if (typeof body !== 'string' || !body.trim()) return [];
  const deps = new Set();
  const lines = body.split(/\r?\n/);
  let inCodeFence = false;
  for (const line of lines) {
    if (/^\s*(?:`{3,}|~{3,})/.test(line)) {
      inCodeFence = !inCodeFence;
      continue;
    }
    if (inCodeFence) continue;
    const match = DEPENDENCY_LINE_RE.exec(line);
    if (!match) continue;
    const rest = match[1] || '';
    const refRe = /#(\d+)\b/g;
    let ref;
    while ((ref = refRe.exec(rest)) !== null) {
      const num = Number(ref[1]);
      if (Number.isInteger(num) && num > 0 && num !== selfNumber) {
        deps.add(num);
      }
    }
  }
  return Array.from(deps).sort((a, b) => a - b);
}

function hydrateIssue(iss) {
  const number = Number(iss?.number) || 0;
  const labels = Array.isArray(iss?.labels)
    ? iss.labels
        .map((l) => (typeof l === 'string' ? l : String(l?.name || '')))
        .map((s) => s.trim())
        .filter(Boolean)
        .slice(0, 6)
    : [];
  const dependsOn = Array.isArray(iss?.dependsOn)
    ? Array.from(
        new Set(
          iss.dependsOn
            .map((n) => Number(n))
            .filter((n) => Number.isInteger(n) && n > 0 && n !== number),
        ),
      ).sort((a, b) => a - b)
    : [];
  const blockedBy = Array.isArray(iss?.blockedBy)
    ? Array.from(
        new Set(
          iss.blockedBy
            .map((n) => Number(n))
            .filter((n) => Number.isInteger(n) && n > 0 && n !== number),
        ),
      ).sort((a, b) => a - b)
    : [];
  const manualBlocked =
    Boolean(iss?.manualBlocked) ||
    labels.some((l) => MANUAL_BLOCKED_LABELS.has(l.toLowerCase()));
  const isBlocked =
    typeof iss?.isBlocked === 'boolean'
      ? iss.isBlocked || blockedBy.length > 0 || manualBlocked
      : blockedBy.length > 0 || manualBlocked;
  return {
    number,
    title: String(iss?.title || 'Untitled Issue'),
    author: String(iss?.author || iss?.user?.login || 'user'),
    labels,
    comments: Number(iss?.comments) || 0,
    dependsOn,
    blockedBy,
    manualBlocked,
    isBlocked,
  };
}

function normalizeIssueList(rawList) {
  if (!Array.isArray(rawList)) return [];
  const rawIssues = rawList
    .filter(
      (item) =>
        item &&
        typeof item === 'object' &&
        !item.pull_request &&
        String(item.state || 'open').toLowerCase() !== 'closed',
    )
    .slice(0, 50);

  const openIssueNumbers = new Set();
  for (const iss of rawIssues) {
    const num = Number(iss.number) || 0;
    if (num > 0) openIssueNumbers.add(num);
  }

  const normalized = rawIssues.map((iss) => {
    const number = Number(iss.number) || 0;
    const rawLabels = Array.isArray(iss.labels)
      ? iss.labels
          .map((l) => (typeof l === 'string' ? l : String(l?.name || '')))
          .map((s) => s.trim())
          .filter(Boolean)
      : [];
    const depSet = new Set(parseIssueDependsOn(iss.body, number));
    if (Array.isArray(iss.dependsOn)) {
      for (const dep of iss.dependsOn) {
        const n = Number(dep);
        if (Number.isInteger(n) && n > 0 && n !== number) {
          depSet.add(n);
        }
      }
    }
    const dependsOn = Array.from(depSet).sort((a, b) => a - b);
    const blockedBy = dependsOn.filter((dep) => openIssueNumbers.has(dep));
    const manualBlocked =
      Boolean(iss.manualBlocked) ||
      rawLabels.some((l) => MANUAL_BLOCKED_LABELS.has(l.toLowerCase()));
    const isBlocked = blockedBy.length > 0 || manualBlocked;
    return {
      number,
      title: String(iss.title || 'Untitled Issue'),
      author: String(iss.user?.login || iss.author || 'user'),
      labels: rawLabels.slice(0, 6),
      comments: Number(iss.comments) || 0,
      dependsOn,
      blockedBy,
      manualBlocked,
      isBlocked,
    };
  });

  normalized.sort((a, b) => Number(a.isBlocked) - Number(b.isBlocked));
  return normalized;
}

function issueStatusMeta(iss, isZh) {
  if (Array.isArray(iss.blockedBy) && iss.blockedBy.length > 0) {
    const shown = iss.blockedBy
      .slice(0, 2)
      .map((n) => '#' + n)
      .join(', ');
    const suffix = iss.blockedBy.length > 2 ? '…' : '';
    return {
      text: isZh ? `等 ${shown}${suffix}` : `Waits ${shown}${suffix}`,
      tone: 'warning',
    };
  }
  if (iss.manualBlocked) {
    return {
      text: isZh ? '已阻塞' : 'Blocked',
      tone: 'warning',
    };
  }
  if (Array.isArray(iss.dependsOn) && iss.dependsOn.length > 0) {
    return {
      text: isZh ? '已解锁' : 'Unblocked',
      tone: 'success',
    };
  }
  const primaryLabel = Array.isArray(iss.labels)
    ? iss.labels.find((l) => !MANUAL_BLOCKED_LABELS.has(String(l).toLowerCase())) || iss.labels[0]
    : '';
  const isBug =
    Array.isArray(iss.labels) && iss.labels.some((l) => String(l).toLowerCase() === 'bug');
  return {
    text: primaryLabel || (isZh ? '可派发' : 'Ready'),
    tone: isBug ? 'danger' : 'accent',
  };
}

function normalizeRunList(raw) {
  const arr = Array.isArray(raw) ? raw : Array.isArray(raw?.workflow_runs) ? raw.workflow_runs : [];
  return arr
    .filter((r) => r && typeof r === 'object')
    .slice(0, 6)
    .map((r) => ({
      id: Number(r.id || r.databaseId) || 0,
      name: String(r.name || r.workflowName || 'CI'),
      branch: String(r.head_branch || r.headBranch || 'main'),
      status: String(r.status || 'completed').toLowerCase(),
      conclusion: String(r.conclusion || '').toLowerCase(),
    }));
}

function prStatusMeta(pr, isZh) {
  if (pr.hasConflict) {
    return { text: isZh ? '存在冲突' : 'Conflict', tone: 'danger' };
  }
  if (pr.ciStatus === 'failure' || pr.ciStatus === 'failed') {
    return { text: isZh ? 'CI 失败' : 'CI Failed', tone: 'danger' };
  }
  if (pr.draft) {
    return { text: isZh ? '草稿' : 'Draft', tone: 'muted' };
  }
  if (pr.ciStatus === 'pending' || pr.ciStatus === 'running') {
    return { text: isZh ? '检查中' : 'Running', tone: 'warning' };
  }
  return { text: isZh ? '可合并' : 'Ready', tone: 'success' };
}

export function onEvent(event, state, config, meta = {}) {
  const isZh = meta?.locale === 'zh-CN';
  const rawPayload = event?.payload;
  const p = rawPayload && typeof rawPayload === 'object' && !Array.isArray(rawPayload) ? rawPayload : {};

  const repoSlug =
    typeof config?.repoSlug === 'string' && config.repoSlug.trim()
      ? config.repoSlug.trim()
      : typeof state?.repoSlug === 'string' && state.repoSlug
        ? state.repoSlug
        : 'One-h/pulse-hub';
  const defaultTab =
    config?.defaultTab === 'issues' || config?.defaultTab === 'checklist' ? config.defaultTab : 'prs';

  const overrides = {
    overrideBg: p.overrideBg ?? state?.overrideBg ?? config?.overrideBg ?? null,
    overrideAccent: p.overrideAccent ?? state?.overrideAccent ?? config?.overrideAccent ?? null,
    overrideBorder: p.overrideBorder ?? state?.overrideBorder ?? config?.overrideBorder ?? null,
    overrideText: p.overrideText ?? state?.overrideText ?? config?.overrideText ?? null,
  };

  let stars = typeof state?.stars === 'number' ? state.stars : 0;
  let forks = typeof state?.forks === 'number' ? state.forks : 0;
  let defaultBranch = typeof state?.defaultBranch === 'string' ? state.defaultBranch : 'main';
  let prs = Array.isArray(state?.prs) ? state.prs : [];
  let issues = Array.isArray(state?.issues) ? state.issues.map(hydrateIssue) : [];
  let runs = Array.isArray(state?.runs) ? state.runs : [];
  let activityLog = Array.isArray(state?.activityLog) ? state.activityLog.slice(0, 6) : [];
  let aiReview = typeof state?.aiReview === 'string' ? state.aiReview : '';
  let hasNewAiReview = false;

  const topic = event?.topic || '';
  if (topic === 'dev.github.repo') {
    if (typeof p.stargazers_count === 'number') stars = p.stargazers_count;
    if (typeof p.forks_count === 'number') forks = p.forks_count;
    if (typeof p.default_branch === 'string') defaultBranch = p.default_branch;
  } else if (topic === 'dev.github.prs') {
    prs = normalizePrList(Array.isArray(rawPayload) ? rawPayload : p.prs);
  } else if (topic === 'dev.github.issues') {
    issues = normalizeIssueList(Array.isArray(rawPayload) ? rawPayload : p.issues);
  } else if (topic === 'dev.github.runs') {
    runs = normalizeRunList(rawPayload);
  } else if (topic === 'dev.github.watcher') {
    if (typeof p.stars === 'number') stars = p.stars;
    if (typeof p.forks === 'number') forks = p.forks;
    if (typeof p.defaultBranch === 'string') defaultBranch = p.defaultBranch;
    if (Array.isArray(p.prs)) prs = normalizePrList(p.prs);
    if (Array.isArray(p.issues)) issues = normalizeIssueList(p.issues);
    if (Array.isArray(p.runs)) runs = normalizeRunList(p.runs);
    if (Array.isArray(p.activity)) activityLog = p.activity.slice(0, 6);
  } else if (topic === 'dev.github.ai') {
    if (typeof p.text === 'string' && p.text.trim()) {
      aiReview = p.text;
      hasNewAiReview = true;
    } else if (typeof p.result === 'string' && p.result.trim()) {
      aiReview = p.result;
      hasNewAiReview = true;
    }
  }

  // Correlate branch CI failures from workflow runs onto PRs when matching
  const failedBranches = new Set(
    runs.filter((r) => r.conclusion === 'failure').map((r) => r.branch),
  );
  const enrichedPrs = prs.map((pr) =>
    failedBranches.has(pr.branch) && pr.ciStatus !== 'failure'
      ? { ...pr, ciStatus: 'failure' }
      : pr,
  );

  const conflictCount = enrichedPrs.filter((pr) => pr.hasConflict).length;
  const ciFailedCount = runs.filter((r) => r.conclusion === 'failure').length;
  const prRiskCount = enrichedPrs.filter((pr) => pr.hasConflict || pr.ciStatus === 'failure').length;
  const passingRuns = runs.filter((r) => r.conclusion === 'success').length;
  const ciPassRate = runs.length > 0 ? Math.round((passingRuns / runs.length) * 100) : 100;
  const readyIssueCount = issues.filter((iss) => !iss.isBlocked).length;
  const blockedIssueCount = issues.filter((iss) => iss.isBlocked).length;

  if (activityLog.length === 0) {
    activityLog = runs.slice(0, 4).map((r) => ({
      time: formatTime(event.ts),
      level: r.conclusion === 'failure' ? 'danger' : r.conclusion === 'success' ? 'success' : 'accent',
      kind: 'run',
      name: r.name,
      branch: r.branch,
      conclusion: r.conclusion || r.status,
    }));
  }

  const checkedMap = readChecklistCheckedMap(state);
  const checklistItems = [
    {
      id: 'chk-conflict',
      label: isZh ? '优先处理冲突或失败 CI 的 PR' : 'Resolve conflicting or failing PRs first',
      checked: checkedMap['chk-conflict'] ?? prRiskCount === 0,
      meta: prRiskCount > 0 ? `${prRiskCount}` : 'OK',
      tone: prRiskCount > 0 ? 'danger' : 'success',
    },
    {
      id: 'chk-triage',
      label:
        blockedIssueCount > 0
          ? isZh
            ? '优先派发就绪 Issue 并跟进阻塞依赖'
            : 'Dispatch ready issues and track blocked dependencies'
          : isZh
            ? '分拣最新 Open Issue 并补充标签'
            : 'Triage new open issues and add labels',
      checked: checkedMap['chk-triage'] ?? false,
      meta:
        issues.length > 0
          ? isZh
            ? `${readyIssueCount}/${issues.length} 可派发`
            : `${readyIssueCount}/${issues.length} ready`
          : '0',
      tone: blockedIssueCount > 0 && readyIssueCount === 0 ? 'warning' : 'accent',
    },
    {
      id: 'chk-release',
      label: isZh ? '确认主分支 CI 绿灯可随时发版' : 'Verify default branch CI green for release',
      checked: checkedMap['chk-release'] ?? ciFailedCount === 0,
      meta: defaultBranch,
      tone: ciFailedCount === 0 ? 'success' : 'warning',
    },
  ];

  const logEntries = activityLog.map((entry) => {
    if (typeof entry === 'string') return { time: formatTime(event.ts), level: 'info', message: entry };
    if (entry.kind === 'run') {
      const outcome =
        entry.conclusion === 'failure'
          ? isZh ? '执行失败' : 'failed'
          : entry.conclusion === 'success'
            ? isZh ? '运行通过' : 'passed'
            : isZh ? '运行中' : 'running';
      return {
        time: entry.time || formatTime(event.ts),
        level: entry.level || 'info',
        message: `${entry.name} (${entry.branch}) · ${outcome}`,
      };
    }
    return {
      time: entry.time || formatTime(event.ts),
      level: entry.level || 'info',
      message: isZh ? entry.messageZh || entry.message || '' : entry.messageEn || entry.message || '',
    };
  });

  const tabs = [
    {
      id: 'prs',
      label: isZh ? 'Open PR' : 'Open PRs',
      badge: String(enrichedPrs.length),
      blocks: [
        {
          type: 'table',
          id: 'gh-prs-table',
          compact: true,
          columns: [
            { key: 'num', label: '#', align: 'left' },
            { key: 'title', label: isZh ? '标题' : 'Title', align: 'left' },
            { key: 'status', label: isZh ? '状态' : 'Status', align: 'right' },
          ],
          rows:
            enrichedPrs.length > 0
              ? enrichedPrs.slice(0, 5).map((pr) => {
                  const st = prStatusMeta(pr, isZh);
                  return {
                    num: '#' + pr.number,
                    title: pr.title,
                    status: { text: st.text, tone: st.tone, badge: true },
                  };
                })
              : [
                  {
                    num: '—',
                    title: isZh ? '暂无待合并 PR' : 'No open pull requests',
                    status: { text: isZh ? '干净' : 'Clean', tone: 'success', badge: true },
                  },
                ],
        },
        {
          type: 'status_grid',
          id: 'gh-ci-status-grid',
          columns: 2,
          items: [
            {
              label: isZh ? '分支冲突' : 'Conflicts',
              status: conflictCount > 0 ? 'danger' : 'ok',
              detail: conflictCount > 0 ? `${conflictCount}` : isZh ? '无冲突' : 'None',
            },
            {
              label: isZh ? 'CI 健康度' : 'CI Health',
              status: ciFailedCount > 0 ? 'warning' : 'ok',
              detail: `${ciPassRate}% (${passingRuns}/${Math.max(1, runs.length)})`,
            },
          ],
        },
      ],
    },
    {
      id: 'issues',
      label: isZh ? 'Issues 与动态' : 'Issues & Feed',
      badge: String(issues.length),
      blocks: [
        {
          type: 'table',
          id: 'gh-issues-table',
          compact: true,
          columns: [
            { key: 'num', label: '#', align: 'left', width: '54px' },
            { key: 'title', label: isZh ? '问题标题' : 'Issue', align: 'left' },
            { key: 'tag', label: isZh ? '状态' : 'Status', align: 'right', width: '116px' },
          ],
          rows:
            issues.length > 0
              ? issues.slice(0, 5).map((iss) => {
                  const st = issueStatusMeta(iss, isZh);
                  return {
                    num: '#' + iss.number,
                    title: iss.title,
                    tag: {
                      text: st.text,
                      tone: st.tone,
                      badge: true,
                    },
                  };
                })
              : [
                  {
                    num: '—',
                    title: isZh ? '暂无未关闭 Issue' : 'No open issues',
                    tag: { text: '0', tone: 'muted', badge: true },
                  },
                ],
        },
        {
          type: 'log',
          id: 'gh-activity-log',
          label: isZh ? '最近动态' : 'Recent Activity',
          maxHeight: 92,
          entries: logEntries,
        },
      ],
    },
    {
      id: 'checklist',
      label: isZh ? '巡检清单' : 'Checklist',
      blocks: [
        {
          type: 'checklist',
          id: 'gh-triage-checklist',
          label: isZh ? '每日研发巡检项' : 'Daily Repo Triage',
          items: checklistItems,
        },
      ],
    },
  ];

  if (aiReview.trim()) {
    tabs.push({
      id: 'ai',
      label: isZh ? 'AI 巡检' : 'AI Review',
      badge: 'AI',
      blocks: [
        {
          type: 'markdown',
          id: 'gh-ai-review-md',
          content: aiReview,
        },
      ],
    });
  }

  const prevTabsBlock = Array.isArray(state?.blocks)
    ? state.blocks.find((b) => b && b.type === 'tabs')
    : null;
  const activeTab = hasNewAiReview
    ? 'ai'
    : prevTabsBlock?.activeTab && tabs.some((t) => t.id === prevTabsBlock.activeTab)
      ? prevTabsBlock.activeTab
      : defaultTab;

  const blocks = [
    {
      type: 'row',
      id: 'gh-hero-row',
      gap: 'sm',
      children: [
        {
          type: 'kpi',
          id: 'gh-kpi-prs',
          label: isZh ? '待合 PR' : 'OPEN PRS',
          value: enrichedPrs.length,
          tone: prRiskCount > 0 ? 'warning' : 'accent',
          hint: prRiskCount > 0
            ? isZh ? `${prRiskCount} 项需关注` : `${prRiskCount} need attention`
            : isZh ? '状态健康' : 'All healthy',
        },
        {
          type: 'kpi',
          id: 'gh-kpi-issues',
          label: isZh ? '未闭 Issue' : 'OPEN ISSUES',
          value: issues.length,
          tone: blockedIssueCount > 0 ? 'warning' : issues.length > 0 ? 'accent' : 'success',
          hint:
            blockedIssueCount > 0
              ? isZh
                ? `${readyIssueCount} 可派发 · ${blockedIssueCount} 等依赖`
                : `${readyIssueCount} ready · ${blockedIssueCount} blocked`
              : `★ ${stars}`,
        },
        {
          type: 'kpi',
          id: 'gh-kpi-ci',
          label: isZh ? 'CI 通过率' : 'CI PASS RATE',
          value: ciPassRate,
          unit: '%',
          tone: ciFailedCount > 0 ? 'danger' : 'success',
          hint: ciFailedCount > 0
            ? isZh ? `${ciFailedCount} 次失败` : `${ciFailedCount} failed`
            : isZh ? '全部绿灯' : 'All green',
        },
      ],
    },
    {
      type: 'progress',
      id: 'gh-ci-progress',
      label: isZh ? `主分支 ${defaultBranch} 构建健康` : `${defaultBranch} CI Health`,
      value: ciPassRate,
      max: 100,
      tone: ciFailedCount > 0 ? 'danger' : 'success',
      detail: `${passingRuns}/${Math.max(1, runs.length)}`,
    },
    {
      type: 'tabs',
      id: 'gh-watcher-tabs',
      defaultTab,
      activeTab,
      tabs,
    },
  ];

  return {
    title: repoSlug,
    subtitle: isZh
      ? `默认分支 ${defaultBranch} · ★ ${stars} · Fork ${forks}`
      : `Branch ${defaultBranch} · ★ ${stars} · Forks ${forks}`,
    badge:
      ciFailedCount > 0
        ? isZh ? `${ciFailedCount} 失败` : `${ciFailedCount} failed`
        : conflictCount > 0
          ? isZh ? `${conflictCount} 冲突` : `${conflictCount} conflict`
          : isZh ? '正常' : 'healthy',
    badgeTone: ciFailedCount > 0 || conflictCount > 0 ? 'danger' : 'success',
    repoSlug,
    stars,
    forks,
    defaultBranch,
    prs: enrichedPrs,
    issues,
    readyIssueCount,
    blockedIssueCount,
    runs,
    ciFailedCount,
    conflictCount,
    activityLog,
    blocks,
    footer: `GitHub · ${repoSlug} · ${formatTime(event.ts)}`,
    ...(aiReview ? { aiReview } : {}),
    ...(state?.aiActionMeta ? { aiActionMeta: state.aiActionMeta } : {}),
    ...overrides,
  };
}

export function toContext(state = {}, config = {}) {
  const rawIssues = Array.isArray(state?.issues) ? state.issues.map(hydrateIssue) : [];
  const readyList = rawIssues.filter((iss) => !iss.isBlocked);
  const blockedList = rawIssues.filter((iss) => iss.isBlocked);
  const readyIssueCount =
    rawIssues.length === 0 && typeof state?.readyIssueCount === 'number'
      ? state.readyIssueCount
      : readyList.length;
  const blockedIssueCount =
    rawIssues.length === 0 && typeof state?.blockedIssueCount === 'number'
      ? state.blockedIssueCount
      : blockedList.length;

  return {
    repoSlug: config?.repoSlug || state?.repoSlug || 'One-h/pulse-hub',
    defaultBranch: state?.defaultBranch || 'main',
    stars: typeof state?.stars === 'number' ? state.stars : 0,
    openPrs: Array.isArray(state?.prs) ? state.prs.slice(0, 6) : [],
    openIssues: rawIssues.slice(0, 12),
    readyIssueCount,
    blockedIssueCount,
    readyIssues: readyList.slice(0, 20).map((iss) => ({
      number: iss.number,
      title: iss.title,
      dependsOn: iss.dependsOn,
      labels: iss.labels,
    })),
    blockedIssues: blockedList.slice(0, 20).map((iss) => ({
      number: iss.number,
      title: iss.title,
      dependsOn: iss.dependsOn,
      blockedBy: iss.blockedBy,
      manualBlocked: iss.manualBlocked,
      labels: iss.labels,
    })),
    recentRuns: Array.isArray(state?.runs) ? state.runs.slice(0, 5) : [],
    ciFailedCount: typeof state?.ciFailedCount === 'number' ? state.ciFailedCount : 0,
    conflictCount: typeof state?.conflictCount === 'number' ? state.conflictCount : 0,
  };
}
