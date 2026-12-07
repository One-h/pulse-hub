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

function parsePortRules(rawFilter) {
  if (typeof rawFilter !== 'string' || !rawFilter.trim()) return [];
  const rules = [];
  for (const seg of rawFilter.split(',')) {
    const trimmed = seg.trim();
    if (!trimmed) continue;
    const rangeMatch = trimmed.match(/^(\d+)\s*-\s*(\d+)$/);
    if (rangeMatch) {
      const lo = Number(rangeMatch[1]);
      const hi = Number(rangeMatch[2]);
      if (Number.isFinite(lo) && Number.isFinite(hi)) {
        rules.push({ min: Math.min(lo, hi), max: Math.max(lo, hi) });
      }
      continue;
    }
    const single = Number(trimmed);
    if (Number.isFinite(single) && single > 0) {
      rules.push({ min: single, max: single });
    }
  }
  return rules;
}

function matchesPortRules(port, rules) {
  if (!rules.length) return true;
  return rules.some((r) => port >= r.min && port <= r.max);
}

function parseLsofStdout(stdout) {
  if (typeof stdout !== 'string' || !stdout.trim()) return [];
  const lines = stdout.split(/\r?\n/).filter((l) => l.trim().length > 0);
  const seen = new Set();
  const entries = [];

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (i === 0 && /^COMMAND\s+PID\b/i.test(line)) continue;
    const parts = line.split(/\s+/);
    if (parts.length < 9) continue;
    const processName = parts[0] || 'unknown';
    const pid = parts[1] || '';
    const user = parts[2] || '';
    const nameTokens = parts.slice(8).join(' ').replace(/\s*\(LISTEN\)\s*$/i, '').trim();
    const lastColon = nameTokens.lastIndexOf(':');
    if (lastColon === -1) continue;
    const address = nameTokens.slice(0, lastColon) || '*';
    const portNum = Number(nameTokens.slice(lastColon + 1));
    if (!Number.isFinite(portNum) || portNum <= 0) continue;

    const dedupKey = `${portNum}:${pid}:${address}`;
    if (seen.has(dedupKey)) continue;
    seen.add(dedupKey);

    entries.push({
      port: portNum,
      process: processName,
      pid,
      user,
      address,
    });
  }

  entries.sort((a, b) => a.port - b.port || a.process.localeCompare(b.process));
  return entries;
}

function normalizePorts(rawList) {
  if (!Array.isArray(rawList)) return [];
  return rawList
    .filter((item) => item && typeof item === 'object')
    .map((item) => ({
      port: Number(item.port) || 0,
      process: String(item.process || item.command || 'unknown'),
      pid: String(item.pid || ''),
      user: String(item.user || ''),
      address: String(item.address || '127.0.0.1'),
    }))
    .filter((item) => item.port > 0)
    .sort((a, b) => a.port - b.port);
}

export function onEvent(event, state, config, meta = {}) {
  const isZh = meta?.locale === 'zh-CN';
  const p = event && event.payload && typeof event.payload === 'object' ? event.payload : {};
  const portFilter = typeof config?.portFilter === 'string' ? config.portFilter.trim() : '3000-9999';
  const keyword = typeof config?.keyword === 'string' ? config.keyword.trim().toLowerCase() : '';
  const maxRows =
    typeof config?.maxRows === 'number' && config.maxRows > 0 ? Math.min(20, Math.round(config.maxRows)) : 8;

  const overrides = {
    overrideBg: p.overrideBg ?? state?.overrideBg ?? config?.overrideBg ?? null,
    overrideAccent: p.overrideAccent ?? state?.overrideAccent ?? config?.overrideAccent ?? null,
    overrideBorder: p.overrideBorder ?? state?.overrideBorder ?? config?.overrideBorder ?? null,
    overrideText: p.overrideText ?? state?.overrideText ?? config?.overrideText ?? null,
  };

  let aiDiagnosis = typeof state?.aiDiagnosis === 'string' ? state.aiDiagnosis : '';
  if (event?.topic === 'dev.ports.diagnose') {
    if (typeof p.text === 'string' && p.text.trim()) {
      aiDiagnosis = p.text;
    } else if (typeof p.result === 'string' && p.result.trim()) {
      aiDiagnosis = p.result;
    }
  }
  const aiMeta = state?.aiActionMeta ?? null;

  let rawPorts = Array.isArray(state?.rawPorts) ? state.rawPorts : [];
  let errorCode = typeof state?.errorCode === 'string' ? state.errorCode : '';
  let errorDetail = typeof state?.errorDetail === 'string' ? state.errorDetail : '';

  const isErrorPayload =
    p.status === 'error' ||
    (typeof p.exitCode === 'number' && p.exitCode !== 0 && !p.stdout);

  if (isErrorPayload) {
    errorCode =
      p.errorKind === 'not_found'
        ? 'not_found'
        : p.timedOut || p.errorKind === 'timeout'
          ? 'timeout'
          : 'command_error';
    errorDetail = typeof p.error === 'string' ? p.error : '';
  } else if (typeof p.stdout === 'string') {
    rawPorts = parseLsofStdout(p.stdout);
    errorCode = '';
    errorDetail = '';
  } else if (Array.isArray(p.ports)) {
    rawPorts = normalizePorts(p.ports);
    errorCode = '';
    errorDetail = '';
  }

  const rules = parsePortRules(portFilter);
  const filteredPorts = rawPorts.filter((entry) => {
    if (!matchesPortRules(entry.port, rules)) return false;
    if (!keyword) return true;
    return (
      entry.process.toLowerCase().includes(keyword) ||
      String(entry.port).includes(keyword) ||
      entry.address.toLowerCase().includes(keyword)
    );
  });

  const visiblePorts = filteredPorts.slice(0, maxRows);
  const uniqueProcesses = new Set(filteredPorts.map((item) => item.process)).size;

  const blocks = [];

  if (errorCode) {
    const hintText =
      errorCode === 'not_found'
        ? isZh
          ? '当前系统未检测到 `lsof` 工具（常见于 Windows 环境），已自动降级为提示模式。可在 macOS / Linux 下直接自动扫描，或通过推送事件上报端口列表。'
          : '`lsof` is not available on this OS (common on Windows). Automatic scanning works natively on macOS and Linux, or you can push port snapshots to `dev.ports`.'
        : errorCode === 'timeout'
          ? isZh
            ? '端口扫描超时，已跳过本次采样，稍后将自动重试。'
            : 'Port scan timed out. Waiting for the next scheduled check.'
          : isZh
            ? '本机端口扫描返回异常，请确认当前账户具备查看本机监听端口的权限。'
            : 'Unable to read listening ports. Verify local permissions and retry.';
    blocks.push({
      type: 'markdown',
      id: 'ports-error-hint',
      content: hintText + (errorDetail ? `\n\n> ${errorDetail}` : ''),
    });
  } else {
    blocks.push({
      type: 'grid',
      id: 'ports-kpi-grid',
      columns: 2,
      gap: 'sm',
      children: [
        {
          type: 'kpi',
          id: 'ports-matched-kpi',
          label: isZh ? '匹配监听端口' : 'MATCHED PORTS',
          value: filteredPorts.length,
          unit: isZh ? '个' : '',
          tone: filteredPorts.length > 0 ? 'accent' : 'muted',
          hint: isZh
            ? `本机共 ${rawPorts.length} 个监听`
            : `${rawPorts.length} total listening`,
        },
        {
          type: 'kpi',
          id: 'ports-proc-kpi',
          label: isZh ? '活跃服务进程' : 'ACTIVE SERVICES',
          value: uniqueProcesses,
          tone: uniqueProcesses > 0 ? 'success' : 'muted',
          hint: portFilter
            ? (isZh ? '范围 ' : 'Range ') + portFilter
            : isZh
              ? '全部端口'
              : 'All ports',
        },
      ],
    });

    if (visiblePorts.length > 0) {
      blocks.push({
        type: 'table',
        id: 'ports-table',
        compact: true,
        columns: [
          { key: 'port', label: isZh ? '端口' : 'Port', align: 'left' },
          { key: 'process', label: isZh ? '进程' : 'Process', align: 'left' },
          { key: 'pid', label: 'PID', align: 'right' },
          { key: 'address', label: isZh ? '监听地址' : 'Bind', align: 'right' },
        ],
        rows: visiblePorts.map((item) => ({
          port: {
            text: ':' + item.port,
            tone: item.port >= 3000 && item.port <= 9999 ? 'accent' : 'success',
            badge: true,
          },
          process: item.process,
          pid: item.pid || '-',
          address: item.address === '*' ? '0.0.0.0' : item.address,
        })),
      });
    } else {
      blocks.push({
        type: 'markdown',
        id: 'ports-empty-hint',
        content: isZh
          ? `当前筛选条件（${portFilter || '全部'}）下暂无监听中的开发端口。`
          : `No listening ports matched filter (${portFilter || 'all'}).`,
      });
    }
  }

  if (aiDiagnosis.trim()) {
    blocks.push({
      type: 'markdown',
      id: 'ports-ai-diagnosis',
      content: aiDiagnosis,
    });
  }

  return {
    title: isZh ? '本机端口监听' : 'Local Dev Ports',
    subtitle: errorCode
      ? isZh
        ? '降级模式 · 等待兼容环境'
        : 'Fallback mode · tool unavailable'
      : (portFilter ? (isZh ? '范围 ' : 'Filter ') + portFilter : isZh ? '全部 TCP 监听' : 'All TCP LISTEN') +
        (keyword ? ' · ' + keyword : ''),
    badge: errorCode
      ? isZh
        ? '未就绪'
        : 'unavailable'
      : filteredPorts.length > 0
        ? filteredPorts.length + (isZh ? ' 个监听' : ' active')
        : isZh
          ? '空闲'
          : 'idle',
    badgeTone: errorCode ? 'warning' : filteredPorts.length > 0 ? 'accent' : 'muted',
    rawPorts,
    filteredPorts,
    errorCode,
    errorDetail,
    blocks,
    footer: (isZh ? 'TCP 监听扫描 · ' : 'TCP Listen · ') + formatTime(event.ts),
    ...(aiDiagnosis ? { aiDiagnosis } : {}),
    ...(aiMeta ? { aiActionMeta: aiMeta } : {}),
    ...overrides,
  };
}

export function toContext(state = {}, config = {}) {
  const ports = Array.isArray(state?.filteredPorts)
    ? state.filteredPorts
    : Array.isArray(state?.rawPorts)
      ? state.rawPorts
      : [];
  return {
    portFilter: typeof config?.portFilter === 'string' ? config.portFilter : '3000-9999',
    keyword: typeof config?.keyword === 'string' ? config.keyword : '',
    totalListening: Array.isArray(state?.rawPorts) ? state.rawPorts.length : ports.length,
    matchedCount: ports.length,
    status: state?.errorCode ? 'unavailable' : 'ok',
    ports: ports.slice(0, 15).map((item) => ({
      port: item.port,
      process: item.process,
      pid: item.pid,
      address: item.address,
    })),
  };
}
