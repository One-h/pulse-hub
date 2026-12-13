export interface HitlLocaleMessages {
  hitl: {
    trayAria: string;
    title: string;
    summaryCounts: (pendingAsk: number, ephemeralCount: number) => string;
    clearCompletedBtn: string;
    clearCompletedTitle: string;
    clearAllBtn: string;
    clearAllTitle: string;
    clearAllPendingOnlyTitle: string;
    collapseAria: string;
    filterTablistAria: string;
    filterAll: (count: number) => string;
    emptyTitle: string;
    emptyDesc: string;
    emptyTip: string;
    protocolMethodsLabel: string;
    kindLabels: Record<'confirm' | 'choice' | 'form', string>;
    statusLabels: Record<'running' | 'success' | 'warning' | 'danger', string>;
    requiredConfirmBadge: string;
    timeoutTooltip: (sec: number) => string;
    timeoutPrefix: string;
    dismissAskTitle: string;
    dismissAskAria: (title: string) => string;
    notePlaceholder: string;
    noteAria: string;
    defaultCancel: string;
    defaultSubmit: string;
    dismissCardTitle: string;
    dismissCardAria: (title: string) => string;
    inProgressTag: string;
    blockedImageBadge: string;
    formErrors: {
      numberRequired: string;
      invalidNumber: string;
      belowMin: (min: number) => string;
      aboveMax: (max: number) => string;
      choiceRequired: string;
      invalidChoice: string;
      required: string;
    };
  };
}
