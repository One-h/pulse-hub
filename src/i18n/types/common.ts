import type { ResolvedLocale } from '../../generated/protocol';

export interface CommonLocaleMessages {
  meta: {
    locale: ResolvedLocale;
    nativeName: string;
    englishName: string;
  };
  common: {
    save: string;
    cancel: string;
    delete: string;
    close: string;
    apply: string;
    create: string;
    add: string;
    remove: string;
    edit: string;
    copy: string;
    copied: string;
    clear: string;
    reset: string;
    confirm: string;
    current: string;
    enabled: string;
    disabled: string;
    unavailable: string;
    defaultBadge: string;
    installing: string;
    saving: string;
    executing: string;
    submitting: string;
    pleaseSelect: string;
    noData: string;
    infoTipLabel: string;
    detailsSummary: string;
    collapseDetails: string;
  };
  confirmModal: {
    closeAria: string;
    deleting: string;
    escHint: string;
    enterHint: string;
    deleteCanvasTitle: string;
    deleteCanvasMessage: (name: string) => string;
    deleteCanvasDetail: string;
    deleteCanvasConfirmBtn: string;
    deleteWidgetTitle: string;
    deleteWidgetMessage: (name: string) => string;
    deleteWidgetDetail: string;
    deleteWidgetConfirmBtn: string;
  };
  permissions: {
    localGitOnly: string;
    localReadOnly: string;
    githubOnly: string;
    externalSourceOnly: string;
    localAndNetwork: string;
    pureLocal: string;
    devCmdAndNet: (cmds: string, domains: string) => string;
    devCmdOnly: (cmds: string) => string;
    devNetOnly: (domains: string) => string;
    devZeroPerms: string;
  };
  markdown: {
    codeBlockFallbackLang: string;
    codeCopyBtn: string;
    codeCopiedBtn: string;
    codeCopyTitle: string;
    codeCopiedTitle: string;
    codeCopyAria: (lang?: string) => string;
    codeCopiedAria: (lang?: string) => string;
    blockedLinkTitle: string;
    externalLinkTitle: (href: string) => string;
  };
  focusModal: {
    maximizeBtnAria: string;
    restoreBtnAria: string;
    maximizeBtnTitle: string;
    restoreBtnTitle: string;
    resizeHandleAria: string;
    resizeHandleTitle: string;
  };
}
