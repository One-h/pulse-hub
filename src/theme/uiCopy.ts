import type { RendererKind, WidgetManifest } from '../generated/protocol';

export interface PermissionNotice {
  tone: 'neutral' | 'network' | 'command';
  icon: string;
  text: string;
}

export const RENDERER_CATEGORY_LABELS: Record<'all' | RendererKind, string> = {
  all: '全部',
  'canvas-worker': '动态仪表',
  svg: '矢量图表',
  schema: '数据面板',
  'html-sandbox': '交互工具',
};

export const RENDERER_DEV_LABELS: Record<'all' | RendererKind, string> = {
  all: '全部',
  'canvas-worker': 'canvas-worker',
  svg: 'svg',
  schema: 'schema',
  'html-sandbox': 'html-sandbox',
};

export function getRendererCategoryLabel(kind: 'all' | RendererKind, developerMode: boolean): string {
  return developerMode ? RENDERER_DEV_LABELS[kind] : RENDERER_CATEGORY_LABELS[kind];
}

function summarizeLocalCommands(commands: string[]): string {
  if (commands.length === 1 && commands[0] === 'git') {
    return '仅读取本地 Git 仓库状态';
  }
  return '读取本地工具状态（只读）';
}

function summarizeNetworkDomains(domains: string[]): string {
  if (domains.length === 1 && domains[0] === 'api.github.com') {
    return '仅联网获取 GitHub 数据';
  }
  return '仅访问指定外部数据源';
}

export function formatWidgetPermissionNotice(
  manifest: WidgetManifest,
  permissionSummary?: string,
  developerMode = false,
): PermissionNotice {
  const cmds = manifest.permissions?.commands ?? [];
  const domains = manifest.permissions?.network ?? [];
  const externalDomains = domains.filter(
    (d) => !d.startsWith('127.0.0.1') && !d.startsWith('localhost'),
  );

  if (developerMode) {
    if (cmds.length > 0 && domains.length > 0) {
      return {
        tone: 'command',
        icon: '⚠',
        text: `本地命令白名单：${cmds.join(', ')} · 网络白名单：${domains.join(', ')}`,
      };
    }
    if (cmds.length > 0) {
      return {
        tone: 'command',
        icon: '⚠',
        text: `本地命令白名单：${cmds.join(', ')}`,
      };
    }
    if (domains.length > 0) {
      return {
        tone: 'network',
        icon: '🌐',
        text: `网络白名单：${domains.join(', ')}`,
      };
    }
    return {
      tone: 'neutral',
      icon: '🔒',
      text: '零网络 / 零命令权限（纯本地沙箱）',
    };
  }

  if (permissionSummary?.trim()) {
    const tone: PermissionNotice['tone'] =
      cmds.length > 0 ? 'command' : externalDomains.length > 0 ? 'network' : 'neutral';
    const icon = cmds.length > 0 ? '💻' : externalDomains.length > 0 ? '🌐' : '🔒';
    return { tone, icon, text: permissionSummary.trim() };
  }

  if (cmds.length > 0 && externalDomains.length > 0) {
    return {
      tone: 'command',
      icon: '💻',
      text: '读取本地状态并联网获取数据',
    };
  }
  if (cmds.length > 0) {
    return {
      tone: 'command',
      icon: '💻',
      text: summarizeLocalCommands(cmds),
    };
  }
  if (externalDomains.length > 0) {
    return {
      tone: 'network',
      icon: '🌐',
      text: summarizeNetworkDomains(externalDomains),
    };
  }
  return {
    tone: 'neutral',
    icon: '🔒',
    text: '纯本地运行，无需联网权限',
  };
}

export const UI_COPY = {
  app: {
    inboxButtonTitle: '打开 AI 助手收件箱',
    settingsButtonTitle: '设置 (⌘,)',
  },
  cards: {
    waitingForData: '等待数据更新…',
    exportPackageTitle: '导出卡片包',
    configTitle: '配置',
    resetSizeTitle: '重置为默认大小',
    hideCardTitle: '从画布隐藏',
    confirmRequiredSuffix: '（需确认）',
    setupPausedPrefix: '待补充设置',
    setupHint: '填写以下必填项后，卡片将立即开始运行。',
    canvasPausedHint: '卡片已暂停，点击恢复',
    canvasPausedLabel: '卡片已休眠，点击唤醒',
    sandboxFrozenHint: '页面已休眠以节省资源 · 点击唤醒',
    canvasRenderFallbackError: '卡片渲染异常，请稍后重试',
    canvasUnsupportedError: '当前环境暂不支持该动态画面',
    canvasInitFailedError: '卡片画面初始化失败',
    canvasTimeoutError: '卡片刷新超时，点击重试',
    sandboxTimeoutError: '卡片加载超时，点击重试',
    sandboxRenderFallbackError: '卡片内部出错，可点击重试',
  },
  developerMode: {
    label: '开发者模式',
    shortDesc: '开启后展示渲染引擎、包 ID、帧率与协议等诊断信息',
    tooltip:
      '开启后将在卡片外框、示例库、配置与设置页中显示技术标识（如引擎类型、包 ID、FPS 角标、字段键名与原始报错）。普通使用建议保持关闭。',
  },
  errorToast: {
    showDetails: '查看技术详情',
    hideDetails: '收起技术详情',
    copyDetails: '复制详情',
    copiedDetails: '已复制',
    closeLabel: '关闭提示',
  },
} as const;
