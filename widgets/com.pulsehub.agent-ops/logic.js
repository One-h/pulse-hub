const ENGINE_LABELS = {
  claude: 'Claude Code',
  codex: 'Codex',
  agy: 'AGY',
  opencode: 'OpenCode',
  dsh: 'DSH',
};

const SAMPLE_RULE_LABEL_MAP = {
  'ci 失败分诊': ['CI 失败分诊', 'CI Failure Triage'],
  'ci failure triage': ['CI 失败分诊', 'CI Failure Triage'],
  'pr 自动巡检': ['PR 自动巡检', 'PR Auto Review'],
  'pr auto review': ['PR 自动巡检', 'PR Auto Review'],
  '阻塞依赖提醒': ['阻塞依赖提醒', 'Blocked Dependency Watch'],
  'blocked dependency watch': ['阻塞依赖提醒', 'Blocked Dependency Watch'],
  '发版简报推送': ['发版简报推送', 'Release Brief Dispatch'],
  'release brief dispatch': ['发版简报推送', 'Release Brief Dispatch'],
};

function localizeRuleName(raw, isZh) {
  if (typeof raw !== 'string') return isZh ? '未命名规则' : 'Unnamed rule';
  const trimmed = raw.trim();
  if (!trimmed) return isZh ? '未命名规则' : 'Unnamed rule';
  const alias = SAMPLE_RULE_LABEL_MAP[trimmed.toLowerCase()];
  if (alias) return isZh ? alias[0] : alias[1];
  return trimmed;
}

function safeNum(val, fallback = 0) {
  return typeof val === 'number' && Number.isFinite(val) ? val : fallback;
}

function clampPct(val) {
  const n = safeNum(val, 0);
  return Math.max(0, Math.min(100, Math.round(n * 10) / 10));
}

function engineDisplayName(raw) {
  const key = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  return ENGINE_LABELS[key] || (key ? key.toUpperCase() : 'Other');
}

function formatClock(ts) {
  if (typeof ts !== 'number' || !Number.isFinite(ts) || ts <= 0) return '—';
  const d = new Date(ts);
  return (
    String(d.getHours()).padStart(2, '0') +
    ':' +
    String(d.getMinutes()).padStart(2, '0') +
    ':' +
    String(d.getSeconds()).padStart(2, '0')
  );
}

function formatWaitDuration(ms, isZh) {
  const cleanMs = Math.max(0, Math.round(safeNum(ms, 0)));
  if (cleanMs <= 0) return isZh ? '暂无' : 'N/A';
  const sec = Math.round(cleanMs / 1000);
  if (sec < 60) return isZh ? sec + ' 秒' : sec + 's';
  const min = Math.floor(sec / 60);
  const remSec = sec % 60;
  if (min < 60) {
    return isZh ? min + ' 分 ' + remSec + ' 秒' : min + 'm ' + remSec + 's';
  }
  const hrs = Math.floor(min / 60);
  const remMin = min % 60;
  return isZh ? hrs + ' 小时 ' + remMin + ' 分' : hrs + 'h ' + remMin + 'm';
}

function formatWindowLabel(preset, windowHours, isZh) {
  const p = typeof preset === 'string' ? preset.trim().toLowerCase() : '';
  if (p === '24h' || windowHours === 24) return isZh ? '近 24 小时' : 'Last 24 hours';
  if (p === '7d' || windowHours === 168) return isZh ? '近 7 天' : 'Last 7 days';
  if (p === '30d' || windowHours === 720) return isZh ? '近 30 天' : 'Last 30 days';
  if (windowHours >= 48 && windowHours % 24 === 0) {
    const days = windowHours / 24;
    return isZh ? '近 ' + days + ' 天' : 'Last ' + days + ' days';
  }
  const hrs = Math.max(1, Math.round(safeNum(windowHours, 168)));
  return isZh ? '近 ' + hrs + ' 小时' : 'Last ' + hrs + ' hours';
}

function formatRouteStatus(status, isZh) {
  const s = typeof status === 'string' ? status.trim().toLowerCase() : '';
  if (s === 'delivered') return { text: isZh ? '已送达' : 'Delivered', tone: 'success' };
  if (s === 'dedup_skipped') return { text: isZh ? '已去重' : 'Deduped', tone: 'muted' };
  if (s === 'pending') return { text: isZh ? '排队中' : 'Pending', tone: 'accent' };
  return { text: isZh ? '失败' : 'Failed', tone: 'danger' };
}

function normalizeSummary(raw, isZh) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const ov = src.overview && typeof src.overview === 'object' ? src.overview : {};
  const kinds =
    ov.artifactsByKind && typeof ov.artifactsByKind === 'object' ? ov.artifactsByKind : {};
  const win = src.window && typeof src.window === 'object' ? src.window : {};

  const overview = {
    activeSessions: Math.max(0, Math.round(safeNum(ov.activeSessions, 0))),
    errorSessions: Math.max(0, Math.round(safeNum(ov.errorSessions, 0))),
    totalTurns: Math.max(0, Math.round(safeNum(ov.totalTurns, 0))),
    userTurns: Math.max(0, Math.round(safeNum(ov.userTurns, 0))),
    assistantTurns: Math.max(0, Math.round(safeNum(ov.assistantTurns, 0))),
    toolCalls: Math.max(0, Math.round(safeNum(ov.toolCalls, 0))),
    toolFailures: Math.max(0, Math.round(safeNum(ov.toolFailures, 0))),
    toolErrorRate: clampPct(ov.toolErrorRate),
    artifactsTotal: Math.max(0, Math.round(safeNum(ov.artifactsTotal, 0))),
    artifactsByKind: {
      rich: Math.max(0, Math.round(safeNum(kinds.rich, 0))),
      graph: Math.max(0, Math.round(safeNum(kinds.graph, 0))),
      pr: Math.max(0, Math.round(safeNum(kinds.pr, 0))),
      markdown: Math.max(0, Math.round(safeNum(kinds.markdown, 0))),
      html: Math.max(0, Math.round(safeNum(kinds.html, 0))),
    },
    routesTotal: Math.max(0, Math.round(safeNum(ov.routesTotal, 0))),
    routesDelivered: Math.max(0, Math.round(safeNum(ov.routesDelivered, 0))),
    routesFailed: Math.max(0, Math.round(safeNum(ov.routesFailed, 0))),
    routesDedupSkipped: Math.max(0, Math.round(safeNum(ov.routesDedupSkipped, 0))),
    routeSuccessRate: clampPct(ov.routeSuccessRate),
    hitlTotal: Math.max(0, Math.round(safeNum(ov.hitlTotal, 0))),
    hitlAnswered: Math.max(0, Math.round(safeNum(ov.hitlAnswered, 0))),
    hitlDismissed: Math.max(0, Math.round(safeNum(ov.hitlDismissed, 0))),
    hitlTimeout: Math.max(0, Math.round(safeNum(ov.hitlTimeout, 0))),
    hitlCancelled: Math.max(0, Math.round(safeNum(ov.hitlCancelled, 0))),
    hitlPending: Math.max(0, Math.round(safeNum(ov.hitlPending, 0))),
    hitlResolvedRate: clampPct(ov.hitlResolvedRate),
    hitlMedianWaitMs: Math.max(0, Math.round(safeNum(ov.hitlMedianWaitMs, 0))),
    hitlWaitSamples: Math.max(0, Math.round(safeNum(ov.hitlWaitSamples, 0))),
  };

  const dailyTrend = Array.isArray(src.dailyTrend)
    ? src.dailyTrend
        .filter((b) => b && typeof b === 'object')
        .map((b) => ({
          bucketStartMs: safeNum(b.bucketStartMs, 0),
          label: typeof b.label === 'string' && b.label.trim() ? b.label.trim() : '—',
          turns: Math.max(0, Math.round(safeNum(b.turns, 0))),
          artifacts: Math.max(0, Math.round(safeNum(b.artifacts, 0))),
          toolCalls: Math.max(0, Math.round(safeNum(b.toolCalls, 0))),
          routes: Math.max(0, Math.round(safeNum(b.routes, 0))),
        }))
    : [];

  const byEngine = Array.isArray(src.byEngine)
    ? src.byEngine
        .filter((e) => e && typeof e === 'object')
        .map((e) => ({
          engine: typeof e.engine === 'string' ? e.engine : 'other',
          sessions: Math.max(0, Math.round(safeNum(e.sessions, 0))),
          turns: Math.max(0, Math.round(safeNum(e.turns, 0))),
          toolCalls: Math.max(0, Math.round(safeNum(e.toolCalls, 0))),
          toolFailures: Math.max(0, Math.round(safeNum(e.toolFailures, 0))),
          errorSessions: Math.max(0, Math.round(safeNum(e.errorSessions, 0))),
        }))
    : [];

  const topRules = Array.isArray(src.topRules)
    ? src.topRules
        .filter((r) => r && typeof r === 'object')
        .slice(0, 5)
        .map((r) => ({
          ruleId: typeof r.ruleId === 'string' ? r.ruleId : '',
          ruleName: localizeRuleName(r.ruleName, isZh),
          triggers: Math.max(0, Math.round(safeNum(r.triggers, 0))),
          delivered: Math.max(0, Math.round(safeNum(r.delivered, 0))),
          failed: Math.max(0, Math.round(safeNum(r.failed, 0))),
          dedupSkipped: Math.max(0, Math.round(safeNum(r.dedupSkipped, 0))),
          successRate: clampPct(r.successRate),
          lastStatus: typeof r.lastStatus === 'string' ? r.lastStatus : 'delivered',
          lastRoutedAt: safeNum(r.lastRoutedAt, 0),
        }))
    : [];

  const topTools = Array.isArray(src.topTools)
    ? src.topTools
        .filter((t) => t && typeof t === 'object')
        .slice(0, 5)
        .map((t) => ({
          toolName:
            typeof t.toolName === 'string' && t.toolName.trim() ? t.toolName.trim() : 'tool',
          calls: Math.max(0, Math.round(safeNum(t.calls, 0))),
          failures: Math.max(0, Math.round(safeNum(t.failures, 0))),
          errorRate: clampPct(t.errorRate),
        }))
    : [];

  const windowMeta = {
    windowHours: Math.max(1, Math.round(safeNum(win.windowHours, 168))),
    preset: typeof win.preset === 'string' && win.preset.trim() ? win.preset.trim() : '7d',
    granularity: win.granularity === 'hour' ? 'hour' : 'day',
    sinceMs: safeNum(win.sinceMs, 0),
    untilMs: safeNum(win.untilMs, 0),
    canvasId:
      typeof win.canvasId === 'string' && win.canvasId.trim().length > 0
        ? win.canvasId.trim()
        : null,
  };

  return {
    overview,
    dailyTrend,
    byEngine,
    topRules,
    topTools,
    window: windowMeta,
    generatedAt: safeNum(src.generatedAt, 0),
  };
}

export function onEvent(event, state, config, meta = {}) {
  const isZh = meta?.locale === 'zh-CN';
  const safeEvent = event && typeof event === 'object' ? event : {};
  const payload =
    safeEvent.payload && typeof safeEvent.payload === 'object' ? safeEvent.payload : {};
  const cfg = config && typeof config === 'object' ? config : {};
  const nowMs = typeof safeEvent.ts === 'number' && safeEvent.ts > 0 ? safeEvent.ts : Date.now();

  const isReeval = safeEvent.source === 'ui:config' || safeEvent.source === 'ui:locale';
  const incomingHasSummary =
    payload.overview && typeof payload.overview === 'object' && !Array.isArray(payload.overview);

  // Support optional multi-window preview map in standalone browser preview mode
  const previewWindows =
    payload.previewWindows && typeof payload.previewWindows === 'object'
      ? payload.previewWindows
      : state?.previewWindows && typeof state.previewWindows === 'object'
        ? state.previewWindows
        : null;

  const requestedRange =
    typeof cfg.windowRange === 'string' && cfg.windowRange.trim() ? cfg.windowRange.trim() : '';
  const requestedCanvas =
    typeof cfg.canvasId === 'string' &&
    cfg.canvasId.trim() &&
    cfg.canvasId.trim().toLowerCase() !== 'all' &&
    cfg.canvasId.trim() !== '*'
      ? cfg.canvasId.trim()
      : null;

  let rawSummary = null;
  if (isReeval && previewWindows && requestedRange && previewWindows[requestedRange]) {
    rawSummary = previewWindows[requestedRange];
  } else if (incomingHasSummary && !isReeval) {
    rawSummary = payload;
  } else if (state?.summary && typeof state.summary === 'object') {
    rawSummary = state.summary;
  } else if (incomingHasSummary) {
    rawSummary = payload;
  } else {
    rawSummary = {};
  }

  const summary = normalizeSummary(rawSummary, isZh);
  const localizedPreviewWindows = previewWindows
    ? Object.fromEntries(
        Object.entries(previewWindows).map(([k, v]) => [k, normalizeSummary(v, isZh)]),
      )
    : null;
  if (isReeval && requestedRange) {
    summary.window.preset = requestedRange;
    if (requestedRange === '24h') {
      summary.window.windowHours = 24;
      summary.window.granularity = 'hour';
    } else if (requestedRange === '7d') {
      summary.window.windowHours = 168;
      summary.window.granularity = 'day';
    } else if (requestedRange === '30d') {
      summary.window.windowHours = 720;
      summary.window.granularity = 'day';
    }
  }
  if (isReeval) {
    summary.window.canvasId = requestedCanvas;
  }

  const ov = summary.overview;
  const generatedAt = summary.generatedAt > 0 ? summary.generatedAt : nowMs;
  const isEmpty =
    ov.activeSessions === 0 &&
    ov.totalTurns === 0 &&
    ov.toolCalls === 0 &&
    ov.artifactsTotal === 0 &&
    ov.routesTotal === 0 &&
    ov.hitlTotal === 0;

  const windowLabel = formatWindowLabel(summary.window.preset, summary.window.windowHours, isZh);
  const scopeLabel = summary.window.canvasId
    ? (isZh ? '画布：' : 'Canvas: ') + summary.window.canvasId
    : isZh
      ? '全部画布'
      : 'All canvases';
  const subtitle = windowLabel + ' · ' + scopeLabel;

  // Health assessment
  const failingRules = summary.topRules.filter((r) => r.failed > 0);
  const highErrorTools = summary.topTools.filter((t) => t.failures > 0 && t.errorRate >= 15);
  const hasDanger =
    (ov.routesFailed > 0 && ov.routeSuccessRate < 60) ||
    (ov.toolFailures > 0 && ov.toolErrorRate >= 25);
  const hasWarning =
    !hasDanger &&
    (ov.routesFailed > 0 || ov.errorSessions > 0 || highErrorTools.length > 0 || ov.hitlTimeout > 0);

  const badge = isEmpty
    ? isZh
      ? '暂无数据'
      : 'No data'
    : hasDanger
      ? isZh
        ? '告警'
        : 'Alert'
      : hasWarning
        ? isZh
          ? '需关注'
          : 'Attention'
        : isZh
          ? '运行稳健'
          : 'Healthy';

  const badgeTone = isEmpty ? 'muted' : hasDanger ? 'danger' : hasWarning ? 'warning' : 'success';

  // Top KPI Grid (2x2 for crisp visual density)
  const routeRateText = ov.routesTotal > 0 ? ov.routeSuccessRate.toFixed(1) + '%' : '—';
  const routeKpiTone =
    ov.routesTotal === 0
      ? 'muted'
      : ov.routesFailed > 0
        ? ov.routeSuccessRate < 60
          ? 'danger'
          : 'warning'
        : 'success';
  const toolKpiTone =
    ov.toolCalls === 0
      ? 'muted'
      : ov.toolFailures > 0
        ? ov.toolErrorRate >= 20
          ? 'danger'
          : 'warning'
        : 'accent';

  const kpiGrid = {
    type: 'grid',
    id: 'agent-ops-kpi-grid',
    columns: 2,
    gap: 'sm',
    children: [
      {
        type: 'kpi',
        id: 'kpi-turns',
        label: isZh ? '对话轮次' : 'Dialog Turns',
        value: ov.totalTurns,
        tone: ov.totalTurns > 0 ? 'accent' : 'muted',
        hint: isZh
          ? ov.activeSessions + ' 个活跃会话'
          : ov.activeSessions + (ov.activeSessions === 1 ? ' active session' : ' active sessions'),
      },
      {
        type: 'kpi',
        id: 'kpi-artifacts',
        label: isZh ? '交付产物' : 'Delivered Outputs',
        value: ov.artifactsTotal,
        tone: ov.artifactsTotal > 0 ? 'success' : 'muted',
        hint:
          ov.artifactsTotal > 0
            ? isZh
              ? '简报 ' + ov.artifactsByKind.rich + ' · 图谱 ' + ov.artifactsByKind.graph
              : 'Brief ' + ov.artifactsByKind.rich + ' · Graph ' + ov.artifactsByKind.graph
            : isZh
              ? '暂无交付卡片'
              : 'No outputs yet',
      },
      {
        type: 'kpi',
        id: 'kpi-route-rate',
        label: isZh ? '自动路由成功率' : 'Route Success',
        value: routeRateText,
        tone: routeKpiTone,
        hint:
          ov.routesTotal > 0
            ? isZh
              ? '送达 ' + ov.routesDelivered + ' / 共 ' + ov.routesTotal
              : ov.routesDelivered + ' / ' + ov.routesTotal + ' delivered'
            : isZh
              ? '暂无自动路由'
              : 'No routes yet',
      },
      {
        type: 'kpi',
        id: 'kpi-tool-calls',
        label: isZh ? '工具调用' : 'Tool Calls',
        value: ov.toolCalls,
        tone: toolKpiTone,
        hint:
          ov.toolFailures > 0
            ? isZh
              ? ov.toolFailures + ' 次失败 (' + ov.toolErrorRate.toFixed(1) + '%)'
              : ov.toolFailures + ' failed (' + ov.toolErrorRate.toFixed(1) + '%)'
            : isZh
              ? '全部正常'
              : '0 failures',
      },
    ],
  };

  // === Tab 1: Overview ===
  let healthCallout;
  if (isEmpty) {
    healthCallout = {
      type: 'callout',
      id: 'overview-empty-callout',
      tone: 'muted',
      badge: isZh ? '引导' : 'Guide',
      title: isZh ? '当前时间范围内暂无运行数据' : 'No activity recorded in this window',
      detail: isZh
        ? '发起一次 AI 协作、生成产物卡片或启用自动路由规则后，这里会自动统计效能趋势与健康摘要。'
        : 'Start an AI conversation, deliver an output card, or trigger an auto-route rule to populate trends and health insights.',
    };
  } else if (hasDanger || hasWarning) {
    const issueParts = [];
    if (failingRules.length > 0) {
      const topFailName = localizeRuleName(failingRules[0].ruleName, isZh);
      issueParts.push(
        isZh
          ? failingRules.length + ' 条路由规则近期失败（如「' + topFailName + '」）'
          : failingRules.length + ' failing route rule(s) (e.g. "' + topFailName + '")',
      );
    }
    if (highErrorTools.length > 0) {
      issueParts.push(
        isZh
          ? '工具「' + highErrorTools[0].toolName + '」失败率 ' + highErrorTools[0].errorRate.toFixed(1) + '%'
          : 'Tool "' + highErrorTools[0].toolName + '" error rate ' + highErrorTools[0].errorRate.toFixed(1) + '%',
      );
    }
    if (ov.errorSessions > 0) {
      issueParts.push(
        isZh
          ? ov.errorSessions + ' 个异常会话'
          : ov.errorSessions + ' session(s) with errors',
      );
    }
    if (ov.hitlTimeout > 0) {
      issueParts.push(
        isZh
          ? ov.hitlTimeout + ' 次人工确认超时'
          : ov.hitlTimeout + ' approval timeout(s)',
      );
    }
    healthCallout = {
      type: 'callout',
      id: 'overview-health-callout',
      tone: hasDanger ? 'danger' : 'warning',
      badge: hasDanger ? (isZh ? '异常预警' : 'Alert') : isZh ? '需排查' : 'Attention',
      title: isZh ? '检测到协作流程异常项' : 'Workflow issues detected',
      detail: issueParts.join(isZh ? '；' : '; '),
    };
  } else {
    healthCallout = {
      type: 'callout',
      id: 'overview-health-callout',
      tone: 'success',
      badge: isZh ? '健康' : 'Healthy',
      title: isZh ? 'AI 协作与自动路由运行稳健' : 'AI workflows and routing look healthy',
      detail: isZh
        ? '本窗口共完成 ' +
          ov.totalTurns +
          ' 轮对话、交付 ' +
          ov.artifactsTotal +
          ' 项产物，无连续失败规则。'
        : 'Completed ' +
          ov.totalTurns +
          ' turns and delivered ' +
          ov.artifactsTotal +
          ' outputs with no failing rules.',
    };
  }

  const trendValues =
    summary.dailyTrend.length > 0 ? summary.dailyTrend.map((b) => b.turns) : [0, 0, 0, 0, 0, 0, 0];
  const peakTurns = trendValues.reduce((acc, v) => Math.max(acc, v), 0);

  const artifactKindItems = [
    {
      label: isZh ? '图文简报' : 'Rich Brief',
      value: ov.artifactsByKind.rich,
      tone: 'accent',
    },
    {
      label: isZh ? '演化图谱' : 'Living Graph',
      value: ov.artifactsByKind.graph,
      tone: 'success',
    },
    {
      label: isZh ? 'PR 卡片' : 'PR Card',
      value: ov.artifactsByKind.pr,
      tone: 'warning',
    },
    {
      label: isZh ? '文档报告' : 'Markdown',
      value: ov.artifactsByKind.markdown,
      tone: 'muted',
    },
    {
      label: isZh ? '交互网页' : 'Web Page',
      value: ov.artifactsByKind.html,
      tone: 'accent',
    },
  ].filter((item) => item.value > 0);

  const overviewBlocks = [
    healthCallout,
    {
      type: 'sparkline',
      id: 'overview-trend-sparkline',
      label:
        summary.window.granularity === 'hour'
          ? isZh
            ? '按小时对话活跃趋势'
            : 'Hourly Turn Activity'
          : isZh
            ? '每日对话活跃趋势'
            : 'Daily Turn Activity',
      variant: 'area',
      values: trendValues,
      valueLabel: isZh ? '峰值 ' + peakTurns + ' 轮' : 'Peak ' + peakTurns,
      tone: hasDanger ? 'danger' : hasWarning ? 'warning' : 'accent',
      min: 0,
      height: 36,
    },
  ];

  if (artifactKindItems.length > 0) {
    overviewBlocks.push({
      type: 'bar_chart',
      id: 'overview-artifact-dist',
      label: isZh ? '交付产物类型分布' : 'Delivered Output Mix',
      orientation: 'horizontal',
      unit: isZh ? '张' : '',
      items: artifactKindItems,
    });
  }

  // === Tab 2: Engines ===
  const engineBlocks =
    summary.byEngine.length > 0
      ? [
          {
            type: 'bar_chart',
            id: 'engines-turns-chart',
            label: isZh ? '各引擎对话轮次对比' : 'Turns by Engine',
            orientation: 'horizontal',
            items: summary.byEngine.map((eng) => ({
              label: engineDisplayName(eng.engine),
              value: eng.turns,
              valueLabel: isZh
                ? eng.turns + ' 轮 · ' + eng.sessions + ' 会话'
                : eng.turns + ' turns · ' + eng.sessions + ' sess',
              tone: eng.errorSessions > 0 ? 'warning' : 'accent',
            })),
          },
          {
            type: 'table',
            id: 'engines-detail-table',
            compact: true,
            columns: [
              { key: 'engine', label: isZh ? '引擎' : 'Engine', align: 'left' },
              { key: 'sessions', label: isZh ? '会话' : 'Sess', align: 'right', width: '48px' },
              { key: 'turns', label: isZh ? '轮次' : 'Turns', align: 'right', width: '52px' },
              { key: 'tools', label: isZh ? '工具' : 'Tools', align: 'right', width: '52px' },
              { key: 'errors', label: isZh ? '异常' : 'Err', align: 'right', width: '52px' },
            ],
            rows: summary.byEngine.map((eng) => ({
              engine: engineDisplayName(eng.engine),
              sessions: eng.sessions,
              turns: { text: eng.turns, tone: 'accent' },
              tools: eng.toolCalls,
              errors:
                eng.errorSessions > 0 || eng.toolFailures > 0
                  ? {
                      text: eng.errorSessions + eng.toolFailures,
                      tone: 'warning',
                      badge: true,
                    }
                  : { text: 0, tone: 'muted' },
            })),
          },
        ]
      : [
          {
            type: 'callout',
            id: 'engines-empty-callout',
            tone: 'muted',
            title: isZh ? '暂无引擎活跃记录' : 'No engine activity yet',
            detail: isZh
              ? '使用任意本地 AI 助手开始对话后，这里会自动对比各引擎的会话与工具表现。'
              : 'Once you run sessions with local AI assistants, per-engine comparisons will appear here.',
          },
        ];

  // === Tab 3: Routing & Approvals ===
  const hitlHandled = ov.hitlAnswered + ov.hitlDismissed;
  const routingBlocks = [
    {
      type: 'progress',
      id: 'routing-success-progress',
      label: isZh ? '自动路由送达率' : 'Auto-Route Delivery Rate',
      value: ov.routesTotal > 0 ? ov.routeSuccessRate : 0,
      max: 100,
      showPercent: true,
      tone: routeKpiTone,
      detail:
        ov.routesTotal > 0
          ? isZh
            ? '送达 ' + ov.routesDelivered + ' · 失败 ' + ov.routesFailed + ' · 去重 ' + ov.routesDedupSkipped
            : 'Delivered ' + ov.routesDelivered + ' · Failed ' + ov.routesFailed + ' · Deduped ' + ov.routesDedupSkipped
          : isZh
            ? '本窗口暂无自动路由记录'
            : 'No automated route events in this window',
    },
    {
      type: 'progress',
      id: 'hitl-approval-progress',
      label: isZh ? '人工确认处理率' : 'Human Approval Resolution',
      value: ov.hitlTotal > 0 ? ov.hitlResolvedRate : 0,
      max: 100,
      showPercent: true,
      tone:
        ov.hitlTotal === 0
          ? 'muted'
          : ov.hitlTimeout > 0
            ? 'warning'
            : 'success',
      detail:
        ov.hitlTotal > 0
          ? isZh
            ? '已处理 ' +
              hitlHandled +
              '/' +
              ov.hitlTotal +
              ' · 中位等待 ' +
              formatWaitDuration(ov.hitlMedianWaitMs, true)
            : 'Handled ' +
              hitlHandled +
              '/' +
              ov.hitlTotal +
              ' · Median wait ' +
              formatWaitDuration(ov.hitlMedianWaitMs, false)
          : isZh
            ? '本窗口暂无人工确认请求'
            : 'No human approval requests in this window',
    },
  ];

  if (summary.topRules.length > 0) {
    routingBlocks.push({
      type: 'table',
      id: 'routing-rules-table',
      label: isZh ? '热门 / 异常路由规则 Top 5' : 'Top 5 Routing Rules',
      compact: true,
      columns: [
        { key: 'rule', label: isZh ? '规则' : 'Rule', align: 'left' },
        { key: 'triggers', label: isZh ? '触发' : 'Hits', align: 'right', width: '48px' },
        { key: 'rate', label: isZh ? '成功率' : 'Rate', align: 'right', width: '60px' },
        { key: 'status', label: isZh ? '最近状态' : 'Latest', align: 'center', width: '74px' },
      ],
      rows: summary.topRules.map((rule) => {
        const st = formatRouteStatus(rule.lastStatus, isZh);
        return {
          rule: localizeRuleName(rule.ruleName, isZh),
          triggers: rule.triggers,
          rate: {
            text: rule.successRate.toFixed(0) + '%',
            tone: rule.failed > 0 ? (rule.successRate < 60 ? 'danger' : 'warning') : 'success',
          },
          status: { text: st.text, tone: st.tone, badge: true },
        };
      }),
    });
  } else {
    routingBlocks.push({
      type: 'callout',
      id: 'routing-empty-callout',
      tone: 'muted',
      title: isZh ? '暂无路由规则触发' : 'No routing rule triggers yet',
      detail: isZh
        ? '在设置中配置自动路由规则后，这里会跟踪触发频次、成功率与失败预警。'
        : 'Configure automated routing rules in Settings to track trigger frequency and delivery health here.',
    });
  }

  // === Tab 4: Tool Hotspots ===
  const toolBlocks =
    summary.topTools.length > 0
      ? [
          {
            type: 'bar_chart',
            id: 'tools-calls-chart',
            label: isZh ? '高频工具调用 Top 5' : 'Top 5 Tool Calls',
            orientation: 'horizontal',
            items: summary.topTools.map((tool) => ({
              label: tool.toolName,
              value: tool.calls,
              valueLabel:
                tool.failures > 0
                  ? isZh
                    ? tool.calls + ' 次 · ' + tool.failures + ' 失败'
                    : tool.calls + ' calls · ' + tool.failures + ' err'
                  : isZh
                    ? tool.calls + ' 次'
                    : tool.calls + ' calls',
              tone:
                tool.failures > 0
                  ? tool.errorRate >= 20
                    ? 'danger'
                    : 'warning'
                  : 'accent',
            })),
          },
          {
            type: 'table',
            id: 'tools-hotspots-table',
            compact: true,
            columns: [
              { key: 'tool', label: isZh ? '工具' : 'Tool', align: 'left' },
              { key: 'calls', label: isZh ? '调用' : 'Calls', align: 'right', width: '56px' },
              { key: 'failures', label: isZh ? '失败' : 'Failed', align: 'right', width: '56px' },
              { key: 'rate', label: isZh ? '失败率' : 'Err %', align: 'right', width: '64px' },
            ],
            rows: summary.topTools.map((tool) => ({
              tool: tool.toolName,
              calls: tool.calls,
              failures:
                tool.failures > 0
                  ? { text: tool.failures, tone: 'danger', badge: true }
                  : { text: 0, tone: 'muted' },
              rate: {
                text: tool.errorRate.toFixed(1) + '%',
                tone:
                  tool.failures === 0
                    ? 'muted'
                    : tool.errorRate >= 20
                      ? 'danger'
                      : 'warning',
              },
            })),
          },
        ]
      : [
          {
            type: 'callout',
            id: 'tools-empty-callout',
            tone: 'muted',
            title: isZh ? '暂无工具调用记录' : 'No tool calls recorded yet',
            detail: isZh
              ? '当 AI 助手执行读文件、检索或交付卡片等工具时，这里会自动汇总高频与报错热点。'
              : 'Tool call frequency and failure hotspots will appear here once AI assistants invoke tools.',
          },
        ];

  const overrides = {
    overrideBg: payload.overrideBg ?? cfg.overrideBg ?? state?.overrideBg ?? null,
    overrideAccent: payload.overrideAccent ?? cfg.overrideAccent ?? state?.overrideAccent ?? null,
    overrideBorder: payload.overrideBorder ?? cfg.overrideBorder ?? state?.overrideBorder ?? null,
    overrideText: payload.overrideText ?? cfg.overrideText ?? state?.overrideText ?? null,
  };

  return {
    title: isZh ? 'Agent 效能复盘' : 'Agent Ops Review',
    subtitle,
    badge,
    badgeTone,
    footer: (isZh ? '更新于 ' : 'Updated ') + formatClock(generatedAt),
    summary,
    ...(localizedPreviewWindows ? { previewWindows: localizedPreviewWindows } : {}),
    blocks: [
      kpiGrid,
      {
        type: 'tabs',
        id: 'agent-ops-tabs',
        defaultTab: 'overview',
        tabs: [
          {
            id: 'overview',
            label: isZh ? '总览' : 'Overview',
            blocks: overviewBlocks,
          },
          {
            id: 'engines',
            label: isZh ? '引擎对比' : 'Engines',
            badge: String(summary.byEngine.length),
            blocks: engineBlocks,
          },
          {
            id: 'routing',
            label: isZh ? '自动路由与审批' : 'Routing & Approvals',
            badge: String(ov.routesFailed > 0 ? ov.routesFailed : ov.routesTotal),
            blocks: routingBlocks,
          },
          {
            id: 'tools',
            label: isZh ? '工具热点' : 'Tools',
            badge: String(summary.topTools.length),
            blocks: toolBlocks,
          },
        ],
      },
    ],
    ...overrides,
  };
}

export function toContext(state = {}, config = {}, meta = {}) {
  const isZh = meta?.locale === 'zh-CN';
  const summary = normalizeSummary(state?.summary, isZh);
  return {
    window: summary.window,
    configuredRange: typeof config?.windowRange === 'string' ? config.windowRange : summary.window.preset,
    configuredCanvasId: typeof config?.canvasId === 'string' ? config.canvasId : '',
    health: typeof state?.badge === 'string' ? state.badge : 'No data',
    overview: summary.overview,
    byEngine: summary.byEngine,
    topRules: summary.topRules,
    topTools: summary.topTools,
    generatedAt: summary.generatedAt,
  };
}
