export interface HudLocaleMessages {
  hudAcpStatus: {
    capsuleTitleIdle: string;
    capsuleTitleActive: (summary: string) => string;
    capsuleTitleNoSessions: string;
    capsuleAria: string;
    idleCountLabel: (count: number) => string;
    waitingShort: (count: number) => string;
    errorShort: (count: number) => string;
    runningShort: (count: number) => string;
    unreadShort: (count: number) => string;
    popoverAria: string;
    popoverHeading: string;
    scopeAllTab: string;
    scopeCurrentTab: string;
    pendingApprovalBadge: (count: number) => string;
    currentCanvasTag: string;
    focusActionLabel: string;
    focusActionTitle: string;
    rowLocateTitle: (canvasName: string) => string;
    idleGroupToggle: (count: number) => string;
    emptyAllTitle: string;
    emptyAllHint: string;
    emptyCurrentTitle: string;
    emptyCurrentHint: string;
    emptySummaryFallback: string;
    permissionSummaryPrefix: (title: string) => string;
    toolSummaryPrefix: (title: string) => string;
    batchArchiveActionLabel: (count: number) => string;
    batchArchiveActionTitle: string;
  };
}
