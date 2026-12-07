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

function summarizePorts(rawPorts) {
  if (typeof rawPorts !== 'string' || !rawPorts.trim()) return '—';
  const parts = rawPorts
    .split(',')
    .map((seg) => {
      const m = seg.match(/:(\d+)->(\d+)/);
      if (m) return `${m[1]}→${m[2]}`;
      return seg.trim();
    })
    .filter(Boolean);
  return parts.slice(0, 2).join(', ') || '—';
}

function normalizeContainer(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const name = String(raw.Names || raw.name || raw.ID || 'container').replace(/^\//, '');
  const image = String(raw.Image || raw.image || 'unknown');
  const state = String(raw.State || raw.state || '').toLowerCase();
  const status = String(raw.Status || raw.status || state || 'unknown');
  const ports = summarizePorts(String(raw.Ports || raw.ports || ''));
  const exitMatch = status.match(/Exited\s*\((\d+)\)/i);
  const exitCode = exitMatch ? Number(exitMatch[1]) : null;
  const isCrash =
    state === 'restarting' ||
    state === 'dead' ||
    (state === 'exited' && exitCode !== null && exitCode !== 0);
  const isRunning = state === 'running' || /^Up\b/i.test(status);

  return {
    id: String(raw.ID || raw.id || name).slice(0, 12),
    name,
    image,
    state: state || (isRunning ? 'running' : 'exited'),
    status,
    ports,
    exitCode,
    isRunning,
    isCrash,
  };
}

function parseContainersPayload(rawPayload) {
  if (Array.isArray(rawPayload)) {
    return rawPayload.map(normalizeContainer).filter(Boolean);
  }
  if (!rawPayload || typeof rawPayload !== 'object') return [];
  if (Array.isArray(rawPayload.containers)) {
    return rawPayload.containers.map(normalizeContainer).filter(Boolean);
  }
  if (typeof rawPayload.ID === 'string' || typeof rawPayload.Names === 'string') {
    const one = normalizeContainer(rawPayload);
    return one ? [one] : [];
  }
  if (typeof rawPayload.stdout === 'string') {
    const out = [];
    for (const line of rawPayload.stdout.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      if (trimmed.startsWith('{')) {
        try {
          const parsed = JSON.parse(trimmed);
          const norm = normalizeContainer(parsed);
          if (norm) out.push(norm);
        } catch {
          // ignore malformed line
        }
      }
    }
    return out;
  }
  return [];
}

function containerBadge(c, isZh) {
  if (c.isCrash) {
    return {
      text: c.exitCode !== null ? (isZh ? `异常(${c.exitCode})` : `Exit(${c.exitCode})`) : isZh ? '异常' : 'Crash',
      tone: 'danger',
    };
  }
  if (c.isRunning) {
    return { text: isZh ? '运行中' : 'Up', tone: 'success' };
  }
  if (c.state === 'paused') {
    return { text: isZh ? '已暂停' : 'Paused', tone: 'warning' };
  }
  return { text: isZh ? '已停止' : 'Stopped', tone: 'muted' };
}

export function onEvent(event, state, config, meta = {}) {
  const isZh = meta?.locale === 'zh-CN';
  const rawPayload = event?.payload;
  const p = rawPayload && typeof rawPayload === 'object' && !Array.isArray(rawPayload) ? rawPayload : {};

  const showStopped = config?.showStopped !== false;
  const nameFilter = typeof config?.nameFilter === 'string' ? config.nameFilter.trim().toLowerCase() : '';
  const maxRows =
    typeof config?.maxRows === 'number' && config.maxRows > 0 ? Math.min(20, Math.round(config.maxRows)) : 8;

  const overrides = {
    overrideBg: p.overrideBg ?? state?.overrideBg ?? config?.overrideBg ?? null,
    overrideAccent: p.overrideAccent ?? state?.overrideAccent ?? config?.overrideAccent ?? null,
    overrideBorder: p.overrideBorder ?? state?.overrideBorder ?? config?.overrideBorder ?? null,
    overrideText: p.overrideText ?? state?.overrideText ?? config?.overrideText ?? null,
  };

  let aiDiagnosis = typeof state?.aiDiagnosis === 'string' ? state.aiDiagnosis : '';
  if (event?.topic === 'dev.docker.ai') {
    if (typeof p.text === 'string' && p.text.trim()) aiDiagnosis = p.text;
    else if (typeof p.result === 'string' && p.result.trim()) aiDiagnosis = p.result;
  }

  let containers = Array.isArray(state?.containers) ? state.containers : [];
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
          : 'daemon_down';
    errorDetail = typeof p.error === 'string' ? p.error : '';
  } else if (
    event?.topic === 'dev.docker' &&
    (Array.isArray(rawPayload) || Array.isArray(p.containers) || typeof p.stdout === 'string' || typeof p.ID === 'string' || typeof p.Names === 'string')
  ) {
    containers = parseContainersPayload(rawPayload);
    errorCode = '';
    errorDetail = '';
  }

  const runningCount = containers.filter((c) => c.isRunning).length;
  const crashCount = containers.filter((c) => c.isCrash).length;
  const stoppedCount = Math.max(0, containers.length - runningCount);

  const visibleContainers = containers
    .filter((c) => (showStopped ? true : c.isRunning || c.isCrash))
    .filter((c) => {
      if (!nameFilter) return true;
      return c.name.toLowerCase().includes(nameFilter) || c.image.toLowerCase().includes(nameFilter);
    })
    .slice(0, maxRows);

  const blocks = [];
  if (errorCode) {
    const msg =
      errorCode === 'not_found'
        ? isZh
          ? '未检测到 `docker` 命令，请安装 Docker Desktop / OrbStack / Colima 后自动恢复监控。'
          : '`docker` CLI was not found. Install Docker Desktop, OrbStack, or Colima to enable container monitoring.'
        : errorCode === 'timeout'
          ? isZh
            ? '查询 Docker 状态超时，将在下个周期自动重试。'
            : 'Docker status check timed out; retrying on next cycle.'
          : isZh
            ? 'Docker 引擎未启动或无法连接，请先启动本地容器服务。'
            : 'Docker daemon is not running or unreachable. Start your local container runtime.';
    blocks.push({
      type: 'markdown',
      id: 'docker-error-hint',
      content: msg + (errorDetail ? `\n\n> ${errorDetail}` : ''),
    });
  } else {
    blocks.push({
      type: 'grid',
      id: 'docker-kpi-grid',
      columns: 3,
      gap: 'sm',
      children: [
        {
          type: 'kpi',
          id: 'docker-running-kpi',
          label: isZh ? '运行中' : 'RUNNING',
          value: runningCount,
          tone: runningCount > 0 ? 'success' : 'muted',
        },
        {
          type: 'kpi',
          id: 'docker-crash-kpi',
          label: isZh ? '异常退出' : 'EXITED ERR',
          value: crashCount,
          tone: crashCount > 0 ? 'danger' : 'muted',
        },
        {
          type: 'kpi',
          id: 'docker-total-kpi',
          label: isZh ? '全部容器' : 'TOTAL',
          value: containers.length,
          tone: 'accent',
          hint: isZh ? `${stoppedCount} 已停止` : `${stoppedCount} stopped`,
        },
      ],
    });

    blocks.push({
      type: 'table',
      id: 'docker-table',
      compact: true,
      columns: [
        { key: 'name', label: isZh ? '容器' : 'Container', align: 'left' },
        { key: 'image', label: isZh ? '镜像' : 'Image', align: 'left' },
        { key: 'ports', label: isZh ? '端口' : 'Ports', align: 'right' },
        { key: 'state', label: isZh ? '状态' : 'State', align: 'right' },
      ],
      rows:
        visibleContainers.length > 0
          ? visibleContainers.map((c) => {
              const b = containerBadge(c, isZh);
              return {
                name: c.name,
                image: c.image.split('@')[0],
                ports: c.ports,
                state: { text: b.text, tone: b.tone, badge: true },
              };
            })
          : [
              {
                name: isZh ? '暂无匹配容器' : 'No matching containers',
                image: '—',
                ports: '—',
                state: { text: isZh ? '空闲' : 'Idle', tone: 'muted', badge: true },
              },
            ],
    });
  }

  if (aiDiagnosis.trim()) {
    blocks.push({
      type: 'markdown',
      id: 'docker-ai-diagnosis',
      content: aiDiagnosis,
    });
  }

  return {
    title: isZh ? 'Docker 容器' : 'Docker Containers',
    subtitle: errorCode
      ? isZh ? '等待容器引擎就绪' : 'Waiting for Docker daemon'
      : isZh
        ? `运行 ${runningCount} · 异常 ${crashCount} · 共 ${containers.length}`
        : `${runningCount} up · ${crashCount} err · ${containers.length} total`,
    badge: errorCode
      ? isZh ? '未连接' : 'offline'
      : crashCount > 0
        ? isZh ? `${crashCount} 异常` : `${crashCount} crashed`
        : runningCount > 0
          ? isZh ? `${runningCount} 运行中` : `${runningCount} up`
          : isZh ? '空闲' : 'idle',
    badgeTone: errorCode ? 'warning' : crashCount > 0 ? 'danger' : runningCount > 0 ? 'success' : 'muted',
    containers,
    runningCount,
    crashCount,
    errorCode,
    errorDetail,
    blocks,
    footer: `Docker · ${formatTime(event.ts)}`,
    ...(aiDiagnosis ? { aiDiagnosis } : {}),
    ...(state?.aiActionMeta ? { aiActionMeta: state.aiActionMeta } : {}),
    ...overrides,
  };
}

export function toContext(state = {}, config = {}) {
  const containers = Array.isArray(state?.containers) ? state.containers : [];
  return {
    nameFilter: config?.nameFilter || '',
    runningCount: typeof state?.runningCount === 'number' ? state.runningCount : 0,
    crashCount: typeof state?.crashCount === 'number' ? state.crashCount : 0,
    status: state?.errorCode ? 'offline' : 'ok',
    containers: containers.slice(0, 12),
  };
}
