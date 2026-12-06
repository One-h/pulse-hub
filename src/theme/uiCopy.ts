import type { RendererKind, WidgetManifest } from '../generated/protocol';
import { getCurrentLocale, getDictionary, type ResolvedLocale } from '../i18n';

export interface PermissionNotice {
  tone: 'neutral' | 'network' | 'command';
  icon: string;
  text: string;
}

export function getRendererCategoryLabel(
  kind: 'all' | RendererKind,
  developerMode: boolean,
  locale: ResolvedLocale = getCurrentLocale(),
): string {
  const dk = getDictionary(locale).dock;
  return developerMode ? dk.rendererDevLabels[kind] : dk.rendererLabels[kind];
}

function summarizeLocalCommands(commands: string[], locale: ResolvedLocale): string {
  const p = getDictionary(locale).permissions;
  if (commands.length === 1 && commands[0] === 'git') {
    return p.localGitOnly;
  }
  return p.localReadOnly;
}

function summarizeNetworkDomains(domains: string[], locale: ResolvedLocale): string {
  const p = getDictionary(locale).permissions;
  if (domains.length === 1 && domains[0] === 'api.github.com') {
    return p.githubOnly;
  }
  return p.externalSourceOnly;
}

export function formatWidgetPermissionNotice(
  manifest: WidgetManifest,
  permissionSummary?: string,
  developerMode = false,
  locale: ResolvedLocale = getCurrentLocale(),
): PermissionNotice {
  const cmds = manifest.permissions?.commands ?? [];
  const domains = manifest.permissions?.network ?? [];
  const externalDomains = domains.filter(
    (d) => !d.startsWith('127.0.0.1') && !d.startsWith('localhost'),
  );
  const p = getDictionary(locale).permissions;

  if (developerMode) {
    if (cmds.length > 0 && domains.length > 0) {
      return {
        tone: 'command',
        icon: '⚠',
        text: p.devCmdAndNet(cmds.join(', '), domains.join(', ')),
      };
    }
    if (cmds.length > 0) {
      return {
        tone: 'command',
        icon: '⚠',
        text: p.devCmdOnly(cmds.join(', ')),
      };
    }
    if (domains.length > 0) {
      return {
        tone: 'network',
        icon: '🌐',
        text: p.devNetOnly(domains.join(', ')),
      };
    }
    return {
      tone: 'neutral',
      icon: '🔒',
      text: p.devZeroPerms,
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
      text: p.localAndNetwork,
    };
  }
  if (cmds.length > 0) {
    return {
      tone: 'command',
      icon: '💻',
      text: summarizeLocalCommands(cmds, locale),
    };
  }
  if (externalDomains.length > 0) {
    return {
      tone: 'network',
      icon: '🌐',
      text: summarizeNetworkDomains(externalDomains, locale),
    };
  }
  return {
    tone: 'neutral',
    icon: '🔒',
    text: p.pureLocal,
  };
}

export function getUiCopy(locale: ResolvedLocale = getCurrentLocale()) {
  const dict = getDictionary(locale);
  return {
    app: {
      inboxButtonTitle: dict.hud.openHitlTitle,
      settingsButtonTitle: dict.hud.openSettingsTitle,
    },
    cards: {
      waitingForData: dict.cards.waitingEvents,
      exportPackageTitle: dict.widgetFrame.exportPkgTitle,
      configTitle: dict.widgetFrame.configureParamsTitle,
      resetSizeTitle: dict.widgetFrame.resizeTitle,
      hideCardTitle: dict.widgetFrame.removeFromCanvasTitle,
      confirmRequiredSuffix: dict.widgetFrame.actionRequiresConfirmSuffix,
      setupPausedPrefix: dict.widgetSetup.badgePending,
      setupHint: dict.widgetSetup.descriptionWithSources,
      canvasPausedHint: dict.cards.canvasFrozenHint,
      canvasPausedLabel: dict.cards.canvasHiddenHint,
      sandboxFrozenHint: dict.cards.htmlFrozenHint,
      canvasRenderFallbackError: dict.cards.canvasRenderFallbackError,
      canvasUnsupportedError: dict.cards.canvasUnsupportedError,
      canvasInitFailedError: dict.cards.canvasInitFailedError,
      canvasTimeoutError: dict.cards.canvasTimeoutError,
      sandboxTimeoutError: dict.cards.sandboxTimeoutError,
      sandboxRenderFallbackError: dict.cards.sandboxRenderFallbackError,
    },
    developerMode: {
      label: dict.appearanceTab.developerModeTitle,
      shortDesc: dict.appearanceTab.developerModeDesc,
      tooltip: dict.appearanceTab.developerModeTooltip,
    },
    errorToast: dict.errorToast,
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
